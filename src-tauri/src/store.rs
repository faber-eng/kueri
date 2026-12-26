//! Penyimpanan lokal di SQLite: daftar koneksi, isi tab console, dan riwayat query.

use crate::error::AppError;
use crate::model::{Connection, Console, HistoryEntry, HistoryStatus};
use rusqlite::params;
use std::path::Path;

/// Riwayat yang disimpan untuk tiap koneksi. Yang paling lama dibuang.
const HISTORY_KEPT: i64 = 2000;
/// Riwayat yang dikirim ke UI sekali baca.
const HISTORY_PAGE: i64 = 200;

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
             -- Isi baris yang dihapus ditimpa nol, supaya riwayat yang dihapus benar-benar hilang dari file.
             PRAGMA secure_delete = ON;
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
        if version < 2 {
            db.execute_batch(
                "BEGIN;
                 CREATE TABLE history (
                     id            INTEGER PRIMARY KEY AUTOINCREMENT,
                     connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
                     sql           TEXT NOT NULL,
                     ran_at        INTEGER NOT NULL,
                     status        TEXT NOT NULL,
                     detail        TEXT NOT NULL
                 );
                 CREATE INDEX history_connection ON history (connection_id, id);
                 PRAGMA user_version = 2;
                 COMMIT;",
            )?;
        }
        if version < 3 {
            db.execute_batch(
                "ALTER TABLE consoles ADD COLUMN database TEXT NOT NULL DEFAULT '';
                 PRAGMA user_version = 3;",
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
            .prepare("SELECT id, connection_id, name, content, position, manual, database FROM consoles ORDER BY position, rowid")?;
        let consoles = statement.query_map([], |row| {
            Ok(Console {
                id: row.get(0)?,
                connection_id: row.get(1)?,
                name: row.get(2)?,
                content: row.get(3)?,
                position: row.get(4)?,
                manual: row.get(5)?,
                database: row.get(6)?,
            })
        })?;
        Ok(consoles.collect::<Result<_, _>>()?)
    }

    pub fn save_console(&self, console: &Console) -> Result<(), AppError> {
        self.db.execute(
            "INSERT INTO consoles (id, connection_id, name, content, position, manual, database) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT (id) DO UPDATE SET
                 connection_id = excluded.connection_id,
                 name = excluded.name,
                 content = excluded.content,
                 position = excluded.position,
                 manual = excluded.manual,
                 database = excluded.database",
            params![console.id, console.connection_id, console.name, console.content, console.position, console.manual, console.database],
        )?;
        Ok(())
    }

    pub fn delete_console(&self, id: &str) -> Result<(), AppError> {
        self.db
            .execute("DELETE FROM consoles WHERE id = ?1", [id])?;
        Ok(())
    }

    /// Query yang sama di koneksi yang sama cukup muncul sekali, dengan hasil terakhirnya.
    pub fn add_history(&mut self, entry: &HistoryEntry) -> Result<(), AppError> {
        let transaction = self.db.transaction()?;
        transaction.execute(
            "DELETE FROM history WHERE connection_id = ?1 AND sql = ?2",
            params![entry.connection_id, entry.sql],
        )?;
        transaction.execute(
            "INSERT INTO history (connection_id, sql, ran_at, status, detail) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![entry.connection_id, entry.sql, entry.ran_at, status_text(entry.status), entry.detail],
        )?;
        transaction.execute(
            "DELETE FROM history WHERE connection_id = ?1 AND id <= (
                 SELECT id FROM history WHERE connection_id = ?1 ORDER BY id DESC LIMIT 1 OFFSET ?2)",
            params![entry.connection_id, HISTORY_KEPT],
        )?;
        Ok(transaction.commit()?)
    }

    /// Riwayat terbaru, dari satu koneksi atau dari semuanya. Pencarian mengabaikan huruf besar dan kecil.
    pub fn history(
        &self,
        connection_id: Option<&str>,
        search: &str,
    ) -> Result<Vec<HistoryEntry>, AppError> {
        // instr dipakai karena % dan _ punya arti khusus di LIKE, padahal _ sangat umum di nama kolom.
        let mut statement = self.db.prepare(
            "SELECT id, connection_id, sql, ran_at, status, detail FROM history
             WHERE (?1 IS NULL OR connection_id = ?1) AND instr(lower(sql), lower(?2)) > 0
             ORDER BY id DESC LIMIT ?3",
        )?;
        let entries = statement.query_map(params![connection_id, search, HISTORY_PAGE], |row| {
            Ok(HistoryEntry {
                id: row.get(0)?,
                connection_id: row.get(1)?,
                sql: row.get(2)?,
                ran_at: row.get(3)?,
                status: match row.get::<_, String>(4)?.as_str() {
                    "ok" => HistoryStatus::Ok,
                    "cancelled" => HistoryStatus::Cancelled,
                    _ => HistoryStatus::Error,
                },
                detail: row.get(5)?,
            })
        })?;
        Ok(entries.collect::<Result<_, _>>()?)
    }

    pub fn delete_history(&self, id: i64) -> Result<(), AppError> {
        self.db.execute("DELETE FROM history WHERE id = ?1", [id])?;
        Ok(())
    }

    /// Hapus riwayat satu koneksi, atau semuanya kalau `connection_id` kosong.
    pub fn clear_history(&self, connection_id: Option<&str>) -> Result<(), AppError> {
        self.db.execute(
            "DELETE FROM history WHERE ?1 IS NULL OR connection_id = ?1",
            [connection_id],
        )?;
        Ok(())
    }
}

fn status_text(status: HistoryStatus) -> &'static str {
    match status {
        HistoryStatus::Ok => "ok",
        HistoryStatus::Error => "error",
        HistoryStatus::Cancelled => "cancelled",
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
            databases: Some(vec!["toko".into(), "gudang".into()]),
            ssl_mode: SslMode::VerifyFull,
            ca_path: None,
            environment: Environment::Lokal,
            read_only: false,
            ssh: None,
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
        config.as_object_mut().unwrap().remove("databases");
        store
            .db
            .execute(
                "INSERT INTO connections (id, config) VALUES ('a', ?1)",
                [config.to_string()],
            )
            .unwrap();
        let connection = store.connection("a").unwrap();
        assert_eq!(
            (connection.engine, connection.databases),
            (Engine::Postgres, None)
        );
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
            (
                console.content.as_str(),
                console.manual,
                console.database.as_str()
            ),
            ("SELECT 1", false, "")
        );
    }

    fn ran(connection_id: &str, sql: &str, ran_at: i64) -> HistoryEntry {
        HistoryEntry {
            id: 0,
            connection_id: connection_id.into(),
            sql: sql.into(),
            ran_at,
            status: HistoryStatus::Ok,
            detail: "1 baris, 2 ms".into(),
        }
    }

    fn queries(store: &Store, connection_id: Option<&str>, search: &str) -> Vec<String> {
        let entries = store.history(connection_id, search).unwrap();
        entries.into_iter().map(|entry| entry.sql).collect()
    }

    #[test]
    fn riwayat_terbaru_di_atas_dan_tidak_dobel() {
        let mut store = Store::in_memory().unwrap();
        store.save_connection(&connection("a")).unwrap();
        store.save_connection(&connection("b")).unwrap();
        for (connection_id, sql) in [
            ("a", "SELECT 1"),
            ("a", "SELECT total_harga"),
            ("b", "SELECT 1"),
            ("a", "SELECT 1"),
        ] {
            store.add_history(&ran(connection_id, sql, 5)).unwrap();
        }
        assert_eq!(
            queries(&store, Some("a"), ""),
            ["SELECT 1", "SELECT total_harga"]
        );
        assert_eq!(queries(&store, None, "").len(), 3);
        // _ bukan wildcard, dan huruf besar kecil diabaikan.
        assert_eq!(queries(&store, None, "L_H"), ["SELECT total_harga"]);
        assert!(queries(&store, None, "%").is_empty());

        let mut failed = ran("a", "SELEC", 6);
        failed.status = HistoryStatus::Error;
        store.add_history(&failed).unwrap();
        let newest = store.history(Some("a"), "").unwrap().remove(0);
        failed.id = newest.id;
        assert_eq!(newest, failed);

        store.delete_history(newest.id).unwrap();
        assert_eq!(queries(&store, Some("a"), "").len(), 2);
        store.clear_history(Some("a")).unwrap();
        assert_eq!(queries(&store, None, ""), ["SELECT 1"]);
        store.delete_connection("b").unwrap();
        assert!(queries(&store, None, "").is_empty());
    }

    #[test]
    fn riwayat_lama_dibuang() {
        let mut store = Store::in_memory().unwrap();
        store.save_connection(&connection("a")).unwrap();
        for i in 0..HISTORY_KEPT + 5 {
            store
                .add_history(&ran("a", &format!("SELECT {i}"), i))
                .unwrap();
        }
        let count: i64 = store
            .db
            .query_row("SELECT count(*) FROM history", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, HISTORY_KEPT);
        assert_eq!(
            queries(&store, Some("a"), "")[0],
            format!("SELECT {}", HISTORY_KEPT + 4)
        );
    }

    #[test]
    fn hapus_koneksi_ikut_menghapus_console() {
        let store = Store::in_memory().unwrap();
        store.save_connection(&connection("a")).unwrap();
        let console = Console {
            id: "c".into(),
            connection_id: "a".into(),
            database: "gudang".into(),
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
