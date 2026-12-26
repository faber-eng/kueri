import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Target } from "./databases";
import type {
  AppError,
  CatalogTable,
  Change,
  Connection,
  Console,
  CsvPreview,
  ExportOptions,
  ForeignKey,
  HistoryEntry,
  ImportOptions,
  QueryEvent,
  QuerySummary,
  Relation,
  ResultColumn,
  Row,
  TableDetails,
  TransactionState,
} from "./types";

export const listConnections = () => invoke<Connection[]>("list_connections");
/** Password dan passphrase null berarti yang tersimpan di Keychain tidak diubah. */
export interface Secrets {
  password: string | null;
  sshSecret: string | null;
}
export const saveConnection = (connection: Connection, secrets: Secrets) =>
  invoke<Connection>("save_connection", { connection, ...secrets });
export const deleteConnection = (id: string) => invoke<void>("delete_connection", { id });
export const testConnection = (connection: Connection, secrets: Secrets) =>
  invoke<string>("test_connection", { connection, ...secrets });
export const trustHost = (connection: Connection, fingerprint: string) =>
  invoke<void>("trust_host", { connection, fingerprint });

export const openSession = ({ connectionId, database }: Target) =>
  invoke<string>("open_session", { connectionId, database });
export const closeSession = (sessionId: string) => invoke<void>("close_session", { sessionId });

/** Semua database di server yang boleh dibuka user koneksi ini. */
export const listDatabases = (sessionId: string) => invoke<string[]>("list_databases", { sessionId });
export const listSchemas = (sessionId: string) => invoke<string[]>("list_schemas", { sessionId });
export const listRelations = (sessionId: string, schema: string) =>
  invoke<Relation[]>("list_relations", { sessionId, schema });
/** Semua tabel dan kolom di satu schema, untuk autocomplete. */
export const loadCatalog = (sessionId: string, schema: string) =>
  invoke<CatalogTable[]>("load_catalog", { sessionId, schema });
export const tableDetails = (sessionId: string, schema: string, table: string) =>
  invoke<TableDetails>("table_details", { sessionId, schema, table });

/** Foreign key dari dan ke satu tabel, atau ke semua tabel di schema kalau table null. */
export const foreignKeys = (sessionId: string, schema: string, table: string | null) =>
  invoke<ForeignKey[]>("foreign_keys", { sessionId, schema, table });
export const tableDdl = (sessionId: string, schema: string, table: string) =>
  invoke<string>("table_ddl", { sessionId, schema, table });

export async function runQuery(
  sessionId: string,
  sql: string,
  limit: number,
  manual: boolean,
  onEvent: (event: QueryEvent) => void,
): Promise<QuerySummary> {
  // Channel dan jawaban command lewat jalur berbeda, jadi ringkasan bisa tiba sebelum baris terakhir.
  // Hitung yang sudah diterima, dan anggap selesai setelah jumlahnya cocok.
  let columns = 0;
  let rows = 0;
  let check = () => {};
  const channel = new Channel<QueryEvent>();
  channel.onmessage = (event) => {
    onEvent(event);
    if (event.type === "columns") columns = event.columns.length;
    else rows += event.rows.length;
    check();
  };
  const summary = await invoke<QuerySummary>("run_query", {
    sessionId,
    sql,
    limit,
    manual,
    onEvent: channel,
  });
  await new Promise<void>((resolve) => {
    check = () => {
      if (columns === summary.columnCount && rows === summary.rowCount) resolve();
    };
    check();
  });
  return summary;
}
/** Dengan analyze, query-nya benar-benar dijalankan. Ditolak kalau query-nya tidak hanya membaca. */
export const explainQuery = (sessionId: string, sql: string, analyze: boolean) =>
  invoke<{ text: string; canAnalyze: boolean }>("explain_query", { sessionId, sql, analyze });
/** Jalankan semua perubahan dalam satu transaksi. */
export const applyChanges = (sessionId: string, changes: Change[]) =>
  invoke<void>("apply_changes", { sessionId, changes });
/** Beri tahu backend apakah app masih punya perubahan yang belum di-submit. */
export const setUnsubmitted = (unsubmitted: boolean) => invoke<void>("set_unsubmitted", { unsubmitted });
export const transactionState = (sessionId: string) =>
  invoke<TransactionState>("transaction_state", { sessionId });
export const endTransaction = (sessionId: string, commit: boolean) =>
  invoke<void>("end_transaction", { sessionId, commit });
/** Keluar dari app tanpa bertanya lagi. */
export const quit = () => invoke<void>("quit");
/** Dipanggil saat app mau ditutup padahal masih ada perubahan yang belum disimpan. */
export const onCloseBlocked = (handler: () => void) => listen("close-blocked", handler);
export const cancelQuery = (sessionId: string) => invoke<void>("cancel_query", { sessionId });

export const listConsoles = () => invoke<Console[]>("list_consoles");
export const saveConsole = (console: Console) => invoke<void>("save_console", { console });
export const deleteConsole = (id: string) => invoke<void>("delete_console", { id });

/** Ubah baris menjadi teks, untuk pratinjau dan clipboard. */
export const exportText = (columns: ResultColumn[], rows: Row[], options: ExportOptions) =>
  invoke<string>("export_text", { columns, rows, options });

export interface Exported {
  /** Nama file yang dipilih pengguna. */
  name: string;
  count: number;
}
/** Lokasi filenya ditanyakan lewat dialog macOS. null kalau dibatalkan. */
export const exportRows = (name: string, columns: ResultColumn[], rows: Row[], options: ExportOptions) =>
  invoke<Exported | null>("export_rows", { name, columns, rows, options });
export function exportQuery(
  sessionId: string,
  name: string,
  sql: string,
  options: ExportOptions,
  onProgress: (count: number) => void,
) {
  const onEvent = new Channel<number>();
  onEvent.onmessage = onProgress;
  return invoke<Exported | null>("export_query", { sessionId, name, sql, options, onEvent });
}

/** Nama file yang dipilih, atau null kalau dibatalkan. Lokasinya hanya diketahui backend. */
export const chooseCsv = () => invoke<string | null>("choose_csv");
/** Tanpa delimiter, pemisah kolomnya ditebak dari isi file. */
export const previewCsv = (delimiter: string | null) => invoke<CsvPreview>("preview_csv", { delimiter });
/** Hasilnya jumlah baris yang masuk. */
export function importCsv(sessionId: string, options: ImportOptions, onProgress: (count: number) => void) {
  const onEvent = new Channel<number>();
  onEvent.onmessage = onProgress;
  return invoke<number>("import_csv", { sessionId, options, onEvent });
}

/** connectionId null berarti dari semua koneksi. */
export const listHistory = (connectionId: string | null, search: string) =>
  invoke<HistoryEntry[]>("list_history", { connectionId, search });
export const addHistory = (entry: Omit<HistoryEntry, "id">) => invoke<void>("add_history", { entry });
export const deleteHistory = (id: number) => invoke<void>("delete_history", { id });
export const clearHistory = (connectionId: string | null) => invoke<void>("clear_history", { connectionId });

/** Command yang gagal melempar AppError. Selain itu dibungkus supaya bentuknya sama. */
export function toAppError(error: unknown): AppError {
  if (typeof error === "object" && error !== null && "kind" in error && "message" in error) {
    return error as AppError;
  }
  const message = error instanceof Error ? error.message : String(error);
  return { kind: "app", message, detail: null, hint: null, code: null, position: null };
}
