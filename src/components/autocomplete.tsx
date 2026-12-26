import {
  acceptCompletion,
  autocompletion,
  insertCompletionText,
  pickedCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import {
  BracketsRound,
  Code,
  Columns,
  Eye,
  FolderSimple,
  Key,
  LinkSimple,
  Table,
  Tag,
  type Icon,
} from "@phosphor-icons/react";
import { findConnection, findConsole } from "../actions";
import { openCatalog, retryFailed } from "../catalog";
import { suggest, type Suggestions, type SuggestionType } from "../lib/completion";

const ICONS: Record<SuggestionType, Icon> = {
  primary: Key,
  foreign: LinkSimple,
  column: Columns,
  alias: Tag,
  table: Table,
  view: Eye,
  query: BracketsRound,
  schema: FolderSimple,
  keyword: Code,
};

const iconId = (type: string) => `saran-${type}`;

/** Daftar saran digambar oleh CodeMirror, bukan React. Ikonnya disalin dari sini. */
export function CompletionIcons() {
  return (
    <div hidden>
      {Object.entries(ICONS).map(([type, Icon]) => (
        <Icon key={type} id={iconId(type)} aria-hidden="true" />
      ))}
    </div>
  );
}

function renderIcon({ type }: Completion): Node | null {
  const icon = type && document.getElementById(iconId(type))?.cloneNode(true);
  if (!icon) return null;
  (icon as Element).removeAttribute("id");
  return icon;
}

/** Selama menunggu struktur tabel, keyword sudah boleh tampil. */
const PATIENCE_MS = 400;

async function complete(tabId: string, context: CompletionContext): Promise<CompletionResult | null> {
  const patience = new Promise<"habis">((resolve) => setTimeout(resolve, PATIENCE_MS, "habis"));
  for (;;) {
    const { result, waiting } = attempt(tabId, context);
    if (!waiting.length) return result;
    const loaded = Promise.all(waiting);
    // Kalau diminta lewat Ctrl+Space, tunggu sampai lengkap.
    const outcome = await (context.explicit ? loaded : Promise.race([loaded, patience]));
    if (context.aborted) return null;
    if (outcome === "habis") return result;
  }
}

function attempt(tabId: string, context: CompletionContext) {
  const tab = findConsole(tabId);
  const connection = tab && findConnection(tab.connectionId);
  if (!connection) return { result: null, waiting: [] };
  const { catalog, waiting } = openCatalog(connection, tab.database);
  const found = suggest(context.state.doc.toString(), context.pos, connection.engine, catalog);
  return { result: found && toResult(found, context), waiting };
}

function toResult(found: Suggestions, { pos, explicit, state }: CompletionContext): CompletionResult | null {
  // Yang diketik sudah lengkap. Tutup daftarnya, supaya Enter membuat baris baru.
  if (!explicit && found.exact) return null;
  if (!explicit && found.from === pos && !/[."`]/.test(state.sliceDoc(pos - 1, pos))) return null;
  return {
    from: found.from,
    options: found.items.map(({ label, insert, type, detail, boost }, i) => ({
      label,
      type,
      detail,
      boost,
      sortText: String(i).padStart(6, "0"),
      apply: (view, completion, from) =>
        view.dispatch({
          ...insertCompletionText(view.state, insert, from, found.to),
          annotations: pickedCompletion.of(completion),
        }),
    })),
  };
}

export const autocomplete = (tabId: string) => [
  autocompletion({
    override: [
      (context) => {
        if (context.explicit) {
          const tab = findConsole(tabId);
          if (tab) retryFailed(tab);
        }
        // Kalau semuanya sudah ada di memori, jawab langsung supaya daftarnya tidak berkedip.
        const { result, waiting } = attempt(tabId, context);
        return waiting.length ? complete(tabId, context) : result;
      },
    ],
    icons: false,
    addToOptions: [{ render: renderIcon, position: 20 }],
  }),
  keymap.of([{ key: "Tab", run: acceptCompletion }]),
  EditorState.phrases.of({ Completions: "Saran" }),
];
