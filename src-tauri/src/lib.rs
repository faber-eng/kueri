mod commands;
pub mod db;
pub mod error;
pub mod export;
pub mod import;
pub mod model;
mod secrets;
pub mod ssh;
pub mod store;

use commands::AppState;
use std::path::PathBuf;
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, WindowEvent};

/// Ganti `~/` dengan folder home, seperti di terminal.
fn expand_home(path: &str) -> PathBuf {
    match (path.strip_prefix("~/"), std::env::home_dir()) {
        (Some(rest), Some(home)) => home.join(rest),
        _ => path.into(),
    }
}

const QUIT: &str = "keluar";
/// Dikirim ke UI saat app mau ditutup padahal masih ada perubahan yang belum disimpan.
const CLOSE_BLOCKED: &str = "close-blocked";

/// Menu bawaan Tauri diganti karena dua hal: Cmd+Q harus lewat pemeriksaan transaksi,
/// dan Cmd+W dipakai untuk menutup tab, bukan window.
fn menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let quit = MenuItemBuilder::with_id(QUIT, "Keluar dari Kueri")
        .accelerator("Cmd+Q")
        .build(app)?;
    let kueri = SubmenuBuilder::new(app, "Kueri")
        .about(None)
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(&quit)
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let window = SubmenuBuilder::new(app, "Window")
        .minimize()
        .fullscreen()
        .build()?;
    MenuBuilder::new(app)
        .items(&[&kueri, &edit, &window])
        .build()
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .menu(menu)
        .on_menu_event(|app, event| {
            if event.id() != QUIT {
                return;
            }
            if app.state::<AppState>().has_unsaved_work() {
                let _ = app.emit(CLOSE_BLOCKED, ());
            } else {
                app.exit(0);
            }
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event
                && window.state::<AppState>().has_unsaved_work()
            {
                api.prevent_close();
                let _ = window.emit(CLOSE_BLOCKED, ());
            }
        })
        .setup(|app| {
            // Di macOS: ~/Library/Application Support/dev.kueri.desktop/kueri.db
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let store = store::Store::open(&dir.join("kueri.db"))?;
            app.manage(AppState::new(store, dir.join("known_hosts")));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_connections,
            commands::save_connection,
            commands::delete_connection,
            commands::test_connection,
            commands::trust_host,
            commands::open_session,
            commands::close_session,
            commands::list_databases,
            commands::list_schemas,
            commands::list_relations,
            commands::load_catalog,
            commands::table_details,
            commands::foreign_keys,
            commands::table_ddl,
            commands::run_query,
            commands::explain_query,
            commands::cancel_query,
            commands::apply_changes,
            commands::set_unsubmitted,
            commands::transaction_state,
            commands::end_transaction,
            commands::quit,
            commands::list_consoles,
            commands::save_console,
            commands::delete_console,
            commands::export_text,
            commands::export_rows,
            commands::export_query,
            commands::choose_csv,
            commands::preview_csv,
            commands::import_csv,
            commands::list_history,
            commands::add_history,
            commands::delete_history,
            commands::clear_history,
        ])
        .run(tauri::generate_context!())
        .expect("gagal menjalankan Kueri");
}
