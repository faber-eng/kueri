//! Pembacaan SQL seperlunya. Ini bukan parser, hanya cukup untuk mengenali jenis statement.

/// Buang spasi, komentar, dan kurung buka di awal statement.
fn skip_leading(mut sql: &str) -> &str {
    loop {
        sql = sql.trim_start_matches(|c: char| c.is_whitespace() || c == '(');
        if let Some(rest) = sql.strip_prefix("--").or_else(|| sql.strip_prefix('#')) {
            sql = rest.split_once('\n').map_or("", |(_, after)| after);
        } else if let Some(rest) = sql.strip_prefix("/*").filter(|rest| !rest.starts_with('!')) {
            // Isi /*! ... */ dijalankan oleh MySQL, jadi bukan komentar.
            sql = rest.split_once("*/").map_or("", |(_, after)| after);
        } else {
            return sql;
        }
    }
}

/// Semua kata di statement dalam huruf kecil, tanpa komentar di awal.
fn words(sql: &str) -> impl Iterator<Item = String> + '_ {
    skip_leading(sql)
        .split(|c: char| !c.is_alphanumeric() && c != '_')
        .filter(|word| !word.is_empty())
        .map(str::to_lowercase)
}

/// Statement yang hanya membaca, jadi aman dihentikan di tengah atau dijalankan ulang.
/// Kalau ragu, jawabannya false.
pub fn is_plain_read(sql: &str) -> bool {
    // SELECT ... FOR UPDATE mengunci baris. Kalau dihentikan di tengah, hanya sebagian yang terkunci.
    let all: Vec<String> = words(sql).collect();
    let locks = all.windows(2).any(|pair| {
        let next = pair[1].as_str();
        (pair[0] == "for" && matches!(next, "update" | "share" | "no" | "key"))
            || (pair[0] == "lock" && next == "in")
    });
    if locks {
        return false;
    }
    let mut words = all.into_iter();
    match words.next().as_deref() {
        Some("select" | "table" | "values" | "show") => true,
        // CTE bisa berisi INSERT, UPDATE, atau DELETE.
        Some("with") => {
            !words.any(|word| matches!(word.as_str(), "insert" | "update" | "delete" | "merge"))
        }
        _ => false,
    }
}

/// Statement yang bisa dibaca lewat cursor PostgreSQL.
pub fn can_use_cursor(sql: &str) -> bool {
    is_plain_read(sql) && words(sql).next().is_some_and(|word| word != "show")
}

/// Efek statement terhadap transaksi: Some(true) membuka, Some(false) menutup, None tidak mengubah.
pub fn transaction_change(sql: &str) -> Option<bool> {
    let words: Vec<String> = words(sql).take(8).collect();
    let has = |word: &str| words.iter().any(|w| w == word);
    match words.first().map(String::as_str) {
        Some("begin") => Some(true),
        Some("start") if has("transaction") => Some(true),
        // Tahap pertama two-phase commit: transaksinya lepas dari session ini.
        Some("prepare") if has("transaction") => Some(false),
        // ROLLBACK TO SAVEPOINT dan COMMIT AND CHAIN tetap berada di dalam transaksi.
        Some("commit" | "end" | "rollback" | "abort")
            if has("to") || (has("chain") && !has("no")) =>
        {
            None
        }
        Some("commit" | "end" | "rollback" | "abort") => Some(false),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mengenali_statement_yang_hanya_membaca() {
        assert!(is_plain_read("-- catatan\n SELECT 1"));
        assert!(is_plain_read("/* a */ (select 1) union (select 2)"));
        assert!(is_plain_read("WITH x AS (SELECT 1) SELECT * FROM x"));
        assert!(!is_plain_read(
            "WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x"
        ));
        assert!(!is_plain_read("INSERT INTO t VALUES (1) RETURNING id"));
        assert!(!is_plain_read("EXPLAIN ANALYZE DELETE FROM t"));
        assert!(is_plain_read("# catatan\nSELECT 1"));
        assert!(!is_plain_read("/*! DELETE FROM t */"));
        assert!(!is_plain_read("SELECT * FROM t FOR UPDATE"));
        assert!(!is_plain_read("SELECT * FROM t LOCK IN SHARE MODE"));
        assert!(is_plain_read("SELECT substring(a FOR 3) FROM t"));
        assert!(!is_plain_read(""));
    }

    #[test]
    fn melacak_transaksi() {
        assert_eq!(transaction_change("BEGIN"), Some(true));
        assert_eq!(
            transaction_change("start transaction read only"),
            Some(true)
        );
        assert_eq!(transaction_change("COMMIT;"), Some(false));
        assert_eq!(transaction_change("ROLLBACK TO SAVEPOINT a"), None);
        assert_eq!(transaction_change("COMMIT AND CHAIN"), None);
        assert_eq!(transaction_change("COMMIT AND NO CHAIN"), Some(false));
        assert_eq!(transaction_change("SELECT 1"), None);
    }
}
