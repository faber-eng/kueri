import * as api from "./lib/api";
import { ENGINES, qualifiedName } from "./lib/engines";
import { statementAt, type Statement } from "./lib/sql";
import { formatDuration, formatNumber } from "./lib/format";
import type { AppError, Connection, QuerySummary } from "./lib/types";
import { useApp, type Dialog, type Run, type Tab } from "./store";

export const ROW_LIMIT = 500;
export const MORE_ROW_LIMIT = 50_000;

const get = useApp.getState;
const set = useApp.setState;

let messageTimer = 0;
export function notify(message: string) {
  set({ message });
  clearTimeout(messageTimer);
  messageTimer = window.setTimeout(() => set({ message: "" }), 6000);
}
const notifyError = (error: unknown) => notify(api.toAppError(error).message);

export const openDialog = (dialog: Dialog) => set({ dialog });

export async function start() {
  try {
    const [connections, consoles] = await Promise.all([api.listConnections(), api.listConsoles()]);
    const tabs = consoles.map((console): Tab => ({ ...console, sessionId: null, run: null, pane: "hasil", log: [] }));
    set({ status: "ready", connections, tabs, activeTab: tabs[0]?.id ?? null });
  } catch (error) {
    set({ status: "error", startError: api.toAppError(error).message });
  }
}

/* ---------- koneksi ---------- */

const findConnection = (id: string) => get().connections.find((connection) => connection.id === id);

export async function saveConnection(connection: Connection, password: string | null) {
  const saved = await api.saveConnection(connection, password);
  // Session lama masih memakai pengaturan lama, jadi tutup supaya tersambung ulang.
  dropConnectionSessions(saved.id);
  set((state) => ({
    connections: connection.id
      ? state.connections.map((item) => (item.id === saved.id ? saved : item))
      : [...state.connections, saved],
  }));
  if (!connection.id) {
    newConsole(saved.id);
    toggleNode([saved.id]);
  } else {
    reloadExpanded(saved.id);
  }
  notify(`Koneksi ${saved.name} disimpan.`);
}

export async function deleteConnection(id: string) {
  await api.deleteConnection(id);
  dropConnectionSessions(id);
  for (const tab of get().tabs) if (tab.connectionId === id) forgetTab(tab.id);
  set((state) => {
    const tabs = state.tabs.filter((tab) => tab.connectionId !== id);
    return {
      connections: state.connections.filter((connection) => connection.id !== id),
      tabs,
      activeTab: tabs.some((tab) => tab.id === state.activeTab) ? state.activeTab : (tabs[0]?.id ?? null),
      expanded: withoutConnection(state.expanded, id),
      selected: null,
    };
  });
  notify("Koneksi dihapus.");
}

function dropConnectionSessions(connectionId: string) {
  for (const tab of get().tabs) if (tab.connectionId === connectionId) dropSession(tab.id);
  dropExplorerSession(connectionId);
  set((state) => ({ nodes: withoutConnection(state.nodes, connectionId) }));
}

/* ---------- explorer ---------- */

// Node dikenali dari jalurnya: [koneksi], [koneksi, schema], [koneksi, schema, tabel], [..., grup].
const SEPARATOR = "\u0000";
export const nodeKey = (path: string[]) => path.join(SEPARATOR);

function withoutConnection<T>(record: Record<string, T>, connectionId: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => key.split(SEPARATOR)[0] !== connectionId));
}

/** Satu session per koneksi, dipakai bersama oleh semua node explorer. */
const explorerSessions = new Map<string, Promise<string>>();

function explorerSession(connectionId: string): Promise<string> {
  let session = explorerSessions.get(connectionId);
  if (!session) {
    session = api.openSession(connectionId);
    explorerSessions.set(connectionId, session);
  }
  return session;
}

function dropExplorerSession(connectionId: string) {
  const session = explorerSessions.get(connectionId);
  explorerSessions.delete(connectionId);
  session?.then(api.closeSession).catch(() => {});
}

export async function loadNode(path: string[]) {
  const [connectionId, schema, table] = path;
  if (path.length > 3) return; // Grup kolom, key, dan index sudah ikut termuat bersama tabelnya.
  const key = nodeKey(path);
  const loading = { status: "loading" } as const;
  set((state) => ({ nodes: { ...state.nodes, [key]: loading } }));
  // Kalau node sudah dibuang atau dimuat ulang sementara menunggu, jawaban ini tidak berlaku lagi.
  const finish = (node: { status: "ready"; data: unknown } | { status: "error"; error: AppError }) =>
    set((state) => (state.nodes[key] === loading ? { nodes: { ...state.nodes, [key]: node } } : state));
  try {
    const session = await explorerSession(connectionId);
    const data = table
      ? await api.tableDetails(session, schema, table)
      : schema
        ? await api.listRelations(session, schema)
        : await api.listSchemas(session);
    finish({ status: "ready", data });
    // Schema bawaan atau satu-satunya langsung dibuka, supaya daftar tabel terlihat dengan satu klik.
    if (!schema) {
      const schemas = data as string[];
      const connection = findConnection(connectionId);
      const preferred = connection && ENGINES[connection.engine].defaultSchema(connection);
      const first = schemas.find((name) => name === preferred) ?? (schemas.length === 1 ? schemas[0] : null);
      if (first && get().expanded[nodeKey([connectionId, first])] === undefined) toggleNode([connectionId, first]);
    }
  } catch (reason) {
    const error = api.toAppError(reason);
    if (error.kind !== "database") dropExplorerSession(connectionId);
    finish({ status: "error", error });
  }
}

export function toggleNode(path: string[]) {
  const key = nodeKey(path);
  const open = !get().expanded[key];
  set((state) => ({ expanded: { ...state.expanded, [key]: open }, selected: key }));
  if (!open) return;
  const node = get().nodes[key];
  if (!node || node.status === "error") void loadNode(path);
  if (path.length === 3 && get().expanded[nodeKey([...path, "kolom"])] === undefined) {
    set((state) => ({ expanded: { ...state.expanded, [nodeKey([...path, "kolom"])]: true } }));
  }
}

function reloadExpanded(connectionId: string) {
  for (const [key, open] of Object.entries(get().expanded)) {
    const path = key.split(SEPARATOR);
    if (open && path[0] === connectionId) void loadNode(path);
  }
}

/** Koneksi yang sedang dipakai: dari pilihan di explorer, lalu tab aktif, lalu yang pertama. */
export function currentConnectionId(): string | null {
  const { selected, tabs, activeTab, connections } = get();
  const picked = selected?.split(SEPARATOR)[0];
  if (picked && connections.some((connection) => connection.id === picked)) return picked;
  return tabs.find((tab) => tab.id === activeTab)?.connectionId ?? connections[0]?.id ?? null;
}

export function refreshExplorer() {
  const id = currentConnectionId();
  if (!id) return;
  set((state) => ({
    nodes: withoutConnection(state.nodes, id),
    expanded: { ...state.expanded, [nodeKey([id])]: true },
  }));
  reloadExpanded(id);
}

/* ---------- tab console ---------- */

const saveTimers = new Map<string, number>();
export const cursors = new Map<string, number>();

const findTab = (id: string) => get().tabs.find((tab) => tab.id === id);
const updateTab = (id: string, change: Partial<Tab>) =>
  set((state) => ({ tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, ...change } : tab)) }));

function saveTab(id: string) {
  clearTimeout(saveTimers.get(id));
  saveTimers.delete(id);
  const tab = findTab(id);
  if (!tab) return;
  const { connectionId, name, content, position } = tab;
  api.saveConsole({ id, connectionId, name, content, position }).catch(notifyError);
}

/** Simpan semua perubahan yang masih menunggu, misalnya saat window kehilangan fokus. */
export function flushSaves() {
  for (const id of [...saveTimers.keys()]) saveTab(id);
}

export function newConsole(connectionId = currentConnectionId(), content = ""): string | null {
  if (!connectionId) return null;
  const { tabs } = get();
  const names = new Set(tabs.map((tab) => tab.name));
  let number = 1;
  while (names.has(`console_${number}.sql`)) number++;
  const tab: Tab = {
    id: crypto.randomUUID(),
    connectionId,
    name: `console_${number}.sql`,
    content,
    position: Math.max(-1, ...tabs.map((item) => item.position)) + 1,
    sessionId: null,
    run: null,
    pane: "hasil",
    log: [],
  };
  set({ tabs: [...tabs, tab], activeTab: tab.id });
  saveTab(tab.id);
  return tab.id;
}

export const activateTab = (id: string) => set({ activeTab: id });

export function editTab(id: string, content: string) {
  const run = findTab(id)?.run;
  updateTab(id, { content, run: run && !run.stale ? { ...run, stale: true } : run });
  clearTimeout(saveTimers.get(id));
  saveTimers.set(id, window.setTimeout(() => saveTab(id), 300));
}

export function setTabConnection(id: string, connectionId: string) {
  dropSession(id);
  updateTab(id, { connectionId, run: null });
  saveTab(id);
}

export const setPane = (id: string, pane: Tab["pane"]) => updateTab(id, { pane });

export function requestCloseTab(id: string) {
  if (findTab(id)?.content.trim()) openDialog({ kind: "closeTab", id });
  else closeTab(id);
}

function forgetTab(id: string) {
  clearTimeout(saveTimers.get(id));
  saveTimers.delete(id);
  cursors.delete(id);
}

export function closeTab(id: string) {
  dropSession(id);
  forgetTab(id);
  api.deleteConsole(id).catch(notifyError);
  set((state) => {
    const index = state.tabs.findIndex((tab) => tab.id === id);
    const tabs = state.tabs.filter((tab) => tab.id !== id);
    const next = tabs[Math.min(index, tabs.length - 1)]?.id ?? null;
    return { tabs, activeTab: state.activeTab === id ? next : state.activeTab };
  });
}

/** Tutup session milik tab. Query berikutnya akan membuka session baru. */
function dropSession(tabId: string) {
  const tab = findTab(tabId);
  if (!tab) return;
  if (tab.sessionId) api.closeSession(tab.sessionId).catch(() => {});
  const run = tab.run?.status === "running" ? { ...tab.run, id: -1, status: "cancelled" as const } : tab.run;
  updateTab(tabId, { sessionId: null, run });
}

/* ---------- eksekusi ---------- */

let nextRunId = 1;

function log(tabId: string, ok: boolean, text: string) {
  const at = new Date().toLocaleTimeString("id-ID", { hour12: false }).replaceAll(".", ":");
  const tab = findTab(tabId);
  if (tab) updateTab(tabId, { log: [...tab.log, { at, ok, text }].slice(-500) });
}

export function describe(summary: QuerySummary): string {
  const time = formatDuration(summary.elapsedMs);
  if (summary.columnCount > 0) {
    const rows = `${formatNumber(summary.rowCount)} baris`;
    return summary.truncated ? `${rows} pertama, ${time}` : `${rows}, ${time}`;
  }
  return summary.affected ? `Selesai, ${formatNumber(summary.affected)} baris, ${time}` : `Selesai, ${time}`;
}

export async function runStatement(tabId: string, statement?: Statement, limit = ROW_LIMIT) {
  const tab = findTab(tabId);
  if (!tab || tab.run?.status === "running") return;
  const connection = findConnection(tab.connectionId);
  if (!connection) return;
  const target = statement ?? statementAt(tab.content, cursors.get(tabId) ?? 0, connection.engine);
  if (!target) return notify("Tulis query dulu di console.");

  const id = nextRunId++;
  const run: Run = {
    id,
    status: "running",
    statement: target,
    startedAt: performance.now(),
    columns: [],
    rows: [],
    rowCount: 0,
    summary: null,
    error: null,
    stale: statement ? (tab.run?.stale ?? false) : false,
  };
  updateTab(tabId, { run, pane: "hasil" });
  if (!get().layout.results) set((state) => ({ layout: { ...state.layout, results: true } }));

  // Jawaban diabaikan kalau tab sudah ditutup, dibatalkan, atau menjalankan query lain.
  const isCurrent = () => findTab(tabId)?.run?.id === id;
  const update = (change: Partial<Run>) => {
    const current = findTab(tabId)?.run;
    if (current?.id === id) updateTab(tabId, { run: { ...current, ...change } });
  };

  try {
    let sessionId = tab.sessionId;
    if (!sessionId) {
      sessionId = await api.openSession(tab.connectionId);
      if (!isCurrent()) return void api.closeSession(sessionId).catch(() => {});
      updateTab(tabId, { sessionId });
      if (findTab(tabId)?.run?.status !== "running") return; // Dibatalkan saat masih menyambung.
    }
    const summary = await api.runQuery(sessionId, target.sql, limit, (event) => {
      if (event.type === "columns") return update({ columns: event.columns });
      for (const row of event.rows) run.rows.push(row);
      update({ rowCount: run.rows.length });
    });
    if (!isCurrent()) return;
    update({ status: "done", summary });
    for (const notice of summary.notices) log(tabId, true, notice);
    log(tabId, true, describe(summary));
  } catch (reason) {
    if (!isCurrent()) return;
    const error = api.toAppError(reason);
    update({ status: error.kind === "cancelled" ? "cancelled" : "error", error });
    if (error.kind === "connection") dropSession(tabId);
    log(tabId, false, error.kind === "cancelled" ? "Query dibatalkan." : error.message);
  }
}

export async function cancelRun(tabId: string) {
  const tab = findTab(tabId);
  if (tab?.run?.status !== "running") return;
  if (!tab.sessionId) {
    // Belum tersambung, jadi belum ada yang perlu dihentikan di server.
    updateTab(tabId, { run: { ...tab.run, status: "cancelled" } });
    return;
  }
  await api.cancelQuery(tab.sessionId).catch(notifyError);
}

export function previewTable(connectionId: string, schema: string, table: string) {
  const connection = findConnection(connectionId);
  if (!connection) return;
  const tabId = newConsole(connectionId, `SELECT * FROM ${qualifiedName(connection, schema, table)};`);
  if (tabId) void runStatement(tabId);
}
