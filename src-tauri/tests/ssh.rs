//! Tes SSH tunnel. Bagian pertama memakai server SSH kecil yang dibuat di sini, jadi selalu bisa
//! dijalankan. Bagian kedua butuh sshd dan database sungguhan, caranya ada di README.

use kueri_lib::db::{Access, Session};
use kueri_lib::error::{AppError, ErrorKind};
use kueri_lib::model::*;
use kueri_lib::ssh::{Tunnel, trust};
use russh::keys::{Algorithm, PrivateKey};
use russh::server::{self, Auth, ChannelOpenHandle, Msg, Response};
use russh::{Channel, ChannelOpenFailure, MethodKind, MethodSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

/* ---------- server SSH kecil ---------- */

/// Cara server menerima password.
#[derive(Clone, Copy, PartialEq)]
enum Login {
    Password,
    /// Tanya jawab dengan satu pertanyaan, seperti sshd yang memakai PAM.
    Interactive,
    /// Setelah password, masih meminta kode.
    TwoSteps,
}

#[derive(Clone)]
struct Server {
    login: Login,
    /// Jawaban yang diterima setelah password. Harus tetap nol.
    leaked: Arc<AtomicUsize>,
    asked: bool,
}

fn ask(question: &'static str) -> Auth {
    Auth::Partial {
        name: "".into(),
        instructions: "".into(),
        prompts: vec![(question.into(), false)].into(),
    }
}

impl server::Handler for Server {
    type Error = russh::Error;

    async fn auth_password(&mut self, user: &str, password: &str) -> Result<Auth, Self::Error> {
        let correct = (user, password) == ("deploy", "rahasia");
        Ok(match (self.login, correct) {
            (Login::Password, true) => Auth::Accept,
            _ => Auth::reject(),
        })
    }

    async fn auth_keyboard_interactive<'a>(
        &'a mut self,
        _user: &str,
        _submethods: &str,
        response: Option<Response<'a>>,
    ) -> Result<Auth, Self::Error> {
        let Some(mut answers) = response else {
            return Ok(ask("Password: "));
        };
        if self.asked {
            self.leaked.fetch_add(1, Ordering::Relaxed);
            return Ok(Auth::reject());
        }
        self.asked = true;
        let correct = answers.next().as_deref() == Some(&b"rahasia"[..]);
        Ok(match (correct, self.login) {
            (true, Login::Interactive) => Auth::Accept,
            (true, Login::TwoSteps) => ask("Kode: "),
            _ => Auth::reject(),
        })
    }

    async fn channel_open_direct_tcpip(
        &mut self,
        channel: Channel<Msg>,
        host: &str,
        port: u32,
        _from: &str,
        _from_port: u32,
        reply: ChannelOpenHandle,
        _session: &mut server::Session,
    ) -> Result<(), Self::Error> {
        if host == "terlarang" {
            reply
                .reject(ChannelOpenFailure::AdministrativelyProhibited)
                .await;
            return Ok(());
        }
        match TcpStream::connect((host, port as u16)).await {
            Ok(target) => {
                reply.accept().await;
                tokio::spawn(relay(channel, target));
            }
            Err(_) => reply.reject(ChannelOpenFailure::ConnectFailed).await,
        }
        Ok(())
    }
}

/// Teruskan dua arah. Jawaban dari tujuan selalu dibaca sampai habis dan ditampung dulu: russh berhenti
/// membaca seluruh koneksi SSH selama satu channel penuh, jadi tanpa ini server dan tujuannya bisa
/// saling menunggu selamanya.
async fn relay(channel: Channel<Msg>, target: TcpStream) {
    let (mut from_client, mut to_client) = tokio::io::split(channel.into_stream());
    let (mut from_target, mut to_target) = target.into_split();
    let (store, mut stored) = tokio::sync::mpsc::unbounded_channel::<Vec<u8>>();
    let upload = async move {
        let _ = tokio::io::copy(&mut from_client, &mut to_target).await;
        let _ = to_target.shutdown().await;
    };
    let collect = async move {
        let mut buffer = vec![0; 32 * 1024];
        while let Ok(count @ 1..) = from_target.read(&mut buffer).await {
            let _ = store.send(buffer[..count].to_vec());
        }
    };
    let download = async move {
        while let Some(bytes) = stored.recv().await {
            if to_client.write_all(&bytes).await.is_err() {
                return;
            }
        }
        let _ = to_client.shutdown().await;
    };
    tokio::join!(upload, collect, download);
}

/// Hasilnya port server, dan jumlah koneksi SSH yang masih terbuka.
async fn serve(server: Server) -> (u16, Arc<AtomicUsize>) {
    let methods = match server.login {
        Login::Password => MethodKind::Password,
        _ => MethodKind::KeyboardInteractive,
    };
    let mut config = server::Config::default();
    config.methods = MethodSet::from(&[methods][..]);
    config.auth_rejection_time = Duration::from_millis(10);
    config.keys = vec![PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap()];
    let config = Arc::new(config);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let open = Arc::new(AtomicUsize::new(0));
    let count = open.clone();
    tokio::spawn(async move {
        while let Ok((socket, _)) = listener.accept().await {
            let (config, server, count) = (config.clone(), server.clone(), count.clone());
            tokio::spawn(async move {
                count.fetch_add(1, Ordering::Relaxed);
                if let Ok(session) = server::run_stream(config, socket, server).await {
                    let _ = session.await;
                }
                count.fetch_sub(1, Ordering::Relaxed);
            });
        }
    });
    (port, open)
}

/// Pengganti database: mengirim balik apa yang diterima.
async fn echo() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            tokio::spawn(async move {
                let (mut from, mut to) = socket.split();
                let _ = tokio::io::copy(&mut from, &mut to).await;
            });
        }
    });
    port
}

fn new_server(login: Login) -> Server {
    Server {
        login,
        leaked: Arc::default(),
        asked: false,
    }
}

fn password_login(port: u16) -> SshConfig {
    SshConfig {
        host: "127.0.0.1".into(),
        port,
        user: "deploy".into(),
        auth: SshAuth::Password,
        key_path: None,
    }
}

fn temp_file() -> Vec<PathBuf> {
    vec![std::env::temp_dir().join(format!("kueri-{}", uuid::Uuid::new_v4()))]
}

/// Percayai server seperti yang dilakukan UI: lihat sidik jarinya, lalu setujui.
async fn trusted(config: &SshConfig) -> Vec<PathBuf> {
    let files = temp_file();
    let unknown = Tunnel::open(config, None, &files, "localhost", 1).await;
    let unknown = unknown.err().unwrap();
    assert_eq!(unknown.kind, ErrorKind::UntrustedHost);
    trust(config, &files, &unknown.detail.unwrap())
        .await
        .unwrap();
    files
}

async fn wait_until(what: &str, done: impl Fn() -> bool) {
    let started = Instant::now();
    while !done() {
        assert!(started.elapsed() < Duration::from_secs(5), "{what}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// Dua koneksi sekaligus lewat satu tunnel, dengan isi yang lebih besar dari satu jendela SSH.
async fn transfer(port: u16) {
    let send = |byte: u8| async move {
        let socket = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let (mut from, mut to) = socket.into_split();
        let sent = vec![byte; 5_000_000];
        let expected = sent.clone();
        let writer = tokio::spawn(async move {
            to.write_all(&sent).await.unwrap();
            to.shutdown().await.unwrap();
        });
        let mut received = Vec::new();
        from.read_to_end(&mut received).await.unwrap();
        writer.await.unwrap();
        assert!(received == expected);
    };
    let both = async { tokio::join!(send(1), send(2)) };
    tokio::time::timeout(Duration::from_secs(20), both)
        .await
        .expect("transfer macet");
}

#[tokio::test]
async fn password_dan_isi_tunnel() {
    for login in [Login::Password, Login::Interactive] {
        let (port, open) = serve(new_server(login)).await;
        let config = password_login(port);
        let files = trusted(&config).await;
        let wrong = Tunnel::open(&config, Some("salah"), &files, "localhost", 1).await;
        let wrong = wrong.err().unwrap();
        assert!(wrong.message.contains("password"), "{}", wrong.message);

        let tunnel = Tunnel::open(&config, Some("rahasia"), &files, "127.0.0.1", echo().await)
            .await
            .unwrap();
        transfer(tunnel.port).await;

        let local = tunnel.port;
        drop(tunnel);
        wait_until("SSH ditutup", || open.load(Ordering::Relaxed) == 0).await;
        assert!(TcpStream::connect(("127.0.0.1", local)).await.is_err());
        std::fs::remove_file(&files[0]).unwrap();
    }
}

#[tokio::test]
async fn password_tidak_dikirim_sebagai_kode() {
    let server = new_server(Login::TwoSteps);
    let (port, _) = serve(server.clone()).await;
    let config = password_login(port);
    let files = trusted(&config).await;
    let result = Tunnel::open(&config, Some("rahasia"), &files, "localhost", 1).await;
    let error = result.err().unwrap();
    assert!(
        error.message.contains("belum didukung"),
        "{}",
        error.message
    );
    assert_eq!(server.leaked.load(Ordering::Relaxed), 0);
    std::fs::remove_file(&files[0]).unwrap();
}

#[tokio::test]
async fn server_palsu_dan_tujuan_salah() {
    let (port, _) = serve(new_server(Login::Password)).await;
    let config = password_login(port);
    let files = trusted(&config).await;

    // Server lain di alamat yang sudah tercatat.
    let (fake, _) = serve(new_server(Login::Password)).await;
    let text = std::fs::read_to_string(&files[0]).unwrap();
    std::fs::write(
        &files[0],
        text.replace(&port.to_string(), &fake.to_string()),
    )
    .unwrap();
    let error = Tunnel::open(
        &password_login(fake),
        Some("rahasia"),
        &files,
        "localhost",
        1,
    )
    .await
    .err()
    .unwrap();
    assert!(error.message.contains("berbeda"), "{}", error.message);
    std::fs::write(&files[0], text).unwrap();

    for (host, reason) in [
        ("127.0.0.1", "tidak bisa menghubungi"),
        ("terlarang", "tidak mengizinkan"),
    ] {
        let connection = Connection {
            ssh: Some(config.clone()),
            ..connection(Engine::Postgres, host, 1)
        };
        let access = Access {
            ssh_secret: Some("rahasia".into()),
            known_hosts: files.clone(),
            ..Default::default()
        };
        let error = Session::connect(&connection, &access).await.err().unwrap();
        assert!(error.message.contains(reason), "{}", error.message);
    }
    std::fs::remove_file(&files[0]).unwrap();

    let error = Tunnel::open(&password_login(1), None, &[], "localhost", 1).await;
    assert!(error.err().unwrap().message.contains("menolak koneksi"));
}

/* ---------- sshd dan database sungguhan ---------- */

fn env(name: &str, default: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| default.to_string())
}

fn connection(engine: Engine, host: &str, port: u16) -> Connection {
    let (user, database) = match engine {
        Engine::Postgres => (env("KUERI_TEST_USER", "postgres"), "postgres"),
        Engine::Mysql => (env("KUERI_TEST_MYSQL_USER", "root"), ""),
    };
    Connection {
        id: String::new(),
        name: "tes".into(),
        engine,
        host: host.into(),
        port,
        user,
        database: database.into(),
        databases: None,
        ssl_mode: SslMode::Prefer,
        ca_path: None,
        environment: Environment::Lokal,
        read_only: false,
        ssh: None,
    }
}

fn databases() -> [(Engine, u16, String, String); 2] {
    let port = |name, default| env(name, default).parse().unwrap();
    [
        (
            Engine::Postgres,
            port("KUERI_TEST_PORT", "5432"),
            env("KUERI_TEST_PASSWORD", ""),
            env("KUERI_TEST_CA", ""),
        ),
        (
            Engine::Mysql,
            port("KUERI_TEST_MYSQL_PORT", "3306"),
            env("KUERI_TEST_MYSQL_PASSWORD", ""),
            env("KUERI_TEST_MYSQL_CA", ""),
        ),
    ]
}

fn sshd(auth: SshAuth) -> SshConfig {
    SshConfig {
        host: "127.0.0.1".into(),
        port: env("KUERI_TEST_SSH_PORT", "22").parse().unwrap(),
        user: env("KUERI_TEST_SSH_USER", ""),
        auth,
        key_path: Some(env("KUERI_TEST_SSH_KEY", "")),
    }
}

async fn value(session: &Session, sql: &str) -> Result<Option<String>, AppError> {
    let mut found = None;
    session
        .run(sql, 1, false, |event| {
            if let QueryEvent::Rows { rows } = event {
                found = rows[0][0].clone();
            }
        })
        .await?;
    Ok(found)
}

#[tokio::test]
#[ignore = "butuh sshd, PostgreSQL, dan MySQL"]
async fn database_lewat_tunnel() {
    let files = trusted(&sshd(SshAuth::Key)).await;
    let passphrase = env("KUERI_TEST_SSH_PASSPHRASE", "");
    for (engine, port, password, ca) in databases() {
        let access = Access {
            password: Some(password),
            ssh_secret: Some(passphrase.clone()),
            known_hosts: files.clone(),
        };
        let mut target = connection(engine, "localhost", port);
        target.ssh = Some(sshd(SshAuth::Key));
        let session = Arc::new(Session::connect(&target, &access).await.unwrap());

        // Hasil besar, lalu cancel lewat koneksi kedua di tunnel yang sama.
        let big = "SELECT repeat('x', 3000000)";
        assert_eq!(
            value(&session, big).await.unwrap().unwrap().len(),
            3_000_000
        );
        let sleep = match engine {
            Engine::Postgres => "SELECT pg_sleep(20)",
            Engine::Mysql => {
                "SELECT count(*) FROM information_schema.columns a, information_schema.columns b, information_schema.columns c"
            }
        };
        let running = session.clone();
        let started = Instant::now();
        let query = tokio::spawn(async move { value(&running, sleep).await });
        tokio::time::sleep(Duration::from_millis(300)).await;
        session.cancel().await.unwrap();
        assert_eq!(query.await.unwrap().unwrap_err().kind, ErrorKind::Cancelled);
        assert!(started.elapsed() < Duration::from_secs(5));
        assert_eq!(
            value(&session, "SELECT 1").await.unwrap().as_deref(),
            Some("1")
        );

        // Sertifikat dicocokkan dengan nama database, bukan dengan 127.0.0.1 di ujung tunnel.
        if !ca.is_empty() {
            target.ssl_mode = SslMode::VerifyFull;
            target.ca_path = Some(ca);
            Session::connect(&target, &access).await.unwrap();
            target.host = "127.0.0.1".into();
            assert!(Session::connect(&target, &access).await.is_err());
        }
    }
    std::fs::remove_file(&files[0]).unwrap();
}

#[tokio::test]
#[ignore = "butuh sshd, PostgreSQL, dan SSH agent berisi key RSA"]
async fn agent_dan_key_yang_salah() {
    let files = trusted(&sshd(SshAuth::Agent)).await;
    let (engine, port, password, _) = databases()[0].clone();
    let mut target = connection(engine, "localhost", port);
    let access = |secret: Option<&str>| Access {
        password: Some(password.clone()),
        ssh_secret: secret.map(str::to_string),
        known_hosts: files.clone(),
    };
    target.ssh = Some(sshd(SshAuth::Agent));
    let session = Session::connect(&target, &access(None)).await.unwrap();
    assert_eq!(
        value(&session, "SELECT 2").await.unwrap().as_deref(),
        Some("2")
    );

    let mut failure = async |path: Option<String>, secret: Option<&str>| {
        let mut ssh = sshd(SshAuth::Key);
        ssh.key_path = path.or(ssh.key_path);
        target.ssh = Some(ssh);
        let result = Session::connect(&target, &access(secret)).await;
        result.err().unwrap().message
    };
    assert!(failure(None, None).await.contains("Isi passphrase"));
    assert!(
        failure(None, Some("salah"))
            .await
            .contains("Cek passphrase")
    );
    let missing = failure(Some("/tidak/ada".into()), None).await;
    assert!(missing.contains("tidak terbaca"));
    std::fs::remove_file(&files[0]).unwrap();
}

#[tokio::test]
#[ignore = "butuh sshd"]
async fn transfer_besar_lewat_sshd() {
    let config = sshd(SshAuth::Key);
    let files = trusted(&config).await;
    let passphrase = env("KUERI_TEST_SSH_PASSPHRASE", "");
    let target = echo().await;
    for _ in 0..5 {
        let tunnel = Tunnel::open(&config, Some(&passphrase), &files, "127.0.0.1", target);
        transfer(tunnel.await.unwrap().port).await;
    }
    std::fs::remove_file(&files[0]).unwrap();
}
