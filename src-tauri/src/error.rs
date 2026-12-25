use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ErrorKind {
    /// Server menolak query (syntax error, kolom tidak ada, dan sebagainya).
    Database,
    /// Koneksi ke server gagal dibuat atau terputus.
    Connection,
    /// Server SSH belum pernah dipercaya. `detail` berisi sidik jari kuncinya.
    UntrustedHost,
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
    /// Kode dari server: SQLSTATE di PostgreSQL (42703), nomor error di MySQL (1054).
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

        Self::new(ErrorKind::Connection, root_cause(&error))
    }

    /// Ubah error dari driver MySQL. `sql` dipakai untuk mencari posisi error.
    pub fn from_mysql(error: mysql_async::Error, sql: &str) -> Self {
        use mysql_async::{DriverError, Error};
        match error {
            Error::Server(server) => {
                let kind = match server.code {
                    1317 => ErrorKind::Cancelled,
                    // Server dimatikan, atau koneksi diputus karena terlalu lama diam.
                    1053 | 1927 | 4031 => ErrorKind::Connection,
                    _ => ErrorKind::Database,
                };
                Self {
                    position: mysql_position(server.code, &server.message, sql),
                    code: Some(server.code.to_string()),
                    ..Self::new(kind, server.message)
                }
            }
            Error::Io(_) | Error::Driver(DriverError::ConnectionClosed) if !sql.is_empty() => {
                Self::disconnected()
            }
            // Untuk nama user yang tidak ada, MySQL menyamarkannya dengan metode login acak. Jadi
            // error ini lebih sering berarti salah nama user daripada metode yang tidak didukung.
            Error::Driver(DriverError::UnknownAuthPlugin { name }) => Self {
                detail: Some(format!(
                    "Kalau sudah benar, akun ini memakai metode login {name} yang belum didukung Kueri."
                )),
                ..Self::new(
                    ErrorKind::Connection,
                    "Login ditolak server. Cek user dan password-nya.",
                )
            },
            other => Self::new(ErrorKind::Connection, root_cause(&other)),
        }
    }

    pub fn disconnected() -> Self {
        Self::new(
            ErrorKind::Connection,
            "Koneksi ke server terputus. Jalankan lagi untuk menyambung ulang.",
        )
    }
}

/// Error jaringan biasanya membungkus penyebab aslinya, jadi ambil yang paling dalam.
fn root_cause(error: &dyn std::error::Error) -> String {
    let mut cause = error;
    while let Some(inner) = cause.source() {
        cause = inner;
    }
    cause.to_string()
}

/// MySQL tidak mengirim posisi error, jadi dicari dari pesannya. None kalau tidak bisa dipastikan.
fn mysql_position(code: u16, message: &str, sql: &str) -> Option<usize> {
    let byte = match code {
        // Syntax error: "... near 'FORM orders' at line 2". Potongannya paling panjang 80 karakter.
        1064 => {
            let (before, line) = message.rsplit_once("' at line ")?;
            let near = before.split_once("near '")?.1;
            if near.is_empty() {
                return None;
            }
            if sql.ends_with(near) {
                sql.len() - near.len()
            } else {
                let lines_before = line.trim().parse::<usize>().ok()?.saturating_sub(1);
                let start: usize = sql
                    .split_inclusive('\n')
                    .take(lines_before)
                    .map(str::len)
                    .sum();
                start + sql[start..].find(near)?
            }
        }
        // Kolom, tabel, atau fungsi tidak ada. Namanya ditandai hanya kalau muncul tepat sekali.
        1054 | 1146 => {
            let name = message.split('\'').nth(1)?;
            only_word(sql, name).or_else(|| only_word(sql, name.rsplit('.').next()?))?
        }
        _ => return None,
    };
    Some(sql[..byte].encode_utf16().count())
}

/// Letak `word` di `sql` kalau muncul sebagai kata utuh tepat sekali.
fn only_word(sql: &str, word: &str) -> Option<usize> {
    let part_of_word = |c: char| c.is_alphanumeric() || c == '_' || c == '$';
    let mut found = sql.match_indices(word).filter(|(at, _)| {
        !sql[..*at].ends_with(part_of_word) && !sql[at + word.len()..].starts_with(part_of_word)
    });
    match (found.next(), found.next()) {
        (Some((at, _)), None) if !word.is_empty() => Some(at),
        _ => None,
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
    use super::{mysql_position, utf16_offset};

    #[test]
    fn posisi_error_dihitung_dalam_utf16() {
        assert_eq!(utf16_offset("SELECT x", 8), 7);
        // Emoji adalah satu karakter di PostgreSQL, tapi dua unit di JavaScript.
        assert_eq!(utf16_offset("SELECT '😀', x", 13), 13);
    }

    #[test]
    fn posisi_error_mysql_dicari_dari_pesannya() {
        let syntax = |near: &str, line: usize| {
            format!(
                "You have an error in your SQL syntax; check the manual near '{near}' at line {line}"
            )
        };
        let at = |code, message: &str, sql: &str| mysql_position(code, message, sql);

        assert_eq!(
            at(1064, &syntax("FORM t", 2), "SELECT '😀'\nFORM t"),
            Some(12)
        );
        // Potongan 80 karakter tidak sampai ke akhir query, jadi dicari mulai dari barisnya.
        assert_eq!(
            at(1064, &syntax("x x", 2), "SELECT 'x x'\nx x, 'lanjutan'"),
            Some(13)
        );
        assert_eq!(at(1064, &syntax("", 1), "SELECT"), None);

        let column = "Unknown column 'o.totl' in 'field list'";
        assert_eq!(at(1054, column, "SELECT o.totl FROM orders o"), Some(7));
        assert_eq!(
            at(
                1146,
                "Table 'toko.ordr' doesn't exist",
                "SELECT * FROM ordr"
            ),
            Some(14)
        );
        // Lebih dari satu kemungkinan: lebih baik tidak menandai daripada salah.
        assert_eq!(
            at(1054, "Unknown column 'a' in 'field list'", "SELECT a, a"),
            None
        );
        assert_eq!(
            at(
                1062,
                "Duplicate entry 'a' for key 'b'",
                "INSERT INTO b VALUES ('a')"
            ),
            None
        );
    }
}
