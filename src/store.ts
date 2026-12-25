import { create } from "zustand";
import type { AppError, Connection, Console, QuerySummary, ResultColumn, Row, TransactionState } from "./lib/types";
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

export interface LogEntry {
  at: string;
  ok: boolean;
  text: string;
}

export interface Tab extends Console {
  sessionId: string | null;
  run: Run | null;
  transaction: TransactionState;
  pane: "hasil" | "output";
  log: LogEntry[];
}

/** Isi satu node explorer. Dimuat saat node pertama kali dibuka. */
export type TreeNode =
  | { status: "loading" }
  | { status: "ready"; data: unknown }
  | { status: "error"; error: AppError };

export type Dialog =
  | { kind: "connection"; id: string | null }
  | { kind: "closeTab"; id: string }
  | { kind: "confirmRun"; tabId: string; statement: Statement; verb: UnsafeVerb }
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
