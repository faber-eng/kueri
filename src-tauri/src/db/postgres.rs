use super::postgres_ddl;
use super::sql::{can_use_cursor, is_plain_read, transaction_change};
use super::{BATCH, CONNECT_TIMEOUT, busy, check_single_row, missing, read_ca};
use crate::error::{AppError, ErrorKind};
use crate::model::*;
use futures_util::{StreamExt, TryStreamExt, future::poll_fn};
use native_tls::{Certificate, TlsConnector};
use postgres_native_tls::MakeTlsConnector;
use std::net::Ipv4Addr;
use std::pin::pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tokio_postgres::types::ToSql;
use tokio_postgres::{AsyncMessage, CancelToken, Client, Config, SimpleQueryMessage, config};

pub struct PostgresSession {
    client: Client,
    cancel_token: CancelToken,
    tls: MakeTlsConnector,
    notices: Arc<Mutex<Vec<String>>>,
    busy: AtomicBool,
    /// tokio-postgres tidak meneruskan status transaksi dari server, jadi dicatat sendiri.
    transaction: Mutex<TransactionState>,
}

/// Menandai session sibuk, dan otomatis melepasnya lewat cara apa pun fungsi berakhir.
struct BusyGuard<'a>(&'a AtomicBool);

impl Drop for BusyGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

impl PostgresSession {
    pub async fn connect(
        connection: &Connection,
        password: Option<&str>,
        tunnel: Option<u16>,
    ) -> Result<Self, AppError> {
        let tls = tls_connector(connection)?;
        let mut options = Config::new();
        options
            .host(&connection.host)
            .port(tunnel.unwrap_or(connection.port))
            .user(&connection.user)
            .dbname(&connection.database)
            .application_name("Kueri")
            .connect_timeout(CONNECT_TIMEOUT)
            .ssl_mode(match connection.ssl_mode {
                SslMode::Disable => config::SslMode::Disable,
                SslMode::Prefer => config::SslMode::Prefer,
                SslMode::Require | SslMode::VerifyCa | SslMode::VerifyFull => {
                    config::SslMode::Require
                }
            });
        if tunnel.is_some() {
            // Yang dihubungi ujung tunnel di komputer ini. `host` tetap nama aslinya, karena itu yang
            // dicocokkan dengan sertifikat TLS server.
            options.hostaddr(Ipv4Addr::LOCALHOST.into());
        }
        if let Some(password) = password {
            options.password(password);
        }
        if connection.read_only {
            // Ditegakkan oleh server. Ini pagar untuk salah ketik, bukan pengganti user database read-only.
            options.options("-c default_transaction_read_only=on");
        }

        let (client, mut link) = options
            .connect(tls.clone())
            .await
            .map_err(|error| AppError::from_postgres(error, ""))?;

        // tokio-postgres memisahkan client dari koneksi jaringannya. Task ini yang menggerakkan
        // jaringannya, sekaligus menampung NOTICE dari server. Task berhenti saat client di-drop.
        let notices = Arc::new(Mutex::new(Vec::new()));
        let sink = notices.clone();
        tokio::spawn(async move {
            while let Some(Ok(message)) = poll_fn(|cx| link.poll_message(cx)).await {
                if let AsyncMessage::Notice(notice) = message {
                    sink.lock().unwrap().push(format!(
                        "{}: {}",
                        notice.severity(),
                        notice.message()
                    ));
                }
            }
        });

        Ok(Self {
            cancel_token: client.cancel_token(),
            client,
            tls,
            notices,
            busy: AtomicBool::new(false),
            transaction: Mutex::new(TransactionState::None),
        })
    }

    pub async fn server_version(&self) -> Result<String, AppError> {
        let row = self
            .client
            .query_one("SHOW server_version", &[])
            .await
            .map_err(metadata_error)?;
        Ok(format!("PostgreSQL {}", row.get::<_, String>(0)))
    }

    pub async fn databases(&self) -> Result<Vec<String>, AppError> {
        // Template tidak untuk dipakai langsung. Batas koneksi -2 menandai database yang gagal dihapus.
        let sql = "SELECT datname::text FROM pg_database
                   WHERE datallowconn AND NOT datistemplate AND datconnlimit <> -2
                     AND has_database_privilege(oid, 'CONNECT')
                   ORDER BY datname";
        let rows = self.client.query(sql, &[]).await.map_err(metadata_error)?;
        Ok(rows.iter().map(|row| row.get(0)).collect())
    }

    pub async fn schemas(&self) -> Result<Vec<String>, AppError> {
        let sql = "SELECT nspname::text FROM pg_namespace
                   WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'
                   ORDER BY nspname <> 'public', nspname";
        let rows = self.client.query(sql, &[]).await.map_err(metadata_error)?;
        Ok(rows.iter().map(|row| row.get(0)).collect())
    }

    pub async fn relations(&self, schema: &str) -> Result<Vec<Relation>, AppError> {
        // r: tabel, p: tabel berpartisi, f: foreign table, v: view, m: materialized view
        let sql = "SELECT c.relname::text, c.relkind IN ('v', 'm')
                   FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                   WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'f', 'v', 'm') AND NOT c.relispartition
                   ORDER BY 2, 1";
        let rows = self
            .client
            .query(sql, &[&schema])
            .await
            .map_err(metadata_error)?;
        Ok(rows
            .iter()
            .map(|row| Relation {
                name: row.get(0),
                kind: if row.get(1) {
                    RelationKind::View
                } else {
                    RelationKind::Table
                },
            })
            .collect())
    }

    pub async fn catalog(&self, schema: &str) -> Result<Vec<CatalogTable>, AppError> {
        // Satu baris per kolom. Kolomnya NULL untuk tabel yang tidak punya kolom.
        let sql = "SELECT c.relname::text, c.relkind IN ('v', 'm'), a.attname::text,
                format_type(a.atttypid, a.atttypmod), COALESCE(a.attnum = ANY (i.indkey), false),
                EXISTS (SELECT 1 FROM pg_constraint k
                        WHERE k.conrelid = c.oid AND k.contype = 'f' AND a.attnum = ANY (k.conkey))
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            LEFT JOIN pg_index i ON i.indrelid = c.oid AND i.indisprimary
            LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
            WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'f', 'v', 'm') AND NOT c.relispartition
            ORDER BY c.relname, a.attnum";
        let rows = self
            .client
            .query(sql, &[&schema])
            .await
            .map_err(metadata_error)?;
        let mut tables: Vec<CatalogTable> = Vec::new();
        for row in &rows {
            let name: &str = row.get(0);
            if tables.last().is_none_or(|table| table.name != name) {
                tables.push(CatalogTable {
                    name: name.into(),
                    kind: if row.get(1) {
                        RelationKind::View
                    } else {
                        RelationKind::Table
                    },
                    columns: Vec::new(),
                });
            }
            if let (Some(column), Some(table)) = (row.get(2), tables.last_mut()) {
                table.columns.push(CatalogColumn {
                    name: column,
                    type_name: short_type(row.get(3)),
                    primary_key: row.get(4),
                    foreign_key: row.get(5),
                });
            }
        }
        Ok(tables)
    }

    pub async fn table_details(&self, schema: &str, table: &str) -> Result<TableDetails, AppError> {
        let columns = "SELECT a.attname::text, format_type(a.atttypid, a.atttypmod), NOT a.attnotnull,
                EXISTS (SELECT 1 FROM pg_index i
                        WHERE i.indrelid = a.attrelid AND i.indisprimary AND a.attnum = ANY (i.indkey)),
                EXISTS (SELECT 1 FROM pg_constraint k
                        WHERE k.conrelid = a.attrelid AND k.contype = 'f' AND a.attnum = ANY (k.conkey)),
                -- attgenerated baru ada di PostgreSQL 12, jadi dibaca lewat JSON supaya versi lama tidak error.
                a.attidentity = 'a' OR COALESCE(to_jsonb(a) ->> 'attgenerated', '') <> '',
                a.atthasdef OR a.attidentity <> ''
            FROM pg_attribute a
            WHERE a.attrelid = to_regclass(format('%I.%I', $1::text, $2::text))
              AND a.attnum > 0 AND NOT a.attisdropped
            ORDER BY a.attnum";
        let keys = "SELECT conname::text, contype = 'f', pg_get_constraintdef(oid)
            FROM pg_constraint
            WHERE conrelid = to_regclass(format('%I.%I', $1::text, $2::text)) AND contype IN ('p', 'u', 'f')
            ORDER BY contype <> 'p', contype = 'f', conname";
        let indexes = "SELECT c.relname::text, pg_get_indexdef(i.indexrelid)
            FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
            WHERE i.indrelid = to_regclass(format('%I.%I', $1::text, $2::text))
            ORDER BY NOT i.indisprimary, c.relname";

        let params: [&(dyn ToSql + Sync); 2] = [&schema, &table];
        // Ketiganya dikirim sekaligus di koneksi yang sama, jadi cukup satu kali bolak-balik.
        let (columns, keys, indexes) = tokio::try_join!(
            self.client.query(columns, &params),
            self.client.query(keys, &params),
            self.client.query(indexes, &params),
        )
        .map_err(metadata_error)?;

        Ok(TableDetails {
            columns: columns
                .iter()
                .map(|row| TableColumn {
                    name: row.get(0),
                    type_name: short_type(row.get(1)),
                    nullable: row.get(2),
                    primary_key: row.get(3),
                    foreign_key: row.get(4),
                    generated: row.get(5),
                    has_default: row.get(6),
                })
                .collect(),
            keys: keys
                .iter()
                .map(|row| TableKey {
                    name: row.get(0),
                    foreign: row.get(1),
                    definition: row.get(2),
                })
                .collect(),
            indexes: indexes
                .iter()
                .map(|row| TableIndex {
                    name: row.get(0),
                    definition: row.get(1),
                })
                .collect(),
        })
    }

    pub async fn foreign_keys(
        &self,
        schema: &str,
        table: Option<&str>,
    ) -> Result<Vec<ForeignKey>, AppError> {
        // Foreign key ke tabel berpartisi dicatat juga untuk tiap partisinya, dan itu tidak perlu tampil.
        let sql = "SELECT k.conname::text, sn.nspname::text, s.relname::text,
                ARRAY(SELECT a.attname::text FROM unnest(k.conkey) WITH ORDINALITY u(num, place)
                      JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.num ORDER BY u.place),
                tn.nspname::text, t.relname::text,
                ARRAY(SELECT a.attname::text FROM unnest(k.confkey) WITH ORDINALITY u(num, place)
                      JOIN pg_attribute a ON a.attrelid = k.confrelid AND a.attnum = u.num ORDER BY u.place)
            FROM pg_constraint k
            JOIN pg_class s ON s.oid = k.conrelid JOIN pg_namespace sn ON sn.oid = s.relnamespace
            JOIN pg_class t ON t.oid = k.confrelid JOIN pg_namespace tn ON tn.oid = t.relnamespace
            WHERE k.contype = 'f' AND NOT s.relispartition AND NOT t.relispartition
              AND ((sn.nspname = $1 AND ($2::text IS NULL OR s.relname = $2))
                OR (tn.nspname = $1 AND ($2::text IS NULL OR t.relname = $2)))
            ORDER BY 2, 3, 1";
        let rows = self
            .client
            .query(sql, &[&schema, &table])
            .await
            .map_err(metadata_error)?;
        Ok(rows
            .iter()
            .map(|row| ForeignKey {
                name: row.get(0),
                schema: row.get(1),
                table: row.get(2),
                columns: row.get(3),
                target_schema: row.get(4),
                target_table: row.get(5),
                target_columns: row.get(6),
            })
            .collect())
    }

    pub async fn ddl(&self, schema: &str, table: &str) -> Result<String, AppError> {
        postgres_ddl::ddl(&self.client, schema, table)
            .await
            .map_err(metadata_error)?
            .ok_or_else(|| missing(schema, table))
    }

    pub fn transaction(&self) -> TransactionState {
        *self.transaction.lock().unwrap()
    }

    fn set_transaction(&self, state: TransactionState) {
        *self.transaction.lock().unwrap() = state;
    }

    fn acquire(&self) -> Result<BusyGuard<'_>, AppError> {
        if self.busy.swap(true, Ordering::Acquire) {
            return Err(busy());
        }
        Ok(BusyGuard(&self.busy))
    }

    pub async fn end_transaction(&self, commit: bool) -> Result<(), AppError> {
        let _guard = self.acquire()?;
        if commit && self.transaction() == TransactionState::Failed {
            // Server menerima COMMIT di sini, tapi diam-diam melakukan rollback.
            return Err(AppError::app(
                "Ada statement yang gagal, jadi transaksi ini hanya bisa di-rollback.",
            ));
        }
        let sql = if commit { "COMMIT" } else { "ROLLBACK" };
        let result = self.client.batch_execute(sql).await;
        // Commit yang ditolak, misalnya oleh constraint yang ditunda, juga mengakhiri transaksi.
        self.set_transaction(TransactionState::None);
        result.map_err(|error| self.query_error(error, sql))
    }

    /// `explain` melengkapi error dengan statement yang menyebabkannya.
    pub async fn apply(
        &self,
        changes: impl Iterator<Item = Result<Change, AppError>> + Send,
        explain: fn(AppError, &Change) -> AppError,
    ) -> Result<(), AppError> {
        let _guard = self.acquire()?;
        // Backslash di dalam string harus dibaca apa adanya, seperti yang diasumsikan pembuat SQL-nya.
        let begin = "BEGIN; SET LOCAL standard_conforming_strings = on";
        self.client
            .batch_execute(begin)
            .await
            .map_err(|error| self.query_error(error, ""))?;
        let result = self.apply_all(changes, explain).await;
        let end = if result.is_ok() { "COMMIT" } else { "ROLLBACK" };
        let ended = self.client.batch_execute(end).await;
        // Commit bisa ditolak, misalnya oleh constraint yang ditunda. Server sudah me-rollback semuanya.
        result.and(ended.map_err(|error| self.query_error(error, "")))
    }

    async fn apply_all(
        &self,
        changes: impl Iterator<Item = Result<Change, AppError>> + Send,
        explain: fn(AppError, &Change) -> AppError,
    ) -> Result<(), AppError> {
        for change in changes {
            let change = &change?;
            let messages = self.client.simple_query(&change.sql).await;
            messages
                .map_err(|error| self.query_error(error, &change.sql))
                .and_then(|messages| {
                    let affected = messages.iter().find_map(|message| match message {
                        SimpleQueryMessage::CommandComplete(count) => Some(*count),
                        _ => None,
                    });
                    check_single_row(change, affected.unwrap_or(0))
                })
                .map_err(|error| explain(error, change))?;
        }
        Ok(())
    }

    pub async fn run(
        &self,
        sql: &str,
        limit: usize,
        manual: bool,
        emit: impl FnMut(QueryEvent) + Send,
    ) -> Result<QuerySummary, AppError> {
        use TransactionState::*;
        let _guard = self.acquire()?;
        self.notices.lock().unwrap().clear();

        let before = self.transaction();
        let change = transaction_change(sql);
        let opened_here = manual && before == None && change.is_none();
        if opened_here {
            self.client
                .batch_execute("BEGIN")
                .await
                .map_err(|error| self.query_error(error, sql))?;
            self.set_transaction(Open);
        }

        let mut result = self.execute(sql, limit, emit).await;
        match &mut result {
            Ok(summary) => {
                if before == Failed && change == Some(false) && !sql_starts_with_rollback(sql) {
                    summary.notices.push(
                        "WARNING: Transaksi di-rollback, karena ada statement yang gagal.".into(),
                    );
                }
                match change {
                    Some(open) => self.set_transaction(if open { Open } else { None }),
                    // Di transaksi yang gagal, server hanya menerima ROLLBACK TO SAVEPOINT.
                    Option::None if before == Failed => self.set_transaction(Open),
                    Option::None => {}
                }
            }
            Err(error) if error.code.is_none() || change == Some(false) => {
                self.set_transaction(None);
            }
            // Belum ada perubahan lain di transaksi ini, jadi tidak perlu ditinggal dalam keadaan gagal.
            Err(_) if opened_here => {
                let _ = self.client.batch_execute("ROLLBACK").await;
                self.set_transaction(None);
            }
            // Satu error menggagalkan seluruh transaksi di PostgreSQL.
            Err(_) if before != None => self.set_transaction(Failed),
            Err(_) => {}
        }
        result
    }

    async fn execute(
        &self,
        sql: &str,
        limit: usize,
        mut emit: impl FnMut(QueryEvent) + Send,
    ) -> Result<QuerySummary, AppError> {
        let fail = |error| self.query_error(error, sql);
        let started = Instant::now();

        // Langkah 1: prepare hanya untuk mengetahui nama dan tipe kolom, query belum dijalankan.
        let statement = self.client.prepare(sql).await.map_err(fail)?;
        if !statement.columns().is_empty() {
            let columns = statement
                .columns()
                .iter()
                .map(|column| ResultColumn {
                    name: column.name().to_string(),
                    type_name: display_type(column.type_().name()).to_string(),
                    numeric: matches!(
                        column.type_().name(),
                        "int2"
                            | "int4"
                            | "int8"
                            | "float4"
                            | "float8"
                            | "numeric"
                            | "money"
                            | "oid"
                    ),
                })
                .collect();
            emit(QueryEvent::Columns { columns });
        }

        // Langkah 2: jalankan lewat simple query protocol. Server mengirim semua nilai sebagai teks,
        // jadi tipe apa pun bisa ditampilkan tanpa decode satu per satu.
        //
        // Di dalam transaksi, query tidak bisa dihentikan di tengah tanpa menggagalkan transaksinya.
        // Jadi hasilnya dibaca lewat cursor: server hanya mengerjakan baris yang diminta.
        let cursor = self.transaction() == TransactionState::Open
            && !statement.columns().is_empty()
            && can_use_cursor(sql);
        let source = if cursor {
            self.client
                .batch_execute(&format!("DECLARE kueri_hasil NO SCROLL CURSOR FOR {sql}"))
                .await
                .map_err(|error| AppError {
                    position: None,
                    ..self.query_error(error, sql)
                })?;
            format!("FETCH FORWARD {} FROM kueri_hasil", limit + 1)
        } else {
            sql.to_string()
        };
        let mut stream = pin!(self.client.simple_query_raw(&source).await.map_err(fail)?);
        let (mut batch, mut row_count, mut affected, mut truncated) = (Vec::new(), 0, None, false);
        while let Some(message) = stream.try_next().await.map_err(fail)? {
            match message {
                SimpleQueryMessage::Row(_) if row_count == limit => {
                    truncated = true;
                    break;
                }
                SimpleQueryMessage::Row(row) => {
                    batch.push(
                        (0..row.len())
                            .map(|i| row.get(i).map(str::to_string))
                            .collect(),
                    );
                    row_count += 1;
                    if batch.len() == BATCH {
                        emit(QueryEvent::Rows {
                            rows: std::mem::take(&mut batch),
                        });
                    }
                }
                SimpleQueryMessage::CommandComplete(count) => affected = Some(count),
                _ => {}
            }
        }
        if !batch.is_empty() {
            emit(QueryEvent::Rows { rows: batch });
        }
        let elapsed_ms = started.elapsed().as_millis() as u64;

        let plain_read = is_plain_read(sql);
        if truncated {
            // Sisa baris harus dihabiskan dulu sebelum session bisa dipakai lagi. Untuk query yang
            // hanya membaca, server disuruh berhenti supaya cepat. Statement lain dibiarkan selesai:
            // membatalkan INSERT ... RETURNING akan membatalkan INSERT-nya juga.
            if plain_read && self.transaction() == TransactionState::None {
                self.cancel().await?;
                while let Some(Ok(_)) = stream.next().await {}
            } else {
                while let Some(message) = stream.try_next().await.map_err(fail)? {
                    if let SimpleQueryMessage::CommandComplete(count) = message {
                        affected = Some(count);
                    }
                }
            }
        }

        if cursor {
            self.client
                .batch_execute("CLOSE kueri_hasil")
                .await
                .map_err(fail)?;
        }

        Ok(QuerySummary {
            elapsed_ms,
            column_count: statement.columns().len(),
            row_count,
            affected,
            truncated,
            can_load_more: truncated && plain_read,
            notices: std::mem::take(&mut *self.notices.lock().unwrap()),
        })
    }

    pub async fn cancel(&self) -> Result<(), AppError> {
        // Cancel di PostgreSQL dikirim lewat koneksi baru, karena koneksi utamanya sedang dipakai query.
        self.cancel_token
            .cancel_query(self.tls.clone())
            .await
            .map_err(|error| AppError::from_postgres(error, ""))
    }

    fn query_error(&self, error: tokio_postgres::Error, sql: &str) -> AppError {
        if self.client.is_closed() {
            return AppError::disconnected();
        }
        AppError::from_postgres(error, sql)
    }
}

fn sql_starts_with_rollback(sql: &str) -> bool {
    let start = sql.trim_start().get(..8).unwrap_or_default();
    start.eq_ignore_ascii_case("rollback")
}

fn metadata_error(error: tokio_postgres::Error) -> AppError {
    AppError::from_postgres(error, "")
}

/// Perilakunya mengikuti libpq: `prefer` dan `require` mengenkripsi tanpa memeriksa sertifikat,
/// `verify-ca` memeriksa penerbitnya, `verify-full` juga memeriksa nama host.
fn tls_connector(connection: &Connection) -> Result<MakeTlsConnector, AppError> {
    let tls_error =
        |error: native_tls::Error| AppError::new(ErrorKind::Connection, format!("TLS: {error}"));
    let verify = matches!(connection.ssl_mode, SslMode::VerifyCa | SslMode::VerifyFull);
    let mut builder = TlsConnector::builder();
    builder
        .danger_accept_invalid_certs(!verify)
        .danger_accept_invalid_hostnames(connection.ssl_mode != SslMode::VerifyFull);
    if let Some(pem) = read_ca(connection)? {
        builder.add_root_certificate(Certificate::from_pem(&pem).map_err(tls_error)?);
    }
    Ok(MakeTlsConnector::new(builder.build().map_err(tls_error)?))
}

/// Nama tipe dari `format_type` benar tapi panjang. Pakai alias resminya supaya muat di explorer.
fn short_type(name: &str) -> String {
    let name = name
        .replace("character varying", "varchar")
        .replace(" without time zone", "");
    // timestamp(3) with time zone menjadi timestamptz(3)
    match name.split_once(" with time zone") {
        Some((base, rest)) => {
            let word = if base.starts_with("timestamp") {
                "timestamp"
            } else {
                "time"
            };
            format!("{word}tz{}{rest}", &base[word.len()..])
        }
        None => name,
    }
}

/// Nama tipe internal PostgreSQL diubah ke nama yang biasa ditulis di SQL.
fn display_type(name: &str) -> &str {
    match name {
        "int2" => "smallint",
        "int4" => "integer",
        "int8" => "bigint",
        "float4" => "real",
        "float8" => "double precision",
        "bool" => "boolean",
        "bpchar" => "char",
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::short_type;

    #[test]
    fn nama_tipe_dipendekkan() {
        for (long, short) in [
            ("timestamp without time zone", "timestamp"),
            ("timestamp(3) with time zone", "timestamptz(3)"),
            ("timestamp with time zone[]", "timestamptz[]"),
            ("time with time zone", "timetz"),
            ("character varying(40)", "varchar(40)"),
            ("numeric(12,2)", "numeric(12,2)"),
        ] {
            assert_eq!(short_type(long), short);
        }
    }
}
