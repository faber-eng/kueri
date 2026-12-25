//! Fungsi yang bisa dipanggil dari UI. Isinya tipis: ambil state, panggil modul lain, kembalikan hasil.

use crate::db::Session;
use crate::error::AppError;
use crate::export::{self, Options};
use crate::model::{
    CatalogTable, Change, Connection, Console, HistoryEntry, QueryEvent, QuerySummary, Relation,
    ResultColumn, Row, TableDetails, TransactionState,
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
}

impl AppState {
    pub fn new(store: Store) -> Self {
        Self {
            store: Mutex::new(store),
            sessions: Mutex::default(),
            unsubmitted: AtomicBool::new(false),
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

async fn saved_password(connection_id: &str) -> Result<Option<String>> {
    let id = connection_id.to_string();
    keychain(move || secrets::get(&id)).await
}

#[tauri::command]
pub fn list_connections(state: State<AppState>) -> Result<Vec<Connection>> {
    state.store.lock().unwrap().connections()
}

/// `password` None berarti password yang tersimpan tidak diubah.
#[tauri::command]
pub async fn save_connection(
    state: State<'_, AppState>,
    mut connection: Connection,
    password: Option<String>,
) -> Result<Connection> {
    if connection.id.is_empty() {
        connection.id = Uuid::new_v4().to_string();
    }
    if let Some(password) = password {
        let id = connection.id.clone();
        keychain(move || secrets::set(&id, &password)).await?;
    }
    state.store.lock().unwrap().save_connection(&connection)?;
    Ok(connection)
}

#[tauri::command]
pub async fn delete_connection(state: State<'_, AppState>, id: String) -> Result<()> {
    let key = id.clone();
    keychain(move || secrets::delete(&key)).await?;
    state.store.lock().unwrap().delete_connection(&id)
}

/// Mengembalikan versi server kalau berhasil.
#[tauri::command]
pub async fn test_connection(connection: Connection, password: Option<String>) -> Result<String> {
    let password = match password {
        None if !connection.id.is_empty() => saved_password(&connection.id).await?,
        other => other,
    };
    Session::connect(&connection, password.as_deref())
        .await?
        .server_version()
        .await
}

#[tauri::command]
pub async fn open_session(state: State<'_, AppState>, connection_id: String) -> Result<String> {
    let connection = state.store.lock().unwrap().connection(&connection_id)?;
    let password = saved_password(&connection_id).await?;
    let session = Session::connect(&connection, password.as_deref()).await?;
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
