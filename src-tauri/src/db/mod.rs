//! Satu pintu untuk semua database. Command dan UI hanya mengenal `Session`, tidak tahu
//! database apa yang ada di baliknya. Menambah database berarti menambah satu varian di sini.

mod mysql;
mod postgres;
mod postgres_ddl;
mod sql;

use crate::error::{AppError, ErrorKind};
use crate::model::{
    CatalogTable, Change, Connection, Engine, ForeignKey, QueryEvent, QueryPlan, QuerySummary,
    Relation, SslMode, TableDetails, TransactionState,
};
use crate::ssh::Tunnel;
use mysql::MysqlSession;
use postgres::PostgresSession;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::net::TcpStream;

/// Baris dikirim ke UI per kelompok, supaya tidak ada satu pesan IPC untuk tiap baris.
const BATCH: usize = 200;
/// Rencana query datang sebagai beberapa baris, dan tidak pernah sebanyak ini.
const PLAN_LINES: usize = 10_000;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// Yang dibutuhkan untuk masuk, selain isi `Connection`.
#[derive(Default)]
pub struct Access {
    pub password: Option<String>,
    /// Password SSH, atau passphrase private key-nya.
    pub ssh_secret: Option<String>,
    /// File yang mencatat server SSH yang dipercaya. Yang baru ditambahkan ke file pertama.
    pub known_hosts: Vec<PathBuf>,
}

pub struct Session {
    driver: Driver,
    /// Dinyalakan oleh `cancel`. Dibutuhkan saat server tidak melaporkan pembatalannya sendiri.
    cancelled: AtomicBool,
    /// Tunnel hidup selama session-nya. Ditaruh setelah driver supaya ditutup belakangan.
    _tunnel: Option<Tunnel>,
}

enum Driver {
    Postgres(Box<PostgresSession>),
    Mysql(MysqlSession),
}

impl Session {
    pub async fn connect(connection: &Connection, access: &Access) -> Result<Self, AppError> {
        let tunnel = match &connection.ssh {
            Some(ssh) => Some(
                Tunnel::open(
                    ssh,
                    access.ssh_secret.as_deref(),
                    &access.known_hosts,
                    &connection.host,
                    connection.port,
                )
                .await?,
            ),
            None => None,
        };
        let port = tunnel.as_ref().map(|tunnel| tunnel.port);
        match Driver::connect(connection, access.password.as_deref(), port).await {
            Ok(driver) => Ok(Self {
                driver,
                cancelled: AtomicBool::new(false),
                _tunnel: tunnel,
            }),
            Err(error) => Err(tunnel.and_then(|tunnel| tunnel.failure()).unwrap_or(error)),
        }
    }

    pub async fn server_version(&self) -> Result<String, AppError> {
        match &self.driver {
            Driver::Postgres(session) => session.server_version().await,
            Driver::Mysql(session) => session.server_version().await,
        }
    }

    /// Database di server ini yang boleh dibuka user. Di MySQL, database dan schema itu hal yang sama.
    pub async fn databases(&self) -> Result<Vec<String>, AppError> {
        match &self.driver {
            Driver::Postgres(session) => session.databases().await,
            Driver::Mysql(session) => session.schemas().await,
        }
    }

    pub async fn schemas(&self) -> Result<Vec<String>, AppError> {
        match &self.driver {
            Driver::Postgres(session) => session.schemas().await,
            Driver::Mysql(session) => session.schemas().await,
        }
    }

    pub async fn relations(&self, schema: &str) -> Result<Vec<Relation>, AppError> {
        match &self.driver {
            Driver::Postgres(session) => session.relations(schema).await,
            Driver::Mysql(session) => session.relations(schema).await,
        }
    }

    /// Semua tabel dan kolom di satu schema sekaligus, untuk autocomplete.
    pub async fn catalog(&self, schema: &str) -> Result<Vec<CatalogTable>, AppError> {
        match &self.driver {
            Driver::Postgres(session) => session.catalog(schema).await,
            Driver::Mysql(session) => session.catalog(schema).await,
        }
    }

    pub async fn table_details(&self, schema: &str, table: &str) -> Result<TableDetails, AppError> {
        match &self.driver {
            Driver::Postgres(session) => session.table_details(schema, table).await,
            Driver::Mysql(session) => session.table_details(schema, table).await,
        }
    }

    /// Foreign key dari dan ke satu tabel, atau ke semua tabel di schema kalau `table` kosong.
    pub async fn foreign_keys(
        &self,
        schema: &str,
        table: Option<&str>,
    ) -> Result<Vec<ForeignKey>, AppError> {
        match &self.driver {
            Driver::Postgres(session) => session.foreign_keys(schema, table).await,
            Driver::Mysql(session) => session.foreign_keys(schema, table).await,
        }
    }

    /// Statement untuk membuat ulang tabel atau view.
    pub async fn ddl(&self, schema: &str, table: &str) -> Result<String, AppError> {
        match &self.driver {
            Driver::Postgres(session) => session.ddl(schema, table).await,
            Driver::Mysql(session) => session.ddl(schema, table).await,
        }
    }

    /// Jalankan satu statement. Baris dikirim bertahap lewat `emit`, maksimal `limit` baris.
    /// Kalau `manual`, transaksi dibuka otomatis dan dibiarkan terbuka sampai `end_transaction`.
    pub async fn run(
        &self,
        sql: &str,
        limit: usize,
        manual: bool,
        emit: impl FnMut(QueryEvent) + Send,
    ) -> Result<QuerySummary, AppError> {
        match &self.driver {
            Driver::Postgres(session) => session.run(sql, limit, manual, emit).await,
            Driver::Mysql(session) => session.run(sql, limit, manual, emit).await,
        }
    }

    /// Tanya server bagaimana statement ini akan dikerjakan. Dengan `analyze`, statement-nya
    /// benar-benar dijalankan supaya waktunya bisa diukur.
    pub async fn explain(&self, sql: &str, analyze: bool) -> Result<QueryPlan, AppError> {
        let can_analyze = sql::is_plain_read(sql);
        if analyze && !can_analyze {
            return Err(AppError::app(
                "Mengukur berarti menjalankan query-nya, jadi hanya bisa untuk query yang membaca data.",
            ));
        }
        let prefix = match (&self.driver, analyze) {
            (Driver::Postgres(_), false) => "EXPLAIN (FORMAT JSON) ",
            (Driver::Postgres(_), true) => "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ",
            (Driver::Mysql(_), false) => "EXPLAIN FORMAT=TREE ",
            (Driver::Mysql(_), true) => "EXPLAIN ANALYZE ",
        };
        let mut text = Vec::new();
        self.cancelled.store(false, Ordering::Release);
        self.run(&format!("{prefix}{sql}"), PLAN_LINES, false, |event| {
            if let QueryEvent::Rows { rows } = event {
                text.extend(rows.into_iter().filter_map(|mut row| row.swap_remove(0)));
            }
        })
        .await
        .map_err(|error| AppError {
            // Posisinya dihitung dari awal EXPLAIN, sedangkan di console tulisan itu tidak ada.
            position: error.position.and_then(|at| at.checked_sub(prefix.len())),
            ..error
        })?;
        // MySQL menjawab "berhasil" dengan rencana yang belum selesai diukur kalau dihentikan di tengah.
        self.check_cancelled()?;
        Ok(QueryPlan {
            text: text.join("\n"),
            can_analyze,
        })
    }

    pub fn transaction(&self) -> TransactionState {
        match &self.driver {
            Driver::Postgres(session) => session.transaction(),
            Driver::Mysql(session) => session.transaction(),
        }
    }

    /// Commit atau rollback transaksi yang sedang terbuka.
    pub async fn end_transaction(&self, commit: bool) -> Result<(), AppError> {
        match &self.driver {
            Driver::Postgres(session) => session.end_transaction(commit).await,
            Driver::Mysql(session) => session.end_transaction(commit).await,
        }
    }

    /// Jalankan semua perubahan dalam satu transaksi. Kalau satu gagal, tidak ada yang tersimpan.
    pub async fn apply(&self, changes: &[Change]) -> Result<(), AppError> {
        self.apply_all(changes.iter().cloned().map(Ok), failed_change)
            .await
    }

    /// Sama seperti `apply`, tapi statement-nya dibuat sambil jalan supaya file besar tidak perlu dimuat
    /// ke memori. Bisa dihentikan lewat `cancel`.
    pub async fn insert_all(
        &self,
        changes: impl Iterator<Item = Result<Change, AppError>> + Send,
    ) -> Result<(), AppError> {
        self.cancelled.store(false, Ordering::Release);
        // Pembatalan bisa datang di antara dua statement, saat server tidak mengerjakan apa-apa.
        let changes = changes.map(|change| self.check_cancelled().and(change));
        self.apply_all(changes, |error, _| error).await
    }

    async fn apply_all(
        &self,
        changes: impl Iterator<Item = Result<Change, AppError>> + Send,
        explain: fn(AppError, &Change) -> AppError,
    ) -> Result<(), AppError> {
        match &self.driver {
            Driver::Postgres(session) => session.apply(changes, explain).await,
            Driver::Mysql(session) => session.apply(changes, explain).await,
        }
    }

    /// Hentikan query yang sedang berjalan. Aman dipanggil saat tidak ada query.
    pub async fn cancel(&self) -> Result<(), AppError> {
        self.cancelled.store(true, Ordering::Release);
        match &self.driver {
            Driver::Postgres(session) => session.cancel().await,
            Driver::Mysql(session) => session.cancel().await,
        }
    }
}

impl Session {
    fn check_cancelled(&self) -> Result<(), AppError> {
        if self.cancelled.load(Ordering::Acquire) {
            return Err(AppError::new(ErrorKind::Cancelled, "Dibatalkan."));
        }
        Ok(())
    }
}

impl Driver {
    /// `tunnel` adalah port di 127.0.0.1 yang meneruskan ke database, kalau lewat SSH.
    async fn connect(
        connection: &Connection,
        password: Option<&str>,
        tunnel: Option<u16>,
    ) -> Result<Self, AppError> {
        let connecting = async {
            Ok(match connection.engine {
                Engine::Postgres => {
                    let session = PostgresSession::connect(connection, password, tunnel).await?;
                    Self::Postgres(Box::new(session))
                }
                Engine::Mysql => {
                    Self::Mysql(MysqlSession::connect(connection, password, tunnel).await?)
                }
            })
        };
        let error = match tokio::time::timeout(CONNECT_TIMEOUT, connecting).await {
            Ok(Ok(session)) => return Ok(session),
            Ok(Err(error)) => error,
            Err(_) => AppError::new(
                ErrorKind::Connection,
                "Server tidak menjawab dalam 10 detik. Cek jenis database, host, dan port-nya.",
            ),
        };
        // Tanpa kode error berarti server-nya belum sempat menjawab dengan benar.
        if connection.engine == Engine::Postgres
            && error.code.is_none()
            && server_speaks_first(connection, tunnel).await
        {
            return Err(AppError::new(
                ErrorKind::Connection,
                format!(
                    "Server di port {} bukan PostgreSQL. Cek jenis database dan port-nya.",
                    connection.port
                ),
            ));
        }
        Err(error)
    }
}

/// Server PostgreSQL selalu menunggu client bicara lebih dulu, sedangkan MySQL langsung menyapa.
async fn server_speaks_first(connection: &Connection, tunnel: Option<u16>) -> bool {
    let greeting = async {
        let address = match tunnel {
            Some(port) => ("127.0.0.1", port),
            None => (connection.host.as_str(), connection.port),
        };
        let mut stream = TcpStream::connect(address).await.ok()?;
        stream.read_u8().await.ok()
    };
    matches!(
        tokio::time::timeout(Duration::from_secs(1), greeting).await,
        Ok(Some(_))
    )
}

/// Baris yang diedit sudah dihapus orang lain, primary key-nya berubah, atau ditahan trigger.
fn check_single_row(change: &Change, affected: u64) -> Result<(), AppError> {
    match affected {
        1 => Ok(()),
        _ if !change.single_row => Ok(()),
        0 => Err(AppError::app(
            "Barisnya tidak ditemukan. Mungkin sudah diubah atau dihapus dari tempat lain.",
        )),
        count => Err(AppError::app(format!(
            "Perubahan ini mengenai {count} baris, padahal seharusnya satu."
        ))),
    }
}

/// Sebutkan statement mana yang menggagalkan semuanya.
fn failed_change(error: AppError, change: &Change) -> AppError {
    if matches!(error.kind, ErrorKind::Connection | ErrorKind::Cancelled) {
        return error;
    }
    let server_detail = error.detail.map(|text| format!("{text} "));
    AppError {
        position: None,
        detail: Some(format!(
            "{}Gagal di: {}",
            server_detail.unwrap_or_default(),
            change.sql
        )),
        ..error
    }
}

fn missing(schema: &str, table: &str) -> AppError {
    AppError::app(format!(
        "{schema}.{table} tidak ditemukan. Muat ulang schema di explorer."
    ))
}

fn busy() -> AppError {
    AppError::app("Session ini masih menjalankan query lain.")
}

/// Isi file CA, kalau mode SSL-nya memeriksa sertifikat dan file-nya diisi.
fn read_ca(connection: &Connection) -> Result<Option<Vec<u8>>, AppError> {
    let verify = matches!(connection.ssl_mode, SslMode::VerifyCa | SslMode::VerifyFull);
    let path = connection.ca_path.as_deref().unwrap_or_default();
    if !verify || path.is_empty() {
        return Ok(None);
    }
    std::fs::read(crate::expand_home(path))
        .map(Some)
        .map_err(|error| {
            AppError::new(
                ErrorKind::Connection,
                format!("File CA {path} tidak terbaca: {error}"),
            )
        })
}
