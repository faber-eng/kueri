use serde::Serialize;
use std::error::Error as _;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ErrorKind {
    /// Server menolak query (syntax error, kolom tidak ada, dan sebagainya).
    Database,
    /// Koneksi ke server gagal dibuat atau terputus.
    Connection,
    /// Query dihentikan lewat cancel.
    Cancelled,
    /// Masalah di aplikasi sendiri.
    App,
}

/// Satu bentuk error untuk semua command, supaya UI cukup mengenal satu format.
#[derive(Debug, Clone, Serialize, thiserror::Error)]
#[serde(rename_all = "camelCase")]
#[error("{message}")]
pub struct AppError {
    pub kind: ErrorKind,
    pub message: String,
    pub detail: Option<String>,
    pub hint: Option<String>,
    /// SQLSTATE, misalnya 42703 untuk kolom yang tidak ada.
    pub code: Option<String>,
    /// Posisi error di teks SQL, dihitung dalam unit UTF-16 seperti string JavaScript.
    pub position: Option<usize>,
}

impl AppError {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            detail: None,
            hint: None,
            code: None,
            position: None,
        }
    }

    pub fn app(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::App, message)
    }

    /// Ubah error dari driver PostgreSQL. `sql` dipakai untuk menghitung posisi error.
    pub fn from_postgres(error: tokio_postgres::Error, sql: &str) -> Self {
        if let Some(db) = error.as_db_error() {
            let code = db.code().code();
            // 57014: query_canceled. Kelas 28 dan 3D: login gagal dan database tidak ada.
            let kind = match code {
                "57014" => ErrorKind::Cancelled,
                c if c.starts_with("28") || c.starts_with("3D") || c.starts_with("57P") => {
                    ErrorKind::Connection
                }
                _ => ErrorKind::Database,
            };
            let position = match db.position() {
                Some(tokio_postgres::error::ErrorPosition::Original(p)) => {
                    Some(utf16_offset(sql, *p as usize))
                }
                _ => None,
            };
            return Self {
                kind,
                message: db.message().to_string(),
                detail: db.detail().map(str::to_string),
                hint: db.hint().map(str::to_string),
                code: Some(code.to_string()),
                position,
            };
        }

        // Error jaringan biasanya membungkus penyebab aslinya, jadi ambil yang paling dalam.
        let mut message = error.to_string();
        let mut source = error.source();
        while let Some(inner) = source {
            message = inner.to_string();
            source = inner.source();
        }
        Self::new(ErrorKind::Connection, message)
    }
}

/// PostgreSQL menghitung posisi per karakter mulai dari 1, JavaScript per unit UTF-16 mulai dari 0.
fn utf16_offset(sql: &str, position: usize) -> usize {
    sql.chars()
        .take(position.saturating_sub(1))
        .map(char::len_utf16)
        .sum()
}

impl From<rusqlite::Error> for AppError {
    fn from(error: rusqlite::Error) -> Self {
        Self::app(format!("Penyimpanan lokal bermasalah: {error}"))
    }
}

impl From<serde_json::Error> for AppError {
    fn from(error: serde_json::Error) -> Self {
        Self::app(format!("Data koneksi tidak terbaca: {error}"))
    }
}

impl From<keyring::Error> for AppError {
    fn from(error: keyring::Error) -> Self {
        Self::app(format!("Keychain tidak bisa diakses: {error}"))
    }
}

#[cfg(test)]
mod tests {
    use super::utf16_offset;

    #[test]
    fn posisi_error_dihitung_dalam_utf16() {
        assert_eq!(utf16_offset("SELECT x", 8), 7);
        // Emoji adalah satu karakter di PostgreSQL, tapi dua unit di JavaScript.
        assert_eq!(utf16_offset("SELECT '😀', x", 13), 13);
    }
}
