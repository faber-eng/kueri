use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Engine {
    /// Bawaan, karena koneksi yang disimpan v0.1 belum mencatat jenis database.
    #[default]
    Postgres,
    Mysql,
}

/// Sama dengan `sslmode` di libpq.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SslMode {
    Disable,
    Prefer,
    Require,
    VerifyCa,
    VerifyFull,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Environment {
    Lokal,
    Staging,
    Prod,
}

/// Koneksi yang disimpan. Password sengaja tidak ada di sini, tempatnya di Keychain.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    /// Kosong untuk koneksi yang belum pernah disimpan.
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub engine: Engine,
    pub host: String,
    pub port: u16,
    pub user: String,
    /// Boleh kosong di MySQL.
    pub database: String,
    /// Database yang tampil di explorer. None berarti bawaan: di PostgreSQL hanya `database`,
    /// di MySQL semuanya.
    #[serde(default)]
    pub databases: Option<Vec<String>>,
    pub ssl_mode: SslMode,
    #[serde(default)]
    pub ca_path: Option<String>,
    pub environment: Environment,
    #[serde(default)]
    pub read_only: bool,
    /// Kosong berarti tersambung langsung, tanpa tunnel.
    #[serde(default)]
    pub ssh: Option<SshConfig>,
}

/// Server SSH yang dilewati untuk sampai ke database. Password dan passphrase-nya ada di Keychain.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConfig {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub auth: SshAuth,
    #[serde(default)]
    pub key_path: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SshAuth {
    Key,
    Agent,
    Password,
}

/// Tab console. Isinya disimpan otomatis supaya tidak hilang saat app ditutup.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Console {
    pub id: String,
    pub connection_id: String,
    /// Kosong berarti database bawaan koneksinya.
    #[serde(default)]
    pub database: String,
    pub name: String,
    pub content: String,
    pub position: i64,
    /// Mode transaksi manual: perubahan baru permanen setelah commit.
    pub manual: bool,
}

/// Satu query yang pernah dijalankan dari console.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    /// Diisi oleh database lokal.
    #[serde(default)]
    pub id: i64,
    pub connection_id: String,
    pub sql: String,
    /// Milidetik sejak 1970.
    pub ran_at: i64,
    pub status: HistoryStatus,
    /// Ringkasan hasil atau pesan error.
    pub detail: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HistoryStatus {
    Ok,
    Error,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TransactionState {
    None,
    Open,
    /// Ada statement yang gagal, jadi hanya bisa di-rollback. Hanya terjadi di PostgreSQL.
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RelationKind {
    Table,
    View,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Relation {
    pub name: String,
    pub kind: RelationKind,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableColumn {
    pub name: String,
    pub type_name: String,
    pub nullable: bool,
    pub primary_key: bool,
    pub foreign_key: bool,
    /// Nilainya selalu dihitung server, jadi tidak bisa diisi.
    pub generated: bool,
    /// Boleh dikosongkan saat menambah baris, karena server punya nilai bawaannya.
    pub has_default: bool,
}

/// Tabel beserta kolomnya, untuk autocomplete.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogTable {
    pub name: String,
    pub kind: RelationKind,
    pub columns: Vec<CatalogColumn>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogColumn {
    pub name: String,
    pub type_name: String,
    pub primary_key: bool,
    pub foreign_key: bool,
}

/// Satu perubahan dari data editor. SQL-nya sama persis dengan yang ditampilkan di preview.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub sql: String,
    /// UPDATE dan DELETE dari editor harus mengenai tepat satu baris.
    pub single_row: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableKey {
    pub name: String,
    pub foreign: bool,
    pub definition: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableIndex {
    pub name: String,
    pub definition: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableDetails {
    pub columns: Vec<TableColumn>,
    pub keys: Vec<TableKey>,
    pub indexes: Vec<TableIndex>,
}

/// Rencana query dalam bentuk asli dari server: JSON di PostgreSQL, pohon teks di MySQL.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryPlan {
    pub text: String,
    /// Mengukur berarti menjalankan query-nya, jadi hanya boleh untuk yang pasti membaca saja.
    pub can_analyze: bool,
}

/// Satu foreign key: kolom di `table` menunjuk ke kolom di `target_table`, dengan urutan yang sama.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForeignKey {
    pub name: String,
    pub schema: String,
    pub table: String,
    pub columns: Vec<String>,
    pub target_schema: String,
    pub target_table: String,
    pub target_columns: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultColumn {
    pub name: String,
    pub type_name: String,
    /// Kolom angka ditampilkan rata kanan.
    pub numeric: bool,
}

/// Nilai dikirim sebagai teks apa adanya dari server, supaya `bigint` dan `numeric` tidak
/// kehilangan presisi di JavaScript. `None` berarti NULL.
pub type Row = Vec<Option<String>>;

/// Potongan hasil query, dikirim bertahap ke UI.
#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum QueryEvent {
    Columns { columns: Vec<ResultColumn> },
    Rows { rows: Vec<Row> },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuerySummary {
    pub elapsed_ms: u64,
    /// 0 untuk statement tanpa hasil, misalnya UPDATE.
    pub column_count: usize,
    /// Jumlah baris yang dikirim ke UI.
    pub row_count: usize,
    /// Jumlah baris menurut server, misalnya baris yang diubah oleh UPDATE.
    pub affected: Option<u64>,
    /// Masih ada baris lain yang tidak diambil.
    pub truncated: bool,
    /// Aman dijalankan ulang untuk mengambil lebih banyak baris.
    pub can_load_more: bool,
    /// Pesan NOTICE dan WARNING dari server.
    pub notices: Vec<String>,
}
