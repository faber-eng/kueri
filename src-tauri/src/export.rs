//! Export hasil query ke CSV, JSON, atau SQL. Baris ditulis begitu diterima dari server,
//! jadi tabel sebesar apa pun tidak perlu dimuat ke memori.

use crate::db::Session;
use crate::error::AppError;
use crate::model::{Engine, QueryEvent, ResultColumn, Row};
use serde::Deserialize;
use std::fs::{self, File};
use std::io::{self, BufWriter, Write};
use std::path::Path;
use std::pin::pin;
use std::sync::Mutex;
use tokio::sync::Notify;

/// Jumlah terbesar yang diterima FETCH di PostgreSQL, dikurangi satu baris untuk memeriksa sisanya.
const ALL_ROWS: usize = i32::MAX as usize - 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Format {
    Csv,
    Json,
    Sql,
}

impl Format {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Csv => "csv",
            Self::Json => "json",
            Self::Sql => "sql",
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    pub format: Format,
    /// Pemisah kolom di CSV.
    pub delimiter: char,
    /// Awal statement di format SQL, sampai kata VALUES. Dibuat oleh UI, yang tahu cara mengutip nama.
    pub insert: String,
    pub engine: Engine,
}

struct Exporter<W: Write> {
    out: W,
    options: Options,
    columns: Vec<ResultColumn>,
    /// Nama untuk JSON. Nama yang sama diberi nomor, karena key yang dobel akan saling menimpa.
    keys: Vec<String>,
    count: u64,
}

impl<W: Write> Exporter<W> {
    fn start(mut out: W, options: Options, columns: Vec<ResultColumn>) -> io::Result<Self> {
        match options.format {
            Format::Csv => {
                let names = columns.iter().map(|column| Some(column.name.as_str()));
                write_csv(&mut out, names, options.delimiter)?;
            }
            Format::Json => out.write_all(b"[")?,
            Format::Sql => {}
        }
        Ok(Self {
            keys: unique_names(&columns),
            out,
            options,
            columns,
            count: 0,
        })
    }

    fn row(&mut self, row: &Row) -> io::Result<()> {
        let values = row.iter().map(Option::as_deref);
        match self.options.format {
            Format::Csv => write_csv(&mut self.out, values, self.options.delimiter)?,
            Format::Json => {
                self.out
                    .write_all(if self.count == 0 { b"\n  {" } else { b",\n  {" })?;
                for (i, value) in values.enumerate() {
                    let comma = if i == 0 { "" } else { ", " };
                    let key = json_text(&self.keys[i]);
                    let value = json_value(value, &self.columns[i]);
                    write!(self.out, "{comma}{key}: {value}")?;
                }
                self.out.write_all(b"}")?;
            }
            Format::Sql => {
                let literals: Vec<_> = values
                    .zip(&self.columns)
                    .map(|(value, column)| sql_literal(value, column, self.options.engine))
                    .collect();
                writeln!(
                    self.out,
                    "{} ({});",
                    self.options.insert,
                    literals.join(", ")
                )?;
            }
        }
        self.count += 1;
        Ok(())
    }

    fn finish(mut self) -> io::Result<(W, u64)> {
        if self.options.format == Format::Json {
            self.out
                .write_all(if self.count == 0 { b"]\n" } else { b"\n]\n" })?;
        }
        self.out.flush()?;
        Ok((self.out, self.count))
    }
}

/// NULL ditulis kosong, sedangkan teks kosong ditulis "" supaya keduanya bisa dibedakan.
fn write_csv<'a>(
    out: &mut impl Write,
    values: impl Iterator<Item = Option<&'a str>>,
    delimiter: char,
) -> io::Result<()> {
    for (i, value) in values.enumerate() {
        if i > 0 {
            write!(out, "{delimiter}")?;
        }
        let Some(value) = value else { continue };
        let special = |c: char| c == delimiter || matches!(c, '"' | '\n' | '\r');
        if value.is_empty() || value.contains(special) || value.trim() != value {
            write!(out, "\"{}\"", value.replace('"', "\"\""))?;
        } else {
            out.write_all(value.as_bytes())?;
        }
    }
    out.write_all(b"\n")
}

fn unique_names(columns: &[ResultColumn]) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for column in columns {
        let mut name = column.name.clone();
        let mut number = 2;
        while names.contains(&name) {
            name = format!("{}_{number}", column.name);
            number += 1;
        }
        names.push(name);
    }
    names
}

fn json_text(text: &str) -> String {
    serde_json::Value::from(text).to_string()
}

fn json_value(value: Option<&str>, column: &ResultColumn) -> String {
    let Some(value) = value else {
        return "null".into();
    };
    match column.type_name.as_str() {
        "boolean" if value == "t" => "true".into(),
        "boolean" if value == "f" => "false".into(),
        // Isi kolom JSON dimasukkan sebagai JSON, bukan sebagai teks berisi JSON.
        "json" | "jsonb" if serde_json::from_str::<serde::de::IgnoredAny>(value).is_ok() => {
            value.into()
        }
        // Angka ditulis persis seperti dari server, jadi tidak ada digit yang hilang di file.
        _ if column.numeric && is_number(value) => value.into(),
        _ => json_text(value),
    }
}

pub fn sql_literal(value: Option<&str>, column: &ResultColumn, engine: Engine) -> String {
    let Some(value) = value else {
        return "NULL".into();
    };
    if column.numeric && is_number(value) {
        return value.into();
    }
    let quoted = value.replace('\'', "''");
    if engine == Engine::Postgres {
        return format!("'{quoted}'");
    }
    let binary = matches!(
        column.type_name.as_str(),
        "blob" | "binary" | "varbinary" | "geometry" | "vector"
    );
    let is_hex = value.strip_prefix("0x").is_some_and(|digits| {
        !digits.is_empty()
            && digits.len() % 2 == 0
            && digits.bytes().all(|byte| byte.is_ascii_hexdigit())
    });
    if binary && is_hex {
        return value.into();
    }
    format!("'{}'", quoted.replace('\\', "\\\\"))
}

/// Bentuk angka yang sah di JSON. NaN, Infinity, dan 007 tidak termasuk.
fn is_number(text: &str) -> bool {
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    let unsigned = text.strip_prefix('-').unwrap_or(text);
    let (number, exponent) = match unsigned.split_once(['e', 'E']) {
        Some((number, exponent)) => (number, Some(exponent)),
        None => (unsigned, None),
    };
    let (whole, fraction) = match number.split_once('.') {
        Some((whole, fraction)) => (whole, Some(fraction)),
        None => (number, None),
    };
    digits(whole)
        && (whole == "0" || !whole.starts_with('0'))
        && fraction.is_none_or(digits)
        && exponent.is_none_or(|text| digits(text.strip_prefix(['+', '-']).unwrap_or(text)))
}

fn write_error(error: io::Error) -> AppError {
    AppError::app(format!("File tidak bisa ditulis: {error}"))
}

/// Tulis ke file sementara di folder yang sama, lalu ganti namanya setelah selesai. Kalau export gagal
/// atau dibatalkan, file lama dengan nama itu tetap utuh.
struct Draft<'a> {
    target: &'a Path,
    path: std::path::PathBuf,
    done: bool,
}

impl<'a> Draft<'a> {
    fn create(target: &'a Path) -> Result<(Self, BufWriter<File>), AppError> {
        let name = target.file_name().unwrap_or_default().to_string_lossy();
        let path = target.with_file_name(format!(".{name}.{}.tmp", uuid::Uuid::new_v4()));
        let file = File::create_new(&path).map_err(write_error)?;
        let draft = Self {
            target,
            path,
            done: false,
        };
        Ok((draft, BufWriter::new(file)))
    }

    fn save(mut self, out: BufWriter<File>) -> Result<(), AppError> {
        let file = out
            .into_inner()
            .map_err(|error| write_error(error.into_error()))?;
        file.sync_all().map_err(write_error)?;
        fs::rename(&self.path, self.target).map_err(write_error)?;
        self.done = true;
        Ok(())
    }
}

impl Drop for Draft<'_> {
    fn drop(&mut self) {
        if !self.done {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn write_rows<W: Write>(
    out: W,
    columns: Vec<ResultColumn>,
    rows: &[Row],
    options: Options,
) -> io::Result<(W, u64)> {
    let mut exporter = Exporter::start(out, options, columns)?;
    for row in rows {
        exporter.row(row)?;
    }
    exporter.finish()
}

/// Untuk clipboard dan pratinjau.
pub fn rows_to_text(
    columns: Vec<ResultColumn>,
    rows: &[Row],
    options: Options,
) -> Result<String, AppError> {
    let (bytes, _) = write_rows(Vec::new(), columns, rows, options).map_err(write_error)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

pub fn rows_to_file(
    path: &Path,
    columns: Vec<ResultColumn>,
    rows: &[Row],
    options: Options,
) -> Result<u64, AppError> {
    let (draft, out) = Draft::create(path)?;
    let (out, count) = write_rows(out, columns, rows, options).map_err(write_error)?;
    draft.save(out)?;
    Ok(count)
}

/// Jalankan query dan tulis semua barisnya ke file. `progress` dipanggil dengan jumlah baris sejauh ini.
pub async fn query_to_file(
    path: &Path,
    session: &Session,
    sql: &str,
    options: Options,
    progress: impl FnMut(u64) + Send,
) -> Result<u64, AppError> {
    let (draft, out) = Draft::create(path)?;
    let (out, count) = stream(out, session, sql, options, progress).await?;
    draft.save(out)?;
    Ok(count)
}

enum Stage<W: Write> {
    /// Menunggu info kolom, yang dibutuhkan untuk menulis judul.
    Waiting(W, Options),
    Writing(Exporter<W>),
    Failed(io::Error),
    Empty,
}

pub async fn stream<W: Write + Send>(
    out: W,
    session: &Session,
    sql: &str,
    options: Options,
    mut progress: impl FnMut(u64) + Send,
) -> Result<(W, u64), AppError> {
    let stage = Mutex::new(Stage::Waiting(out, options));
    let failed = Notify::new();
    let on_event = |event| {
        let mut stage = stage.lock().unwrap();
        let next = match (std::mem::replace(&mut *stage, Stage::Empty), event) {
            (Stage::Waiting(out, options), QueryEvent::Columns { columns }) => {
                Exporter::start(out, options, columns)
            }
            (Stage::Writing(mut exporter), QueryEvent::Rows { rows }) => {
                let written = rows.iter().try_for_each(|row| exporter.row(row));
                progress(exporter.count);
                written.map(|()| exporter)
            }
            (other, _) => {
                *stage = other;
                return;
            }
        };
        *stage = match next {
            Ok(exporter) => Stage::Writing(exporter),
            Err(error) => {
                failed.notify_one();
                Stage::Failed(error)
            }
        };
    };

    let summary = {
        let mut run = pin!(session.run(sql, ALL_ROWS, false, on_event));
        tokio::select! {
            result = &mut run => result,
            // Misalnya disk penuh. Hentikan query-nya, tapi tetap tunggu selesai supaya session
            // bisa dipakai lagi.
            () = failed.notified() => {
                let _ = session.cancel().await;
                run.await
            }
        }
    };
    match stage.into_inner().unwrap() {
        Stage::Failed(error) => Err(write_error(error)),
        Stage::Writing(exporter) => {
            if summary?.truncated {
                return Err(AppError::app("Barisnya terlalu banyak untuk satu file."));
            }
            exporter.finish().map_err(write_error)
        }
        _ => {
            summary?;
            Err(AppError::app(
                "Query ini tidak menghasilkan baris yang bisa di-export.",
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn column(name: &str, type_name: &str, numeric: bool) -> ResultColumn {
        ResultColumn {
            name: name.into(),
            type_name: type_name.into(),
            numeric,
        }
    }

    fn export(
        format: Format,
        engine: Engine,
        columns: &[ResultColumn],
        rows: &[&[Option<&str>]],
    ) -> String {
        let options = Options {
            format,
            delimiter: ';',
            insert: "INSERT INTO t (a) VALUES".into(),
            engine,
        };
        let rows: Vec<Row> = rows
            .iter()
            .map(|row| row.iter().map(|value| value.map(str::to_string)).collect())
            .collect();
        rows_to_text(columns.to_vec(), &rows, options).unwrap()
    }

    #[test]
    fn csv_dikutip_kalau_perlu() {
        let columns = [column("a", "text", false), column("b;c", "text", false)];
        let rows: &[&[Option<&str>]] = &[
            &[Some("biasa, koma"), None],
            &[Some(""), Some("titik;koma")],
            &[Some("kutip \" dua"), Some("baris\nbaru")],
            &[Some(" spasi"), Some("é")],
        ];
        assert_eq!(
            export(Format::Csv, Engine::Postgres, &columns, rows),
            "a;\"b;c\"\nbiasa, koma;\n\"\";\"titik;koma\"\n\"kutip \"\" dua\";\"baris\nbaru\"\n\" spasi\";é\n"
        );
    }

    #[test]
    fn json_memakai_tipe_aslinya() {
        let columns = [
            column("id", "bigint", true),
            column("id", "numeric", true),
            column("aktif", "boolean", false),
            column("data", "jsonb", false),
            column("kode", "text", false),
        ];
        let text = export(
            Format::Json,
            Engine::Postgres,
            &columns,
            &[
                &[
                    Some("9007199254740993"),
                    Some("5.00"),
                    Some("t"),
                    Some("{\"a\": [1]}"),
                    Some("007"),
                ],
                &[None, Some("NaN"), Some("f"), None, Some("a\"b\n")],
            ],
        );
        assert_eq!(
            text,
            "[\n  {\"id\": 9007199254740993, \"id_2\": 5.00, \"aktif\": true, \"data\": {\"a\": [1]}, \"kode\": \"007\"},\n  \
             {\"id\": null, \"id_2\": \"NaN\", \"aktif\": false, \"data\": null, \"kode\": \"a\\\"b\\n\"}\n]\n"
        );
        serde_json::from_str::<serde_json::Value>(&text).unwrap();
        assert_eq!(
            export(Format::Json, Engine::Postgres, &columns, &[]),
            "[]\n"
        );
    }

    #[test]
    fn sql_mengikuti_database_nya() {
        let columns = [
            column("a", "int", true),
            column("b", "varchar", false),
            column("c", "blob", false),
        ];
        let rows: &[&[Option<&str>]] = &[
            &[Some("-1.5"), Some("it's \\ 0xff"), Some("0xff00")],
            &[None; 3],
        ];
        assert_eq!(
            export(Format::Sql, Engine::Mysql, &columns, rows),
            "INSERT INTO t (a) VALUES (-1.5, 'it''s \\\\ 0xff', 0xff00);\nINSERT INTO t (a) VALUES (NULL, NULL, NULL);\n"
        );
        assert!(
            export(Format::Sql, Engine::Postgres, &columns, rows)
                .contains("'it''s \\ 0xff', '0xff00'")
        );
    }

    #[test]
    fn bentuk_angka() {
        for text in ["0", "-1", "10.50", "1e20", "1.5E-7"] {
            assert!(is_number(text), "{text}");
        }
        for text in ["", "-", "007", "1.", ".5", "NaN", "1e", "$5.00", "1,5"] {
            assert!(!is_number(text), "{text}");
        }
    }

    #[test]
    fn export_yang_gagal_tidak_merusak_file_lama() {
        let dir = std::env::temp_dir().join(format!("kueri-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let target = dir.join("data.csv");
        fs::write(&target, "lama").unwrap();
        let (draft, mut out) = Draft::create(&target).unwrap();
        out.write_all(b"setengah").unwrap();
        drop((out, draft));
        assert_eq!(fs::read_to_string(&target).unwrap(), "lama");
        let (draft, mut out) = Draft::create(&target).unwrap();
        out.write_all(b"baru").unwrap();
        draft.save(out).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "baru");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(&dir).unwrap();
    }
}
