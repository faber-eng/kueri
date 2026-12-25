use super::sql::{is_plain_read, transaction_change};
use super::{BATCH, busy, check_single_row, missing, read_ca};
use crate::error::{AppError, ErrorKind};
use crate::model::*;
use mysql_async::consts::{ColumnFlags, ColumnType, StatusFlags};
use mysql_async::prelude::Queryable;
use mysql_async::{Column, Conn, DriverError, Error, Opts, OptsBuilder, SslOpts, Value, params};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;
use tokio::sync::Mutex;

/// Nomor character set yang dipakai MySQL untuk data biner.
const BINARY: u16 = 63;

pub struct MysqlSession {
    /// Satu koneksi MySQL hanya bisa mengerjakan satu perintah, jadi pemakaiannya bergantian.
    conn: Mutex<Conn>,
    /// Nomor koneksi di server, dipakai untuk KILL QUERY.
    id: u32,
    opts: Opts,
    in_transaction: AtomicBool,
}

impl MysqlSession {
    pub async fn connect(
        connection: &Connection,
        password: Option<&str>,
        tunnel: Option<u16>,
    ) -> Result<Self, AppError> {
        let mut builder = OptsBuilder::default()
            .ip_or_hostname(tunnel.map_or(connection.host.as_str(), |_| "127.0.0.1"))
            .tcp_port(tunnel.unwrap_or(connection.port))
            .user(Some(&connection.user))
            .pass(password)
            .db_name(Some(&connection.database).filter(|name| !name.is_empty()))
            // Tanpa ini, driver pindah ke unix socket dan mengabaikan host serta SSL yang dipilih.
            .prefer_socket(false)
            .ssl_opts(ssl_opts(connection)?);
        if connection.read_only {
            // Ditegakkan oleh server, sama seperti default_transaction_read_only di PostgreSQL.
            builder = builder.setup(vec!["SET SESSION TRANSACTION READ ONLY"]);
        }

        let mut opts = Opts::from(builder.clone());
        let mut result = Conn::new(opts.clone()).await;
        if connection.ssl_mode == SslMode::Prefer
            && matches!(
                result,
                Err(Error::Driver(DriverError::NoClientSslFlagFromServer))
            )
        {
            opts = builder.ssl_opts(None).into();
            result = Conn::new(opts.clone()).await;
        }
        // Apa pun penyebabnya, gagal di tahap ini berarti koneksinya yang bermasalah.
        let conn = result.map_err(|error| AppError {
            kind: ErrorKind::Connection,
            ..AppError::from_mysql(error, "")
        })?;
        Ok(Self {
            id: conn.id(),
            conn: Mutex::new(conn),
            opts,
            in_transaction: AtomicBool::new(false),
        })
    }

    pub async fn server_version(&self) -> Result<String, AppError> {
        let version: Option<String> = self
            .conn
            .lock()
            .await
            .query_first("SELECT VERSION()")
            .await
            .map_err(metadata_error)?;
        let version = version.unwrap_or_default();
        // MariaDB memakai protokol yang sama, dan menyebut namanya di nomor versi.
        Ok(match version.split_once("-MariaDB") {
            Some((number, _)) => format!("MariaDB {number}"),
            None => format!("MySQL {version}"),
        })
    }

    /// Di MySQL, schema dan database adalah hal yang sama.
    pub async fn schemas(&self) -> Result<Vec<String>, AppError> {
        let sql = "SELECT schema_name FROM information_schema.schemata
                   WHERE schema_name NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys')
                   ORDER BY NOT (schema_name <=> DATABASE()), schema_name";
        self.conn
            .lock()
            .await
            .query(sql)
            .await
            .map_err(metadata_error)
    }

    pub async fn relations(&self, schema: &str) -> Result<Vec<Relation>, AppError> {
        let sql = "SELECT table_name, table_type LIKE '%VIEW' FROM information_schema.tables
                   WHERE table_schema = ? ORDER BY 2, 1";
        self.conn
            .lock()
            .await
            .exec_map(sql, (schema,), |(name, view): (String, bool)| Relation {
                name,
                kind: if view {
                    RelationKind::View
                } else {
                    RelationKind::Table
                },
            })
            .await
            .map_err(metadata_error)
    }

    pub async fn catalog(&self, schema: &str) -> Result<Vec<CatalogTable>, AppError> {
        // Tiga query sederhana lebih cepat daripada satu JOIN antar view information_schema.
        let relations = self.relations(schema).await?;
        let mut conn = self.conn.lock().await;
        let columns: Vec<(String, String, String, bool)> = conn
            .exec(
                "SELECT table_name, column_name, column_type, column_key = 'PRI'
                 FROM information_schema.columns WHERE table_schema = ?
                 ORDER BY table_name, ordinal_position",
                (schema,),
            )
            .await
            .map_err(metadata_error)?;
        let foreign: HashSet<(String, String)> = conn
            .exec(
                "SELECT table_name, column_name FROM information_schema.key_column_usage
                 WHERE table_schema = ? AND referenced_table_name IS NOT NULL",
                (schema,),
            )
            .await
            .map_err(metadata_error)?
            .into_iter()
            .collect();

        let mut by_table: HashMap<String, Vec<CatalogColumn>> = HashMap::new();
        for (table, name, type_name, primary_key) in columns {
            let key = (table, name);
            let foreign_key = foreign.contains(&key);
            let (table, name) = key;
            by_table.entry(table).or_default().push(CatalogColumn {
                name,
                type_name,
                primary_key,
                foreign_key,
            });
        }
        Ok(relations
            .into_iter()
            .map(|relation| CatalogTable {
                columns: by_table.remove(&relation.name).unwrap_or_default(),
                name: relation.name,
                kind: relation.kind,
            })
            .collect())
    }

    pub async fn table_details(&self, schema: &str, table: &str) -> Result<TableDetails, AppError> {
        let columns =
            "SELECT c.column_name, c.column_type, c.is_nullable = 'YES', c.column_key = 'PRI',
                EXISTS (SELECT 1 FROM information_schema.key_column_usage k
                        WHERE k.table_schema = c.table_schema AND k.table_name = c.table_name
                          AND k.column_name = c.column_name AND k.referenced_table_name IS NOT NULL),
                COALESCE(c.generation_expression, '') <> '',
                c.column_default IS NOT NULL OR c.extra LIKE '%auto_increment%' OR c.extra LIKE '%DEFAULT_GENERATED%'
            FROM information_schema.columns c
            WHERE c.table_schema = ? AND c.table_name = ?
            ORDER BY c.ordinal_position";
        // column_name kosong untuk index yang dibuat dari ekspresi.
        let indexes = "SELECT index_name, non_unique = 0, index_type,
                GROUP_CONCAT(COALESCE(column_name, '(ekspresi)') ORDER BY seq_in_index SEPARATOR ', ')
            FROM information_schema.statistics
            WHERE table_schema = ? AND table_name = ?
            GROUP BY index_name, non_unique, index_type
            ORDER BY index_name <> 'PRIMARY', index_name";
        let foreign_keys =
            "SELECT k.constraint_name, k.referenced_table_schema, k.referenced_table_name,
                GROUP_CONCAT(k.column_name ORDER BY k.ordinal_position SEPARATOR ', '),
                GROUP_CONCAT(k.referenced_column_name ORDER BY k.ordinal_position SEPARATOR ', '),
                r.update_rule, r.delete_rule
            FROM information_schema.key_column_usage k
            JOIN information_schema.referential_constraints r
              ON r.constraint_schema = k.constraint_schema AND r.constraint_name = k.constraint_name
             AND r.table_name = k.table_name
            WHERE k.table_schema = ? AND k.table_name = ? AND k.referenced_table_name IS NOT NULL
            GROUP BY k.constraint_name, k.referenced_table_schema, k.referenced_table_name,
                     r.update_rule, r.delete_rule
            ORDER BY k.constraint_name";

        let mut conn = self.conn.lock().await;
        let params = (schema, table);
        let columns = conn
            .exec_map(
                columns,
                params,
                |(name, type_name, nullable, primary_key, foreign_key, generated, has_default)| {
                    TableColumn {
                        name,
                        type_name,
                        nullable,
                        primary_key,
                        foreign_key,
                        generated,
                        has_default,
                    }
                },
            )
            .await
            .map_err(metadata_error)?;
        let index_rows: Vec<(String, bool, String, String)> =
            conn.exec(indexes, params).await.map_err(metadata_error)?;
        let foreign_rows: Vec<(String, String, String, String, String, String, String)> = conn
            .exec(foreign_keys, params)
            .await
            .map_err(metadata_error)?;

        let mut keys = Vec::new();
        let mut indexes = Vec::new();
        for (name, unique, method, columns) in index_rows {
            let kind = match (name.as_str(), unique) {
                ("PRIMARY", _) => "PRIMARY KEY",
                (_, true) => "UNIQUE",
                _ => "INDEX",
            };
            // Primary key dan unique di MySQL selalu berupa index, jadi muncul di kedua daftar.
            if unique {
                keys.push(TableKey {
                    name: name.clone(),
                    foreign: false,
                    definition: format!("{kind} ({columns})"),
                });
            }
            indexes.push(TableIndex {
                name,
                definition: format!("{kind} ({columns}) USING {method}"),
            });
        }
        for (name, other_schema, other_table, columns, others, on_update, on_delete) in foreign_rows
        {
            let target = if other_schema == schema {
                other_table
            } else {
                format!("{other_schema}.{other_table}")
            };
            let mut definition = format!("FOREIGN KEY ({columns}) REFERENCES {target} ({others})");
            for (event, rule) in [("UPDATE", on_update), ("DELETE", on_delete)] {
                // Keduanya adalah perilaku bawaan, jadi tidak perlu ditulis.
                if rule != "NO ACTION" && rule != "RESTRICT" {
                    definition += &format!(" ON {event} {rule}");
                }
            }
            keys.push(TableKey {
                name,
                foreign: true,
                definition,
            });
        }
        Ok(TableDetails {
            columns,
            keys,
            indexes,
        })
    }

    pub async fn run(
        &self,
        sql: &str,
        limit: usize,
        manual: bool,
        emit: impl FnMut(QueryEvent) + Send,
    ) -> Result<QuerySummary, AppError> {
        let mut conn = self.conn.try_lock().map_err(|_| busy())?;
        let was_open = self.transaction() == TransactionState::Open;
        let change = transaction_change(sql);
        let opened_here = manual && !was_open && change.is_none();
        if opened_here {
            conn.query_drop("START TRANSACTION")
                .await
                .map_err(|error| AppError::from_mysql(error, sql))?;
        }

        let mut result = self.execute(&mut conn, sql, limit, emit).await;
        if result.is_err() && opened_here {
            let _ = conn.query_drop("ROLLBACK").await;
        }
        let is_open = self.read_transaction(&mut conn).await;

        // Transaksi yang tertutup tanpa diminta harus diberitahukan.
        if (was_open || opened_here) && !is_open && change.is_none() {
            match &mut result {
                Ok(summary) => summary.notices.push(
                    "WARNING: Statement ini langsung permanen, dan perubahan sebelumnya di transaksi ini \
                     otomatis ikut di-commit. Begitulah perilaku MySQL untuk DDL."
                        .into(),
                ),
                // Statement pertama yang gagal: transaksinya memang baru kita tutup sendiri.
                Err(_) if opened_here => {}
                Err(error) if error.code.as_deref() == Some("1213") => {
                    error.detail = Some("Server sudah me-rollback seluruh transaksi.".into());
                }
                Err(error) if error.kind != ErrorKind::Connection => {
                    error.detail = Some("Transaksi sudah ditutup oleh server.".into());
                }
                Err(_) => {}
            }
        }
        result
    }

    pub async fn foreign_keys(
        &self,
        schema: &str,
        table: Option<&str>,
    ) -> Result<Vec<ForeignKey>, AppError> {
        // Satu baris per kolom, jadi foreign key dari beberapa kolom digabung di bawah.
        let sql = "SELECT constraint_name, table_schema, table_name, column_name,
                referenced_table_schema, referenced_table_name, referenced_column_name
            FROM information_schema.key_column_usage
            WHERE referenced_table_name IS NOT NULL
              AND ((table_schema = :schema AND (:any OR table_name = :table))
                OR (referenced_table_schema = :schema AND (:any OR referenced_table_name = :table)))
            ORDER BY table_schema, table_name, constraint_name, ordinal_position";
        let params = params! { "schema" => schema, "any" => table.is_none(), "table" => table.unwrap_or_default() };
        type Item = (String, String, String, String, String, String, String);
        let rows: Vec<Item> = self
            .conn
            .lock()
            .await
            .exec(sql, params)
            .await
            .map_err(metadata_error)?;
        let mut keys: Vec<ForeignKey> = Vec::new();
        for (name, schema, table, column, target_schema, target_table, target_column) in rows {
            match keys.last_mut() {
                Some(key) if key.name == name && key.schema == schema && key.table == table => {
                    key.columns.push(column);
                    key.target_columns.push(target_column);
                }
                _ => keys.push(ForeignKey {
                    name,
                    schema,
                    table,
                    columns: vec![column],
                    target_schema,
                    target_table,
                    target_columns: vec![target_column],
                }),
            }
        }
        Ok(keys)
    }

    pub async fn ddl(&self, schema: &str, table: &str) -> Result<String, AppError> {
        let quote = |name: &str| format!("`{}`", name.replace('`', "``"));
        let sql = format!("SHOW CREATE TABLE {}.{}", quote(schema), quote(table));
        let row: Option<mysql_async::Row> = self
            .conn
            .lock()
            .await
            .query_first(sql)
            .await
            .map_err(metadata_error)?;
        // Kolom kedua berisi DDL-nya, baik untuk tabel maupun view.
        row.and_then(|row| row.get::<String, _>(1))
            .map(|text| format!("{text};\n"))
            .ok_or_else(|| missing(schema, table))
    }

    pub fn transaction(&self) -> TransactionState {
        if self.in_transaction.load(Ordering::Relaxed) {
            TransactionState::Open
        } else {
            TransactionState::None
        }
    }

    /// Server menyertakan status transaksi di setiap jawaban yang berhasil. Setelah error,
    /// statusnya ditanyakan lewat ping.
    async fn read_transaction(&self, conn: &mut Conn) -> bool {
        if conn.last_ok_packet().is_none() {
            let _ = conn.ping().await;
        }
        let open = conn.last_ok_packet().is_some_and(|packet| {
            packet
                .status_flags()
                .contains(StatusFlags::SERVER_STATUS_IN_TRANS)
        });
        self.in_transaction.store(open, Ordering::Relaxed);
        open
    }

    pub async fn end_transaction(&self, commit: bool) -> Result<(), AppError> {
        let mut conn = self.conn.try_lock().map_err(|_| busy())?;
        let sql = if commit { "COMMIT" } else { "ROLLBACK" };
        let result = conn.query_drop(sql).await;
        self.read_transaction(&mut conn).await;
        result.map_err(|error| AppError::from_mysql(error, sql))
    }

    /// `explain` melengkapi error dengan statement yang menyebabkannya.
    pub async fn apply(
        &self,
        changes: impl Iterator<Item = Result<Change, AppError>> + Send,
        explain: fn(AppError, &Change) -> AppError,
    ) -> Result<(), AppError> {
        let mut conn = self.conn.try_lock().map_err(|_| busy())?;
        // Backslash di dalam string harus dibaca sebagai escape, seperti yang diasumsikan pembuat SQL-nya.
        // Tanpa mode strict, nilai yang tidak muat dipotong diam-diam alih-alih ditolak.
        for sql in [
            "SET SESSION sql_mode = CONCAT(REPLACE(@@sql_mode, 'NO_BACKSLASH_ESCAPES', ''), ',STRICT_ALL_TABLES')",
            "START TRANSACTION",
        ] {
            conn.query_drop(sql).await.map_err(metadata_error)?;
        }
        let mut result = Ok(());
        for change in changes {
            result = match change {
                Ok(change) => apply_one(&mut conn, &change)
                    .await
                    .map_err(|error| explain(error, &change)),
                Err(error) => Err(error),
            };
            if result.is_err() {
                break;
            }
        }
        let end = if result.is_ok() { "COMMIT" } else { "ROLLBACK" };
        let ended = conn.query_drop(end).await;
        self.read_transaction(&mut conn).await;
        result.and(ended.map_err(|error| AppError::from_mysql(error, end)))
    }

    async fn execute(
        &self,
        conn: &mut Conn,
        sql: &str,
        limit: usize,
        mut emit: impl FnMut(QueryEvent) + Send,
    ) -> Result<QuerySummary, AppError> {
        let fail = |error| AppError::from_mysql(error, sql);
        let started = Instant::now();

        // query_iter memakai text protocol: server mengirim semua nilai sebagai teks, sama seperti
        // simple query di PostgreSQL. Info kolom datang lebih dulu, jadi tidak perlu prepare.
        let mut result = conn.query_iter(sql).await.map_err(fail)?;
        let columns = result.columns().unwrap_or_default();
        if !columns.is_empty() {
            emit(QueryEvent::Columns {
                columns: columns.iter().map(result_column).collect(),
            });
        }

        let (mut batch, mut row_count, mut truncated) = (Vec::new(), 0, false);
        while let Some(row) = result.next().await.map_err(fail)? {
            if row_count == limit {
                truncated = true;
                break;
            }
            batch.push(
                row.unwrap()
                    .into_iter()
                    .zip(columns.iter())
                    .map(|(value, column)| to_text(value, column))
                    .collect(),
            );
            row_count += 1;
            if batch.len() == BATCH {
                emit(QueryEvent::Rows {
                    rows: std::mem::take(&mut batch),
                });
            }
        }
        if !batch.is_empty() {
            emit(QueryEvent::Rows { rows: batch });
        }
        let elapsed_ms = started.elapsed().as_millis() as u64;

        // Sisa baris harus dihabiskan sebelum koneksi bisa dipakai lagi. Untuk query yang hanya membaca,
        // server disuruh berhenti supaya cepat. Berbeda dengan PostgreSQL, ini aman di dalam transaksi:
        // KILL QUERY hanya menghentikan statement-nya.
        let plain_read = is_plain_read(sql);
        let stopped = truncated && plain_read;
        if stopped {
            self.cancel().await?;
            while let Ok(Some(_)) = result.next().await {}
        }
        // CALL bisa menghasilkan beberapa hasil. Yang ditampilkan hanya yang pertama.
        match result.drop_result().await {
            Err(error) if !stopped => return Err(fail(error)),
            _ => {}
        }

        let affected = columns.is_empty().then(|| conn.affected_rows());
        let mut notices = Vec::new();
        if !stopped && conn.get_warnings() > 0 {
            notices = conn
                .query_map(
                    "SHOW WARNINGS",
                    |(level, _code, message): (String, u32, String)| {
                        format!("{}: {message}", level.to_uppercase())
                    },
                )
                .await
                .map_err(metadata_error)?;
        }

        Ok(QuerySummary {
            elapsed_ms,
            column_count: columns.len(),
            row_count,
            affected,
            truncated,
            can_load_more: stopped,
            notices,
        })
    }

    pub async fn cancel(&self) -> Result<(), AppError> {
        // Koneksi utamanya sedang dipakai query, jadi perintah berhenti dikirim lewat koneksi baru.
        // Server mengabaikannya kalau koneksi utama sedang tidak menjalankan apa-apa.
        let error = |error| AppError::from_mysql(error, "");
        let mut conn = Conn::new(self.opts.clone()).await.map_err(error)?;
        conn.query_drop(format!("KILL QUERY {}", self.id))
            .await
            .map_err(error)?;
        conn.disconnect().await.map_err(error)
    }
}

async fn apply_one(conn: &mut Conn, change: &Change) -> Result<(), AppError> {
    conn.query_drop(&change.sql)
        .await
        .map_err(|error| AppError::from_mysql(error, &change.sql))?;
    // MySQL hanya menghitung baris yang nilainya benar-benar berubah. Baris yang cocok tapi isinya
    // sudah sama hanya terlihat dari info "Rows matched: 1  Changed: 0", di angka pertamanya.
    let matched = conn
        .info()
        .split(|c: char| !c.is_ascii_digit())
        .find_map(|number| number.parse().ok());
    check_single_row(change, matched.unwrap_or(conn.affected_rows()))
}

fn metadata_error(error: Error) -> AppError {
    AppError::from_mysql(error, "")
}

/// Perilakunya sama dengan PostgreSQL: `prefer` dan `require` mengenkripsi tanpa memeriksa
/// sertifikat, `verify-ca` memeriksa penerbitnya, `verify-full` juga memeriksa nama host.
fn ssl_opts(connection: &Connection) -> Result<Option<SslOpts>, AppError> {
    let mode = connection.ssl_mode;
    if mode == SslMode::Disable {
        return Ok(None);
    }
    let verify = matches!(mode, SslMode::VerifyCa | SslMode::VerifyFull);
    let ca = read_ca(connection)?.map(Into::into);
    Ok(Some(
        SslOpts::default()
            .with_danger_accept_invalid_certs(!verify)
            .with_danger_skip_domain_validation(mode != SslMode::VerifyFull)
            .with_root_certs(ca.into_iter().collect())
            // Lewat tunnel, alamat yang dihubungi 127.0.0.1. Sertifikat dicocokkan dengan nama aslinya.
            .with_danger_tls_hostname_override(Some(connection.host.clone())),
    ))
}

fn result_column(column: &Column) -> ResultColumn {
    use ColumnType::*;
    let flags = column.flags();
    let binary = column.character_set() == BINARY;
    let (name, numeric) = match column.column_type() {
        MYSQL_TYPE_TINY => ("tinyint", true),
        MYSQL_TYPE_SHORT => ("smallint", true),
        MYSQL_TYPE_INT24 => ("mediumint", true),
        MYSQL_TYPE_LONG => ("int", true),
        MYSQL_TYPE_LONGLONG => ("bigint", true),
        MYSQL_TYPE_FLOAT => ("float", true),
        MYSQL_TYPE_DOUBLE => ("double", true),
        MYSQL_TYPE_DECIMAL | MYSQL_TYPE_NEWDECIMAL => ("decimal", true),
        MYSQL_TYPE_BIT => ("bit", true),
        MYSQL_TYPE_YEAR => ("year", false),
        MYSQL_TYPE_DATE | MYSQL_TYPE_NEWDATE => ("date", false),
        MYSQL_TYPE_TIME | MYSQL_TYPE_TIME2 => ("time", false),
        MYSQL_TYPE_DATETIME | MYSQL_TYPE_DATETIME2 => ("datetime", false),
        MYSQL_TYPE_TIMESTAMP | MYSQL_TYPE_TIMESTAMP2 => ("timestamp", false),
        MYSQL_TYPE_JSON => ("json", false),
        MYSQL_TYPE_GEOMETRY => ("geometry", false),
        MYSQL_TYPE_VECTOR => ("vector", false),
        // enum dan set dikirim sebagai string, dan hanya bisa dikenali dari flag-nya.
        _ if flags.contains(ColumnFlags::ENUM_FLAG) => ("enum", false),
        _ if flags.contains(ColumnFlags::SET_FLAG) => ("set", false),
        MYSQL_TYPE_STRING if binary => ("binary", false),
        MYSQL_TYPE_STRING => ("char", false),
        MYSQL_TYPE_VARCHAR | MYSQL_TYPE_VAR_STRING if binary => ("varbinary", false),
        MYSQL_TYPE_VARCHAR | MYSQL_TYPE_VAR_STRING => ("varchar", false),
        MYSQL_TYPE_BLOB | MYSQL_TYPE_TINY_BLOB | MYSQL_TYPE_MEDIUM_BLOB | MYSQL_TYPE_LONG_BLOB => {
            (if binary { "blob" } else { "text" }, false)
        }
        _ => ("", false),
    };
    let unsigned = numeric
        && column.column_type() != MYSQL_TYPE_BIT
        && flags.contains(ColumnFlags::UNSIGNED_FLAG);
    ResultColumn {
        name: column.name_str().into_owned(),
        type_name: format!("{name}{}", if unsigned { " unsigned" } else { "" }),
        numeric,
    }
}

/// Data biner yang bukan teks ditampilkan sebagai heksadesimal, bentuk yang juga bisa ditulis di SQL.
fn to_text(value: Value, column: &Column) -> Option<String> {
    let bytes = match value {
        Value::NULL => return None,
        Value::Bytes(bytes) => bytes,
        other => return Some(other.as_sql(true)),
    };
    if column.column_type() == ColumnType::MYSQL_TYPE_BIT {
        let number = bytes.iter().fold(0u64, |n, byte| n << 8 | u64::from(*byte));
        return Some(number.to_string());
    }
    let hex = |bytes: &[u8]| {
        let digits: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
        format!("0x{digits}")
    };
    let binary = column.character_set() == BINARY;
    Some(match String::from_utf8(bytes) {
        Ok(text) if binary && text.contains(|c: char| c.is_control() && !c.is_whitespace()) => {
            hex(text.as_bytes())
        }
        Ok(text) => text,
        Err(error) => hex(error.as_bytes()),
    })
}
