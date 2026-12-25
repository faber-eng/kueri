//! Satu pintu untuk semua database. Command dan UI hanya mengenal `Session`, tidak tahu
//! database apa yang ada di baliknya. MySQL nanti cukup menambah satu varian di sini.

mod postgres;
mod sql;

use crate::error::AppError;
use crate::model::{Connection, QueryEvent, QuerySummary, Relation, TableDetails};
use postgres::PostgresSession;

pub enum Session {
    Postgres(PostgresSession),
}

impl Session {
    pub async fn connect(
        connection: &Connection,
        password: Option<&str>,
    ) -> Result<Self, AppError> {
        Ok(Self::Postgres(
            PostgresSession::connect(connection, password).await?,
        ))
    }

    pub async fn server_version(&self) -> Result<String, AppError> {
        match self {
            Self::Postgres(session) => session.server_version().await,
        }
    }

    pub async fn schemas(&self) -> Result<Vec<String>, AppError> {
        match self {
            Self::Postgres(session) => session.schemas().await,
        }
    }

    pub async fn relations(&self, schema: &str) -> Result<Vec<Relation>, AppError> {
        match self {
            Self::Postgres(session) => session.relations(schema).await,
        }
    }

    pub async fn table_details(&self, schema: &str, table: &str) -> Result<TableDetails, AppError> {
        match self {
            Self::Postgres(session) => session.table_details(schema, table).await,
        }
    }

    /// Jalankan satu statement. Baris dikirim bertahap lewat `emit`, maksimal `limit` baris.
    pub async fn run(
        &self,
        sql: &str,
        limit: usize,
        emit: impl FnMut(QueryEvent) + Send,
    ) -> Result<QuerySummary, AppError> {
        match self {
            Self::Postgres(session) => session.run(sql, limit, emit).await,
        }
    }

    /// Hentikan query yang sedang berjalan. Aman dipanggil saat tidak ada query.
    pub async fn cancel(&self) -> Result<(), AppError> {
        match self {
            Self::Postgres(session) => session.cancel().await,
        }
    }
}
