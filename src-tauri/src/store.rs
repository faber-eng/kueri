//! Penyimpanan lokal di SQLite: daftar koneksi dan isi tab console.

use crate::error::AppError;
use crate::model::{Connection, Console};
use rusqlite::params;
use std::path::Path;

pub struct Store {
    db: rusqlite::Connection,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self, AppError> {
        Self::init(rusqlite::Connection::open(path)?)
    }

    pub fn in_memory() -> Result<Self, AppError> {
        Self::init(rusqlite::Connection::open_in_memory()?)
    }

    fn init(db: rusqlite::Connection) -> Result<Self, AppError> {
        // Detail koneksi disimpan sebagai JSON, jadi menambah field baru tidak butuh migrasi tabel.
        db.execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE IF NOT EXISTS connections (
                 id     TEXT PRIMARY KEY,
                 config TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS consoles (
                 id            TEXT PRIMARY KEY,
                 connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
                 name          TEXT NOT NULL,
                 content       TEXT NOT NULL,
                 position      INTEGER NOT NULL
             );",
        )?;
        // user_version mencatat perubahan struktur mana yang sudah diterapkan ke file ini.
        let version: i64 = db.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if version < 1 {
            db.execute_batch(
                "ALTER TABLE consoles ADD COLUMN manual INTEGER NOT NULL DEFAULT 0;
                 PRAGMA user_version = 1;",
            )?;
        }
        Ok(Self { db })
    }

    pub fn connections(&self) -> Result<Vec<Connection>, AppError> {
        let mut statement = self
            .db
            .prepare("SELECT config FROM connections ORDER BY rowid")?;
        let configs = statement.query_map([], |row| row.get::<_, String>(0))?;
        configs
            .map(|config| Ok(serde_json::from_str(&config?)?))
            .collect()
    }

    pub fn connection(&self, id: &str) -> Result<Connection, AppError> {
        self.connections()?
            .into_iter()
            .find(|connection| connection.id == id)
            .ok_or_else(|| AppError::app("Koneksi ini sudah tidak ada."))
    }

    pub fn save_connection(&self, connection: &Connection) -> Result<(), AppError> {
        self.db.execute(
            "INSERT INTO connections (id, config) VALUES (?1, ?2)
             ON CONFLICT (id) DO UPDATE SET config = excluded.config",
            params![connection.id, serde_json::to_string(connection)?],
        )?;
        Ok(())
    }

    /// Console milik koneksi ini ikut terhapus.
    pub fn delete_connection(&self, id: &str) -> Result<(), AppError> {
        self.db
            .execute("DELETE FROM connections WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn consoles(&self) -> Result<Vec<Console>, AppError> {
        let mut statement = self
            .db
            .prepare("SELECT id, connection_id, name, content, position, manual FROM consoles ORDER BY position, rowid")?;
        let consoles = statement.query_map([], |row| {
            Ok(Console {
                id: row.get(0)?,
                connection_id: row.get(1)?,
                name: row.get(2)?,
                content: row.get(3)?,
                position: row.get(4)?,
                manual: row.get(5)?,
            })
        })?;
        Ok(consoles.collect::<Result<_, _>>()?)
    }

    pub fn save_console(&self, console: &Console) -> Result<(), AppError> {
        self.db.execute(
            "INSERT INTO consoles (id, connection_id, name, content, position, manual) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT (id) DO UPDATE SET
                 connection_id = excluded.connection_id,
                 name = excluded.name,
                 content = excluded.content,
                 position = excluded.position,
                 manual = excluded.manual",
            params![console.id, console.connection_id, console.name, console.content, console.position, console.manual],
        )?;
        Ok(())
    }

    pub fn delete_console(&self, id: &str) -> Result<(), AppError> {
        self.db
            .execute("DELETE FROM consoles WHERE id = ?1", [id])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Engine, Environment, SslMode};

    fn connection(id: &str) -> Connection {
        Connection {
            id: id.into(),
            name: "toko_dev".into(),
            engine: Engine::Mysql,
            host: "localhost".into(),
            port: 5432,
            user: "dev".into(),
            database: "toko".into(),
            ssl_mode: SslMode::VerifyFull,
            ca_path: None,
            environment: Environment::Lokal,
            read_only: false,
        }
    }

    #[test]
    fn koneksi_bisa_disimpan_dan_diubah() {
        let store = Store::in_memory().unwrap();
        let mut saved = connection("a");
        store.save_connection(&saved).unwrap();
        saved.port = 5433;
        store.save_connection(&saved).unwrap();
        assert_eq!(store.connections().unwrap(), vec![saved]);
    }

    #[test]
    fn koneksi_dari_versi_lama_dibaca_sebagai_postgres() {
        let store = Store::in_memory().unwrap();
        let mut config = serde_json::to_value(connection("a")).unwrap();
        config.as_object_mut().unwrap().remove("engine");
        store
            .db
            .execute(
                "INSERT INTO connections (id, config) VALUES ('a', ?1)",
                [config.to_string()],
            )
            .unwrap();
        assert_eq!(store.connection("a").unwrap().engine, Engine::Postgres);
    }

    #[test]
    fn file_dari_versi_lama_diperbarui_sekali() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE connections (id TEXT PRIMARY KEY, config TEXT NOT NULL);
             CREATE TABLE consoles (id TEXT PRIMARY KEY, connection_id TEXT NOT NULL, name TEXT NOT NULL,
                 content TEXT NOT NULL, position INTEGER NOT NULL);
             INSERT INTO connections VALUES ('a', '{}');
             INSERT INTO consoles VALUES ('c', 'a', 'console_1.sql', 'SELECT 1', 0);",
        )
        .unwrap();
        let store = Store::init(Store::init(db).unwrap().db).unwrap();
        let console = &store.consoles().unwrap()[0];
        assert_eq!(
            (console.content.as_str(), console.manual),
            ("SELECT 1", false)
        );
    }

    #[test]
    fn hapus_koneksi_ikut_menghapus_console() {
        let store = Store::in_memory().unwrap();
        store.save_connection(&connection("a")).unwrap();
        let console = Console {
            id: "c".into(),
            connection_id: "a".into(),
            name: "console_1.sql".into(),
            content: "SELECT 1;".into(),
            position: 0,
            manual: true,
        };
        store.save_console(&console).unwrap();
        assert_eq!(store.consoles().unwrap(), vec![console]);
        store.delete_connection("a").unwrap();
        assert!(store.consoles().unwrap().is_empty());
    }
}
