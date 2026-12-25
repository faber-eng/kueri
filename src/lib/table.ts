import { quoteIdentifier } from "./engines";
import { splitStatements } from "./sql";
import type { Change, Connection, Engine, Row, TableColumn } from "./types";

export type Value = string | null;

/** Baris baru. Kolom yang tidak ada di values diisi server dengan nilai bawaannya. */
export interface NewRow {
  id: number;
  values: Record<string, Value>;
}

/** Perubahan yang belum di-submit. Baris dikenali dari primary key-nya, jadi tetap ada saat pindah halaman. */
export interface Changes {
  inserts: NewRow[];
  /** rowKey → nama kolom → nilai baru */
  updates: Record<string, Record<string, Value>>;
  deletes: Record<string, true>;
}

export const NO_CHANGES: Changes = { inserts: [], updates: {}, deletes: {} };
export const PAGE_SIZE = 100;

/** Isi primary key dalam bentuk teks, atau null kalau tabelnya tidak punya. */
export function rowKey(row: Row, columns: TableColumn[]): string | null {
  const key = row.filter((_, index) => columns[index].primaryKey);
  return key.length ? JSON.stringify(key) : null;
}

export function countChanges({ inserts, updates, deletes }: Changes): number {
  const updated = Object.keys(updates).filter((key) => !deletes[key]).length;
  return inserts.length + updated + Object.keys(deletes).length;
}

/** Catat nilai baru. Kalau nilainya kembali seperti semula, perubahannya dihapus dari catatan. */
export function withUpdate(changes: Changes, key: string, column: string, value: Value, original: Value): Changes {
  const { [column]: _, ...row } = changes.updates[key] ?? {};
  if (value !== original) row[column] = value;
  const { [key]: __, ...updates } = changes.updates;
  if (Object.keys(row).length) updates[key] = row;
  return { ...changes, updates };
}

export function withInsertValue(changes: Changes, id: number, column: string, value: Value): Changes {
  const inserts = changes.inserts.map((row) =>
    row.id === id ? { ...row, values: { ...row.values, [column]: value } } : row,
  );
  return { ...changes, inserts };
}

/** Tandai baris untuk dihapus, atau batalkan tandanya. */
export function toggleDelete(changes: Changes, key: string): Changes {
  const { [key]: marked, ...deletes } = changes.deletes;
  if (!marked) deletes[key] = true;
  return { ...changes, deletes };
}

/* ---------- pembuat SQL ---------- */

/**
 * Selalu ditulis dengan schema. Tanpa schema, tabel yang kena bisa berbeda dari yang dilihat pengguna
 * kalau search_path di server menunjuk ke schema lain lebih dulu.
 */
export function fullName(engine: Engine, schema: string, table: string): string {
  return `${quoteIdentifier(schema, engine)}.${quoteIdentifier(table, engine)}`;
}

export const insertPrefix = (table: string, names: string[]) => `INSERT INTO ${table} (${names.join(", ")}) VALUES`;

export function literal(value: Value, typeName: string, engine: Engine): string {
  if (value === null) return "NULL";
  // Angka ditulis tanpa kutip, karena MySQL membandingkan bigint dengan string lewat floating point dan
  // bisa salah baris. Untuk real dan float sebaliknya: tanpa kutip, 0.1 tidak sama dengan isinya.
  const exact = /^(tinyint|smallint|mediumint|int|integer|bigint|numeric|decimal|bit)\b(?!.*\[\])/i.test(typeName);
  if (exact && !(engine === "postgres" && /^bit/i.test(typeName)) && /^-?\d+(\.\d+)?$/.test(value)) return value;
  if (engine === "mysql") {
    // Data biner ditampilkan sebagai 0x..., dan itu juga cara menulisnya di SQL.
    if (/blob|binary|geometry|point|linestring|polygon|vector/i.test(typeName) && /^0x([0-9a-f]{2})+$/i.test(value)) {
      return value;
    }
    value = value.replaceAll("\\", "\\\\");
  }
  return `'${value.replaceAll("'", "''")}'`;
}

/** Urutan perubahan: hapus, ubah, lalu tambah, supaya nilai unik yang dilepas bisa langsung dipakai lagi. */
export function changeStatements(
  engine: Engine,
  schema: string,
  table: string,
  columns: TableColumn[],
  { inserts, updates, deletes }: Changes,
): Change[] {
  const name = fullName(engine, schema, table);
  const typeOf = new Map(columns.map((column) => [column.name, column.typeName]));
  const write = (column: string, value: Value) => literal(value, typeOf.get(column) ?? "", engine);
  const keys = columns.filter((column) => column.primaryKey).map((column) => column.name);
  const where = (key: string) => {
    const values = JSON.parse(key) as Value[];
    return keys.map((column, i) => `${quoteIdentifier(column, engine)} = ${write(column, values[i])}`).join(" AND ");
  };
  return [
    ...Object.keys(deletes).map((key) => ({ sql: `DELETE FROM ${name} WHERE ${where(key)}`, singleRow: true })),
    ...Object.entries(updates)
      .filter(([key]) => !deletes[key])
      .map(([key, values]) => {
        const set = Object.entries(values).map(
          ([column, value]) => `${quoteIdentifier(column, engine)} = ${write(column, value)}`,
        );
        return { sql: `UPDATE ${name} SET ${set.join(", ")} WHERE ${where(key)}`, singleRow: true };
      }),
    // Baris terbaru ada di atas grid, tapi dimasukkan sesuai urutan dibuatnya.
    ...[...inserts].reverse().map(({ values }) => {
      const names = Object.keys(values);
      if (!names.length) {
        return { sql: `INSERT INTO ${name} ${engine === "mysql" ? "() VALUES ()" : "DEFAULT VALUES"}`, singleRow: false };
      }
      const items = names.map((column) => write(column, values[column])).join(", ");
      return { sql: `${insertPrefix(name, names.map((column) => quoteIdentifier(column, engine)))} (${items})`, singleRow: false };
    }),
  ];
}

export interface View {
  where: string;
  order: string;
  page: number;
}

/** Rapikan isi kolom filter. Lebih dari satu statement ditolak, karena filter hanya boleh membaca. */
function clause(text: string, name: string, engine: Engine): string {
  const statements = splitStatements(text, engine);
  if (statements.length > 1) throw new Error(`${name} hanya boleh berisi satu ekspresi, tanpa titik koma.`);
  return statements[0]?.sql ?? "";
}

/** Baris baru setelah isi filter menjaga supaya komentar di ujungnya tidak menelan sisa query. */
function source({ engine }: Connection, schema: string, table: string, view: View): string {
  const where = clause(view.where, "WHERE", engine);
  return `FROM ${fullName(engine, schema, table)}${where ? ` WHERE (${where}\n)` : ""}`;
}

export function countQuery(connection: Connection, schema: string, table: string, view: View): string {
  return `SELECT count(*) ${source(connection, schema, table, view)}`;
}

/**
 * Query untuk satu halaman. Kalau `all` diisi, hasilnya semua halaman dengan kolom itu saja, untuk export.
 */
export function pageQuery(
  connection: Connection,
  schema: string,
  table: string,
  columns: TableColumn[],
  view: View,
  all?: TableColumn[],
): string {
  const { engine } = connection;
  // Kolom disebut satu per satu, karena kolom invisible di MySQL tidak ikut di SELECT *.
  const list = (all ?? columns).map((column) => quoteIdentifier(column.name, engine)).join(", ");
  // Primary key selalu ikut mengurutkan. Tanpa urutan pasti, satu baris bisa muncul di dua halaman.
  const order = [
    clause(view.order, "ORDER BY", engine),
    ...columns.filter((column) => column.primaryKey).map((column) => quoteIdentifier(column.name, engine)),
  ].filter(Boolean);
  const sort = order.length ? ` ORDER BY ${order.join("\n, ")}` : "";
  // Satu baris lebih banyak, untuk tahu apakah masih ada halaman berikutnya.
  const range = all ? "" : ` LIMIT ${PAGE_SIZE + 1} OFFSET ${view.page * PAGE_SIZE}`;
  return `SELECT ${list} ${source(connection, schema, table, view)}${sort}${range}`;
}

/** Klik judul kolom bergantian: naik, turun, lalu kembali ke urutan bawaan. */
export function nextOrder(order: string, column: string, engine: Engine): string {
  const name = quoteIdentifier(column, engine);
  if (order === name) return `${name} DESC`;
  return order === `${name} DESC` ? "" : name;
}

export function sortDirection(order: string, column: string, engine: Engine): "ascending" | "descending" | undefined {
  const name = quoteIdentifier(column, engine);
  return order === name ? "ascending" : order === `${name} DESC` ? "descending" : undefined;
}
