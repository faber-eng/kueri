import { explorerSession, dropExplorerSession, tabName } from "./actions";
import * as api from "./lib/api";
import type { Target } from "./lib/databases";
import type { CatalogTable, ForeignKey } from "./lib/types";
import { useApp, type DdlTab, type ErdTab, type ObjectTab } from "./store";

/** Tab yang hanya menampilkan struktur, jadi cukup memakai session milik explorer. */

const newObjectTab = ({ connectionId, database }: Target, name: string) => ({
  id: crypto.randomUUID(),
  connectionId,
  database,
  name: tabName(name, database),
  position: Math.max(-1, ...useApp.getState().tabs.map((tab) => tab.position)) + 1,
  sessionId: null,
  transaction: "none" as const,
  loaded: null,
});

const isAt = (tab: ObjectTab, { connectionId, database }: Target) =>
  tab.connectionId === connectionId && tab.database === database;

function show(tab: ObjectTab) {
  useApp.setState((state) => ({ tabs: [...state.tabs, tab], activeTab: tab.id }));
}

export function openDdl(target: Target, schema: string, table: string) {
  const same = useApp
    .getState()
    .tabs.find(
      (tab): tab is DdlTab =>
        tab.kind === "ddl" && isAt(tab, target) && tab.schema === schema && tab.table === table,
    );
  if (!same) return show({ kind: "ddl", ...newObjectTab(target, `${table} (DDL)`), schema, table });
  useApp.setState({ activeTab: same.id });
  // Diminta lagi, jadi pastikan isinya yang terbaru.
  void loadObject(same.id);
}

export interface ErdData {
  tables: CatalogTable[];
  foreignKeys: ForeignKey[];
}

export function openErd(target: Target, schema: string) {
  const same = useApp
    .getState()
    .tabs.find((tab): tab is ErdTab => tab.kind === "erd" && isAt(tab, target) && tab.schema === schema);
  if (!same) return show({ kind: "erd", ...newObjectTab(target, `${schema} (relasi)`), schema });
  useApp.setState({ activeTab: same.id });
  void loadObject(same.id);
}

async function read(session: string, tab: ObjectTab): Promise<string | ErdData> {
  if (tab.kind === "ddl") return api.tableDdl(session, tab.schema, tab.table);
  const [tables, foreignKeys] = await Promise.all([
    api.loadCatalog(session, tab.schema),
    api.foreignKeys(session, tab.schema, null),
  ]);
  return { tables, foreignKeys };
}

export async function loadObject(id: string) {
  const find = () => useApp.getState().tabs.find((tab): tab is ObjectTab => tab.id === id && (tab.kind === "ddl" || tab.kind === "erd"));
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
    const session = await explorerSession(tab);
    const data = await read(session, tab);
    if (isCurrent()) update({ status: "ready", data });
  } catch (reason) {
    const error = api.toAppError(reason);
    if (error.kind !== "database" && error.kind !== "app") dropExplorerSession(tab);
    if (isCurrent()) update({ status: "error", error });
  }
}
