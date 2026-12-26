import { create } from "zustand";
import type { Target } from "./lib/databases";
import type { Related } from "./lib/related";
import type { Changes, View } from "./lib/table";
import type {
  AppError,
  Connection,
  Console,
  ForeignKey,
  QuerySummary,
  ResultColumn,
  Row,
  TableColumn,
  TransactionState,
} from "./lib/types";
import type { Statement, UnsafeVerb } from "./lib/sql";

export interface Run {
  /** Berubah di setiap eksekusi, dipakai untuk mengabaikan jawaban dari eksekusi lama. */
  id: number;
  status: "running" | "done" | "error" | "cancelled";
  statement: Statement;
  startedAt: number;
  columns: ResultColumn[];
  /** Ditambah di tempat selama streaming. Gunakan rowCount untuk tahu kapan isinya berubah. */
  rows: Row[];
  rowCount: number;
  summary: QuerySummary | null;
  error: AppError | null;
  /** Teks sudah diedit setelah query dijalankan, jadi posisi error tidak lagi tepat. */
  stale: boolean;
}

/** Rencana query, dari EXPLAIN. */
export interface PlanRun extends Pick<Run, "id" | "status" | "statement" | "startedAt" | "error" | "stale"> {
  /** Jawaban asli dari server. */
  text: string;
  canAnalyze: boolean;
}

export interface LogEntry {
  at: string;
  ok: boolean;
  text: string;
}

export interface ConsoleTab extends Console {
  kind: "console";
  sessionId: string | null;
  run: Run | null;
  plan: PlanRun | null;
  transaction: TransactionState;
  pane: "hasil" | "rencana" | "output" | "riwayat";
  log: LogEntry[];
}

/** Tab berisi data satu tabel. Tidak disimpan, jadi hilang saat app ditutup. */
export interface TableTab {
  kind: "table";
  id: string;
  connectionId: string;
  database: string;
  name: string;
  position: number;
  sessionId: string | null;
  /** Selalu none: submit membuka dan menutup transaksinya sendiri. */
  transaction: TransactionState;
  schema: string;
  table: string;
  view: boolean;
  /** Struktur tabel. null sampai pertama kali dimuat. */
  columns: TableColumn[] | null;
  /** Dari dan ke tabel ini. Dimuat bersama columns. */
  foreignKeys: ForeignKey[];
  resultColumns: ResultColumn[];
  rows: Row[] | null;
  /** Filter, urutan, dan halaman dari baris yang sedang tampil. */
  applied: View;
  hasNext: boolean;
  /** null kalau jumlah barisnya belum dihitung. */
  total: number | null;
  /** Berubah setiap kali baris selesai dimuat. */
  loadId: number;
  work: "rows" | "count" | "submit" | "export" | "import" | null;
  workId: number;
  error: AppError | null;
  changes: Changes;
  /** Keadaan sebelumnya, untuk undo. */
  history: Changes[];
}

/** Tab yang hanya menampilkan struktur. Tidak punya session sendiri. */
interface ObjectBase {
  id: string;
  connectionId: string;
  database: string;
  name: string;
  position: number;
  sessionId: null;
  transaction: "none";
  schema: string;
  /** null sampai tabnya pertama kali tampil. */
  loaded: TreeNode | null;
}

export interface DdlTab extends ObjectBase {
  kind: "ddl";
  table: string;
}

/** Diagram relasi satu schema. */
export interface ErdTab extends ObjectBase {
  kind: "erd";
}

export type ObjectTab = DdlTab | ErdTab;
export type Tab = ConsoleTab | TableTab | ObjectTab;

/** Isi satu node explorer. Dimuat saat node pertama kali dibuka. */
export type TreeNode =
  | { status: "loading" }
  | { status: "ready"; data: unknown }
  | { status: "error"; error: AppError };

export type Dialog =
  | { kind: "connection"; id: string | null }
  | { kind: "closeTab"; id: string }
  | { kind: "confirmRun"; tabId: string; statement: Statement; verb: UnsafeVerb }
  | { kind: "submit"; tabId: string }
  | { kind: "clearHistory"; connectionId: string | null }
  | { kind: "export"; tabId: string }
  | { kind: "import"; tabId: string }
  | { kind: "databases"; connectionId: string }
  | { kind: "related"; target: Target; title: string; items: Related[] }
  | { kind: "search" }
  | { kind: "quit" }
  | null;

export interface Layout {
  tree: boolean;
  results: boolean;
  treeWidth: number;
  resultHeight: number;
}

const LAYOUT_KEY = "kueri.layout";
const DEFAULT_LAYOUT: Layout = { tree: true, results: true, treeWidth: 290, resultHeight: 340 };

function savedLayout(): Layout {
  try {
    return { ...DEFAULT_LAYOUT, ...JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}") };
  } catch {
    return DEFAULT_LAYOUT;
  }
}

interface State {
  status: "loading" | "ready" | "error";
  startError: string;
  connections: Connection[];
  tabs: Tab[];
  activeTab: string | null;
  expanded: Record<string, boolean>;
  nodes: Record<string, TreeNode>;
  selected: string | null;
  dialog: Dialog;
  message: string;
  /** Berubah setiap kali riwayat query bertambah atau dihapus. */
  historyVersion: number;
  layout: Layout;
}

export const useApp = create<State>()(() => ({
  status: "loading",
  startError: "",
  connections: [],
  tabs: [],
  activeTab: null,
  expanded: {},
  nodes: {},
  selected: null,
  dialog: null,
  message: "",
  historyVersion: 0,
  layout: savedLayout(),
}));

export function setLayout(change: Partial<Layout>) {
  useApp.setState((state) => ({ layout: { ...state.layout, ...change } }));
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(useApp.getState().layout));
  } catch {
    // Ukuran panel tidak tersimpan bukan masalah besar.
  }
}
