//! SSH tunnel, sama seperti `ssh -L`: Kueri membuka port di 127.0.0.1, dan apa pun yang masuk ke
//! port itu diteruskan lewat server SSH ke database.

use crate::error::{AppError, ErrorKind};
use crate::model::{SshAuth, SshConfig};
use russh::client::{self, AuthResult, Handle, KeyboardInteractiveAuthResponse};
use russh::keys::agent::AgentIdentity;
use russh::keys::agent::client::AgentClient;
use russh::keys::known_hosts::{known_host_keys_path, learn_known_hosts_path};
use russh::keys::{
    HashAlg, PrivateKeyWithHashAlg, PublicKey, PublicKeyOrCertificate, load_secret_key,
};
use russh::{ChannelOpenFailure, Disconnect, MethodKind};
use std::io;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::copy_bidirectional;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio::task::JoinSet;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// SSH agent bisa meminta sidik jari atau persetujuan, jadi pengguna diberi waktu.
const AUTH_TIMEOUT: Duration = Duration::from_secs(60);
/// Waktu untuk menutup koneksi database dengan rapi sebelum tunnel-nya diputus.
const CLOSE_TIMEOUT: Duration = Duration::from_secs(2);

type Client = Handle<Verifier>;

pub struct Tunnel {
    /// Port di 127.0.0.1 yang meneruskan ke database.
    pub port: u16,
    failure: Arc<Mutex<Option<String>>>,
    /// Tidak pernah dikirimi apa-apa. Saat Tunnel di-drop, ujung satunya tahu dan ikut berhenti.
    _stop: oneshot::Sender<()>,
}

impl Tunnel {
    /// `host` dan `port` adalah alamat database dilihat dari server SSH.
    /// `known_hosts` adalah file yang mencatat server SSH yang sudah dipercaya.
    pub async fn open(
        config: &SshConfig,
        secret: Option<&str>,
        known_hosts: &[PathBuf],
        host: &str,
        port: u16,
    ) -> Result<Self, AppError> {
        let mut client = connect(config, known_hosts, None).await?;
        tokio::time::timeout(AUTH_TIMEOUT, authenticate(&mut client, config, secret))
            .await
            .map_err(|_| error(format!("Login SSH ke {} terlalu lama.", address(config))))??;

        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|cause| error(format!("Port untuk tunnel tidak bisa dibuka: {cause}")))?;
        let local_port = listener
            .local_addr()
            .map_err(|cause| error(cause.to_string()))?
            .port();
        let failure = Arc::new(Mutex::new(None));
        let (stop, stopped) = oneshot::channel();
        let target = (host.to_string(), port);
        tokio::spawn(forward(listener, client, target, failure.clone(), stopped));
        Ok(Self {
            port: local_port,
            failure,
            _stop: stop,
        })
    }

    /// Alasan server SSH tidak bisa meneruskan ke database. Driver database sendiri hanya melihat
    /// koneksinya tiba-tiba ditutup.
    pub fn failure(&self) -> Option<AppError> {
        self.failure.lock().unwrap().clone().map(error)
    }
}

async fn forward(
    listener: TcpListener,
    client: Client,
    (host, port): (String, u16),
    failure: Arc<Mutex<Option<String>>>,
    mut stopped: oneshot::Receiver<()>,
) {
    let client = Arc::new(client);
    let mut links = JoinSet::new();
    loop {
        tokio::select! {
            _ = &mut stopped => break,
            Some(_) = links.join_next() => {}
            accepted = listener.accept() => {
                let Ok((mut socket, _)) = accepted else { continue };
                let _ = socket.set_nodelay(true);
                let (client, host, failure) = (client.clone(), host.clone(), failure.clone());
                links.spawn(async move {
                    let opened = client
                        .channel_open_direct_tcpip(&host, port.into(), "127.0.0.1", 0)
                        .await;
                    match opened {
                        Ok(channel) => {
                            let mut channel = channel.into_stream();
                            let _ = copy_bidirectional(&mut socket, &mut channel).await;
                        }
                        Err(cause) => {
                            *failure.lock().unwrap() = Some(refused(&cause, &host, port));
                        }
                    }
                });
            }
        }
    }
    drop(listener);
    let _ = tokio::time::timeout(CLOSE_TIMEOUT, async {
        while links.join_next().await.is_some() {}
    })
    .await;
    let _ = client.disconnect(Disconnect::ByApplication, "", "").await;
}

fn refused(cause: &russh::Error, host: &str, port: u16) -> String {
    match cause {
        russh::Error::ChannelOpenFailure(ChannelOpenFailure::ConnectFailed) => format!(
            "SSH tersambung, tapi server SSH tidak bisa menghubungi {host}:{port}. Host dan port database harus dilihat dari server SSH."
        ),
        russh::Error::ChannelOpenFailure(ChannelOpenFailure::AdministrativelyProhibited) => {
            format!("SSH tersambung, tapi server SSH tidak mengizinkan tunnel ke {host}:{port}.")
        }
        other => format!("Tunnel SSH ke {host}:{port} gagal: {other}"),
    }
}

fn error(message: impl Into<String>) -> AppError {
    AppError::new(ErrorKind::Connection, message)
}

fn address(config: &SshConfig) -> String {
    format!("{}:{}", config.host, config.port)
}

/// Simpan kunci server ke file pertama di `known_hosts`, asalkan sidik jarinya masih sama dengan
/// yang sudah dilihat dan disetujui pengguna.
pub async fn trust(
    config: &SshConfig,
    known_hosts: &[PathBuf],
    fingerprint: &str,
) -> Result<(), AppError> {
    let client = connect(config, known_hosts, Some(fingerprint.to_string())).await?;
    let _ = client.disconnect(Disconnect::ByApplication, "", "").await;
    Ok(())
}

/* ---------- mengenali server ---------- */

async fn connect(
    config: &SshConfig,
    known_hosts: &[PathBuf],
    accept: Option<String>,
) -> Result<Client, AppError> {
    let problem = Arc::new(Mutex::new(None));
    let verifier = Verifier {
        // OpenSSH mencatat nama host dengan huruf kecil.
        host: config.host.to_lowercase(),
        port: config.port,
        known_hosts: known_hosts.to_vec(),
        accept,
        problem: problem.clone(),
    };
    let mut options = client::Config::default();
    // Tunnel sering lama diam. Tanpa ini, router atau server bisa memutusnya diam-diam.
    options.keepalive_interval = Some(Duration::from_secs(30));
    // Server bisa punya beberapa jenis kunci. Minta jenis yang sudah dikenal lebih dulu, supaya
    // server lama tidak terlihat seperti server yang kuncinya berganti.
    let recorded = verifier.recorded()?;
    options.preferred.key.to_mut().sort_by_key(|algorithm| {
        !recorded.iter().any(|(_, key)| {
            let known = key.algorithm();
            known == *algorithm || (known.is_rsa() && algorithm.clone().is_rsa())
        })
    });

    let connecting = async {
        let stream = TcpStream::connect((config.host.as_str(), config.port)).await?;
        // Query itu pesan-pesan kecil. Tanpa ini, TCP menahannya sebentar untuk digabung.
        stream.set_nodelay(true)?;
        client::connect_stream(Arc::new(options), stream, verifier).await
    };
    let result = tokio::time::timeout(CONNECT_TIMEOUT, connecting).await;
    if let Some(problem) = problem.lock().unwrap().take() {
        return Err(problem);
    }
    let address = address(config);
    match result {
        Ok(Ok(client)) => Ok(client),
        Ok(Err(russh::Error::IO(cause))) if cause.kind() == io::ErrorKind::ConnectionRefused => {
            Err(error(format!(
                "Server SSH {address} menolak koneksi. Cek host dan port SSH-nya."
            )))
        }
        Ok(Err(cause)) => Err(error(format!(
            "Tidak bisa tersambung ke server SSH {address}: {cause}"
        ))),
        Err(_) => Err(error(format!(
            "Server SSH {address} tidak menjawab dalam 10 detik. Cek host dan port SSH-nya."
        ))),
    }
}

/// Memastikan server SSH-nya memang server yang dulu. Tanpa ini, siapa pun di jaringan yang sama
/// bisa berpura-pura menjadi server itu dan membaca semua yang lewat.
struct Verifier {
    host: String,
    port: u16,
    known_hosts: Vec<PathBuf>,
    /// Sidik jari yang baru saja disetujui pengguna.
    accept: Option<String>,
    problem: Arc<Mutex<Option<AppError>>>,
}

impl Verifier {
    /// Kunci yang tercatat untuk host ini, beserta file asalnya.
    fn recorded(&self) -> Result<Vec<(&PathBuf, PublicKey)>, AppError> {
        let mut found = Vec::new();
        for file in &self.known_hosts {
            let keys = known_host_keys_path(&self.host, self.port, file)
                .map_err(|cause| error(format!("{} tidak bisa dibaca: {cause}", file.display())))?;
            found.extend(keys.into_iter().map(|(_, key)| (file, key)));
        }
        Ok(found)
    }

    /// Kunci yang ditandai bocor. Berlaku untuk host mana pun, lebih ketat daripada OpenSSH.
    fn is_revoked(&self, key: &PublicKey) -> bool {
        let Ok(text) = key.to_openssh() else {
            return true;
        };
        let body = text.split_whitespace().nth(1);
        self.known_hosts
            .iter()
            .filter_map(|file| std::fs::read_to_string(file).ok())
            .any(|content| {
                content.lines().any(|line| {
                    let mut words = line.split_whitespace();
                    words.next() == Some("@revoked") && words.nth(2) == body
                })
            })
    }

    fn check(&self, key: &PublicKey) -> Result<(), AppError> {
        let address = format!("{}:{}", self.host, self.port);
        if self.is_revoked(key) {
            return Err(error(format!(
                "Kunci server SSH {address} sudah ditandai tidak boleh dipakai (@revoked) di known_hosts."
            )));
        }
        let recorded = self.recorded()?;
        if recorded
            .iter()
            .any(|(_, known)| known.key_data() == key.key_data())
        {
            return Ok(());
        }
        let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();
        if let Some((file, _)) = recorded.first() {
            let name = match self.port {
                22 => self.host.clone(),
                port => format!("[{}]:{port}", self.host),
            };
            return Err(AppError {
                detail: Some(format!(
                    "Kunci sekarang: {fingerprint}. Kalau server-nya memang diganti, hapus catatan lama dengan: ssh-keygen -R '{name}' -f '{}'",
                    file.display()
                )),
                ..error(format!(
                    "Kunci server SSH {address} berbeda dari yang tercatat. Bisa jadi server-nya dipasang ulang, atau ada yang menyamar. Koneksi dihentikan."
                ))
            });
        }
        if self.accept.as_ref() == Some(&fingerprint)
            && let Some(file) = self.known_hosts.first()
        {
            return learn_known_hosts_path(&self.host, self.port, key, file)
                .map_err(|cause| error(format!("{} tidak bisa ditulis: {cause}", file.display())));
        }
        Err(AppError {
            // Dibaca UI untuk ditampilkan dan dikirim balik kalau pengguna setuju.
            detail: Some(fingerprint),
            ..AppError::new(
                ErrorKind::UntrustedHost,
                format!(
                    "Server SSH {address} belum dikenal. Buka edit koneksi, lalu klik Test koneksi untuk memeriksanya."
                ),
            )
        })
    }
}

impl client::Handler for Verifier {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        // Sertifikat tidak pernah diminta, jadi server yang mengirimnya ditolak.
        let PublicKeyOrCertificate::PublicKey { key, .. } = server_key else {
            return Ok(false);
        };
        let result = self.check(key);
        let trusted = result.is_ok();
        *self.problem.lock().unwrap() = result.err();
        Ok(trusted)
    }
}

/* ---------- login ---------- */

async fn authenticate(
    client: &mut Client,
    config: &SshConfig,
    secret: Option<&str>,
) -> Result<(), AppError> {
    let secret = secret.filter(|secret| !secret.is_empty());
    let result = match config.auth {
        SshAuth::Key => with_key(client, config, secret).await?,
        SshAuth::Agent => with_agent(client, config).await?,
        SshAuth::Password => with_password(client, config, secret.unwrap_or_default()).await?,
    };
    let login = format!("{}@{}", config.user, address(config));
    match result {
        AuthResult::Success => Ok(()),
        AuthResult::Failure {
            partial_success: true,
            ..
        } => Err(error(format!(
            "Server SSH meminta verifikasi tambahan untuk {login}. Login dua langkah belum didukung."
        ))),
        AuthResult::Failure { .. } => Err(error(match config.auth {
            SshAuth::Key => {
                format!("Server SSH menolak private key untuk {login}. Cek user dan key-nya.")
            }
            SshAuth::Agent => format!("Tidak ada key di SSH agent yang diterima untuk {login}."),
            SshAuth::Password => {
                format!("Server SSH menolak login {login}. Cek user dan password SSH-nya.")
            }
        })),
    }
}

fn broken(cause: russh::Error) -> AppError {
    error(format!("Koneksi SSH terputus saat login: {cause}"))
}

/// Jenis hash untuk key RSA. Yang lama (SHA-1) sudah ditolak kebanyakan server.
async fn rsa_hash(client: &Client) -> Result<Option<HashAlg>, AppError> {
    let supported = client.best_supported_rsa_hash().await.map_err(broken)?;
    Ok(supported.flatten())
}

async fn with_key(
    client: &mut Client,
    config: &SshConfig,
    passphrase: Option<&str>,
) -> Result<AuthResult, AppError> {
    let path = config.key_path.as_deref().unwrap_or_default();
    let key = load_secret_key(crate::expand_home(path), passphrase).map_err(|cause| {
        error(match (cause, passphrase) {
            (russh::keys::Error::KeyIsEncrypted, _) => {
                format!("Private key {path} dikunci. Isi passphrase-nya.")
            }
            (russh::keys::Error::IO(cause), _) => {
                format!("Private key {path} tidak terbaca: {cause}")
            }
            (_, Some(_)) => format!("Private key {path} tidak bisa dibuka. Cek passphrase-nya."),
            (cause, None) => format!("Private key {path} tidak bisa dipakai: {cause}"),
        })
    })?;
    let hash = rsa_hash(client).await?;
    client
        .authenticate_publickey(
            &config.user,
            PrivateKeyWithHashAlg::new(Arc::new(key), hash),
        )
        .await
        .map_err(broken)
}

async fn with_agent(client: &mut Client, config: &SshConfig) -> Result<AuthResult, AppError> {
    let unavailable = |cause| error(format!("SSH agent tidak bisa dihubungi: {cause}"));
    let mut agent = AgentClient::connect_env().await.map_err(unavailable)?;
    let identities = agent.request_identities().await.map_err(unavailable)?;
    let keys: Vec<_> = identities
        .into_iter()
        .filter_map(|identity| match identity {
            AgentIdentity::PublicKey { key, .. } => Some(key),
            _ => None,
        })
        .collect();
    if keys.is_empty() {
        return Err(error(
            "SSH agent belum punya key. Tambahkan dengan ssh-add, atau pilih private key.",
        ));
    }
    let hash = rsa_hash(client).await?;
    let mut last = None;
    for key in keys {
        let hash = hash.filter(|_| key.algorithm().is_rsa());
        let result = client
            .authenticate_publickey_with(&config.user, key, hash, &mut agent)
            .await
            .map_err(|cause| error(format!("SSH agent gagal: {cause}")))?;
        match result {
            AuthResult::Failure {
                partial_success: false,
                ..
            } if !client.is_closed() => last = Some(result),
            done => return Ok(done),
        }
    }
    Ok(last.expect("minimal satu key dicoba"))
}

async fn with_password(
    client: &mut Client,
    config: &SshConfig,
    password: &str,
) -> Result<AuthResult, AppError> {
    let result = client
        .authenticate_password(&config.user, password)
        .await
        .map_err(broken)?;
    let AuthResult::Failure {
        remaining_methods,
        partial_success: false,
    } = &result
    else {
        return Ok(result);
    };
    // Sebagian server hanya menerima password lewat cara tanya jawab.
    if !remaining_methods.contains(&MethodKind::KeyboardInteractive) {
        return Ok(result);
    }
    let mut reply = client
        .authenticate_keyboard_interactive_start(&config.user, None)
        .await
        .map_err(broken)?;
    let mut answered = false;
    loop {
        let answers = match reply {
            KeyboardInteractiveAuthResponse::Success => return Ok(AuthResult::Success),
            KeyboardInteractiveAuthResponse::Failure {
                remaining_methods,
                partial_success,
            } => {
                return Ok(AuthResult::Failure {
                    remaining_methods,
                    partial_success,
                });
            }
            KeyboardInteractiveAuthResponse::InfoRequest { prompts, .. } => match &prompts[..] {
                [] => Vec::new(),
                // Hanya pertanyaan pertama yang dijawab. Pertanyaan berikutnya biasanya kode OTP
                // atau password yang salah, dan password tidak boleh dikirim ke sana.
                [prompt] if !prompt.echo && !answered => {
                    answered = true;
                    vec![password.to_string()]
                }
                _ => {
                    return Ok(AuthResult::Failure {
                        remaining_methods: remaining_methods.clone(),
                        partial_success: true,
                    });
                }
            },
        };
        reply = client
            .authenticate_keyboard_interactive_respond(answers)
            .await
            .map_err(broken)?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use russh::keys::{Algorithm, PrivateKey};
    use std::fs;

    fn key() -> PublicKey {
        PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519)
            .unwrap()
            .public_key()
            .clone()
    }

    #[test]
    fn server_dikenali_dari_known_hosts() {
        let dir = std::env::temp_dir().join(format!("kueri-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let (own, user) = (dir.join("kueri"), dir.join("pengguna"));
        let verifier = |accept: Option<String>| Verifier {
            host: "bastion".into(),
            port: 2222,
            known_hosts: vec![own.clone(), user.clone()],
            accept,
            problem: Arc::default(),
        };
        let (real, fake) = (key(), key());
        let fingerprint = real.fingerprint(HashAlg::Sha256).to_string();

        // Belum dikenal, dan persetujuan untuk kunci lain tidak berlaku.
        let unknown = verifier(None).check(&real).unwrap_err();
        assert_eq!(unknown.kind, ErrorKind::UntrustedHost);
        assert_eq!(unknown.detail.as_ref(), Some(&fingerprint));
        let other = verifier(Some(fingerprint.clone()))
            .check(&fake)
            .unwrap_err();
        assert_eq!(other.kind, ErrorKind::UntrustedHost);
        assert!(!own.exists());

        verifier(Some(fingerprint)).check(&real).unwrap();
        verifier(None).check(&real).unwrap();

        // Setelah tercatat, kunci lain ditolak dan tidak bisa disetujui dari app.
        let accept = Some(fake.fingerprint(HashAlg::Sha256).to_string());
        let changed = verifier(accept).check(&fake).unwrap_err();
        assert_eq!(changed.kind, ErrorKind::Connection);
        assert!(changed.message.contains("berbeda"));

        // Kunci yang ditandai bocor ditolak walaupun tercatat.
        fs::write(
            &user,
            format!("@revoked * {}\n", real.to_openssh().unwrap()),
        )
        .unwrap();
        let revoked = verifier(None).check(&real).unwrap_err();
        assert!(revoked.message.contains("@revoked"));
        fs::remove_dir_all(&dir).unwrap();
    }
}
