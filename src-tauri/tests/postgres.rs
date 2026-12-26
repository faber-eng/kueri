//! Tes terhadap server PostgreSQL sungguhan. Cara menjalankannya ada di README.
//! Setiap tes memakai schema atau tabel sementara, jadi database-nya tidak berubah.

use kueri_lib::db::{Access, Session};
use kueri_lib::error::ErrorKind;
use kueri_lib::export::{Format, Options, stream};
use kueri_lib::model::*;
use std::sync::Arc;
use std::time::{Duration, Instant};

fn env(name: &str, default: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| default.to_string())
}

fn connection() -> Connection {
    Connection {
        id: String::new(),
        name: "tes".into(),
        engine: Engine::Postgres,
        host: env("KUERI_TEST_HOST", "localhost"),
        port: env("KUERI_TEST_PORT", "5432").parse().unwrap(),
        user: env("KUERI_TEST_USER", "postgres"),
        database: env("KUERI_TEST_DB", "postgres"),
        databases: None,
        ssl_mode: SslMode::Prefer,
        ca_path: None,
        environment: Environment::Lokal,
        read_only: false,
        ssh: None,
    }
}

async fn session() -> Session {
    connect(&connection()).await.unwrap()
}

async fn connect(connection: &Connection) -> Result<Session, kueri_lib::error::AppError> {
    let password = std::env::var("KUERI_TEST_PASSWORD").ok();
    let access = Access {
        password,
        ..Default::default()
    };
    Session::connect(connection, &access).await
}

async fn run(
    session: &Session,
    sql: &str,
    limit: usize,
) -> (Vec<ResultColumn>, Vec<Row>, QuerySummary) {
    let (mut columns, mut rows) = (Vec::new(), Vec::new());
    let summary = session
        .run(sql, limit, false, |event| match event {
            QueryEvent::Columns { columns: c } => columns = c,
            QueryEvent::Rows { rows: r } => rows.extend(r),
        })
        .await
        .unwrap();
    (columns, rows, summary)
}

async fn error(session: &Session, sql: &str) -> kueri_lib::error::AppError {
    session.run(sql, 500, false, |_| {}).await.unwrap_err()
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn nilai_tidak_kehilangan_presisi() {
    let sql = "SELECT 9223372036854775807::bigint AS besar, 0.10::numeric(12,2) AS uang,
               '2026-12-25 09:10:11.123456'::timestamp AS waktu, NULL::text AS kosong, '' AS hampa,
               ARRAY[1,2] AS daftar, '{\"a\": 1}'::jsonb AS json";
    let (columns, rows, summary) = run(&session().await, sql, 500).await;
    let row: Vec<Option<&str>> = rows[0].iter().map(Option::as_deref).collect();
    assert_eq!(
        row,
        [
            Some("9223372036854775807"),
            Some("0.10"),
            Some("2026-12-25 09:10:11.123456"),
            None,
            Some(""),
            Some("{1,2}"),
            Some("{\"a\": 1}")
        ]
    );
    assert_eq!(
        (columns[0].type_name.as_str(), columns[0].numeric),
        ("bigint", true)
    );
    assert_eq!((summary.row_count, summary.truncated), (1, false));
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn hasil_besar_dipotong_dan_session_tetap_bisa_dipakai() {
    let session = session().await;
    let started = Instant::now();
    let (_, rows, summary) = run(&session, "SELECT * FROM generate_series(1, 50000000)", 500).await;
    assert_eq!(rows.len(), 500);
    assert!(summary.truncated && summary.can_load_more);
    assert!(
        started.elapsed() < Duration::from_secs(10),
        "sisa baris seharusnya tidak diambil semua"
    );
    assert_eq!(
        run(&session, "SELECT 1", 500).await.1,
        vec![vec![Some("1".to_string())]]
    );
    // Tepat di batas berarti tidak terpotong.
    assert!(
        !run(&session, "SELECT * FROM generate_series(1, 500)", 500)
            .await
            .2
            .truncated
    );
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn insert_returning_yang_terpotong_tetap_tersimpan() {
    let session = session().await;
    run(&session, "CREATE TEMP TABLE t (id int)", 500).await;
    let (_, rows, summary) = run(
        &session,
        "INSERT INTO t SELECT * FROM generate_series(1, 1200) RETURNING id",
        500,
    )
    .await;
    assert_eq!(
        (rows.len(), summary.truncated, summary.can_load_more),
        (500, true, false)
    );
    assert_eq!(summary.affected, Some(1200));
    assert_eq!(
        run(&session, "SELECT count(*) FROM t", 500).await.1[0][0].as_deref(),
        Some("1200")
    );
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn hasil_terpotong_tidak_menggagalkan_transaksi() {
    let session = session().await;
    run(&session, "BEGIN", 500).await;
    run(&session, "CREATE TEMP TABLE t AS SELECT 7 AS n", 500).await;
    assert!(
        run(&session, "SELECT * FROM generate_series(1, 5000)", 500)
            .await
            .2
            .truncated
    );
    assert_eq!(
        run(&session, "SELECT n FROM t", 500).await.1[0][0].as_deref(),
        Some("7")
    );
    run(&session, "ROLLBACK", 500).await;
    assert_eq!(
        error(&session, "SELECT n FROM t").await.code.as_deref(),
        Some("42P01")
    );
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn cancel_menghentikan_query() {
    let session = Arc::new(session().await);
    let running = session.clone();
    let task =
        tokio::spawn(async move { running.run("SELECT pg_sleep(30)", 500, false, |_| {}).await });
    tokio::time::sleep(Duration::from_millis(400)).await;
    // Session yang sibuk menolak query kedua, bukan mengantrekannya diam-diam.
    assert_eq!(error(&session, "SELECT 1").await.kind, ErrorKind::App);
    let started = Instant::now();
    session.cancel().await.unwrap();
    assert_eq!(task.await.unwrap().unwrap_err().kind, ErrorKind::Cancelled);
    assert!(started.elapsed() < Duration::from_secs(5));
    assert_eq!(run(&session, "SELECT 1", 500).await.2.row_count, 1);
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn error_menyebut_posisi() {
    let sql = "SELECT totl FROM (SELECT 1 AS total) t";
    let error = error(&session().await, sql).await;
    assert_eq!(error.kind, ErrorKind::Database);
    assert_eq!(error.position, Some(7));
    assert!(error.message.contains("totl"));
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn notice_ikut_dikirim() {
    let (columns, _, summary) = run(
        &session().await,
        "DO $$ BEGIN RAISE NOTICE 'halo; dunia'; END $$",
        500,
    )
    .await;
    assert!(columns.is_empty());
    assert_eq!(summary.notices, ["NOTICE: halo; dunia"]);
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn read_only_ditegakkan_server() {
    let session = connect(&Connection {
        read_only: true,
        ..connection()
    })
    .await
    .unwrap();
    let error = error(&session, "CREATE TABLE seharusnya_gagal (id int)").await;
    assert_eq!(error.code.as_deref(), Some("25006"));
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn port_salah_menghasilkan_error_koneksi() {
    let error = connect(&Connection {
        port: 1,
        ..connection()
    })
    .await
    .err()
    .unwrap();
    assert_eq!(error.kind, ErrorKind::Connection);
    assert!(
        error.message.to_lowercase().contains("refused"),
        "{}",
        error.message
    );
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn struktur_tabel_terbaca() {
    let session = session().await;
    let schema = "kueri_tes_struktur";
    run(
        &session,
        &format!("DROP SCHEMA IF EXISTS {schema} CASCADE"),
        1,
    )
    .await;
    run(&session, &format!("CREATE SCHEMA {schema}"), 1).await;
    for sql in [
        "CREATE TABLE {s}.induk (id bigint PRIMARY KEY, nama varchar(40) NOT NULL UNIQUE)",
        "CREATE TABLE {s}.\"Anak Aneh\" (id int PRIMARY KEY, induk_id bigint REFERENCES {s}.induk, total numeric(12,2))",
        "CREATE VIEW {s}.ringkas AS SELECT id FROM {s}.induk",
    ] {
        run(&session, &sql.replace("{s}", schema), 1).await;
    }

    assert!(
        session
            .schemas()
            .await
            .unwrap()
            .contains(&schema.to_string())
    );
    let relations = session.relations(schema).await.unwrap();
    let names: Vec<_> = relations
        .iter()
        .map(|r| (r.name.as_str(), r.kind))
        .collect();
    assert_eq!(names.last(), Some(&("ringkas", RelationKind::View)));
    assert_eq!(names.len(), 3);

    let details = session.table_details(schema, "Anak Aneh").await.unwrap();
    assert_eq!(details.columns[2].type_name, "numeric(12,2)");
    assert!(details.columns[0].primary_key && details.columns[1].foreign_key);
    assert!(
        details
            .keys
            .iter()
            .any(|key| key.foreign && key.definition.contains("REFERENCES"))
    );
    assert_eq!(details.indexes.len(), 1);
    run(&session, &format!("DROP SCHEMA {schema} CASCADE"), 1).await;
}

/// KUERI_TEST_CA berisi file sertifikat milik server tes.
#[tokio::test]
#[ignore = "butuh server PostgreSQL dengan SSL"]
async fn sertifikat_diperiksa_sesuai_mode_ssl() {
    let Ok(ca) = std::env::var("KUERI_TEST_CA") else {
        eprintln!("dilewati: KUERI_TEST_CA belum diisi");
        return;
    };
    let with = |ssl_mode, ca_path: Option<&str>, host: &str| Connection {
        ssl_mode,
        ca_path: ca_path.map(str::to_string),
        host: host.into(),
        ..connection()
    };
    let session = connect(&with(SslMode::Require, None, "localhost"))
        .await
        .unwrap();
    let ssl = "SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()";
    assert_eq!(run(&session, ssl, 1).await.1[0][0].as_deref(), Some("t"));

    // Sertifikat buatan sendiri ditolak, kecuali penerbitnya dipercaya.
    assert!(
        connect(&with(SslMode::VerifyFull, None, "localhost"))
            .await
            .is_err()
    );
    connect(&with(SslMode::VerifyFull, Some(&ca), "localhost"))
        .await
        .unwrap();
    // Nama host di sertifikat adalah localhost, bukan 127.0.0.1.
    assert!(
        connect(&with(SslMode::VerifyFull, Some(&ca), "127.0.0.1"))
            .await
            .is_err()
    );
    connect(&with(SslMode::VerifyCa, Some(&ca), "127.0.0.1"))
        .await
        .unwrap();
}

/// Jalankan dalam mode manual, seperti console yang transaksinya diatur ke Manual.
async fn manual(
    session: &Session,
    sql: &str,
) -> Result<(Vec<Row>, QuerySummary), kueri_lib::error::AppError> {
    let mut rows = Vec::new();
    let summary = session
        .run(sql, 500, true, |event| {
            if let QueryEvent::Rows { rows: r } = event {
                rows.extend(r);
            }
        })
        .await?;
    Ok((rows, summary))
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn mode_manual_menunggu_commit() {
    use TransactionState::{Failed, None as Closed, Open};
    let (session, other) = (session().await, session().await);
    run(&session, "DROP TABLE IF EXISTS kueri_tes_manual", 1).await;
    run(
        &session,
        "CREATE TABLE kueri_tes_manual (id int PRIMARY KEY)",
        1,
    )
    .await;
    let count = async || {
        run(&other, "SELECT count(*) FROM kueri_tes_manual", 1)
            .await
            .1[0][0]
            .clone()
            .unwrap()
    };

    manual(&session, "INSERT INTO kueri_tes_manual VALUES (1)")
        .await
        .unwrap();
    assert_eq!((session.transaction(), count().await.as_str()), (Open, "0"));

    // Hasil besar dibaca lewat cursor: cepat, dan transaksinya tetap utuh.
    let started = Instant::now();
    let (rows, summary) = manual(
        &session,
        "SELECT g FROM generate_series(1, 50000000) g -- akhir",
    )
    .await
    .unwrap();
    assert!(rows.len() == 500 && summary.truncated && summary.can_load_more);
    assert!(started.elapsed() < Duration::from_secs(10));
    for sql in [
        "VALUES (1), (2)",
        "TABLE kueri_tes_manual",
        "SHOW work_mem",
        "WITH x AS (SELECT 1) SELECT * FROM x",
    ] {
        assert!(!manual(&session, sql).await.unwrap().1.truncated, "{sql}");
    }
    assert_eq!(session.transaction(), Open);
    session.end_transaction(true).await.unwrap();
    assert_eq!(
        (session.transaction(), count().await.as_str()),
        (Closed, "1")
    );

    // Satu statement gagal: commit ditolak, rollback membersihkan.
    manual(&session, "DELETE FROM kueri_tes_manual")
        .await
        .unwrap();
    assert!(manual(&session, "SELECT salah").await.is_err());
    assert_eq!(session.transaction(), Failed);
    assert!(session.end_transaction(true).await.is_err());
    session.end_transaction(false).await.unwrap();
    assert_eq!(
        (session.transaction(), count().await.as_str()),
        (Closed, "1")
    );

    // Savepoint bisa memulihkan transaksi yang gagal.
    manual(&session, "INSERT INTO kueri_tes_manual VALUES (2)")
        .await
        .unwrap();
    manual(&session, "SAVEPOINT a").await.unwrap();
    assert!(
        manual(&session, "INSERT INTO kueri_tes_manual VALUES (2)")
            .await
            .is_err()
    );
    manual(&session, "ROLLBACK TO a").await.unwrap();
    assert_eq!(session.transaction(), Open);
    // COMMIT yang diketik setelah gagal sebenarnya rollback, dan itu harus diberitahukan.
    assert!(manual(&session, "SELECT 1/0").await.is_err());
    let summary = manual(&session, "COMMIT").await.unwrap().1;
    assert!(
        summary.notices.iter().any(|n| n.contains("di-rollback")),
        "{summary:?}"
    );
    assert_eq!(
        (session.transaction(), count().await.as_str()),
        (Closed, "1")
    );

    // Statement pertama yang gagal tidak meninggalkan transaksi terbuka.
    assert!(manual(&session, "VACUUM kueri_tes_manual").await.is_err());
    assert_eq!(session.transaction(), Closed);
    run(&session, "DROP TABLE kueri_tes_manual", 1).await;
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn commit_yang_ditolak_mengakhiri_transaksi() {
    let session = session().await;
    run(&session, "CREATE TEMP TABLE induk (id int PRIMARY KEY)", 1).await;
    run(
        &session,
        "CREATE TEMP TABLE anak (id int REFERENCES induk DEFERRABLE INITIALLY DEFERRED)",
        1,
    )
    .await;
    manual(&session, "INSERT INTO anak VALUES (9)")
        .await
        .unwrap();
    let error = session.end_transaction(true).await.unwrap_err();
    assert_eq!(error.code.as_deref(), Some("23503"));
    assert_eq!(session.transaction(), TransactionState::None);
}

fn change(sql: &str) -> Change {
    Change {
        sql: sql.into(),
        single_row: !sql.starts_with("INSERT"),
    }
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn perubahan_dijalankan_dalam_satu_transaksi() {
    let session = session().await;
    run(&session, "DROP TABLE IF EXISTS kueri_tes_ubah", 1).await;
    run(
        &session,
        "CREATE TABLE kueri_tes_ubah (id int PRIMARY KEY, a text CHECK (a <> 'x'))",
        1,
    )
    .await;
    run(
        &session,
        "INSERT INTO kueri_tes_ubah VALUES (1, 'a'), (2, 'b')",
        1,
    )
    .await;
    let isi = async || {
        let sql =
            "SELECT string_agg(id || ':' || coalesce(a, '-'), ',' ORDER BY id) FROM kueri_tes_ubah";
        run(&session, sql, 1).await.1[0][0].clone().unwrap()
    };

    let changes = [
        change("DELETE FROM kueri_tes_ubah WHERE id = 1"),
        change(r"UPDATE kueri_tes_ubah SET a = 'c:\d''e' WHERE id = 2"),
        change("INSERT INTO kueri_tes_ubah (id) VALUES (3)"),
    ];
    // Pengaturan lama yang membaca backslash sebagai escape tidak boleh merusak isi string.
    run(&session, "SET standard_conforming_strings = off", 1).await;
    session.apply(&changes).await.unwrap();
    assert_eq!(isi().await, r"2:c:\d'e,3:-");

    // Kegagalan di tengah membatalkan yang sudah jalan, dan menyebut penyebabnya.
    for (sql, message) in [
        (
            "UPDATE kueri_tes_ubah SET a = 'x' WHERE id = 3",
            "violates check",
        ),
        (
            "UPDATE kueri_tes_ubah SET a = 'y' WHERE id = 99",
            "tidak ditemukan",
        ),
        ("UPDATE kueri_tes_ubah SET a = 'y'", "mengenai 3 baris"),
    ] {
        let error = session
            .apply(&[
                change("INSERT INTO kueri_tes_ubah (id) VALUES (4)"),
                change(sql),
            ])
            .await
            .unwrap_err();
        assert!(error.message.contains(message), "{error:?}");
        assert!(error.detail.unwrap().contains(sql));
        assert_eq!(isi().await, r"2:c:\d'e,3:-");
    }
    run(&session, "DROP TABLE kueri_tes_ubah", 1).await;
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn kolom_otomatis_dikenali() {
    let session = session().await;
    run(&session, "DROP TABLE IF EXISTS kueri_tes_otomatis", 1).await;
    let sql = "CREATE TABLE kueri_tes_otomatis (a int GENERATED ALWAYS AS IDENTITY,
        b int GENERATED BY DEFAULT AS IDENTITY, c int DEFAULT 5, d int, e int GENERATED ALWAYS AS (d * 2) STORED)";
    run(&session, sql, 1).await;
    let details = session
        .table_details("public", "kueri_tes_otomatis")
        .await
        .unwrap();
    let flags: Vec<_> = details
        .columns
        .iter()
        .map(|c| (c.generated, c.has_default))
        .collect();
    assert_eq!(
        flags,
        [
            (true, true),
            (false, true),
            (false, true),
            (false, false),
            (true, true)
        ]
    );
    run(&session, "DROP TABLE kueri_tes_otomatis", 1).await;
}

/// Ringkas jadi teks: nama tabel, lalu kolomnya dengan tanda * untuk primary key dan > untuk foreign key.
async fn katalog(session: &Session, schema: &str) -> Vec<String> {
    let tables = session.catalog(schema).await.unwrap();
    tables
        .iter()
        .map(|table| {
            let columns: Vec<_> = table
                .columns
                .iter()
                .map(|c| {
                    let key = if c.primary_key { "*" } else { "" };
                    let link = if c.foreign_key { ">" } else { "" };
                    format!("{key}{link}{} {}", c.name, c.type_name)
                })
                .collect();
            format!("{:?} {}({})", table.kind, table.name, columns.join(", "))
        })
        .collect()
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn katalog_satu_schema_terbaca() {
    let session = session().await;
    run(
        &session,
        "DROP SCHEMA IF EXISTS kueri_tes_katalog CASCADE",
        1,
    )
    .await;
    for sql in [
        "CREATE SCHEMA kueri_tes_katalog",
        "CREATE TABLE kueri_tes_katalog.a (id int PRIMARY KEY, buang int, \"Nama\" varchar(9))",
        "ALTER TABLE kueri_tes_katalog.a DROP COLUMN buang",
        "CREATE TABLE kueri_tes_katalog.b (x int, a_id int REFERENCES kueri_tes_katalog.a, PRIMARY KEY (x, a_id))",
        "CREATE VIEW kueri_tes_katalog.c AS SELECT x FROM kueri_tes_katalog.b",
        "CREATE TABLE kueri_tes_katalog.kosong ()",
    ] {
        run(&session, sql, 1).await;
    }
    assert_eq!(
        katalog(&session, "kueri_tes_katalog").await,
        [
            "Table a(*id integer, Nama varchar(9))",
            "Table b(*x integer, *>a_id integer)",
            "View c(x integer)",
            "Table kosong()",
        ]
    );
    run(&session, "DROP SCHEMA kueri_tes_katalog CASCADE", 1).await;
}

struct Broken(usize);

impl std::io::Write for Broken {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if self.0 < bytes.len() {
            return Err(std::io::Error::other("disk penuh"));
        }
        self.0 -= bytes.len();
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn options(format: Format, insert: &str) -> Options {
    Options {
        format,
        delimiter: ',',
        insert: insert.into(),
        engine: Engine::Postgres,
    }
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn export_sql_bisa_dijalankan_lagi() {
    let session = session().await;
    for sql in [
        "CREATE TEMP TABLE asal (id bigint, n numeric, f float8, b boolean, j jsonb, d bytea, t text, w timestamptz, a int[])",
        "INSERT INTO asal VALUES (9007199254740993, 1.10, 0.1, true, '{\"a\": \"b''c\"}', '\\xff00', E'it''s \\\\ \n baru', now(), '{1,2}'),
            (NULL, 'NaN', '-Infinity', NULL, NULL, '', '', NULL, '{}')",
        "CREATE TEMP TABLE salinan (LIKE asal)",
    ] {
        run(&session, sql, 1).await;
    }
    let sql = options(Format::Sql, "INSERT INTO salinan VALUES");
    let (bytes, count) = stream(Vec::new(), &session, "SELECT * FROM asal", sql, |_| {})
        .await
        .unwrap();
    assert_eq!(count, 2);
    for statement in String::from_utf8(bytes).unwrap().split_terminator(";\n") {
        run(&session, statement, 1).await;
    }
    let same = "SELECT count(*) FROM (SELECT x1::text FROM asal x1 INTERSECT ALL SELECT x2::text FROM salinan x2) x";
    assert_eq!(run(&session, same, 1).await.1[0][0].as_deref(), Some("2"));
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn export_besar_dan_yang_gagal() {
    let session = session().await;
    let csv = || options(Format::Csv, "");
    let mut progress = 0;
    let big = "SELECT g, 'teks ' || g FROM generate_series(1, 200000) g";
    let (_, count) = stream(std::io::sink(), &session, big, csv(), |n| progress = n)
        .await
        .unwrap();
    assert_eq!((count, progress), (200_000, 200_000));

    // Disk penuh menghentikan query, dan session-nya tetap bisa dipakai.
    let started = Instant::now();
    let endless = "SELECT generate_series(1, 2000000000)";
    let error = stream(Broken(100_000), &session, endless, csv(), |_| {}).await;
    assert!(error.err().unwrap().message.contains("disk penuh"));
    assert!(started.elapsed() < Duration::from_secs(5));
    assert_eq!(run(&session, "SELECT 1", 1).await.1.len(), 1);

    let error = stream(Vec::new(), &session, "SELECT salah", csv(), |_| {}).await;
    assert_eq!(error.err().unwrap().kind, ErrorKind::Database);
    let error = stream(Vec::new(), &session, "SET work_mem = '4MB'", csv(), |_| {}).await;
    assert!(
        error
            .err()
            .unwrap()
            .message
            .contains("tidak menghasilkan baris")
    );
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn foreign_key_dan_ddl() {
    let session = session().await;
    let schema = "Kueri Tes DDL";
    let setup = format!(
        "DROP SCHEMA IF EXISTS \"{schema}\" CASCADE; CREATE SCHEMA \"{schema}\"; SET search_path = \"{schema}\";
         CREATE TABLE toko (kota text, nomor int, PRIMARY KEY (nomor, kota));
         CREATE TABLE \"Order\" (
            id serial PRIMARY KEY, urut bigint GENERATED ALWAYS AS IDENTITY, nomor int, kota text COLLATE \"C\",
            induk int REFERENCES \"Order\" ON DELETE CASCADE, harga numeric(12,2) NOT NULL DEFAULT 1.5 CHECK (harga > 0),
            pajak numeric GENERATED ALWAYS AS (harga * 0.1) STORED, status varchar(20) DEFAULT 'it''s', UNIQUE (nomor),
            FOREIGN KEY (kota, nomor) REFERENCES toko (kota, nomor));
         CREATE INDEX status_idx ON \"Order\" (lower(status)) WHERE status IS NOT NULL;
         COMMENT ON TABLE \"Order\" IS 'pesanan''nya'; COMMENT ON COLUMN \"Order\".harga IS 'rupiah';
         CREATE VIEW mahal AS SELECT id, harga FROM \"Order\" WHERE harga > 100;
         CREATE MATERIALIZED VIEW ringkas AS SELECT count(*) AS n FROM \"Order\"; CREATE UNIQUE INDEX ringkas_n ON ringkas (n);
         CREATE TABLE log (waktu date NOT NULL, isi text) PARTITION BY RANGE (waktu);
         CREATE TABLE log_2026 PARTITION OF log FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
         CREATE TABLE kosong ()"
    );
    for sql in setup.split(";\n").flat_map(|part| part.split("; ")) {
        run(&session, sql, 1).await;
    }

    let keys = session.foreign_keys(schema, Some("Order")).await.unwrap();
    assert_eq!(keys.len(), 2, "{keys:?}");
    let shop = keys.iter().find(|key| key.target_table == "toko").unwrap();
    // Urutannya mengikuti pasangan kolom, bukan urutan kolom di primary key.
    assert_eq!(shop.columns, ["kota", "nomor"]);
    assert_eq!(shop.target_columns, ["kota", "nomor"]);
    assert_eq!(
        session.foreign_keys(schema, Some("toko")).await.unwrap(),
        std::slice::from_ref(shop)
    );
    assert_eq!(session.foreign_keys(schema, None).await.unwrap(), keys);

    // Bukti terbaik: DDL-nya dijalankan ulang, lalu hasilnya harus sama persis.
    run(&session, "SET search_path = pg_catalog", 1).await;
    let names = ["toko", "Order", "mahal", "ringkas", "log", "kosong"];
    let mut before = Vec::new();
    for name in names {
        before.push(session.ddl(schema, name).await.unwrap());
    }
    println!("{}", before.join("\n"));
    assert!(before[1].contains("id serial NOT NULL"), "{}", before[1]);
    assert!(before[4].contains("PARTITION BY RANGE (waktu)"));
    run(&session, &format!("DROP SCHEMA \"{schema}\" CASCADE"), 1).await;
    run(&session, &format!("CREATE SCHEMA \"{schema}\""), 1).await;
    for sql in before.iter().flat_map(|ddl| ddl.split(";\n")) {
        if !sql.trim().is_empty() {
            run(&session, sql, 1).await;
        }
    }
    for (name, ddl) in names.iter().zip(&before) {
        assert_eq!(&session.ddl(schema, name).await.unwrap(), ddl);
    }
    let error = session.ddl(schema, "tidak_ada").await.unwrap_err();
    assert!(error.message.contains("tidak ditemukan"));
    run(&session, &format!("DROP SCHEMA \"{schema}\" CASCADE"), 1).await;
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn rencana_query_tidak_mengubah_data() {
    let session = session().await;
    run(&session, "CREATE TEMP TABLE kueri_rencana (a int)", 1).await;
    run(&session, "INSERT INTO kueri_rencana VALUES (1), (2)", 1).await;

    let plan = session
        .explain("SELECT * FROM kueri_rencana", false)
        .await
        .unwrap();
    assert!(
        plan.text.contains("\"Node Type\"") && plan.can_analyze,
        "{}",
        plan.text
    );
    let measured = session
        .explain("SELECT * FROM kueri_rencana", true)
        .await
        .unwrap();
    assert!(
        measured.text.to_lowercase().contains("actual"),
        "{}",
        measured.text
    );

    let delete = "DELETE FROM kueri_rencana WHERE a = 1";
    assert!(!session.explain(delete, false).await.unwrap().can_analyze);
    assert_eq!(
        session.explain(delete, true).await.unwrap_err().kind,
        ErrorKind::App
    );
    let count = run(&session, "SELECT count(*) FROM kueri_rencana", 1)
        .await
        .1;
    assert_eq!(count[0][0].as_deref(), Some("2"));

    // Posisi error dihitung dari awal query, bukan dari awal EXPLAIN.
    let error = session
        .explain("SELECT salah FROM kueri_rencana", false)
        .await
        .unwrap_err();
    assert_eq!(error.position, Some(7), "{error:?}");
    assert_eq!(session.transaction(), TransactionState::None);
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn pengukuran_bisa_dibatalkan() {
    let session = Arc::new(session().await);
    let other = session.clone();
    let measuring = tokio::spawn(async move {
        other
            .explain("SELECT count(*) FROM generate_series(1, 2000000000)", true)
            .await
    });
    tokio::time::sleep(Duration::from_millis(400)).await;
    session.cancel().await.unwrap();
    let error = measuring.await.unwrap().unwrap_err();
    assert_eq!(error.kind, ErrorKind::Cancelled);
    // Pembatalan yang lama tidak ikut membatalkan pengukuran berikutnya.
    session.explain("SELECT 1", true).await.unwrap();
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn import_csv_masuk_semua_atau_tidak_sama_sekali() {
    use kueri_lib::import::{Empty, Options as Import, Target, import};
    let session = Arc::new(session().await);
    run(&session, "DROP TABLE IF EXISTS kueri_tes_import", 1).await;
    run(&session, "CREATE TABLE kueri_tes_import (id bigint PRIMARY KEY, nama text, harga decimal(12,2) DEFAULT 5)", 1).await;
    let path = std::env::temp_dir().join("kueri-tes-import-postgres.csv");
    let column = |name: &str, numeric| ResultColumn {
        name: name.into(),
        type_name: "text".into(),
        numeric,
    };
    let options = |empty| Import {
        delimiter: ',',
        header: true,
        empty,
        insert: "INSERT INTO kueri_tes_import (id, nama, harga) VALUES".into(),
        engine: Engine::Postgres,
        // Urutannya di file berbeda dari urutan di tabel.
        targets: vec![
            Target {
                index: 2,
                column: column("id", true),
            },
            Target {
                index: 0,
                column: column("nama", false),
            },
            Target {
                index: 1,
                column: column("harga", true),
            },
        ],
    };
    let count = async || {
        run(&session, "SELECT count(*) FROM kueri_tes_import", 1)
            .await
            .1[0][0]
            .clone()
            .unwrap()
    };

    // Export lalu import harus menghasilkan isi yang sama persis.
    std::fs::write(
        &path,
        "nama,harga,id\n\"it's \\ \"\"x\"\"\nbaris dua\",1.50,9007199254740993\n,,2\n\"\",7,3\n",
    )
    .unwrap();
    assert_eq!(
        import(&path, &session, &options(Empty::Null), |_| {})
            .await
            .unwrap(),
        3
    );
    let query = "SELECT nama, harga, id FROM kueri_tes_import ORDER BY harga IS NULL, harga";
    let rows = run(&session, query, 10).await.1;
    let text = |value: &str| Some(value.to_string());
    assert_eq!(
        rows[0],
        [
            text("it's \\ \"x\"\nbaris dua"),
            text("1.50"),
            text("9007199254740993")
        ]
    );
    assert_eq!(rows[1], [text(""), text("7.00"), text("3")]);
    assert_eq!(rows[2], [None, None, text("2")]);

    std::fs::write(&path, "nama,harga,id\n,,4\n").unwrap();
    import(&path, &session, &options(Empty::Default), |_| {})
        .await
        .unwrap();
    assert_eq!(
        run(
            &session,
            "SELECT harga FROM kueri_tes_import WHERE id = 4",
            1
        )
        .await
        .1[0][0]
            .as_deref(),
        Some("5.00")
    );

    // Baris ke-250 salah: 100 baris pertama yang sudah terkirim ikut dibatalkan.
    let mut file = String::from("nama,harga,id\n");
    for id in 1000..1500 {
        file += &format!("n{id},{},{id}\n", if id == 1248 { "abc" } else { "1" });
    }
    std::fs::write(&path, &file).unwrap();
    let error = import(&path, &session, &options(Empty::Null), |_| {})
        .await
        .unwrap_err();
    assert!(
        error
            .detail
            .as_deref()
            .unwrap_or("")
            .contains("antara baris 202 dan 301"),
        "{error:?}"
    );
    assert_eq!(count().await, "4");

    // Dibatalkan di tengah jalan.
    let mut file = String::from("nama,harga,id\n");
    for id in 1000..400_000 {
        file += &format!("n{id},1,{id}\n");
    }
    std::fs::write(&path, &file).unwrap();
    let (other, target, all) = (session.clone(), path.clone(), options(Empty::Null));
    let importing = tokio::spawn(async move { import(&target, &other, &all, |_| {}).await });
    tokio::time::sleep(Duration::from_millis(150)).await;
    session.cancel().await.unwrap();
    assert_eq!(
        importing.await.unwrap().unwrap_err().kind,
        ErrorKind::Cancelled
    );
    assert_eq!(count().await, "4");

    // Dan yang tidak dibatalkan selesai dengan cepat.
    let started = Instant::now();
    let total = import(&path, &session, &options(Empty::Null), |_| {})
        .await
        .unwrap();
    println!("{total} baris dalam {:?}", started.elapsed());
    assert_eq!(count().await, "399004");
    std::fs::remove_file(&path).unwrap();
    run(&session, "DROP TABLE kueri_tes_import", 1).await;
}

#[tokio::test]
#[ignore = "butuh server PostgreSQL"]
async fn database_lain_di_server_yang_sama() {
    let session = session().await;
    run(&session, "DROP DATABASE IF EXISTS kueri_tes_lain", 1).await;
    run(&session, "CREATE DATABASE kueri_tes_lain", 1).await;
    let names = session.databases().await.unwrap();
    assert!(names.contains(&connection().database), "{names:?}");
    assert!(names.contains(&"kueri_tes_lain".to_string()), "{names:?}");
    // Template tidak ditawarkan.
    assert!(!names.iter().any(|name| name.starts_with("template")));

    let target = Connection {
        database: "kueri_tes_lain".into(),
        ..connection()
    };
    let other = connect(&target).await.unwrap();
    let (_, rows, _) = run(&other, "SELECT current_database()", 1).await;
    assert_eq!(rows[0][0].as_deref(), Some("kueri_tes_lain"));
    assert_eq!(other.databases().await.unwrap(), names);
    drop(other);
    run(&session, "DROP DATABASE kueri_tes_lain WITH (FORCE)", 1).await;
}
