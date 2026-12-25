mod commands;
pub mod db;
pub mod error;
pub mod model;
mod secrets;
pub mod store;

use tauri::Manager;

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            // Di macOS: ~/Library/Application Support/dev.kueri.desktop/kueri.db
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let store = store::Store::open(&dir.join("kueri.db"))?;
            app.manage(commands::AppState::new(store));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_connections,
            commands::save_connection,
            commands::delete_connection,
            commands::test_connection,
            commands::open_session,
            commands::close_session,
            commands::list_schemas,
            commands::list_relations,
            commands::table_details,
            commands::run_query,
            commands::cancel_query,
            commands::list_consoles,
            commands::save_console,
            commands::delete_console,
        ])
        .run(tauri::generate_context!())
        .expect("gagal menjalankan Kueri");
}
