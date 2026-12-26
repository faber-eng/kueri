//! Tes terhadap server MySQL sungguhan. Cara menjalankannya ada di README.
//! Tiap tes membuat lalu menghapus databasenya sendiri, dengan nama berawalan kueri_tes_.

use kueri_lib::db::{Access, Session};
use kueri_lib::error::{AppError, ErrorKind};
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
        engine: Engine::Mysql,
        host: env("KUERI_TEST_MYSQL_HOST", "127.0.0.1"),
        port: env("KUERI_TEST_MYSQL_PORT", "3306").parse().unwrap(),
        user: env("KUERI_TEST_MYSQL_USER", "root"),
        database: String::new(),
        databases: None,
        ssl_mode: SslMode::Prefer,
        ca_path: None,
        environment: Environment::Lokal,
        read_only: false,
        ssh: None,
    }
}

async fn connect(connection: &Connection) -> Result<Session, AppError> {
    let password = std::env::var("KUERI_TEST_MYSQL_PASSWORD").ok();
    let access = Access {
        password,
        ..Default::default()
    };
    Session::connect(connection, &access).await
}

async fn session() -> Session {
    connect(&connection()).await.unwrap()
}

/// Database kosong untuk satu tes, langsung dipakai oleh session-nya.
async fn session_with_database(name: &str) -> Session {
    let session = session().await;
    exec(&session, &format!("DROP DATABASE IF EXISTS {name}")).await;
    exec(&session, &format!("CREATE DATABASE {name}")).await;
    exec(&session, &format!("USE {name}")).await;
    session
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
        .unwrap_or_else(|error| panic!("{sql}: {error:?}"));
    (columns, rows, summary)
}

async fn exec(session: &Session, sql: &str) -> QuerySummary {
    run(session, sql, 500).await.2
}

async fn value(session: &Session, sql: &str) -> Option<String> {
    run(session, sql, 1).await.1[0][0].clone()
}

async fn error(session: &Session, sql: &str) -> AppError {
    session.run(sql, 500, false, |_| {}).await.unwrap_err()
}

/// 1.000.000 baris tanpa perlu membuat tabel.
const MILLION: &str = "WITH d AS (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3
    UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9)
    SELECT a.n FROM d a, d b, d c, d e, d f, d g";

#[tokio::test]
#[ignore = "butuh server MySQL"]
async fn nilai_dan_tipe_tidak_berubah() {
    let session = session_with_database("kueri_tes_tipe").await;
    exec(
        &session,
        "CREATE TABLE t (
            besar bigint unsigned, uang decimal(12,2), aktif tinyint(1), waktu datetime(6), stempel timestamp NULL,
            kosong varchar(10), hampa varchar(10), nama varchar(20), pilihan enum('a','b'), tanda set('x','y'),
            data json, isi blob, kunci binary(3), saklar bit(9), catatan text, hari date, nol date)",
    )
    .await;
    exec(&session, "SET SESSION sql_mode = ''").await;
    exec(
        &session,
        "INSERT INTO t VALUES (18446744073709551615, 0.10, 1, '2026-12-25 09:10:11.123456', '2026-12-25 01:02:03',
            NULL, '', 'Ayu 😀', 'b', 'x,y', '{\"a\": 1}', 0xff00, 0x010203, b'100000001', 'halo', '2026-02-01', '0000-00-00')",
    )
    .await;
    let (columns, rows, _) = run(&session, "SELECT * FROM t", 500).await;
    let actual: Vec<(&str, Option<&str>)> = columns
        .iter()
        .zip(&rows[0])
        .map(|(column, value)| (column.type_name.as_str(), value.as_deref()))
        .collect();
    assert_eq!(
        actual,
        [
            ("bigint unsigned", Some("18446744073709551615")),
            ("decimal", Some("0.10")),
            ("tinyint", Some("1")),
            ("datetime", Some("2026-12-25 09:10:11.123456")),
            ("timestamp", Some("2026-12-25 01:02:03")),
            ("varchar", None),
            ("varchar", Some("")),
            ("varchar", Some("Ayu 😀")),
            ("enum", Some("b")),
            ("set", Some("x,y")),
            ("json", Some("{\"a\": 1}")),
            ("blob", Some("0xff00")),
            ("binary", Some("0x010203")),
            ("bit", Some("257")),
            ("text", Some("halo")),
            ("date", Some("2026-02-01")),
            ("date", Some("0000-00-00")),
        ]
    );
    assert!(columns[0].numeric && columns[1].numeric && !columns[3].numeric);
    exec(&session, "DROP DATABASE kueri_tes_tipe").await;
}

#[tokio::test]
#[ignore = "butuh server MySQL"]
async fn hasil_besar_dipotong_dan_session_tetap_bisa_dipakai() {
    let session = session().await;
    let started = Instant::now();
    let (_, rows, summary) = run(&session, MILLION, 500).await;
    assert_eq!(rows.len(), 500);
    assert!(summary.truncated && summary.can_load_more);
    assert!(started.elapsed() < Duration::from_secs(5));
    assert_eq!(value(&session, "SELECT 1").await.as_deref(), Some("1"));
    // Tepat di batas berarti tidak terpotong.
    let exact = run(&session, &format!("{MILLION} LIMIT 500"), 500).await.2;
    assert!(!exact.truncated);
}

#[tokio::test]
#[ignore = "butuh server MySQL"]
async fn hasil_terpotong_tidak_membatalkan_transaksi() {
    let session = session_with_database("kueri_tes_transaksi").await;
    exec(&session, "CREATE TABLE t (id int PRIMARY KEY)").await;
    exec(&session, "START TRANSACTION").await;
    assert_eq!(
        exec(&session, "INSERT INTO t VALUES (1), (2)")
            .await
            .affected,
        Some(2)
    );
    assert!(run(&session, MILLION, 10).await.2.truncated);
    exec(&session, "COMMIT").await;
    assert_eq!(
        value(&session, "SELECT count(*) FROM t").await.as_deref(),
        Some("2")
    );
    exec(&session, "DROP DATABASE kueri_tes_transaksi").await;
}

#[tokio::test]
#[ignore = "butuh server MySQL"]
async fn cancel_menghentikan_query() {
    let session = Arc::new(session().await);
    // Tidak ada query yang berjalan: tidak boleh mengganggu query berikutnya.
    session.cancel().await.unwrap();
    assert_eq!(value(&session, "SELECT 1").await.as_deref(), Some("1"));

    let running = session.clone();
    let started = Instant::now();
    let query = tokio::spawn(async move {
        // Dibuat berat supaya server benar-benar bekerja, bukan cuma tidur.
        running
            .run(
                &format!(
                    "SELECT count(*), sum(sha2(x.n, 512)) FROM ({MILLION}) x JOIN ({MILLION}) y"
                ),
                500,
                false,
                |_| {},
            )
            .await
    });
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!(error(&session, "SELECT 1").await.kind, ErrorKind::App);
    session.cancel().await.unwrap();
    assert_eq!(query.await.unwrap().unwrap_err().kind, ErrorKind::Cancelled);
    assert!(started.elapsed() < Duration::from_secs(10));
    assert_eq!(value(&session, "SELECT 2").await.as_deref(), Some("2"));
}

#[tokio::test]
#[ignore = "butuh server MySQL"]
async fn error_menyebut_posisinya() {
    let session = session_with_database("kueri_tes_error").await;
    exec(&session, "CREATE TABLE orders (id int, total int)").await;
    for (sql, code, word) in [
        ("SELECT '😀', id,\n  totl FROM orders", "1054", "totl"),
        ("SELECT id\nFORM orders", "1064", "orders"),
        (
            "SELECT id\nFROM orders\nWHERE = 1 AND 'teks yang panjang sekali supaya potongan pesannya tidak sampai ke ujung query ini'",
            "1064",
            "= 1",
        ),
        ("SELECT * FROM ordr", "1146", "ordr"),
    ] {
        let error = error(&session, sql).await;
        assert_eq!(
            (error.kind, error.code.as_deref()),
            (ErrorKind::Database, Some(code)),
            "{error:?}"
        );
        let units: Vec<u16> = sql
            .encode_utf16()
            .skip(error.position.expect(sql))
            .collect();
        let rest = String::from_utf16(&units).unwrap();
        assert!(
            rest.starts_with(word),
            "{sql}: menunjuk ke {rest}, pesan: {}",
            error.message
        );
    }
    exec(&session, "DROP DATABASE kueri_tes_error").await;
}

#[tokio::test]
#[ignore = "butuh server MySQL"]
async fn peringatan_dan_procedure() {
    let session = session_with_database("kueri_tes_procedure").await;
    let summary = exec(&session, "DROP TABLE IF EXISTS tidak_ada").await;
    assert_eq!(summary.notices.len(), 1, "{summary:?}");
    assert!(summary.notices[0].starts_with("NOTE: Unknown table"));

    exec(
        &session,
        "CREATE PROCEDURE dua() BEGIN SELECT 1 AS a; SELECT 2 AS b; END",
    )
    .await;
    let (columns, rows, _) = run(&session, "CALL dua()", 500).await;
    assert_eq!((columns[0].name.as_str(), rows.len()), ("a", 1));
    assert_eq!(value(&session, "SELECT 3").await.as_deref(), Some("3"));
    exec(&session, "DROP DATABASE kueri_tes_procedure").await;
}

#[tokio::test]
#[ignore = "butuh server MySQL"]
async fn koneksi_read_only_menolak_perubahan() {
    let writer = session_with_database("kueri_tes_read_only").await;
    exec(&writer, "CREATE TABLE t (id int)").await;
    exec(&writer, "INSERT INTO t VALUES (1)").await;

    let reader = connect(&Connection {
        read_only: true,
        database: "kueri_tes_read_only".into(),
        ..connection()
    })
    .await
    .unwrap();
    for sql in [
        "DELETE FROM t",
        "DROP TABLE t",
        "CREATE TABLE u (id int)",
        "TRUNCATE t",
    ] {
        assert_eq!(
            error(&reader, sql).await.code.as_deref(),
            Some("1792"),
            "{sql}"
        );
    }
    assert_eq!(
        value(&reader, "SELECT count(*) FROM t").await.as_deref(),
        Some("1")
    );
    exec(&writer, "DROP DATABASE kueri_tes_read_only").await;
}

#[tokio::test]
#[ignore = "butuh server MySQL"]
async fn struktur_tabel_terbaca() {
    let session = session_with_database("kueri_tes_struktur").await;
    exec(&session, "CREATE TABLE customers (id bigint unsigned AUTO_INCREMENT PRIMARY KEY, email varchar(80) UNIQUE)").await;
    exec(
        &session,
        "CREATE TABLE orders (id int, baris int, customer_id bigint unsigned NOT NULL, total decimal(12,2),
            PRIMARY KEY (id, baris), KEY idx_total (total), KEY idx_ekspresi ((total * 2)),
            CONSTRAINT fk_customer FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE CASCADE)",
    )
    .await;
    exec(
        &session,
        "CREATE VIEW mahal AS SELECT * FROM orders WHERE total > 100",
    )
    .await;

    let schemas = session.schemas().await.unwrap();
    // Database yang sedang dipakai ada di urutan pertama, dan database sistem tidak ikut.
    assert_eq!(schemas[0], "kueri_tes_struktur");
    assert!(!schemas.iter().any(|name| name == "mysql"));

    let relations = session.relations("kueri_tes_struktur").await.unwrap();
    let names: Vec<_> = relations
        .iter()
        .map(|r| (r.name.as_str(), r.kind))
        .collect();
    assert_eq!(
        names,
        [
            ("customers", RelationKind::Table),
            ("orders", RelationKind::Table),
            ("mahal", RelationKind::View)
        ]
    );

    let details = session
        .table_details("kueri_tes_struktur", "orders")
        .await
        .unwrap();
    let columns: Vec<_> = details
        .columns
        .iter()
        .map(|c| {
            (
                c.name.as_str(),
                c.type_name.as_str(),
                c.nullable,
                c.primary_key,
                c.foreign_key,
            )
        })
        .collect();
    assert_eq!(
        columns,
        [
            ("id", "int", false, true, false),
            ("baris", "int", false, true, false),
            ("customer_id", "bigint unsigned", false, false, true),
            ("total", "decimal(12,2)", true, false, false),
        ]
    );
    let keys: Vec<_> = details.keys.iter().map(|k| k.definition.as_str()).collect();
    assert_eq!(
        keys,
        [
            "PRIMARY KEY (id, baris)",
            "FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE CASCADE"
        ]
    );
    let indexes: Vec<_> = details
        .indexes
        .iter()
        .map(|i| i.definition.as_str())
        .collect();
    assert_eq!(
        indexes,
        [
            "PRIMARY KEY (id, baris) USING BTREE",
            "INDEX (customer_id) USING BTREE",
            "INDEX ((ekspresi)) USING BTREE",
            "INDEX (total) USING BTREE"
        ]
    );
    exec(&session, "DROP DATABASE kueri_tes_struktur").await;
}

#[tokio::test]
#[ignore = "butuh server MySQL"]
async fn gagal_menyambung_dijelaskan() {
    let failure = async |change: fn(&mut Connection)| {
        let mut target = connection();
        change(&mut target);
        match connect(&target).await {
            Ok(_) => panic!("seharusnya gagal"),
            Err(error) => error,
        }
    };
    let refused = failure(|c| c.port = 1).await;
    assert_eq!(refused.kind, ErrorKind::Connection);
    assert!(
        refused.message.to_lowercase().contains("refused"),
        "{refused:?}"
    );
    // Metode login untuk user yang tidak ada dipilih server, dan bisa berbeda di tiap instalasi.
    // Beberapa nama dicoba supaya kedua jalurnya ikut teruji.
    for name in ["tidak_ada", "a", "b", "c", "d", "e"] {
        let mut target = connection();
        target.user = name.into();
        let user = connect(&target).await.err().expect("seharusnya gagal");
        assert_eq!(user.kind, ErrorKind::Connection);
        assert!(
            user.code.as_deref() == Some("1045") || user.message.contains("Cek user"),
            "{user:?}"
        );
    }
    let database = failure(|c| c.database = "tidak_ada".into()).await;
    assert_eq!(
        (database.kind, database.code.as_deref()),
        (ErrorKind::Connection, Some("1049"))
    );

    // Koneksi yang diputus server dilaporkan sebagai masalah koneksi, supaya UI menyambung ulang.
    let (victim, killer) = (session().await, session().await);
    let id = value(&victim, "SELECT CONNECTION_ID()").await.unwrap();
    exec(&killer, &format!("KILL {id}")).await;
    assert_eq!(error(&victim, "SELECT 1").await.kind, ErrorKind::Connection);
}

/// KUERI_TEST_MYSQL_CA berisi file CA milik server tes. Sertifikatnya harus untuk nama localhost.
#[tokio::test]
#[ignore = "butuh server MySQL dengan SSL"]
async fn sertifikat_diperiksa_sesuai_mode_ssl() {
    let Ok(ca) = std::env::var("KUERI_TEST_MYSQL_CA") else {
        eprintln!("dilewati: KUERI_TEST_MYSQL_CA belum diisi");
        return;
    };
    let with = |ssl_mode, ca_path: Option<&str>, host: &str| Connection {
        ssl_mode,
        ca_path: ca_path.map(str::to_string),
        host: host.into(),
        ..connection()
    };
    let cipher = "SELECT variable_value <> '' FROM performance_schema.session_status WHERE variable_name = 'Ssl_cipher'";
    for (mode, encrypted) in [
        (SslMode::Disable, "0"),
        (SslMode::Prefer, "1"),
        (SslMode::Require, "1"),
    ] {
        let session = connect(&with(mode, None, "localhost")).await.unwrap();
        assert_eq!(
            value(&session, cipher).await.as_deref(),
            Some(encrypted),
            "{mode:?}"
        );
    }
    assert!(
        connect(&with(SslMode::VerifyFull, None, "localhost"))
            .await
            .is_err()
    );
    connect(&with(SslMode::VerifyFull, Some(&ca), "localhost"))
        .await
        .unwrap();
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
async fn manual(session: &Session, sql: &str) -> Result<(Vec<Row>, QuerySummary), AppError> {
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
#[ignore = "butuh server MySQL"]
async fn mode_manual_menunggu_commit() {
    use TransactionState::{None as Closed, Open};
    let session = session_with_database("kueri_tes_manual").await;
    let other = session_with_other_view("kueri_tes_manual").await;
    exec(&session, "CREATE TABLE t (id int PRIMARY KEY)").await;
    assert_eq!(session.transaction(), Closed);

    manual(&session, "INSERT INTO t VALUES (1)").await.unwrap();
    assert_eq!(session.transaction(), Open);
    assert_eq!(
        value(&other, "SELECT count(*) FROM t").await.as_deref(),
        Some("0")
    );
    // Statement yang gagal tidak merusak transaksi di MySQL.
    assert!(manual(&session, "INSERT INTO t VALUES (1)").await.is_err());
    assert_eq!(session.transaction(), Open);
    // Begitu juga hasil besar yang dipotong.
    assert!(manual(&session, MILLION).await.unwrap().1.truncated);
    assert_eq!(session.transaction(), Open);
    session.end_transaction(true).await.unwrap();
    assert_eq!(session.transaction(), Closed);
    assert_eq!(
        value(&other, "SELECT count(*) FROM t").await.as_deref(),
        Some("1")
    );

    manual(&session, "DELETE FROM t").await.unwrap();
    session.end_transaction(false).await.unwrap();
    assert_eq!(
        value(&other, "SELECT count(*) FROM t").await.as_deref(),
        Some("1")
    );

    // Statement pertama yang gagal tidak meninggalkan transaksi kosong.
    assert!(manual(&session, "SELECT * FROM tidak_ada").await.is_err());
    assert_eq!(session.transaction(), Closed);

    // DDL meng-commit perubahan sebelumnya. Itu harus diberitahukan.
    manual(&session, "INSERT INTO t VALUES (2)").await.unwrap();
    let summary = manual(&session, "CREATE TABLE u (id int)").await.unwrap().1;
    assert!(
        summary.notices[0].contains("langsung permanen"),
        "{summary:?}"
    );
    assert_eq!(session.transaction(), Closed);
    assert_eq!(
        value(&other, "SELECT count(*) FROM t").await.as_deref(),
        Some("2")
    );

    // Juga kalau DDL itu statement pertamanya, jadi belum ada transaksi yang terlihat di UI.
    let summary = manual(&session, "DROP TABLE u").await.unwrap().1;
    assert!(
        summary.notices[0].contains("langsung permanen"),
        "{summary:?}"
    );

    // Transaksi yang dibuka sendiri di mode Auto juga terlacak, termasuk lewat autocommit.
    exec(&session, "BEGIN").await;
    assert_eq!(session.transaction(), Open);
    exec(&session, "ROLLBACK").await;
    exec(&session, "SET autocommit = 0").await;
    exec(&session, "SELECT * FROM t").await;
    assert_eq!(session.transaction(), Open);
    session.end_transaction(false).await.unwrap();
    exec(&other, "DROP DATABASE kueri_tes_manual").await;
}

async fn session_with_other_view(database: &str) -> Session {
    connect(&Connection {
        database: database.into(),
        ..connection()
    })
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "butuh server MySQL"]
async fn deadlock_dilaporkan_sebagai_rollback() {
    let a = session_with_database("kueri_tes_deadlock").await;
    exec(&a, "CREATE TABLE t (id int PRIMARY KEY, n int)").await;
    exec(&a, "INSERT INTO t VALUES (1, 0), (2, 0)").await;
    let b = Arc::new(session_with_other_view("kueri_tes_deadlock").await);
    manual(&a, "UPDATE t SET n = 1 WHERE id = 1").await.unwrap();
    manual(&b, "UPDATE t SET n = 2 WHERE id = 2").await.unwrap();
    let waiting = b.clone();
    let blocked =
        tokio::spawn(async move { manual(&waiting, "UPDATE t SET n = 2 WHERE id = 1").await });
    tokio::time::sleep(Duration::from_millis(300)).await;
    let first = manual(&a, "UPDATE t SET n = 1 WHERE id = 2").await;
    let second = blocked.await.unwrap();
    // Server memilih salah satu sebagai korban.
    let (victim, error) = match (first, second) {
        (Err(error), _) => (&a, error),
        (_, Err(error)) => (&*b, error),
        _ => panic!("seharusnya deadlock"),
    };
    assert_eq!(error.code.as_deref(), Some("1213"));
    assert!(error.detail.unwrap().contains("me-rollback"));
    assert_eq!(victim.transaction(), TransactionState::None);
    let _ = a.end_transaction(false).await;
    let _ = b.end_transaction(false).await;
    exec(&a, "DROP DATABASE kueri_tes_deadlock").await;
}

fn change(sql: &str) -> Change {
    Change {
        sql: sql.into(),
        single_row: !sql.starts_with("INSERT"),
    }
}

#[tokio::test]
#[ignore = "butuh server MySQL"]
async fn perubahan_dijalankan_dalam_satu_transaksi() {
    let session = session_with_database("kueri_tes_ubah").await;
    exec(
        &session,
        "CREATE TABLE t (id bigint PRIMARY KEY, a varchar(20) CHECK (a <> 'x'))",
    )
    .await;
    exec(&session, "INSERT INTO t VALUES (1, 'a'), (2, 'b')").await;
    let isi = async || {
        let sql = "SELECT GROUP_CONCAT(id, ':', COALESCE(a, '-') ORDER BY id) FROM t";
        value(&session, sql).await.unwrap()
    };

    let changes = [
        change("DELETE FROM t WHERE id = 1"),
        change(r"UPDATE t SET a = 'c:\\d''e' WHERE id = 2"),
        // Nilainya sudah sama, jadi MySQL menganggap 0 baris berubah. Itu bukan kegagalan.
        change(r"UPDATE t SET a = 'c:\\d''e' WHERE id = 2"),
        change("INSERT INTO t (id) VALUES (3)"),
    ];
    exec(
        &session,
        "SET SESSION sql_mode = CONCAT('NO_BACKSLASH_ESCAPES,', @@sql_mode)",
    )
    .await;
    session.apply(&changes).await.unwrap();
    assert_eq!(isi().await, r"2:c:\d'e,3:-");
    assert_eq!(session.transaction(), TransactionState::None);

    for (sql, message) in [
        ("UPDATE t SET a = 'x' WHERE id = 3", "violated"),
        ("UPDATE t SET a = 'y' WHERE id = 99", "tidak ditemukan"),
        ("DELETE FROM t WHERE id = 99", "tidak ditemukan"),
        ("UPDATE t SET a = 'y'", "mengenai"),
    ] {
        let error = session
            .apply(&[change("INSERT INTO t (id) VALUES (4)"), change(sql)])
            .await
            .unwrap_err();
        assert!(error.message.contains(message), "{error:?}");
        assert!(error.detail.unwrap().contains(sql));
        assert_eq!(isi().await, r"2:c:\d'e,3:-");
    }
    exec(&session, "DROP DATABASE kueri_tes_ubah").await;
}

#[tokio::test]
#[ignore = "butuh server MySQL"]
async fn kolom_otomatis_dikenali() {
    let session = session_with_database("kueri_tes_otomatis").await;
    let sql =
        "CREATE TABLE t (a int AUTO_INCREMENT PRIMARY KEY, b datetime DEFAULT CURRENT_TIMESTAMP,
        c int DEFAULT 5, d int, e int GENERATED ALWAYS AS (d * 2) STORED)";
    exec(&session, sql).await;
    let details = session
        .table_details("kueri_tes_otomatis", "t")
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
            (false, true),
            (false, true),
            (false, true),
            (false, false),
            (true, false)
        ]
    );
    exec(&session, "DROP DATABASE kueri_tes_otomatis").await;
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
#[ignore = "butuh server MySQL"]
async fn katalog_satu_schema_terbaca() {
    let session = session_with_database("kueri_tes_katalog").await;
    for sql in [
        "CREATE TABLE a (id int PRIMARY KEY, Nama varchar(9))",
        "CREATE TABLE b (x int, a_id int, PRIMARY KEY (x, a_id), FOREIGN KEY (a_id) REFERENCES a (id))",
        "CREATE VIEW c AS SELECT x FROM b",
    ] {
        exec(&session, sql).await;
    }
    assert_eq!(
        katalog(&session, "kueri_tes_katalog").await,
        [
            "Table a(*id int, Nama varchar(9))",
            "Table b(*x int, *>a_id int)",
            "View c(x int)",
        ]
    );
    exec(&session, "DROP DATABASE kueri_tes_katalog").await;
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
        engine: Engine::Mysql,
    }
}

#[tokio::test]
#[ignore = "butuh server MySQL"]
async fn export_sql_bisa_dijalankan_lagi() {
    let session = session_with_database("kueri_tes_export").await;
    for sql in [
        "CREATE TABLE asal (id bigint unsigned, n decimal(9,2), f double, bi bit(9), j json, d varbinary(20), t text, w datetime(3), e enum('a','b'), g point)",
        "INSERT INTO asal VALUES (18446744073709551615, 1.10, 0.1, b'100000001', '{\"a\": \"b''c\"}', 0xff00, 'it''s \\\\ \n baru', '2026-01-02 03:04:05.678', 'b', POINT(1, 2)),
            (NULL, NULL, 1e300, NULL, NULL, '', '', NULL, NULL, NULL)",
        "CREATE TABLE salinan LIKE asal",
    ] {
        exec(&session, sql).await;
    }
    let sql = options(Format::Sql, "INSERT INTO salinan VALUES");
    let (bytes, count) = stream(Vec::new(), &session, "SELECT * FROM asal", sql, |_| {})
        .await
        .unwrap();
    assert_eq!(count, 2);
    for statement in String::from_utf8(bytes).unwrap().split_terminator(";\n") {
        exec(&session, statement).await;
    }
    let same = "SELECT count(*) FROM asal a JOIN salinan s ON a.id <=> s.id AND a.n <=> s.n AND a.f <=> s.f AND a.bi <=> s.bi
        AND CAST(a.j AS char) <=> CAST(s.j AS char) AND a.d <=> s.d AND BINARY a.t <=> BINARY s.t AND a.w <=> s.w AND a.e <=> s.e
        AND HEX(ST_AsBinary(a.g)) <=> HEX(ST_AsBinary(s.g))";
    assert_eq!(value(&session, same).await.as_deref(), Some("2"));
    exec(&session, "DROP DATABASE kueri_tes_export").await;
}

#[tokio::test]
#[ignore = "butuh server MySQL"]
async fn export_yang_gagal_melepas_session() {
    let session = session().await;
    let endless = "WITH RECURSIVE a AS (SELECT 1 n UNION ALL SELECT n + 1 FROM a WHERE n < 1000)
        SELECT x.n FROM a x, a y, a z";
    let started = Instant::now();
    let csv = options(Format::Csv, "");
    let error = stream(Broken(100_000), &session, endless, csv, |_| {}).await;
    assert!(error.err().unwrap().message.contains("disk penuh"));
    assert!(started.elapsed() < Duration::from_secs(5));
    assert_eq!(value(&session, "SELECT 1").await.as_deref(), Some("1"));
}

#[tokio::test]
#[ignore = "butuh server MySQL"]
async fn foreign_key_dan_ddl() {
    let schema = "kueri_tes_ddl";
    let session = session_with_database(schema).await;
    exec(&session, "CREATE TABLE toko (kota varchar(20), nomor int, PRIMARY KEY (nomor, kota), UNIQUE KEY (kota, nomor))").await;
    exec(
        &session,
        "CREATE TABLE `or``der` (id int AUTO_INCREMENT PRIMARY KEY, nomor int, kota varchar(20), induk int,
            FOREIGN KEY (induk) REFERENCES `or``der` (id), FOREIGN KEY (kota, nomor) REFERENCES toko (kota, nomor))",
    )
    .await;
    exec(&session, "CREATE VIEW v AS SELECT id FROM `or``der`").await;

    let keys = session.foreign_keys(schema, Some("or`der")).await.unwrap();
    assert_eq!(keys.len(), 2, "{keys:?}");
    let shop = keys.iter().find(|key| key.target_table == "toko").unwrap();
    assert_eq!(shop.columns, ["kota", "nomor"]);
    assert_eq!(shop.target_columns, ["kota", "nomor"]);
    assert_eq!(
        session.foreign_keys(schema, Some("toko")).await.unwrap(),
        std::slice::from_ref(shop)
    );
    assert_eq!(session.foreign_keys(schema, None).await.unwrap(), keys);

    let ddl = session.ddl(schema, "or`der").await.unwrap();
    assert!(
        ddl.starts_with("CREATE TABLE `or``der` (") && ddl.ends_with(";\n"),
        "{ddl}"
    );
    assert!(session.ddl(schema, "v").await.unwrap().contains("VIEW"));
    assert!(session.ddl(schema, "tidak_ada").await.is_err());
    exec(&session, &format!("DROP DATABASE {schema}")).await;
}

#[tokio::test]
#[ignore = "butuh server MySQL"]
async fn rencana_query_tidak_mengubah_data() {
    let session = session_with_database("kueri_tes_rencana").await;
    run(&session, "CREATE TABLE kueri_rencana (a int)", 1).await;
    run(&session, "INSERT INTO kueri_rencana VALUES (1), (2)", 1).await;

    let plan = session
        .explain("SELECT * FROM kueri_rencana", false)
        .await
        .unwrap();
    assert!(
        plan.text.contains("-> ") && plan.can_analyze,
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
    run(&session, "DROP DATABASE kueri_tes_rencana", 1).await;
}

#[tokio::test]
#[ignore = "butuh server MySQL"]
async fn pengukuran_bisa_dibatalkan() {
    let session = Arc::new(session().await);
    let other = session.clone();
    let measuring = tokio::spawn(async move {
        other
            .explain(
                &format!("SELECT count(*) FROM ({MILLION}) a JOIN ({MILLION}) b ON a.n + b.n = -1"),
                true,
            )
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
#[ignore = "butuh server MySQL"]
async fn import_csv_masuk_semua_atau_tidak_sama_sekali() {
    use kueri_lib::import::{Empty, Options as Import, Target, import};
    let session = Arc::new(session_with_database("kueri_tes_import").await);
    run(&session, "CREATE TABLE impor (id bigint PRIMARY KEY, nama varchar(200), harga decimal(12,2) DEFAULT 5)", 1).await;
    let path = std::env::temp_dir().join("kueri-tes-import-mysql.csv");
    let column = |name: &str, numeric| ResultColumn {
        name: name.into(),
        type_name: "text".into(),
        numeric,
    };
    let options = |empty| Import {
        delimiter: ',',
        header: true,
        empty,
        insert: "INSERT INTO impor (id, nama, harga) VALUES".into(),
        engine: Engine::Mysql,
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
        run(&session, "SELECT count(*) FROM impor", 1).await.1[0][0]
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
    let query = "SELECT nama, harga, id FROM impor ORDER BY harga IS NULL, harga";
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
        run(&session, "SELECT harga FROM impor WHERE id = 4", 1)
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
    run(&session, "DROP DATABASE kueri_tes_import", 1).await;
}
