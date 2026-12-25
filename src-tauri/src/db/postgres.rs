use super::sql::{is_plain_read, transaction_change};
use crate::error::{AppError, ErrorKind};
use crate::model::*;
use futures_util::{StreamExt, TryStreamExt, future::poll_fn};
use native_tls::{Certificate, TlsConnector};
use postgres_native_tls::MakeTlsConnector;
use std::pin::pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio_postgres::types::ToSql;
use tokio_postgres::{AsyncMessage, CancelToken, Client, Config, SimpleQueryMessage, config};

/// Baris dikirim ke UI per kelompok, supaya tidak ada satu pesan IPC untuk tiap baris.
const BATCH: usize = 200;

pub struct PostgresSession {
    client: Client,
    cancel_token: CancelToken,
    tls: MakeTlsConnector,
    notices: Arc<Mutex<Vec<String>>>,
    busy: AtomicBool,
    in_transaction: AtomicBool,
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
    ) -> Result<Self, AppError> {
        let tls = tls_connector(connection)?;
        let mut options = Config::new();
        options
            .host(&connection.host)
            .port(connection.port)
            .user(&connection.user)
            .dbname(&connection.database)
            .application_name("Kueri")
            .connect_timeout(Duration::from_secs(10))
            .ssl_mode(match connection.ssl_mode {
                SslMode::Disable => config::SslMode::Disable,
                SslMode::Prefer => config::SslMode::Prefer,
                SslMode::Require | SslMode::VerifyCa | SslMode::VerifyFull => {
                    config::SslMode::Require
                }
            });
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
            in_transaction: AtomicBool::new(false),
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

    pub async fn table_details(&self, schema: &str, table: &str) -> Result<TableDetails, AppError> {
        let columns = "SELECT a.attname::text, format_type(a.atttypid, a.atttypmod), NOT a.attnotnull,
                EXISTS (SELECT 1 FROM pg_index i
                        WHERE i.indrelid = a.attrelid AND i.indisprimary AND a.attnum = ANY (i.indkey)),
                EXISTS (SELECT 1 FROM pg_constraint k
                        WHERE k.conrelid = a.attrelid AND k.contype = 'f' AND a.attnum = ANY (k.conkey))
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

    pub async fn run(
        &self,
        sql: &str,
        limit: usize,
        mut emit: impl FnMut(QueryEvent) + Send,
    ) -> Result<QuerySummary, AppError> {
        if self.busy.swap(true, Ordering::Acquire) {
            return Err(AppError::app("Session ini masih menjalankan query lain."));
        }
        let _guard = BusyGuard(&self.busy);
        self.notices.lock().unwrap().clear();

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
        let mut stream = pin!(self.client.simple_query_raw(sql).await.map_err(fail)?);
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
            // membatalkan INSERT ... RETURNING akan membatalkan INSERT-nya juga, dan cancel di dalam
            // transaksi akan menggagalkan seluruh transaksi.
            if plain_read && !self.in_transaction.load(Ordering::Relaxed) {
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

        if let Some(open) = transaction_change(sql) {
            self.in_transaction.store(open, Ordering::Relaxed);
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
            return AppError::new(
                ErrorKind::Connection,
                "Koneksi ke server terputus. Jalankan lagi untuk menyambung ulang.",
            );
        }
        AppError::from_postgres(error, sql)
    }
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
    if let Some(path) = connection
        .ca_path
        .as_deref()
        .filter(|path| verify && !path.is_empty())
    {
        let pem = std::fs::read(expand_home(path)).map_err(|error| {
            AppError::new(
                ErrorKind::Connection,
                format!("File CA {path} tidak terbaca: {error}"),
            )
        })?;
        builder.add_root_certificate(Certificate::from_pem(&pem).map_err(tls_error)?);
    }
    Ok(MakeTlsConnector::new(builder.build().map_err(tls_error)?))
}

fn expand_home(path: &str) -> String {
    match (path.strip_prefix("~/"), std::env::var("HOME")) {
        (Some(rest), Ok(home)) => format!("{home}/{rest}"),
        _ => path.to_string(),
    }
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
