import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { MySQL, PostgreSQL, SQLDialect, sql } from "@codemirror/lang-sql";
import { HighlightStyle, bracketMatching, indentOnInput, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { Compartment, EditorState, Facet, Prec, RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  drawSelection,
  keymap,
  lineNumbers,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { useEffect, useRef } from "react";
import { cursors, editTab, runStatement } from "../actions";
import { statementAt } from "../lib/sql";
import type { Engine } from "../lib/types";
import { useApp, type Run, type Tab } from "../store";

// Daftar keyword bawaan memuat ratusan kata yang jarang dipakai, termasuk yang umum sebagai nama kolom
// seperti id dan name. Cukup yang memang membentuk struktur query.
const KEYWORDS = `add all alter analyze and any as asc begin between by cascade case cast check column commit
    concurrently conflict constraint create cross current_date current_timestamp database default delete
    desc distinct do drop else end except exists explain extension false fetch filter first for foreign
    from full function grant group having if ilike in index inner insert intersect interval into is join
    key last lateral left like limit materialized natural not nothing null nulls offset on only or order
    outer over partition primary references release rename replace returning revoke right rollback row
    rows savepoint schema select sequence set show similar some start table temp temporary then to
    transaction trigger true truncate type union unique update using vacuum values view when where
    window with`;
const dialects: Record<Engine, SQLDialect> = {
  postgres: SQLDialect.define({ ...PostgreSQL.spec, keywords: KEYWORDS }),
  mysql: SQLDialect.define({
    ...MySQL.spec,
    backslashEscapes: true, // Tidak ada di spec bawaannya, padahal 'it\\'s' sah di MySQL.
    keywords: `${KEYWORDS} auto_increment call delimiter describe duplicate engine ignore procedure rlike use xor`,
  }),
};

/** Jenis database milik tab. Bisa berubah kalau tab dipindah ke koneksi lain. */
const engineOf = Facet.define<Engine, Engine>({ combine: (values) => values[0] ?? "postgres" });
const engineConfig = new Compartment();
const forEngine = (engine: Engine) => [engineOf.of(engine), sql({ dialect: dialects[engine] })];

const highlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], fontWeight: "600" },
  { tag: [tags.string, tags.special(tags.string)], color: "var(--string)" },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--number)" },
  { tag: tags.comment, color: "var(--comment)", fontStyle: "italic" },
]);

/** Warnai nama fungsi. Grammar SQL tidak membedakannya dari nama kolom, jadi dilihat dari kurung setelahnya. */
const functionNames = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
        this.decorations = this.build(update.view);
      }
    }
    build(view: EditorView) {
      const builder = new RangeSetBuilder<Decoration>();
      const mark = Decoration.mark({ class: "cm-function" });
      for (const { from, to } of view.visibleRanges) {
        syntaxTree(view.state).iterate({
          from,
          to,
          enter: (node) => {
            if (node.name === "Identifier" && view.state.sliceDoc(node.to, node.to + 1) === "(") {
              builder.add(node.from, node.to, mark);
            }
          },
        });
      }
      return builder.finish();
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

/** Beri latar pada statement yang akan dijalankan oleh Cmd+Enter. */
const currentStatement = StateField.define<DecorationSet>({
  create: markStatement,
  update: (value, transaction) =>
    transaction.docChanged || transaction.selection || transaction.reconfigured
      ? markStatement(transaction.state)
      : value,
  provide: (field) => EditorView.decorations.from(field),
});

function markStatement(state: EditorState): DecorationSet {
  const statement = statementAt(state.doc.toString(), state.selection.main.head, state.facet(engineOf));
  if (!statement) return Decoration.none;
  const builder = new RangeSetBuilder<Decoration>();
  const last = state.doc.lineAt(statement.to).number;
  for (let line = state.doc.lineAt(statement.from).number; line <= last; line++) {
    const { from } = state.doc.line(line);
    builder.add(from, from, Decoration.line({ class: "cm-statement" }));
  }
  return builder.finish();
}

/** Garis bawah pada kata yang disebut server sebagai penyebab error. Hilang begitu teks diedit. */
const setError = StateEffect.define<{ from: number; to: number } | null>();
const errorMark = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    if (transaction.docChanged) value = Decoration.none;
    for (const effect of transaction.effects) {
      if (effect.is(setError)) {
        value = effect.value
          ? Decoration.set(Decoration.mark({ class: "cm-error" }).range(effect.value.from, effect.value.to))
          : Decoration.none;
      }
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** Letak error di dokumen, atau null kalau server tidak menyebutnya atau teks sudah berubah. */
export function errorOffset(run: Run | null): number | null {
  if (run?.status !== "error" || run.stale || run.error?.position == null) return null;
  return run.statement.from + run.error.position;
}

function errorRange(view: EditorView, run: Run | null) {
  const from = errorOffset(run);
  if (from === null || from >= view.state.doc.length) return null;
  const word = /^[\w$]+/.exec(view.state.sliceDoc(from, from + 128))?.[0].length ?? 1;
  return { from, to: Math.min(from + word, view.state.doc.length) };
}

/** State editor per tab, supaya undo dan posisi kursor tidak hilang saat pindah tab. */
const states = new Map<string, EditorState>();
let active: { tabId: string; view: EditorView } | null = null;

export function goToError(tab: Tab) {
  const range = active?.tabId === tab.id ? errorRange(active.view, tab.run) : null;
  if (!range) return;
  active!.view.dispatch({ selection: { anchor: range.from, head: range.to }, scrollIntoView: true });
  active!.view.focus();
}

export function SqlEditor({ tab, engine }: { tab: Tab; engine: Engine }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(null);
  const { id, run } = tab;

  useEffect(() => {
    const run = () => {
      void runStatement(id);
      return true;
    };
    const create = () =>
      EditorState.create({
        doc: useApp.getState().tabs.find((item) => item.id === id)?.content ?? "",
        extensions: [
          lineNumbers(),
          history(),
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          engineConfig.of(forEngine(engine)),
          syntaxHighlighting(highlight),
          functionNames,
          currentStatement,
          errorMark,
          Prec.highest(keymap.of([{ key: "Mod-Enter", run }])),
          // Tab menambah indentasi. Tekan Escape lalu Tab untuk keluar dari editor lewat keyboard.
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          EditorView.contentAttributes.of({ "aria-label": "Editor SQL", spellcheck: "false", autocorrect: "off" }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) editTab(id, update.state.doc.toString());
            cursors.set(id, update.state.selection.main.head);
          }),
        ],
      });

    const editor = new EditorView({ parent: host.current!, state: states.get(id) ?? create() });
    view.current = editor;
    active = { tabId: id, view: editor };
    editor.focus();
    return () => {
      if (useApp.getState().tabs.some((item) => item.id === id)) states.set(id, editor.state);
      else states.delete(id);
      if (active?.view === editor) active = null;
      editor.destroy();
    };
  }, [id]);

  useEffect(() => {
    const editor = view.current;
    if (editor && editor.state.facet(engineOf) !== engine) {
      editor.dispatch({ effects: engineConfig.reconfigure(forEngine(engine)) });
    }
  }, [engine, id]);

  useEffect(() => {
    view.current?.dispatch({ effects: setError.of(errorRange(view.current, run)) });
  }, [run?.id, run?.status]);

  return <div className="editor" ref={host} />;
}
