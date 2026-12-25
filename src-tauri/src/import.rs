//! Import CSV ke tabel. File dibaca sedikit demi sedikit dan semuanya masuk dalam satu transaksi,
//! jadi kalau ada satu baris yang ditolak, tabelnya tetap seperti semula.

use crate::db::Session;
use crate::error::AppError;
use crate::export::sql_literal;
use crate::model::{Change, Engine, ResultColumn, Row};
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::sync::Mutex;

/// Satu INSERT memuat beberapa baris supaya cepat, tapi dibatasi supaya letak baris yang salah tetap jelas
/// dan statement-nya tidak melewati batas ukuran di MySQL.
const BATCH_ROWS: usize = 100;
const BATCH_BYTES: usize = 512 * 1024;
const PREVIEW_ROWS: usize = 6;
const DELIMITERS: [u8; 3] = *b",;\t";

/// Isi sel yang kosong. Sel berisi `""` selalu dianggap teks kosong, sama seperti hasil export Kueri.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Empty {
    Null,
    Text,
    Default,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Target {
    /// Urutan kolom di file, mulai dari 0.
    pub index: usize,
    /// Kolom tabel yang diisi.
    pub column: ResultColumn,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    pub delimiter: char,
    /// Baris pertama berisi nama kolom, jadi tidak ikut masuk.
    pub header: bool,
    pub empty: Empty,
    /// Awal statement sampai kata VALUES, dengan urutan kolom yang sama dengan `targets`.
    pub insert: String,
    pub engine: Engine,
    pub targets: Vec<Target>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Preview {
    pub delimiter: char,
    /// Beberapa baris pertama, termasuk judulnya. None berarti selnya kosong.
    pub rows: Vec<Row>,
}

struct Field {
    text: String,
    quoted: bool,
}

/// Pembaca CSV sendiri, karena perlu tahu apakah sel yang kosong ditulis dengan tanda kutip.
struct CsvReader<R: BufRead> {
    input: R,
    delimiter: u8,
    /// Nomor baris di file, seperti yang terlihat di editor teks.
    line: u64,
    /// Jumlah kolom di baris pertama. Baris lain harus sama.
    width: Option<usize>,
}

impl<R: BufRead> CsvReader<R> {
    fn new(mut input: R, delimiter: u8) -> Result<Self, AppError> {
        // Excel menulis tanda ini di awal file UTF-8.
        if input
            .fill_buf()
            .map_err(read_error)?
            .starts_with(b"\xEF\xBB\xBF")
        {
            input.consume(3);
        }
        Ok(Self {
            input,
            delimiter,
            line: 1,
            width: None,
        })
    }

    fn peek(&mut self) -> Result<Option<u8>, AppError> {
        Ok(self.input.fill_buf().map_err(read_error)?.first().copied())
    }

    fn next_byte(&mut self) -> Result<Option<u8>, AppError> {
        let byte = self.peek()?;
        if byte.is_some() {
            self.input.consume(1);
        }
        if byte == Some(b'\n') {
            self.line += 1;
        }
        Ok(byte)
    }

    /// Satu baris beserta nomornya, atau None kalau file sudah habis.
    fn row(&mut self) -> Result<Option<(u64, Vec<Field>)>, AppError> {
        loop {
            let line = self.line;
            if self.peek()?.is_none() {
                return Ok(None);
            }
            let mut fields = Vec::new();
            loop {
                let (field, more) = self.field(line)?;
                fields.push(field);
                if !more {
                    break;
                }
            }
            // Baris kosong dilewati, kecuali di file satu kolom karena di situ artinya sel kosong.
            let blank = fields.len() == 1 && fields[0].text.is_empty() && !fields[0].quoted;
            if blank && self.width != Some(1) {
                continue;
            }
            let width = *self.width.get_or_insert(fields.len());
            if fields.len() != width {
                return Err(AppError::app(format!(
                    "Baris {line} punya {} kolom, padahal baris pertama punya {width}. Cek pemisah kolomnya.",
                    fields.len()
                )));
            }
            return Ok(Some((line, fields)));
        }
    }

    /// Satu sel, dan apakah masih ada sel lain setelahnya di baris yang sama.
    fn field(&mut self, line: u64) -> Result<(Field, bool), AppError> {
        let mut bytes = Vec::new();
        let quoted = self.peek()? == Some(b'"');
        if quoted {
            self.next_byte()?;
            loop {
                match self.next_byte()? {
                    // Dua tanda kutip berturut-turut berarti satu tanda kutip di dalam teks.
                    Some(b'"') if self.peek()? == Some(b'"') => {
                        self.next_byte()?;
                        bytes.push(b'"');
                    }
                    Some(b'"') => break,
                    Some(byte) => bytes.push(byte),
                    None => {
                        return Err(AppError::app(format!(
                            "Tanda kutip yang dibuka di baris {line} tidak pernah ditutup."
                        )));
                    }
                }
            }
        }
        let more = loop {
            match self.next_byte()? {
                None | Some(b'\n') => break false,
                Some(b'\r') => {
                    if self.peek()? == Some(b'\n') {
                        self.next_byte()?;
                    } else {
                        self.line += 1; // Format Mac lama, tanpa \n.
                    }
                    break false;
                }
                Some(byte) if byte == self.delimiter => break true,
                Some(byte) => bytes.push(byte),
            }
        };
        let text = String::from_utf8(bytes).map_err(|_| {
            AppError::app(format!(
                "Baris {line} bukan teks UTF-8. Simpan ulang file-nya sebagai CSV UTF-8."
            ))
        })?;
        Ok((Field { text, quoted }, more))
    }
}

fn read_error(error: std::io::Error) -> AppError {
    AppError::app(format!("File tidak bisa dibaca: {error}"))
}

fn open(path: &Path) -> Result<BufReader<File>, AppError> {
    File::open(path).map(BufReader::new).map_err(read_error)
}

/// Pemisah kolom ditebak dari yang membagi baris pertama paling banyak, kecuali kalau sudah dipilih.
pub fn preview(path: &Path, delimiter: Option<char>) -> Result<Preview, AppError> {
    let delimiter = match delimiter {
        Some(delimiter) => ascii(delimiter)?,
        None => {
            let mut best = (0, DELIMITERS[0]);
            for delimiter in DELIMITERS {
                let first = CsvReader::new(open(path)?, delimiter)?.row()?;
                let count = first.map_or(0, |(_, fields)| fields.len());
                if count > best.0 {
                    best = (count, delimiter);
                }
            }
            best.1
        }
    };
    let mut reader = CsvReader::new(open(path)?, delimiter)?;
    let mut rows = Vec::new();
    while rows.len() < PREVIEW_ROWS {
        let Some((_, fields)) = reader.row()? else {
            break;
        };
        let value = |field: Field| (field.quoted || !field.text.is_empty()).then_some(field.text);
        rows.push(fields.into_iter().map(value).collect());
    }
    if rows.is_empty() {
        return Err(AppError::app("File ini kosong."));
    }
    Ok(Preview {
        delimiter: delimiter.into(),
        rows,
    })
}

fn ascii(delimiter: char) -> Result<u8, AppError> {
    u8::try_from(delimiter).map_err(|_| AppError::app("Pemisah kolom tidak didukung."))
}

/// Posisi terakhir di file, untuk kemajuan dan untuk menunjuk letak baris yang ditolak.
#[derive(Default)]
struct Progress {
    count: u64,
    first_line: u64,
    last_line: u64,
}

struct Batches<'a, R: BufRead, P: FnMut(u64)> {
    reader: CsvReader<R>,
    options: &'a Options,
    progress: &'a Mutex<Progress>,
    report: P,
    /// Berhenti setelah satu error, karena sisa file-nya tidak bisa dipercaya.
    failed: bool,
}

impl<R: BufRead, P: FnMut(u64)> Batches<'_, R, P> {
    fn values(&self, fields: &[Field]) -> String {
        let literals: Vec<String> = self
            .options
            .targets
            .iter()
            .map(|target| {
                let field = &fields[target.index];
                let value = match (field.text.is_empty() && !field.quoted, self.options.empty) {
                    (true, Empty::Default) => return "DEFAULT".into(),
                    (true, Empty::Null) => None,
                    _ => Some(field.text.as_str()),
                };
                sql_literal(value, &target.column, self.options.engine)
            })
            .collect();
        format!("({})", literals.join(", "))
    }

    fn batch(&mut self) -> Result<Option<Change>, AppError> {
        let mut progress = self.progress.lock().unwrap();
        // Diminta lagi berarti statement sebelumnya sudah berhasil.
        (self.report)(progress.count);
        let mut sql = String::new();
        let mut rows = 0;
        while rows < BATCH_ROWS && sql.len() < BATCH_BYTES {
            let Some((line, fields)) = self.reader.row()? else {
                break;
            };
            if rows == 0 {
                sql = format!("{} ", self.options.insert);
                progress.first_line = line;
            } else {
                sql.push_str(", ");
            }
            sql += &self.values(&fields);
            progress.last_line = line;
            rows += 1;
        }
        progress.count += rows as u64;
        Ok((rows > 0).then_some(Change {
            sql,
            single_row: false,
        }))
    }
}

impl<R: BufRead, P: FnMut(u64)> Iterator for Batches<'_, R, P> {
    type Item = Result<Change, AppError>;

    fn next(&mut self) -> Option<Self::Item> {
        if self.failed {
            return None;
        }
        let batch = self.batch().transpose();
        self.failed = matches!(batch, Some(Err(_)));
        batch
    }
}

/// Masukkan semua baris dan kembalikan jumlahnya. `report` dipanggil dengan jumlah baris sejauh ini.
pub async fn import(
    path: &Path,
    session: &Session,
    options: &Options,
    report: impl FnMut(u64) + Send,
) -> Result<u64, AppError> {
    let mut reader = CsvReader::new(open(path)?, ascii(options.delimiter)?)?;
    if options.header {
        reader.row()?;
    }
    if options.targets.is_empty() {
        return Err(AppError::app("Pilih minimal satu kolom."));
    }
    if reader.peek()?.is_none() {
        return Err(AppError::app("File ini tidak punya baris data."));
    }
    let progress = Mutex::new(Progress::default());
    let batches = Batches {
        reader,
        options,
        progress: &progress,
        report,
        failed: false,
    };
    let result = session.insert_all(batches).await;
    let progress = progress.into_inner().unwrap();
    result.map(|()| progress.count).map_err(|error| {
        // Hanya error dari server yang butuh keterangan letak. Error pembaca CSV sudah menyebut barisnya.
        if error.code.is_none() || error.kind != crate::error::ErrorKind::Database {
            return error;
        }
        let place = if progress.first_line == progress.last_line {
            format!("Ditolak di baris {}.", progress.first_line)
        } else {
            format!(
                "Ditolak di antara baris {} dan {}.",
                progress.first_line, progress.last_line
            )
        };
        let detail = error.detail.map(|text| format!("{text} "));
        AppError {
            position: None,
            detail: Some(format!("{}{place}", detail.unwrap_or_default())),
            ..error
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(text: &str, delimiter: u8) -> Result<Vec<(u64, Vec<String>)>, AppError> {
        let mut reader = CsvReader::new(text.as_bytes(), delimiter)?;
        let mut rows = Vec::new();
        while let Some((line, fields)) = reader.row()? {
            // Tanda ~ menandai sel yang ditulis dengan kutip.
            let show =
                |field: Field| format!("{}{}", if field.quoted { "~" } else { "" }, field.text);
            rows.push((line, fields.into_iter().map(show).collect()));
        }
        Ok(rows)
    }

    #[test]
    fn membaca_kutip_baris_baru_dan_sel_kosong() {
        let text = "\u{feff}id,catatan\r\n1,\"a, \"\"b\"\"\nc\"\r\n\r\n2,\n3,\"\"\n4, x \"y\"";
        let rows = read(text, b',').unwrap();
        let expected: [(u64, &[&str]); 5] = [
            (1, &["id", "catatan"]),
            (2, &["1", "~a, \"b\"\nc"]),
            (5, &["2", ""]),
            (6, &["3", "~"]),
            (7, &["4", " x \"y\""]),
        ];
        assert_eq!(rows.len(), expected.len());
        for ((line, fields), (want_line, want)) in rows.iter().zip(expected) {
            assert_eq!(
                (*line, fields.as_slice()),
                (want_line, want.map_to_strings().as_slice())
            );
        }
    }

    trait ToStrings {
        fn map_to_strings(&self) -> Vec<String>;
    }
    impl ToStrings for &[&str] {
        fn map_to_strings(&self) -> Vec<String> {
            self.iter().map(|text| text.to_string()).collect()
        }
    }

    #[test]
    fn baris_kosong_di_file_satu_kolom_adalah_sel_kosong() {
        assert_eq!(read("a\n1\n\n2\n", b',').unwrap().len(), 4);
        assert_eq!(read("a,b\n1,2\n\n\n", b',').unwrap().len(), 2);
    }

    #[test]
    fn file_yang_rusak_menyebut_barisnya() {
        let message = |text: &str| read(text, b',').unwrap_err().message;
        assert!(message("a,b\n1,2\n1,2,3\n").starts_with("Baris 3 punya 3 kolom"));
        assert!(message("a,b\n1,\"x\n\n").contains("dibuka di baris 2"));
        let mut reader = CsvReader::new(&b"a\ncaf\xE9\n"[..], b',').unwrap();
        reader.row().unwrap();
        let Err(error) = reader.row() else { panic!() };
        assert!(error.message.starts_with("Baris 2 bukan teks UTF-8"));
    }

    #[test]
    fn menebak_pemisah_kolom() {
        let path = std::env::temp_dir().join(format!("kueri-{}.csv", uuid::Uuid::new_v4()));
        std::fs::write(&path, "nama;harga\n\"a;b\";1,5\n;\"\"\n").unwrap();
        let found = preview(&path, None).unwrap();
        assert_eq!(found.delimiter, ';');
        assert_eq!(found.rows[1], [Some("a;b".to_string()), Some("1,5".into())]);
        assert_eq!(found.rows[2], [None, Some(String::new())]);
        assert_eq!(
            preview(&path, Some(',')).unwrap_err().kind,
            crate::error::ErrorKind::App
        );
        std::fs::remove_file(&path).unwrap();
    }
}
