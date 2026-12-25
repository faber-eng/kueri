import type { Engine } from "./types";

export interface Statement {
  /** Posisi awal statement di dokumen. */
  from: number;
  /** Posisi akhir, termasuk titik koma. */
  to: number;
  /** Teks yang dikirim ke server, tanpa titik koma penutup. */
  sql: string;
}

/** Kalau ada string, komentar, atau dollar quote yang dimulai di `i`, kembalikan posisi akhirnya. */
export function skipToken(text: string, i: number, engine: Engine): { end: number; comment: boolean } | null {
  const until = (needle: string, from: number) => {
    const found = text.indexOf(needle, from);
    return found < 0 ? text.length : found + needle.length;
  };
  const char = text[i];
  const mysql = engine === "mysql";

  // Di MySQL, -- baru menjadi komentar kalau diikuti spasi, karena 5--1 berarti 5 dikurangi -1.
  const dashes = char === "-" && text[i + 1] === "-" && (!mysql || /\s|^$/.test(text[i + 2] ?? ""));
  if (dashes || (mysql && char === "#")) return { end: until("\n", i), comment: true };

  if (char === "/" && text[i + 1] === "*") {
    // Isi /*! ... */ dijalankan oleh MySQL, jadi bukan komentar.
    if (mysql) return { end: until("*/", i + 2), comment: text[i + 2] !== "!" };
    // Komentar blok di PostgreSQL boleh bersarang.
    let depth = 0;
    let at = i;
    while (at < text.length) {
      if (text.startsWith("/*", at)) {
        depth++;
        at += 2;
      } else if (text.startsWith("*/", at)) {
        depth--;
        at += 2;
        if (depth === 0) break;
      } else at++;
    }
    return { end: at, comment: true };
  }

  if (char === "'" || char === '"' || (mysql && char === "`")) {
    // Backslash adalah escape di semua string MySQL. Di PostgreSQL hanya di string E'...'.
    const escapes = mysql
      ? char !== "`"
      : char === "'" && /[eE]/.test(text[i - 1] ?? "") && !/\w/.test(text[i - 2] ?? "");
    let at = i + 1;
    while (at < text.length) {
      if (escapes && text[at] === "\\") at += 2;
      else if (text[at] !== char) at++;
      else if (text[at + 1] === char) at += 2;
      else return { end: at + 1, comment: false };
    }
    return { end: text.length, comment: false };
  }

  if (!mysql && char === "$" && !/\w/.test(text[i - 1] ?? "")) {
    const tag = /^\$(?:[A-Za-z_]\w*)?\$/.exec(text.slice(i, i + 64))?.[0];
    if (tag) return { end: until(tag, i + tag.length), comment: false };
  }
  return null;
}

/**
 * Pecah dokumen per titik koma, dengan mengabaikan yang ada di string dan komentar.
 * Di MySQL, baris DELIMITER mengganti titik koma, supaya isi procedure tidak ikut terpecah.
 */
export function splitStatements(text: string, engine: Engine): Statement[] {
  const statements: Statement[] = [];
  let from = -1;
  let hasCode = false;
  let delimiter = ";";

  const finish = (end: number, to: number) => {
    if (from >= 0 && hasCode) statements.push({ from, to, sql: text.slice(from, end).trimEnd() });
    from = -1;
    hasCode = false;
  };

  let i = 0;
  while (i < text.length) {
    if (text.startsWith(delimiter, i)) {
      finish(i, i + delimiter.length);
      i += delimiter.length;
      continue;
    }
    if (/\s/.test(text[i])) {
      i++;
      continue;
    }
    if (engine === "mysql" && !hasCode && /d/i.test(text[i])) {
      const end = text.indexOf("\n", i);
      const line = text.slice(i, end < 0 ? text.length : end);
      const command = /^delimiter[ \t]+(\S+)/i.exec(line);
      if (command) {
        delimiter = command[1];
        from = -1;
        i += line.length;
        continue;
      }
    }
    if (from < 0) from = i;
    const token = skipToken(text, i, engine);
    if (!token?.comment) hasCode = true;
    i = token?.end ?? i + 1;
  }
  const end = text.trimEnd().length;
  finish(end, end);
  return statements;
}

/** Statement di posisi kursor. Di antara dua statement, yang dipilih adalah yang berikutnya. */
export function statementAt(text: string, cursor: number, engine: Engine): Statement | null {
  const statements = splitStatements(text, engine);
  return statements.find((statement) => cursor <= statement.to) ?? statements.at(-1) ?? null;
}

export type UnsafeVerb = "UPDATE" | "DELETE";
const VERBS = new Set(["select", "insert", "update", "delete", "merge", "values", "table", "replace"]);

/** UPDATE atau DELETE tanpa WHERE, termasuk yang ada di dalam CTE. null kalau tidak ada. */
export function missingWhere(sql: string, engine: Engine): UnsafeVerb | null {
  // Satu frame untuk tiap tingkat kurung, karena WHERE di subquery tidak melindungi query luarnya.
  interface Frame {
    /** Belum bertemu kata kerja utamanya, misalnya masih di bagian WITH. */
    seeking: boolean;
    prefix: boolean;
    verb: UnsafeVerb | null;
    where: boolean;
  }
  const open = (): Frame => ({ seeking: true, prefix: false, verb: null, where: false });
  const frames = [open()];
  let found: UnsafeVerb | null = null;
  let explain = false;
  let analyze = false;
  const close = (frame: Frame) => {
    if (frame.verb && !frame.where) found ??= frame.verb;
  };

  let i = 0;
  while (i < sql.length) {
    const token = skipToken(sql, i, engine);
    if (token) {
      i = token.end;
      continue;
    }
    if (sql[i] === "(") frames.push(open());
    else if (sql[i] === ")" && frames.length > 1) close(frames.pop()!);
    const word = /^[A-Za-z_][\w$]*/.exec(sql.slice(i, i + 64))?.[0].toLowerCase();
    if (!word) {
      i++;
      continue;
    }
    const frame = frames[frames.length - 1];
    if (word === "where") frame.where = true;
    if (word === "analyze") analyze = true;
    if (frame.seeking) {
      if (VERBS.has(word)) {
        frame.seeking = false;
        if (word === "update" || word === "delete") frame.verb = word === "update" ? "UPDATE" : "DELETE";
      } else if (word === "with" || word === "explain") {
        frame.prefix = true;
        explain ||= word === "explain";
      } else if (!frame.prefix) {
        frame.seeking = false;
      }
    }
    i += word.length;
  }
  frames.forEach(close);
  // EXPLAIN biasa hanya menampilkan rencana, tapi EXPLAIN ANALYZE benar-benar menjalankannya.
  return explain && !analyze ? null : found;
}

const isTerminated = (statement: Statement | undefined) =>
  !statement || statement.from + statement.sql.length < statement.to;

/**
 * Tambahkan satu statement di akhir dokumen, tanpa menyatu dengan statement sebelumnya.
 * `cursor` adalah posisi di ujung statement yang baru.
 */
export function appendStatement(text: string, sql: string, engine: Engine) {
  const from = text.trimEnd().length;
  const before = text.slice(0, from);
  let gap = "";
  if (!isTerminated(splitStatements(before, engine).at(-1))) {
    // Kalau baris terakhirnya komentar, titik koma di baris yang sama akan ikut menjadi komentar.
    gap = isTerminated(splitStatements(`${before};`, engine).at(-1)) ? ";" : "\n;";
  }
  if (from) gap += "\n\n";
  // Procedure MySQL berisi titik koma, jadi perlu pembatas lain supaya tidak terpecah.
  const single = splitStatements(`${sql};`, engine).length === 1;
  const [open, close] = single || engine !== "mysql" ? ["", ";"] : ["DELIMITER $$\n", "$$\nDELIMITER ;"];
  const insert = gap + open + sql + close;
  return { from, to: text.length, insert, cursor: from + gap.length + open.length + sql.length };
}

const HISTORY_MAX_CHARS = 100_000;
const HAS_PASSWORD = [
  /\bpassword\s*(e?'|\$)/i, // CREATE USER ... PASSWORD '...'
  /^\s*(--.*\n\s*)*set\s+password\b/i, // Bukan UPDATE users SET password
  /\bidentified\s+(with\s+\S+\s+)?(by|as)\b/i,
  /\bpassword=[^\s']/i, // Di dalam teks koneksi, misalnya dblink('host=... password=...')
  /:\/\/[^\s/:@']+:[^\s@']+@/, // postgresql://user:password@host
];

/** Alasan sebuah query tidak boleh masuk riwayat, atau null kalau boleh. */
export function historyBlocker(sql: string): string | null {
  if (HAS_PASSWORD.some((pattern) => pattern.test(sql))) return "Tidak disimpan di riwayat karena sepertinya berisi password.";
  if (sql.length > HISTORY_MAX_CHARS) return "Tidak disimpan di riwayat karena terlalu panjang.";
  return null;
}
