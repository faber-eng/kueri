//! Fungsi yang bisa dipanggil dari UI. Isinya tipis: ambil state, panggil modul lain, kembalikan hasil.

use crate::db::{Access, Session};
use crate::error::AppError;
use crate::export::{self, Options};
use crate::import;
use crate::model::{
    CatalogTable, Change, Connection, Console, ForeignKey, HistoryEntry, QueryEvent, QueryPlan,
    QuerySummary, Relation, ResultColumn, Row, SshAuth, TableDetails, TransactionState,
};
use crate::secrets;
use crate::store::Store;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::{AppHandle, State, Window};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

type Result<T> = std::result::Result<T, AppError>;

pub struct AppState {
    store: Mutex<Store>,
    /// Satu session per tab, ditambah satu per koneksi untuk explorer.
    sessions: Mutex<HashMap<String, Arc<Session>>>,
    /// Masih ada perubahan di data editor yang belum di-submit.
    unsubmitted: AtomicBool,
    /// Server SSH yang dipercaya lewat Kueri. File milik OpenSSH hanya dibaca, tidak pernah diubah.
    known_hosts: PathBuf,
    /// File CSV yang terakhir dipilih untuk import. Path-nya tidak pernah dikirim ke UI.
    csv: Mutex<Option<PathBuf>>,
}

impl AppState {
    pub fn new(store: Store, known_hosts: PathBuf) -> Self {
        Self {
            store: Mutex::new(store),
            sessions: Mutex::default(),
            unsubmitted: AtomicBool::new(false),
            known_hosts,
            csv: Mutex::default(),
        }
    }

    /// Ada perubahan yang akan hilang kalau app ditutup sekarang.
    pub fn has_unsaved_work(&self) -> bool {
        self.unsubmitted.load(Ordering::Relaxed) || self.has_open_transaction()
    }

    fn has_open_transaction(&self) -> bool {
        self.sessions
            .lock()
            .unwrap()
            .values()
            .any(|session| session.transaction() != TransactionState::None)
    }

    fn known_hosts(&self) -> Vec<PathBuf> {
        vec![
            self.known_hosts.clone(),
            crate::expand_home("~/.ssh/known_hosts"),
        ]
    }

    /// Arc di-clone supaya kunci daftar session tidak ditahan selama query berjalan.
    fn session(&self, id: &str) -> Result<Arc<Session>> {
        self.sessions
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or_else(|| {
                AppError::app("Session sudah ditutup. Jalankan lagi untuk menyambung ulang.")
            })
    }
}

/// Keychain bisa memunculkan dialog izin dan menunggu jawaban, jadi jangan di thread async.
async fn keychain<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| AppError::app(error.to_string()))?
}

/// Yang diisi di form dipakai lebih dulu. None berarti pakai yang tersimpan di Keychain.
async fn access(
    state: &AppState,
    connection: &Connection,
    password: Option<String>,
    ssh_secret: Option<String>,
) -> Result<Access> {
    let id = connection.id.clone();
    let uses_secret = connection
        .ssh
        .as_ref()
        .is_some_and(|ssh| ssh.auth != SshAuth::Agent);
    let (password, ssh_secret) = keychain(move || {
        let saved = |key: String, given: Option<String>| match given {
            None if !id.is_empty() => secrets::get(&key),
            given => Ok(given),
        };
        let password = saved(id.clone(), password)?;
        let ssh_secret = match uses_secret {
            true => saved(secrets::ssh_key(&id), ssh_secret)?,
            false => None,
        };
        Ok((password, ssh_secret))
    })
    .await?;
    Ok(Access {
        password,
        ssh_secret,
        known_hosts: state.known_hosts(),
    })
}

#[tauri::command]
pub fn list_connections(state: State<AppState>) -> Result<Vec<Connection>> {
    state.store.lock().unwrap().connections()
}

/// `password` dan `ssh_secret` None berarti yang tersimpan tidak diubah.
#[tauri::command]
pub async fn save_connection(
    state: State<'_, AppState>,
    mut connection: Connection,
    password: Option<String>,
    ssh_secret: Option<String>,
) -> Result<Connection> {
    if connection.id.is_empty() {
        connection.id = Uuid::new_v4().to_string();
    }
    let id = connection.id.clone();
    keychain(move || {
        if let Some(password) = password {
            secrets::set(&id, &password)?;
        }
        if let Some(secret) = ssh_secret {
            secrets::set(&secrets::ssh_key(&id), &secret)?;
        }
        Ok(())
    })
    .await?;
    state.store.lock().unwrap().save_connection(&connection)?;
    Ok(connection)
}

#[tauri::command]
pub async fn delete_connection(state: State<'_, AppState>, id: String) -> Result<()> {
    let key = id.clone();
    keychain(move || {
        secrets::delete(&key)?;
        secrets::delete(&secrets::ssh_key(&key))
    })
    .await?;
    state.store.lock().unwrap().delete_connection(&id)
}

/// Mengembalikan versi server kalau berhasil.
#[tauri::command]
pub async fn test_connection(
    state: State<'_, AppState>,
    connection: Connection,
    password: Option<String>,
    ssh_secret: Option<String>,
) -> Result<String> {
    let access = access(&state, &connection, password, ssh_secret).await?;
    Session::connect(&connection, &access)
        .await?
        .server_version()
        .await
}

/// Percayai server SSH di koneksi ini, setelah pengguna mencocokkan sidik jarinya.
#[tauri::command]
pub async fn trust_host(
    state: State<'_, AppState>,
    connection: Connection,
    fingerprint: String,
) -> Result<()> {
    let Some(ssh) = &connection.ssh else {
        return Ok(());
    };
    crate::ssh::trust(ssh, &state.known_hosts(), &fingerprint).await
}

/// `database` kosong berarti database bawaan koneksinya. Di PostgreSQL satu session hanya bisa
/// melihat satu database, jadi database lain di server yang sama butuh session sendiri.
#[tauri::command]
pub async fn open_session(
    state: State<'_, AppState>,
    connection_id: String,
    database: String,
) -> Result<String> {
    let mut connection = state.store.lock().unwrap().connection(&connection_id)?;
    if !database.is_empty() {
        connection.database = database;
    }
    let access = access(&state, &connection, None, None).await?;
    let session = Session::connect(&connection, &access).await?;
    let id = Uuid::new_v4().to_string();
    state
        .sessions
        .lock()
        .unwrap()
        .insert(id.clone(), Arc::new(session));
    Ok(id)
}

#[tauri::command]
pub async fn close_session(state: State<'_, AppState>, session_id: String) -> Result<()> {
    let session = state.sessions.lock().unwrap().remove(&session_id);
    if let Some(session) = session {
        // Kalau masih ada query yang berjalan, jangan tinggalkan di server.
        let _ = session.cancel().await;
    }
    Ok(())
}

#[tauri::command]
pub async fn list_databases(state: State<'_, AppState>, session_id: String) -> Result<Vec<String>> {
    state.session(&session_id)?.databases().await
}

#[tauri::command]
pub async fn list_schemas(state: State<'_, AppState>, session_id: String) -> Result<Vec<String>> {
    state.session(&session_id)?.schemas().await
}

#[tauri::command]
pub async fn list_relations(
    state: State<'_, AppState>,
    session_id: String,
    schema: String,
) -> Result<Vec<Relation>> {
    state.session(&session_id)?.relations(&schema).await
}

#[tauri::command]
pub async fn load_catalog(
    state: State<'_, AppState>,
    session_id: String,
    schema: String,
) -> Result<Vec<CatalogTable>> {
    state.session(&session_id)?.catalog(&schema).await
}

#[tauri::command]
pub async fn table_details(
    state: State<'_, AppState>,
    session_id: String,
    schema: String,
    table: String,
) -> Result<TableDetails> {
    state
        .session(&session_id)?
        .table_details(&schema, &table)
        .await
}

/// `table` kosong berarti semua tabel di schema.
#[tauri::command]
pub async fn foreign_keys(
    state: State<'_, AppState>,
    session_id: String,
    schema: String,
    table: Option<String>,
) -> Result<Vec<ForeignKey>> {
    state
        .session(&session_id)?
        .foreign_keys(&schema, table.as_deref())
        .await
}

#[tauri::command]
pub async fn table_ddl(
    state: State<'_, AppState>,
    session_id: String,
    schema: String,
    table: String,
) -> Result<String> {
    state.session(&session_id)?.ddl(&schema, &table).await
}

#[tauri::command]
pub async fn run_query(
    state: State<'_, AppState>,
    session_id: String,
    sql: String,
    limit: usize,
    manual: bool,
    on_event: Channel<QueryEvent>,
) -> Result<QuerySummary> {
    let session = state.session(&session_id)?;
    session
        .run(&sql, limit, manual, move |event| {
            // Gagal kirim berarti window sudah ditutup, tidak ada yang perlu dilakukan.
            let _ = on_event.send(event);
        })
        .await
}

#[tauri::command]
pub async fn explain_query(
    state: State<'_, AppState>,
    session_id: String,
    sql: String,
    analyze: bool,
) -> Result<QueryPlan> {
    state.session(&session_id)?.explain(&sql, analyze).await
}

#[tauri::command]
pub async fn cancel_query(state: State<'_, AppState>, session_id: String) -> Result<()> {
    state.session(&session_id)?.cancel().await
}

#[tauri::command]
pub async fn apply_changes(
    state: State<'_, AppState>,
    session_id: String,
    changes: Vec<Change>,
) -> Result<()> {
    state.session(&session_id)?.apply(&changes).await
}

/// Perubahan di data editor hanya ada di UI, jadi UI yang memberi tahu kalau masih ada.
#[tauri::command]
pub fn set_unsubmitted(state: State<AppState>, unsubmitted: bool) {
    state.unsubmitted.store(unsubmitted, Ordering::Relaxed);
}

#[tauri::command]
pub fn transaction_state(state: State<AppState>, session_id: String) -> Result<TransactionState> {
    Ok(state.session(&session_id)?.transaction())
}

#[tauri::command]
pub async fn end_transaction(
    state: State<'_, AppState>,
    session_id: String,
    commit: bool,
) -> Result<()> {
    state.session(&session_id)?.end_transaction(commit).await
}

/// Keluar tanpa bertanya lagi. Transaksi yang masih terbuka di-rollback oleh server.
#[tauri::command]
pub fn quit(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
pub fn list_consoles(state: State<AppState>) -> Result<Vec<Console>> {
    state.store.lock().unwrap().consoles()
}

#[tauri::command]
pub fn save_console(state: State<AppState>, console: Console) -> Result<()> {
    state.store.lock().unwrap().save_console(&console)
}

#[tauri::command]
pub fn delete_console(state: State<AppState>, id: String) -> Result<()> {
    state.store.lock().unwrap().delete_console(&id)
}

#[tauri::command]
pub fn list_history(
    state: State<AppState>,
    connection_id: Option<String>,
    search: String,
) -> Result<Vec<HistoryEntry>> {
    let store = state.store.lock().unwrap();
    store.history(connection_id.as_deref(), &search)
}

#[tauri::command]
pub fn add_history(state: State<AppState>, entry: HistoryEntry) -> Result<()> {
    state.store.lock().unwrap().add_history(&entry)
}

#[tauri::command]
pub fn delete_history(state: State<AppState>, id: i64) -> Result<()> {
    state.store.lock().unwrap().delete_history(id)
}

#[tauri::command]
pub fn clear_history(state: State<AppState>, connection_id: Option<String>) -> Result<()> {
    let store = state.store.lock().unwrap();
    store.clear_history(connection_id.as_deref())
}

/// Ubah baris menjadi teks, untuk pratinjau dan clipboard.
#[tauri::command]
pub async fn export_text(
    columns: Vec<ResultColumn>,
    rows: Vec<Row>,
    options: Options,
) -> Result<String> {
    export::rows_to_text(columns, &rows, options)
}

#[derive(serde::Serialize)]
pub struct Exported {
    name: String,
    count: u64,
}

/// Tanya lokasi file lewat dialog macOS. Path-nya sengaja tidak pernah lewat UI, supaya halaman di
/// webview tidak bisa menulis ke sembarang tempat. None kalau dibatalkan.
fn choose_file(window: &Window, name: &str, options: &Options) -> Result<Option<PathBuf>> {
    let extension = options.format.extension();
    let chosen = window
        .dialog()
        .file()
        .set_parent(window)
        .set_title("Export")
        .set_file_name(format!("{}.{extension}", name.replace(['/', ':'], "_")))
        .add_filter(extension.to_uppercase(), &[extension])
        .blocking_save_file();
    chosen
        .map(|file| {
            file.into_path()
                .map_err(|error| AppError::app(error.to_string()))
        })
        .transpose()
}

fn exported(path: PathBuf, count: u64) -> Option<Exported> {
    let name = path.file_name()?.to_string_lossy().into_owned();
    Some(Exported { name, count })
}

/// Simpan baris yang sudah ada di UI. None kalau dialognya dibatalkan.
#[tauri::command]
pub async fn export_rows(
    window: Window,
    name: String,
    columns: Vec<ResultColumn>,
    rows: Vec<Row>,
    options: Options,
) -> Result<Option<Exported>> {
    let Some(path) = choose_file(&window, &name, &options)? else {
        return Ok(None);
    };
    let count = export::rows_to_file(&path, columns, &rows, options)?;
    Ok(exported(path, count))
}

/// Jalankan query dan simpan semua barisnya. Bisa dihentikan lewat `cancel_query`.
#[tauri::command]
pub async fn export_query(
    window: Window,
    state: State<'_, AppState>,
    session_id: String,
    name: String,
    sql: String,
    options: Options,
    on_event: Channel<u64>,
) -> Result<Option<Exported>> {
    let Some(path) = choose_file(&window, &name, &options)? else {
        return Ok(None);
    };
    let session = state.session(&session_id)?;
    let mut last = Instant::now();
    let count = export::query_to_file(&path, &session, &sql, options, move |count| {
        if last.elapsed() > Duration::from_millis(100) {
            last = Instant::now();
            let _ = on_event.send(count);
        }
    })
    .await?;
    Ok(exported(path, count))
}

/// Pilih file CSV lewat dialog macOS dan kembalikan namanya. None kalau dibatalkan.
#[tauri::command]
pub async fn choose_csv(window: Window, state: State<'_, AppState>) -> Result<Option<String>> {
    let chosen = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Import CSV")
        .add_filter("CSV", &["csv", "tsv", "txt"])
        .blocking_pick_file();
    let Some(file) = chosen else { return Ok(None) };
    let path = file
        .into_path()
        .map_err(|error| AppError::app(error.to_string()))?;
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let name = name.into_owned();
    *state.csv.lock().unwrap() = Some(path);
    Ok(Some(name))
}

impl AppState {
    fn csv(&self) -> Result<PathBuf> {
        let path = self.csv.lock().unwrap().clone();
        path.ok_or_else(|| AppError::app("Pilih file CSV dulu."))
    }
}

/// Beberapa baris pertama dari file yang sudah dipilih. Tanpa `delimiter`, pemisah kolomnya ditebak.
#[tauri::command]
pub async fn preview_csv(
    state: State<'_, AppState>,
    delimiter: Option<char>,
) -> Result<import::Preview> {
    import::preview(&state.csv()?, delimiter)
}

/// Masukkan isi file yang sudah dipilih. Bisa dihentikan lewat `cancel_query`.
#[tauri::command]
pub async fn import_csv(
    state: State<'_, AppState>,
    session_id: String,
    options: import::Options,
    on_event: Channel<u64>,
) -> Result<u64> {
    let session = state.session(&session_id)?;
    let mut last = Instant::now();
    import::import(&state.csv()?, &session, &options, move |count| {
        if last.elapsed() > Duration::from_millis(100) {
            last = Instant::now();
            let _ = on_event.send(count);
        }
    })
    .await
}
