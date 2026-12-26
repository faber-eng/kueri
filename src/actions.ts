import { forgetCatalog } from "./catalog";
import * as api from "./lib/api";
import { choiceAfterEdit, homeDatabase, shownDatabases, toChoice, toDatabase, type Target } from "./lib/databases";
import { ENGINES, qualifiedName } from "./lib/engines";
import { historyBlocker, missingWhere, statementAt, type Statement } from "./lib/sql";
import { formatDuration, formatNumber } from "./lib/format";
import type { AppError, Connection, HistoryEntry, QuerySummary } from "./lib/types";
import { countChanges } from "./lib/table";
import { setLayout, useApp, type ConsoleTab, type Dialog, type PlanRun, type Run, type Tab, type TableTab } from "./store";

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

export const copyText = (text: string) =>
  navigator.clipboard.writeText(text).then(
    () => notify("Disalin."),
    () => notify("Clipboard tidak bisa diakses."),
  );

export async function start() {
  try {
    const [connections, consoles] = await Promise.all([api.listConnections(), api.listConsoles()]);
    const tabs = consoles.map((console): Tab => ({ kind: "console", ...console, sessionId: null, run: null, plan: null, transaction: "none", pane: "hasil", log: [] }));
    void api.onCloseBlocked(() => openDialog({ kind: "quit" })).catch(() => {});
    set({ status: "ready", connections, tabs, activeTab: tabs[0]?.id ?? null });
  } catch (error) {
    set({ status: "error", startError: api.toAppError(error).message });
  }
}

/* ---------- koneksi ---------- */

export const findConnection = (id: string) => get().connections.find((connection) => connection.id === id);

/** Tab ini punya perubahan yang akan hilang kalau ditutup. */
export const hasUnsavedWork = (tab: Tab) =>
  tab.transaction !== "none" || (tab.kind === "table" && countChanges(tab.changes) > 0);

/** Mengubah atau menghapus koneksi menutup session-nya, dan itu akan me-rollback transaksi yang terbuka. */
function requireNoTransaction(connectionId: string) {
  const tab = get().tabs.find((item) => item.connectionId === connectionId && item.transaction !== "none");
  if (tab) throw new Error(`Masih ada transaksi terbuka di ${tab.name}. Commit atau rollback dulu.`);
  const edited = get().tabs.find((item) => item.connectionId === connectionId && hasUnsavedWork(item));
  if (edited) throw new Error(`Masih ada perubahan yang belum di-submit di ${edited.name}. Submit atau batalkan dulu.`);
}

export async function saveConnection(connection: Connection, secrets: api.Secrets) {
  requireNoTransaction(connection.id);
  const before = findConnection(connection.id);
  const databases = before ? choiceAfterEdit(before, connection) : null;
  const saved = await api.saveConnection({ ...connection, databases }, secrets);
  // Session lama masih memakai pengaturan lama, jadi tutup supaya tersambung ulang.
  dropConnectionSessions(saved.id);
  set((state) => ({
    connections: connection.id
      ? state.connections.map((item) => (item.id === saved.id ? saved : item))
      : [...state.connections, saved],
  }));
  if (!connection.id) {
    newConsole(homeOf(saved));
    toggleNode([saved.id]);
  } else {
    // Nama database dari jenis server yang lama tidak berlaku lagi.
    if (before && before.engine !== saved.engine) moveToDefaultDatabase(saved.id);
    reloadExpanded(saved.id);
  }
  notify(`Koneksi ${saved.name} disimpan.`);
}

function moveToDefaultDatabase(connectionId: string) {
  const moved = get().tabs.filter((tab) => tab.connectionId === connectionId && tab.database);
  for (const tab of moved) {
    updateTabs(tab.id, tab.kind, { database: "" });
    saveTab(tab.id);
  }
}

/** Simpan database yang dicentang. Tab yang sudah terbuka tidak ditutup. Mengembalikan pesan error. */
export async function chooseDatabases(connectionId: string, all: string[], chosen: string[]): Promise<string> {
  const connection = findConnection(connectionId);
  if (!connection) return "Koneksi ini sudah tidak ada.";
  let saved: Connection;
  try {
    const databases = toChoice(connection, all, chosen);
    saved = await api.saveConnection({ ...connection, databases }, { password: null, sshSecret: null });
  } catch (reason) {
    return api.toAppError(reason).message;
  }
  const root = nodeKey([connectionId]);
  set((state) => ({
    connections: state.connections.map((item) => (item.id === connectionId ? saved : item)),
    nodes: { ...state.nodes, [root]: { status: "ready", data: all } },
    expanded: { ...state.expanded, [root]: true },
  }));
  // Yang tidak tampil lagi tidak perlu tetap tersambung.
  const shown = new Set(shownDatabases(saved, all).map((name) => toDatabase(saved, name)));
  for (const key of [...explorerSessions.keys()]) {
    const [id, database] = key.split(SEPARATOR);
    if (id === connectionId && database && !shown.has(database)) dropExplorerSession({ connectionId, database });
  }
  notify(`${chosen.length} database tampil di ${saved.name}.`);
  return "";
}

export async function deleteConnection(id: string) {
  requireNoTransaction(id);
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
  for (const tab of get().tabs) {
    if (tab.connectionId !== connectionId) continue;
    dropSession(tab.id);
    // Koneksinya bisa menunjuk ke server lain, jadi tabelnya dimuat dari awal saat tampil.
    if (tab.kind === "table") updateTable(tab.id, { columns: null, rows: null, error: null, total: null });
    else if (tab.kind !== "console") updateTabs(tab.id, tab.kind, { loaded: null });
  }
  for (const key of [...explorerSessions.keys()]) {
    const [id, database] = key.split(SEPARATOR);
    if (id === connectionId) dropExplorerSession({ connectionId, database });
  }
  forgetCatalog(connectionId);
  set((state) => ({ nodes: withoutConnection(state.nodes, connectionId) }));
}

/* ---------- explorer ---------- */

// Node dikenali dari jalurnya: [koneksi, database, schema, tabel, grup]. Database kosong berarti
// bawaan koneksinya. Di MySQL isinya selalu kosong, karena di sana database sama dengan schema.
const SEPARATOR = "\u0000";
export const nodeKey = (path: string[]) => path.join(SEPARATOR);

function withoutConnection<T>(record: Record<string, T>, connectionId: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => key.split(SEPARATOR)[0] !== connectionId));
}

/** Satu session per database, dipakai bersama oleh explorer dan autocomplete. */
const explorerSessions = new Map<string, Promise<string>>();
const targetKey = ({ connectionId, database }: Target) => nodeKey([connectionId, database]);

export function explorerSession(target: Target): Promise<string> {
  const key = targetKey(target);
  let session = explorerSessions.get(key);
  if (!session) {
    session = api.openSession(target);
    explorerSessions.set(key, session);
  }
  return session;
}

export function dropExplorerSession(target: Target) {
  const key = targetKey(target);
  const session = explorerSessions.get(key);
  explorerSessions.delete(key);
  session?.then(api.closeSession).catch(() => {});
}

export async function loadNode(path: string[]) {
  const [connectionId, database = "", schema, table] = path;
  const target = { connectionId, database };
  if (path.length > 4) return; // Grup kolom, key, dan index sudah ikut termuat bersama tabelnya.
  const key = nodeKey(path);
  const loading = { status: "loading" } as const;
  set((state) => ({ nodes: { ...state.nodes, [key]: loading } }));
  // Kalau node sudah dibuang atau dimuat ulang sementara menunggu, jawaban ini tidak berlaku lagi.
  const finish = (node: { status: "ready"; data: unknown } | { status: "error"; error: AppError }) =>
    set((state) => (state.nodes[key] === loading ? { nodes: { ...state.nodes, [key]: node } } : state));
  try {
    const session = await explorerSession(target);
    const data = table
      ? await api.tableDetails(session, schema, table)
      : schema
        ? await api.listRelations(session, schema)
        : path.length === 2
          ? await api.listSchemas(session)
          : await api.listDatabases(session);
    finish({ status: "ready", data });
    if (!schema) openPreferred(path, data as string[]);
  } catch (reason) {
    const error = api.toAppError(reason);
    if (error.kind !== "database") dropExplorerSession(target);
    finish({ status: "error", error });
  }
}

/** Isi bawaan atau satu-satunya langsung dibuka, supaya daftar tabel terlihat dengan satu klik. */
function openPreferred(path: string[], names: string[]) {
  const connection = findConnection(path[0]);
  if (!connection) return;
  const { databaseLevel, defaultSchema } = ENGINES[connection.engine];
  const pick = (from: string[], preferred: string) =>
    from.includes(preferred) ? preferred : from.length === 1 ? from[0] : undefined;
  let next: string[] | null = null;
  if (path.length === 1) {
    const name = pick(shownDatabases(connection, names), connection.database);
    if (name !== undefined) next = databaseLevel ? [path[0], toDatabase(connection, name)] : [path[0], "", name];
  } else {
    const name = pick(names, defaultSchema(connection));
    if (name !== undefined) next = [...path, name];
  }
  if (next && get().expanded[nodeKey(next)] === undefined) toggleNode(next);
}

export function toggleNode(path: string[]) {
  const key = nodeKey(path);
  const open = !get().expanded[key];
  set((state) => ({ expanded: { ...state.expanded, [key]: open }, selected: key }));
  if (!open) return;
  const node = get().nodes[key];
  if (!node || node.status === "error") void loadNode(path);
  if (path.length === 4 && get().expanded[nodeKey([...path, "kolom"])] === undefined) {
    set((state) => ({ expanded: { ...state.expanded, [nodeKey([...path, "kolom"])]: true } }));
  }
}

function reloadExpanded(connectionId: string) {
  for (const [key, open] of Object.entries(get().expanded)) {
    const path = key.split(SEPARATOR);
    if (open && path[0] === connectionId) void loadNode(path);
  }
}

export const homeOf = (connection: Connection): Target => ({
  connectionId: connection.id,
  database: homeDatabase(connection),
});

/** Database yang sedang dipakai: dari pilihan di explorer, lalu tab aktif, lalu koneksi pertama. */
export function currentTarget(): Target | null {
  const { selected, tabs, activeTab, connections } = get();
  const [id, database] = selected?.split(SEPARATOR) ?? [];
  const picked = connections.find((connection) => connection.id === id);
  if (picked) return database === undefined ? homeOf(picked) : { connectionId: id, database };
  const tab = tabs.find((item) => item.id === activeTab);
  if (tab) return { connectionId: tab.connectionId, database: tab.database };
  return connections[0] ? homeOf(connections[0]) : null;
}

export function refreshExplorer() {
  const id = currentTarget()?.connectionId;
  if (!id) return;
  forgetCatalog(id);
  set((state) => ({
    nodes: withoutConnection(state.nodes, id),
    expanded: { ...state.expanded, [nodeKey([id])]: true },
  }));
  reloadExpanded(id);
}

/* ---------- tab console ---------- */

/** Database disebut kalau bukan bawaan, supaya dua tabel bernama sama bisa dibedakan. */
export const tabName = (name: string, database: string) => (database ? `${name} [${database}]` : name);

const saveTimers = new Map<string, number>();
export const cursors = new Map<string, number>();

export const findConsole = (id: string): ConsoleTab | undefined =>
  get().tabs.find((tab): tab is ConsoleTab => tab.id === id && tab.kind === "console");
export const findTable = (id: string): TableTab | undefined =>
  get().tabs.find((tab): tab is TableTab => tab.id === id && tab.kind === "table");

function updateTabs<T extends Tab>(id: string, kind: T["kind"], change: Partial<T>) {
  set((state) => ({
    tabs: state.tabs.map((tab) => (tab.id === id && tab.kind === kind ? { ...tab, ...change } : tab)),
  }));
}
export const updateConsole = (id: string, change: Partial<ConsoleTab>) => updateTabs<ConsoleTab>(id, "console", change);
export const updateTable = (id: string, change: Partial<TableTab>) => updateTabs<TableTab>(id, "table", change);

function saveTab(id: string) {
  clearTimeout(saveTimers.get(id));
  saveTimers.delete(id);
  const tab = findConsole(id);
  if (!tab) return;
  const { connectionId, database, name, content, position, manual } = tab;
  api.saveConsole({ id, connectionId, database, name, content, position, manual }).catch(notifyError);
}

/** Simpan semua perubahan yang masih menunggu, misalnya saat window kehilangan fokus. */
export function flushSaves() {
  for (const id of [...saveTimers.keys()]) saveTab(id);
}

export function newConsole(target = currentTarget(), content = ""): string | null {
  if (!target) return null;
  const { tabs } = get();
  const names = new Set(tabs.map((tab) => tab.name));
  let number = 1;
  while (names.has(`console_${number}.sql`)) number++;
  const tab: ConsoleTab = {
    kind: "console",
    id: crypto.randomUUID(),
    connectionId: target.connectionId,
    database: target.database,
    name: `console_${number}.sql`,
    content,
    position: Math.max(-1, ...tabs.map((item) => item.position)) + 1,
    manual: false,
    sessionId: null,
    run: null,
    plan: null,
    transaction: "none",
    pane: "hasil",
    log: [],
  };
  set({ tabs: [...tabs, tab], activeTab: tab.id });
  saveTab(tab.id);
  return tab.id;
}

export const activateTab = (id: string) => set({ activeTab: id });

export function editTab(id: string, content: string) {
  const { run = null, plan = null } = findConsole(id) ?? {};
  updateConsole(id, {
    content,
    run: run && !run.stale ? { ...run, stale: true } : run,
    plan: plan && !plan.stale ? { ...plan, stale: true } : plan,
  });
  clearTimeout(saveTimers.get(id));
  saveTimers.set(id, window.setTimeout(() => saveTab(id), 300));
}

export function setTabTarget(id: string, { connectionId, database }: Target) {
  dropSession(id);
  updateConsole(id, { connectionId, database, run: null, plan: null });
  saveTab(id);
}

export function setManual(id: string, manual: boolean) {
  updateConsole(id, { manual });
  saveTab(id);
}

export const setPane = (id: string, pane: ConsoleTab["pane"]) => updateConsole(id, { pane });

export function requestCloseTab(id: string) {
  const tab = get().tabs.find((item) => item.id === id);
  if (!tab) return;
  if (hasUnsavedWork(tab) || (tab.kind === "console" && tab.content.trim())) openDialog({ kind: "closeTab", id });
  else closeTab(id);
}

function forgetTab(id: string) {
  clearTimeout(saveTimers.get(id));
  saveTimers.delete(id);
  cursors.delete(id);
}

export function closeTab(id: string) {
  dropSession(id);
  if (findConsole(id)) {
    forgetTab(id);
    api.deleteConsole(id).catch(notifyError);
  }
  set((state) => {
    const index = state.tabs.findIndex((tab) => tab.id === id);
    const tabs = state.tabs.filter((tab) => tab.id !== id);
    const next = tabs[Math.min(index, tabs.length - 1)]?.id ?? null;
    return { tabs, activeTab: state.activeTab === id ? next : state.activeTab };
  });
}

/** Tutup session milik tab. Query berikutnya akan membuka session baru. */
export function dropSession(tabId: string) {
  const tab = get().tabs.find((item) => item.id === tabId);
  if (!tab) return;
  if (tab.sessionId) api.closeSession(tab.sessionId).catch(() => {});
  if (tab.kind === "table") return updateTable(tabId, { sessionId: null, work: null, workId: 0 });
  if (tab.kind !== "console") return;
  updateConsole(tabId, { sessionId: null, run: stopped(tab.run), plan: stopped(tab.plan), transaction: "none" });
}

/* ---------- eksekusi ---------- */

const stopped = <T extends Run | PlanRun>(run: T | null): T | null =>
  run?.status === "running" ? { ...run, id: -1, status: "cancelled" } : run;

/** Satu session hanya bisa mengerjakan satu hal, jadi query dan rencananya bergantian. */
export const isBusy = (tab: ConsoleTab) => tab.run?.status === "running" || tab.plan?.status === "running";

let nextRunId = 1;
/** Statement yang mungkin mengubah struktur tabel, jadi autocomplete harus membacanya lagi. */
const CHANGES_SCHEMA = /\b(create|alter|drop|rename|commit)\b/i;

function log(tabId: string, ok: boolean, text: string) {
  const at = new Date().toLocaleTimeString("id-ID", { hour12: false }).replaceAll(".", ":");
  const tab = findConsole(tabId);
  if (tab) updateConsole(tabId, { log: [...tab.log, { at, ok, text }].slice(-500) });
}

export function describe(summary: QuerySummary): string {
  const time = formatDuration(summary.elapsedMs);
  if (summary.columnCount > 0) {
    const rows = `${formatNumber(summary.rowCount)} baris`;
    return summary.truncated ? `${rows} pertama, ${time}` : `${rows}, ${time}`;
  }
  return summary.affected ? `Selesai, ${formatNumber(summary.affected)} baris, ${time}` : `Selesai, ${time}`;
}

/** Jalankan statement di posisi kursor. UPDATE dan DELETE tanpa WHERE harus dikonfirmasi dulu. */
export function runAtCursor(tabId: string) {
  const tab = findConsole(tabId);
  const connection = tab && findConnection(tab.connectionId);
  if (!connection || isBusy(tab)) return;
  const statement = statementAt(tab.content, cursors.get(tabId) ?? 0, connection.engine);
  if (!statement) return notify("Tulis query dulu di console.");
  const verb = missingWhere(statement.sql, connection.engine);
  if (verb) openDialog({ kind: "confirmRun", tabId, statement, verb });
  else void runStatement(tabId, statement);
}

export async function runStatement(tabId: string, target: Statement, limit = ROW_LIMIT) {
  const tab = findConsole(tabId);
  if (!tab || isBusy(tab)) return;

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
    // Menjalankan ulang statement lama: teksnya mungkin sudah diedit sejak itu.
    stale: tab.run?.statement === target && tab.run.stale,
  };
  updateConsole(tabId, { run, pane: "hasil" });
  if (!get().layout.results) set((state) => ({ layout: { ...state.layout, results: true } }));

  const ranAt = Date.now();
  const remember = (status: HistoryEntry["status"], detail: string) => {
    const blocker = historyBlocker(target.sql);
    if (blocker) return log(tabId, true, blocker);
    void saveHistory({ connectionId: tab.connectionId, sql: target.sql, ranAt, status, detail });
  };

  // Jawaban diabaikan kalau tab sudah ditutup, dibatalkan, atau menjalankan query lain.
  const isCurrent = () => findConsole(tabId)?.run?.id === id;
  const update = (change: Partial<Run>) => {
    const current = findConsole(tabId)?.run;
    if (current?.id === id) updateConsole(tabId, { run: { ...current, ...change } });
  };

  let sessionId = tab.sessionId;
  try {
    if (!sessionId) {
      sessionId = await api.openSession(tab);
      if (!isCurrent()) return void api.closeSession(sessionId).catch(() => {});
      updateConsole(tabId, { sessionId });
      if (findConsole(tabId)?.run?.status !== "running") return; // Dibatalkan saat masih menyambung.
    }
    const summary = await api.runQuery(sessionId, target.sql, limit, tab.manual, (event) => {
      if (event.type === "columns") return update({ columns: event.columns });
      for (const row of event.rows) run.rows.push(row);
      update({ rowCount: run.rows.length });
    });
    if (CHANGES_SCHEMA.test(target.sql)) forgetCatalog(tab.connectionId);
    remember("ok", describe(summary));
    await refreshTransaction(tabId, sessionId);
    if (!isCurrent()) return;
    update({ status: "done", summary });
    for (const notice of summary.notices) log(tabId, true, notice);
    log(tabId, true, describe(summary));
  } catch (reason) {
    if (!isCurrent()) return;
    const error = api.toAppError(reason);
    if (error.kind === "connection" && tab.transaction !== "none") {
      error.detail = "Perubahan yang belum di-commit ikut hilang.";
    } else if (error.kind !== "connection" && sessionId) {
      await refreshTransaction(tabId, sessionId);
      if (!isCurrent()) return;
    }
    update({ status: error.kind === "cancelled" ? "cancelled" : "error", error });
    if (error.kind === "connection") dropSession(tabId);
    const cancelled = error.kind === "cancelled";
    log(tabId, false, cancelled ? "Query dibatalkan." : error.message);
    remember(cancelled ? "cancelled" : "error", cancelled ? "Dibatalkan" : error.message);
  }
}

/** Tampilkan rencana statement di posisi kursor. Kalau `measure` diisi, statement itu dijalankan untuk diukur. */
export async function explain(tabId: string, measure?: Statement) {
  const tab = findConsole(tabId);
  const connection = tab && findConnection(tab.connectionId);
  if (!connection || isBusy(tab)) return;
  const statement = measure ?? statementAt(tab.content, cursors.get(tabId) ?? 0, connection.engine);
  if (!statement) return notify("Tulis query dulu di console.");
  const plan: PlanRun = {
    id: nextRunId++,
    status: "running",
    statement,
    startedAt: performance.now(),
    error: null,
    stale: !!measure && !!tab.plan?.stale,
    text: "",
    canAnalyze: false,
  };
  updateConsole(tabId, { plan, pane: "rencana" });
  if (!get().layout.results) setLayout({ results: true });
  const update = (change: Partial<PlanRun>) => {
    const current = findConsole(tabId)?.plan;
    if (current?.id === plan.id) updateConsole(tabId, { plan: { ...current, ...change } });
  };
  const isCurrent = () => findConsole(tabId)?.plan?.id === plan.id;

  let { sessionId } = tab;
  try {
    if (!sessionId) {
      sessionId = await api.openSession(tab);
      if (!isCurrent()) return void api.closeSession(sessionId).catch(() => {});
      updateConsole(tabId, { sessionId });
    }
    update({ status: "done", ...(await api.explainQuery(sessionId, statement.sql, !!measure)) });
  } catch (reason) {
    if (!isCurrent()) return;
    const error = api.toAppError(reason);
    // Di PostgreSQL, EXPLAIN yang gagal juga menggagalkan transaksi yang sedang terbuka.
    if (error.kind !== "connection" && sessionId) await refreshTransaction(tabId, sessionId);
    update({ status: error.kind === "cancelled" ? "cancelled" : "error", error });
    if (error.kind === "connection") dropSession(tabId);
  }
}

/* ---------- riwayat ---------- */

const historyChanged = () => set((state) => ({ historyVersion: state.historyVersion + 1 }));

async function saveHistory(entry: Omit<HistoryEntry, "id">) {
  try {
    await api.addHistory(entry);
    historyChanged();
  } catch {
    // Koneksinya bisa sudah dihapus sementara query berjalan. Riwayatnya memang tidak perlu lagi.
    if (findConnection(entry.connectionId)) notify("Query ini gagal disimpan di riwayat.");
  }
}

/** Kembalikan pesan error, atau teks kosong kalau berhasil. */
export async function clearHistory(connectionId: string | null): Promise<string> {
  try {
    await api.clearHistory(connectionId);
  } catch (reason) {
    return api.toAppError(reason).message;
  }
  historyChanged();
  openDialog(null);
  notify("Riwayat dihapus.");
  return "";
}

/** Riwayat tampil di panel bawah console. Dari tab tabel, pindah ke console koneksi yang sama. */
export function showHistory() {
  const { tabs, activeTab } = get();
  const active = tabs.find((tab) => tab.id === activeTab);
  let id = active?.kind === "console" ? active.id : undefined;
  if (!id) {
    const target = active ?? currentTarget();
    const consoles = tabs.filter((tab) => tab.kind === "console" && tab.connectionId === target?.connectionId);
    const console = consoles.find((tab) => tab.database === target?.database) ?? consoles[0];
    id = console?.id ?? newConsole(target) ?? undefined;
  }
  if (!id) return;
  activateTab(id);
  setPane(id, "riwayat");
  setLayout({ results: true });
}

async function refreshTransaction(tabId: string, sessionId: string) {
  const transaction = await api.transactionState(sessionId).catch(() => "none" as const);
  if (findConsole(tabId)?.sessionId === sessionId) updateConsole(tabId, { transaction });
}

export async function endTransaction(tabId: string, commit: boolean) {
  const tab = findConsole(tabId);
  const sessionId = tab?.sessionId;
  if (!sessionId || isBusy(tab)) return;
  try {
    await api.endTransaction(sessionId, commit);
    if (commit) forgetCatalog(tab.connectionId);
    const text = commit ? "Transaksi di-commit." : "Transaksi di-rollback.";
    log(tabId, true, text);
    notify(text);
  } catch (reason) {
    const error = api.toAppError(reason);
    // Pesannya bisa panjang dan penting, jadi tampilkan di panel, bukan hanya di status bar.
    log(tabId, false, [error.message, error.detail].filter(Boolean).join(" "));
    setPane(tabId, "output");
    notify(commit ? "Commit gagal." : "Rollback gagal.");
    if (error.kind === "connection") return dropSession(tabId);
  }
  await refreshTransaction(tabId, sessionId);
}

export async function cancelRun(tabId: string) {
  const tab = findConsole(tabId);
  if (!tab || !isBusy(tab)) return;
  // Belum tersambung, jadi belum ada yang perlu dihentikan di server.
  if (!tab.sessionId) return updateConsole(tabId, { run: stopped(tab.run), plan: stopped(tab.plan) });
  await api.cancelQuery(tab.sessionId).catch(notifyError);
}

export function previewTable(target: Target, schema: string, table: string) {
  const connection = findConnection(target.connectionId);
  if (!connection) return;
  const tabId = newConsole(target, `SELECT * FROM ${qualifiedName(connection, schema, table)};`);
  if (tabId) runAtCursor(tabId);
}
