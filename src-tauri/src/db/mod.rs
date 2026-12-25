//! Satu pintu untuk semua database. Command dan UI hanya mengenal `Session`, tidak tahu
//! database apa yang ada di baliknya. Menambah database berarti menambah satu varian di sini.

mod mysql;
mod postgres;
mod sql;

use crate::error::{AppError, ErrorKind};
use crate::model::{
    CatalogTable, Change, Connection, Engine, QueryEvent, QuerySummary, Relation, SslMode,
    TableDetails, TransactionState,
};
use mysql::MysqlSession;
use postgres::PostgresSession;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::net::TcpStream;

/// Baris dikirim ke UI per kelompok, supaya tidak ada satu pesan IPC untuk tiap baris.
const BATCH: usize = 200;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

pub enum Session {
    Postgres(Box<PostgresSession>),
    Mysql(MysqlSession),
}

impl Session {
    pub async fn connect(
        connection: &Connection,
        password: Option<&str>,
    ) -> Result<Self, AppError> {
        let connecting = async {
            Ok(match connection.engine {
                Engine::Postgres => {
                    let session = PostgresSession::connect(connection, password).await?;
                    Self::Postgres(Box::new(session))
                }
                Engine::Mysql => Self::Mysql(MysqlSession::connect(connection, password).await?),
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
            && server_speaks_first(connection).await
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

    pub async fn server_version(&self) -> Result<String, AppError> {
        match self {
            Self::Postgres(session) => session.server_version().await,
            Self::Mysql(session) => session.server_version().await,
        }
    }

    pub async fn schemas(&self) -> Result<Vec<String>, AppError> {
        match self {
            Self::Postgres(session) => session.schemas().await,
            Self::Mysql(session) => session.schemas().await,
        }
    }

    pub async fn relations(&self, schema: &str) -> Result<Vec<Relation>, AppError> {
        match self {
            Self::Postgres(session) => session.relations(schema).await,
            Self::Mysql(session) => session.relations(schema).await,
        }
    }

    /// Semua tabel dan kolom di satu schema sekaligus, untuk autocomplete.
    pub async fn catalog(&self, schema: &str) -> Result<Vec<CatalogTable>, AppError> {
        match self {
            Self::Postgres(session) => session.catalog(schema).await,
            Self::Mysql(session) => session.catalog(schema).await,
        }
    }

    pub async fn table_details(&self, schema: &str, table: &str) -> Result<TableDetails, AppError> {
        match self {
            Self::Postgres(session) => session.table_details(schema, table).await,
            Self::Mysql(session) => session.table_details(schema, table).await,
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
        match self {
            Self::Postgres(session) => session.run(sql, limit, manual, emit).await,
            Self::Mysql(session) => session.run(sql, limit, manual, emit).await,
        }
    }

    pub fn transaction(&self) -> TransactionState {
        match self {
            Self::Postgres(session) => session.transaction(),
            Self::Mysql(session) => session.transaction(),
        }
    }

    /// Commit atau rollback transaksi yang sedang terbuka.
    pub async fn end_transaction(&self, commit: bool) -> Result<(), AppError> {
        match self {
            Self::Postgres(session) => session.end_transaction(commit).await,
            Self::Mysql(session) => session.end_transaction(commit).await,
        }
    }

    /// Jalankan semua perubahan dalam satu transaksi. Kalau satu gagal, tidak ada yang tersimpan.
    pub async fn apply(&self, changes: &[Change]) -> Result<(), AppError> {
        match self {
            Self::Postgres(session) => session.apply(changes).await,
            Self::Mysql(session) => session.apply(changes).await,
        }
    }

    /// Hentikan query yang sedang berjalan. Aman dipanggil saat tidak ada query.
    pub async fn cancel(&self) -> Result<(), AppError> {
        match self {
            Self::Postgres(session) => session.cancel().await,
            Self::Mysql(session) => session.cancel().await,
        }
    }
}

/// Server PostgreSQL selalu menunggu client bicara lebih dulu, sedangkan MySQL langsung menyapa.
async fn server_speaks_first(connection: &Connection) -> bool {
    let greeting = async {
        let address = (connection.host.as_str(), connection.port);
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
    let full = match (path.strip_prefix("~/"), std::env::var("HOME")) {
        (Some(rest), Ok(home)) => format!("{home}/{rest}"),
        _ => path.to_string(),
    };
    std::fs::read(full).map(Some).map_err(|error| {
        AppError::new(
            ErrorKind::Connection,
            format!("File CA {path} tidak terbaca: {error}"),
        )
    })
}
