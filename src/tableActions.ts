import { dropSession, findConnection, findTable, notify, openDialog, tabName, updateTable } from "./actions";
import * as api from "./lib/api";
import {
  NO_CHANGES,
  PAGE_SIZE,
  changeStatements,
  countChanges,
  countQuery,
  pageQuery,
  toggleDelete,
  withInsertValue,
  withUpdate,
  type Changes,
  type Value,
  type View,
} from "./lib/table";
import type { Target } from "./lib/databases";
import type { AppError, Change, ResultColumn, Row } from "./lib/types";
import { useApp, type TableTab } from "./store";

/** `where` diisi kalau dibuka dari baris lain. Tab yang filternya berbeda dibiarkan apa adanya. */
export function openTable({ connectionId, database }: Target, schema: string, table: string, view: boolean, where = "") {
  const { tabs } = useApp.getState();
  const same = tabs.find(
    (tab) =>
      tab.kind === "table" &&
      tab.connectionId === connectionId &&
      tab.database === database &&
      tab.schema === schema &&
      tab.table === table &&
      (!where || (tab.applied.where === where && !tab.applied.page)),
  );
  if (same) return useApp.setState({ activeTab: same.id });
  const tab: TableTab = {
    kind: "table",
    id: crypto.randomUUID(),
    connectionId,
    database,
    name: tabName(table, database),
    position: Math.max(-1, ...tabs.map((item) => item.position)) + 1,
    sessionId: null,
    transaction: "none",
    schema,
    table,
    view,
    columns: null,
    foreignKeys: [],
    resultColumns: [],
    rows: null,
    applied: { where, order: "", page: 0 },
    hasNext: false,
    total: null,
    loadId: 0,
    work: null,
    workId: 0,
    error: null,
    changes: NO_CHANGES,
    history: [],
  };
  // Isinya dimuat oleh TableView saat pertama kali tampil.
  useApp.setState({ tabs: [...tabs, tab], activeTab: tab.id });
}

/* ---------- pekerjaan di server ---------- */

let nextWorkId = 1;

/**
 * Jalankan satu pekerjaan di session milik tab. Hasilnya null kalau tab sedang sibuk, atau kalau
 * jawabannya sudah tidak ditunggu karena tab ditutup, dibatalkan, atau koneksinya diganti.
 */
export async function perform<T>(
  id: string,
  work: NonNullable<TableTab["work"]>,
  task: (sessionId: string) => Promise<T>,
): Promise<{ value: T } | { error: AppError } | null> {
  const tab = findTable(id);
  if (!tab || tab.work) return null;
  const workId = nextWorkId++;
  updateTable(id, { work, workId });
  const isCurrent = () => findTable(id)?.workId === workId;
  try {
    let { sessionId } = tab;
    if (!sessionId) {
      sessionId = await api.openSession(tab);
      if (!isCurrent()) {
        api.closeSession(sessionId).catch(() => {});
        return null;
      }
      updateTable(id, { sessionId });
    }
    const value = await task(sessionId);
    if (!isCurrent()) return null;
    updateTable(id, { work: null });
    return { value };
  } catch (reason) {
    if (!isCurrent()) return null;
    const error = api.toAppError(reason);
    if (error.kind === "connection") dropSession(id);
    updateTable(id, { work: null });
    return { error };
  }
}

/** Muat satu halaman. Filter dan urutan baru hanya dipakai kalau query-nya berhasil. */
export async function loadTable(id: string, change: Partial<View> = {}, refreshColumns = false) {
  const tab = findTable(id);
  const connection = tab && findConnection(tab.connectionId);
  if (!connection) return;
  const { schema, table } = tab;
  const view = { ...tab.applied, ...change };

  const result = await perform(id, "rows", async (sessionId) => {
    let { columns, foreignKeys } = tab;
    if (!columns || refreshColumns) {
      const [details, keys] = await Promise.all([
        api.tableDetails(sessionId, schema, table),
        tab.view ? [] : api.foreignKeys(sessionId, schema, table),
      ]);
      columns = details.columns;
      foreignKeys = keys;
    }
    if (!columns.length) throw new Error(`${schema}.${table} tidak ditemukan. Muat ulang schema di explorer.`);
    let resultColumns: ResultColumn[] = [];
    const rows: Row[] = [];
    await api.runQuery(sessionId, pageQuery(connection, schema, table, columns, view), PAGE_SIZE + 1, false, (event) => {
      if (event.type === "columns") resultColumns = event.columns;
      else rows.push(...event.rows);
    });
    return { columns, foreignKeys, resultColumns, rows };
  });
  if (!result) return;
  if ("error" in result) return updateTable(id, { error: result.error });

  const { columns, foreignKeys, resultColumns, rows } = result.value;
  // Halaman terakhir bisa menjadi kosong setelah barisnya dihapus.
  if (!rows.length && view.page > 0) return loadTable(id, { ...view, page: view.page - 1 });
  const hasNext = rows.length > PAGE_SIZE;
  if (hasNext) rows.pop();
  const known = view.where === tab.applied.where && !refreshColumns ? tab.total : null;
  updateTable(id, {
    columns,
    foreignKeys,
    resultColumns,
    rows,
    applied: view,
    hasNext,
    total: hasNext ? known : view.page * PAGE_SIZE + rows.length,
    loadId: tab.loadId + 1,
    error: null,
  });
}

/** Menghitung semua baris bisa lama di tabel besar, jadi hanya dilakukan kalau diminta. */
export async function countRows(id: string) {
  const tab = findTable(id);
  const connection = tab && findConnection(tab.connectionId);
  if (!connection) return;
  const result = await perform(id, "count", async (sessionId) => {
    let total = 0;
    await api.runQuery(sessionId, countQuery(connection, tab.schema, tab.table, tab.applied), 1, false, (event) => {
      if (event.type === "rows") total = Number(event.rows[0][0]);
    });
    return total;
  });
  if (!result) return;
  if ("error" in result) updateTable(id, { error: result.error });
  else updateTable(id, { total: result.value, error: null });
}

export async function cancelTableWork(id: string) {
  const tab = findTable(id);
  if (!tab?.work) return;
  if (tab.sessionId) return api.cancelQuery(tab.sessionId).catch((error) => notify(api.toAppError(error).message));
  // Belum tersambung, jadi belum ada yang perlu dihentikan di server.
  updateTable(id, { work: null, workId: 0, error: tab.rows ? null : api.toAppError("Dibatalkan sebelum tersambung.") });
}

/* ---------- perubahan yang belum di-submit ---------- */

/** Baris di grid: baris baru yang belum ada di server, atau baris yang sudah ada. */
export type RowRef = { insert: number } | { key: string; row: Row };

function change(id: string, next: (changes: Changes) => Changes) {
  const tab = findTable(id);
  if (!tab || tab.work === "submit") return;
  const changes = next(tab.changes);
  if (changes !== tab.changes) updateTable(id, { changes, history: [...tab.history, tab.changes].slice(-100) });
}

let nextRowId = 1;
export const addRow = (id: string) =>
  change(id, (changes) => ({ ...changes, inserts: [{ id: nextRowId++, values: {} }, ...changes.inserts] }));

export function setValue(id: string, ref: RowRef, index: number, value: Value) {
  const column = findTable(id)?.columns?.[index];
  if (!column) return;
  change(id, (changes) =>
    "insert" in ref
      ? withInsertValue(changes, ref.insert, column.name, value)
      : withUpdate(changes, ref.key, column.name, value, ref.row[index]),
  );
}

/** Baris yang sudah ada hanya ditandai. Baris baru langsung dibuang, karena server belum mengenalnya. */
export const removeRow = (id: string, ref: RowRef) =>
  change(id, (changes) =>
    "insert" in ref
      ? { ...changes, inserts: changes.inserts.filter((row) => row.id !== ref.insert) }
      : toggleDelete(changes, ref.key),
  );

export const discardChanges = (id: string) => change(id, () => NO_CHANGES);

export function undoChange(id: string) {
  const tab = findTable(id);
  if (!tab?.history.length || tab.work === "submit") return;
  updateTable(id, { changes: tab.history.at(-1), history: tab.history.slice(0, -1) });
}

export function pendingStatements(tab: TableTab): Change[] {
  const connection = findConnection(tab.connectionId);
  if (!connection || !tab.columns) return [];
  return changeStatements(connection.engine, tab.schema, tab.table, tab.columns, tab.changes);
}

/** Kembalikan error supaya bisa ditampilkan di dialog. Kalau gagal, perubahannya tetap ada di grid. */
export async function submitChanges(id: string): Promise<AppError | null> {
  const tab = findTable(id);
  if (!tab) return null;
  const count = countChanges(tab.changes);
  const statements = pendingStatements(tab);
  const result = await perform(id, "submit", (sessionId) => api.applyChanges(sessionId, statements));
  if (!result) return null;
  if ("error" in result) {
    const { error } = result;
    if (error.kind === "connection") {
      // Kalau putusnya tepat saat commit, tidak ada cara untuk tahu hasilnya dari sini.
      return {
        ...error,
        message: "Koneksi ke server terputus saat submit.",
        detail: "Muat ulang tabelnya dan cek apakah perubahannya sudah tersimpan sebelum submit lagi.",
      };
    }
    return error;
  }
  openDialog(null);
  updateTable(id, { changes: NO_CHANGES, history: [], total: null });
  notify(`${count} perubahan disimpan.`);
  void loadTable(id);
  return null;
}

/** Backend perlu tahu apakah masih ada perubahan, supaya app tidak langsung tertutup. */
export function watchUnsubmitted(): () => void {
  let last = false;
  return useApp.subscribe(({ tabs }) => {
    const unsubmitted = tabs.some((tab) => tab.kind === "table" && countChanges(tab.changes) > 0);
    if (unsubmitted === last) return;
    last = unsubmitted;
    api.setUnsubmitted(unsubmitted).catch(() => {});
  });
}
