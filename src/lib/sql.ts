export interface Statement {
  /** Posisi awal statement di dokumen. */
  from: number;
  /** Posisi akhir, termasuk titik koma. */
  to: number;
  /** Teks yang dikirim ke server, tanpa titik koma penutup. */
  sql: string;
}

/** Kalau ada string, komentar, atau dollar quote yang dimulai di `i`, kembalikan posisi akhirnya. */
function skipToken(text: string, i: number): { end: number; comment: boolean } | null {
  const until = (needle: string, from: number) => {
    const found = text.indexOf(needle, from);
    return found < 0 ? text.length : found + needle.length;
  };
  const char = text[i];

  if (char === "-" && text[i + 1] === "-") return { end: until("\n", i), comment: true };

  if (char === "/" && text[i + 1] === "*") {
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

  if (char === "'" || char === '"') {
    // Hanya string E'...' yang mengenal escape dengan backslash.
    const escapes = char === "'" && /[eE]/.test(text[i - 1] ?? "") && !/\w/.test(text[i - 2] ?? "");
    let at = i + 1;
    while (at < text.length) {
      if (escapes && text[at] === "\\") at += 2;
      else if (text[at] !== char) at++;
      else if (text[at + 1] === char) at += 2;
      else return { end: at + 1, comment: false };
    }
    return { end: text.length, comment: false };
  }

  if (char === "$" && !/\w/.test(text[i - 1] ?? "")) {
    const tag = /^\$(?:[A-Za-z_]\w*)?\$/.exec(text.slice(i, i + 64))?.[0];
    if (tag) return { end: until(tag, i + tag.length), comment: false };
  }
  return null;
}

/** Pecah dokumen per titik koma, dengan mengabaikan yang ada di string dan komentar. */
export function splitStatements(text: string): Statement[] {
  const statements: Statement[] = [];
  let from = -1;
  let hasCode = false;

  const finish = (end: number, to: number) => {
    if (from >= 0 && hasCode) statements.push({ from, to, sql: text.slice(from, end).trimEnd() });
    from = -1;
    hasCode = false;
  };

  let i = 0;
  while (i < text.length) {
    if (text[i] === ";") {
      finish(i, i + 1);
      i++;
      continue;
    }
    if (/\s/.test(text[i])) {
      i++;
      continue;
    }
    if (from < 0) from = i;
    const token = skipToken(text, i);
    if (!token?.comment) hasCode = true;
    i = token?.end ?? i + 1;
  }
  const end = text.trimEnd().length;
  finish(end, end);
  return statements;
}

/** Statement di posisi kursor. Di antara dua statement, yang dipilih adalah yang berikutnya. */
export function statementAt(text: string, cursor: number): Statement | null {
  const statements = splitStatements(text);
  return statements.find((statement) => cursor <= statement.to) ?? statements.at(-1) ?? null;
}

// Kata yang tidak bisa dipakai sebagai nama tabel tanpa tanda kutip di PostgreSQL.
const RESERVED = new Set(
  `all analyse analyze and any array as asc asymmetric authorization binary both case cast check collate
  collation column concurrently constraint create cross current_catalog current_date current_role
  current_schema current_time current_timestamp current_user default deferrable desc distinct do else end
  except false fetch for foreign freeze from full grant group having ilike in initially inner intersect
  into is isnull join lateral leading left like limit localtime localtimestamp natural not notnull null
  offset on only or order outer overlaps placing primary references returning right select session_user
  similar some symmetric system_user table tablesample then to trailing true union unique user using
  variadic verbose when where window with`.split(/\s+/),
);

export function quoteIdentifier(name: string): string {
  return /^[a-z_][a-z0-9_$]*$/.test(name) && !RESERVED.has(name) ? name : `"${name.replaceAll('"', '""')}"`;
}

export function qualifiedName(schema: string, table: string): string {
  const name = quoteIdentifier(table);
  return schema === "public" ? name : `${quoteIdentifier(schema)}.${name}`;
}
