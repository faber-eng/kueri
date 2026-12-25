import { explorerSession, dropExplorerSession } from "./actions";
import * as api from "./lib/api";
import { useApp, type DdlTab, type ObjectTab } from "./store";

/** Tab yang hanya menampilkan struktur, jadi cukup memakai session milik explorer. */

const newObjectTab = (connectionId: string, name: string) => ({
  id: crypto.randomUUID(),
  connectionId,
  name,
  position: Math.max(-1, ...useApp.getState().tabs.map((tab) => tab.position)) + 1,
  sessionId: null,
  transaction: "none" as const,
  loaded: null,
});

function show(tab: ObjectTab) {
  useApp.setState((state) => ({ tabs: [...state.tabs, tab], activeTab: tab.id }));
}

export function openDdl(connectionId: string, schema: string, table: string) {
  const same = useApp
    .getState()
    .tabs.find(
      (tab): tab is DdlTab =>
        tab.kind === "ddl" && tab.connectionId === connectionId && tab.schema === schema && tab.table === table,
    );
  if (!same) return show({ kind: "ddl", ...newObjectTab(connectionId, `${table} (DDL)`), schema, table });
  useApp.setState({ activeTab: same.id });
  // Diminta lagi, jadi pastikan isinya yang terbaru.
  void loadObject(same.id);
}

export async function loadObject(id: string) {
  const find = () => useApp.getState().tabs.find((tab): tab is ObjectTab => tab.id === id && tab.kind === "ddl");
  const tab = find();
  if (!tab) return;
  const update = (loaded: ObjectTab["loaded"]) =>
    useApp.setState((state) => ({
      tabs: state.tabs.map((item) => (item.id === id ? { ...item, loaded } : item) as typeof item),
    }));
  const loading = { status: "loading" } as const;
  update(loading);
  // Kalau tabnya dimuat ulang atau koneksinya diubah sementara menunggu, jawaban ini tidak berlaku lagi.
  const isCurrent = () => find()?.loaded === loading;
  try {
    const session = await explorerSession(tab.connectionId);
    const data = await api.tableDdl(session, tab.schema, tab.table);
    if (isCurrent()) update({ status: "ready", data });
  } catch (reason) {
    const error = api.toAppError(reason);
    if (error.kind !== "database" && error.kind !== "app") dropExplorerSession(tab.connectionId);
    if (isCurrent()) update({ status: "error", error });
  }
}
