import { dropSession, findConnection, findConsole, findTable, notify, updateConsole } from "./actions";
import * as api from "./lib/api";
import { fullName, insertPrefix, pageQuery } from "./lib/table";
import { quoteIdentifier } from "./lib/engines";
import { formatNumber } from "./lib/format";
import type { AppError, ExportFormat, ExportOptions, ResultColumn, Row } from "./lib/types";
import type { ConsoleTab, Tab, TableTab } from "./store";
import { perform } from "./tableActions";

/** Apa yang bisa di-export dari sebuah tab. */
export interface ExportSource {
  /** Nama file bawaan, tanpa ekstensi. */
  name: string;
  /** Tujuan INSERT di format SQL. */
  target: string;
  columns: ResultColumn[];
  rows: Row[];
  /** Masih ada baris lain di server yang belum tampil. */
  partial: boolean;
  /** Alasan semua baris tidak bisa diambil, atau null kalau bisa. */
  blocked: string | null;
  notes: string[];
}

export function exportSource(tab: Tab, format: ExportFormat): ExportSource | null {
  if (tab.kind === "table") return tableSource(tab, format);
  return tab.kind === "console" ? consoleSource(tab) : null;
}

function consoleSource({ run, transaction }: ConsoleTab): ExportSource | null {
  if (!run?.summary || !run.columns.length) return null;
  const blocked = !run.summary.canLoadMore
    ? "Query ini mengubah data, jadi tidak dijalankan ulang untuk mengambil sisanya."
    : transaction !== "none"
      ? "Commit atau rollback dulu untuk mengambil semua baris."
      : null;
  const target = /\bfrom\s+((?:[\w$]+|"[^"]+"|`[^`]+`)(?:\.(?:[\w$]+|"[^"]+"|`[^`]+`))*)(?!\s*\()/i.exec(run.statement.sql)?.[1];
  return {
    name: target?.split(".").at(-1)?.replace(/["`]/g, "") ?? "hasil",
    target: target ?? "nama_tabel",
    columns: run.columns,
    rows: run.rows,
    partial: run.summary.truncated,
    blocked,
    notes: [],
  };
}

/** Kolom yang nilainya diatur server tidak bisa diisi lewat INSERT biasa. */
const isIncluded = (tab: TableTab, format: ExportFormat) => (_: unknown, index: number) =>
  format !== "sql" || !tab.columns![index].generated;

function tableSource(tab: TableTab, format: ExportFormat): ExportSource | null {
  const engine = findConnection(tab.connectionId)?.engine;
  if (!engine || !tab.columns || !tab.rows) return null;
  const included = isIncluded(tab, format);
  const skipped = tab.columns.filter((column, index) => !included(column, index)).map((column) => column.name);
  const notes = [];
  if (skipped.length) notes.push(`Kolom yang diisi otomatis oleh server tidak ikut: ${skipped.join(", ")}.`);
  if (Object.values(tab.changes).some((group) => Object.keys(group).length)) {
    notes.push("Perubahan yang belum di-submit tidak ikut.");
  }
  return {
    name: tab.table,
    target: fullName(engine, tab.schema, tab.table),
    columns: tab.resultColumns.filter(included),
    rows: skipped.length ? tab.rows.map((row) => row.filter(included)) : tab.rows,
    partial: tab.applied.page > 0 || tab.hasNext,
    blocked: null,
    notes,
  };
}

export function exportOptions(
  tab: Tab,
  { columns }: ExportSource,
  format: ExportFormat,
  delimiter: string,
  target: string,
): ExportOptions {
  const engine = findConnection(tab.connectionId)?.engine ?? "postgres";
  const names = columns.map((column) => quoteIdentifier(column.name, engine));
  return { format, delimiter, engine, insert: insertPrefix(target.trim(), names) };
}

export interface ExportRequest {
  source: ExportSource;
  options: ExportOptions;
  /** Ambil semua baris dari server, bukan hanya yang tampil. */
  everything: boolean;
  onProgress: (count: number) => void;
}

/** Hasilnya true kalau file tersimpan, false kalau dialognya dibatalkan, atau error. */
export async function saveExport(tabId: string, request: ExportRequest): Promise<boolean | AppError> {
  const { source, options, everything, onProgress } = request;
  const save = (sql: string) => (sessionId: string) => api.exportQuery(sessionId, source.name, sql, options, onProgress);
  try {
    let saved: api.Exported | null;
    const table = findTable(tabId);
    const connection = table && findConnection(table.connectionId);
    if (!everything) {
      saved = await api.exportRows(source.name, source.columns, source.rows, options);
    } else if (table?.columns && connection) {
      const columns = table.columns.filter(isIncluded(table, options.format));
      const sql = pageQuery(connection, table.schema, table.table, table.columns, table.applied, columns);
      const result = await perform(tabId, "export", save(sql));
      if (!result) return false;
      if ("error" in result) return result.error;
      saved = result.value;
    } else {
      saved = await exportConsole(tabId, save);
    }
    if (saved) notify(`${formatNumber(saved.count)} baris disimpan ke ${saved.name}.`);
    return saved !== null;
  } catch (reason) {
    const error = api.toAppError(reason);
    if (error.kind === "connection") dropSession(tabId);
    return error;
  }
}

async function exportConsole(tabId: string, save: (sql: string) => (sessionId: string) => Promise<api.Exported | null>) {
  const tab = findConsole(tabId);
  if (!tab?.run) return null;
  let { sessionId } = tab;
  if (!sessionId) {
    sessionId = await api.openSession(tab.connectionId);
    updateConsole(tabId, { sessionId });
  }
  return save(tab.run.statement.sql)(sessionId);
}
