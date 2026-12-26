// Bentuk data yang dikirim backend. Pasangannya ada di src-tauri/src/model.rs dan error.rs.

export type Engine = "postgres" | "mysql";
export type SslMode = "disable" | "prefer" | "require" | "verify-ca" | "verify-full";
export type Environment = "lokal" | "staging" | "prod";

export interface Connection {
  id: string;
  name: string;
  engine: Engine;
  host: string;
  port: number;
  user: string;
  database: string;
  /** Database yang tampil di explorer. null berarti bawaan, lihat lib/databases.ts. */
  databases: string[] | null;
  sslMode: SslMode;
  caPath: string | null;
  environment: Environment;
  readOnly: boolean;
  /** null berarti tersambung langsung, tanpa tunnel. */
  ssh: SshConfig | null;
}

export type SshAuth = "key" | "agent" | "password";

export interface SshConfig {
  host: string;
  port: number;
  user: string;
  auth: SshAuth;
  keyPath: string | null;
}

export interface Console {
  id: string;
  connectionId: string;
  /** Kosong berarti database bawaan koneksinya. */
  database: string;
  name: string;
  content: string;
  position: number;
  /** Mode transaksi manual: perubahan baru permanen setelah commit. */
  manual: boolean;
}

/** failed: ada statement yang gagal, jadi hanya bisa di-rollback. Hanya terjadi di PostgreSQL. */
export type TransactionState = "none" | "open" | "failed";

export interface Relation {
  name: string;
  kind: "table" | "view";
}

export interface TableColumn {
  name: string;
  typeName: string;
  nullable: boolean;
  primaryKey: boolean;
  foreignKey: boolean;
  /** Nilainya selalu dihitung server, jadi tidak bisa diisi. */
  generated: boolean;
  /** Boleh dikosongkan saat menambah baris. */
  hasDefault: boolean;
}

/** Satu perubahan dari data editor, siap dijalankan. */
export interface Change {
  sql: string;
  /** UPDATE dan DELETE harus mengenai tepat satu baris. Kalau tidak, semuanya dibatalkan. */
  singleRow: boolean;
}

export interface TableDetails {
  columns: TableColumn[];
  keys: { name: string; foreign: boolean; definition: string }[];
  indexes: { name: string; definition: string }[];
}

/** Kolom di `table` menunjuk ke kolom di `targetTable`, dengan urutan yang sama. */
export interface ForeignKey {
  name: string;
  schema: string;
  table: string;
  columns: string[];
  targetSchema: string;
  targetTable: string;
  targetColumns: string[];
}

export interface ResultColumn {
  name: string;
  typeName: string;
  numeric: boolean;
}

/** Nilai selalu teks supaya bigint dan numeric tidak kehilangan presisi. null berarti NULL. */
export type Row = (string | null)[];

export type QueryEvent = { type: "columns"; columns: ResultColumn[] } | { type: "rows"; rows: Row[] };

export interface QuerySummary {
  elapsedMs: number;
  /** 0 untuk statement tanpa hasil, misalnya UPDATE. */
  columnCount: number;
  rowCount: number;
  affected: number | null;
  truncated: boolean;
  canLoadMore: boolean;
  notices: string[];
}

export interface AppError {
  kind: "database" | "connection" | "untrustedHost" | "cancelled" | "app";
  message: string;
  detail: string | null;
  hint: string | null;
  code: string | null;
  position: number | null;
}

export const ENVIRONMENTS: Record<Environment, string> = {
  lokal: "Lokal",
  staging: "Staging",
  prod: "Production",
};

/** Tabel beserta kolomnya, untuk autocomplete. */
export interface CatalogTable {
  name: string;
  kind: "table" | "view";
  columns: { name: string; typeName: string; primaryKey: boolean; foreignKey: boolean }[];
}

/** Satu query yang pernah dijalankan dari console. */
export interface HistoryEntry {
  id: number;
  connectionId: string;
  sql: string;
  /** Milidetik sejak 1970. */
  ranAt: number;
  status: "ok" | "error" | "cancelled";
  /** Ringkasan hasil atau pesan error. */
  detail: string;
}

export type ExportFormat = "csv" | "json" | "sql";

/** Beberapa baris pertama file, termasuk judulnya. null berarti selnya kosong. */
export interface CsvPreview {
  delimiter: string;
  rows: Row[];
}

export type EmptyCell = "null" | "text" | "default";

export interface ImportOptions {
  delimiter: string;
  /** Baris pertama berisi nama kolom. */
  header: boolean;
  empty: EmptyCell;
  /** Awal statement sampai kata VALUES. Urutan kolomnya sama dengan targets. */
  insert: string;
  engine: Engine;
  targets: { index: number; column: ResultColumn }[];
}

export interface ExportOptions {
  format: ExportFormat;
  /** Pemisah kolom di CSV. */
  delimiter: string;
  /** Awal statement di format SQL, sampai kata VALUES. */
  insert: string;
  engine: Engine;
}
