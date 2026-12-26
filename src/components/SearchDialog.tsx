import {
  ArrowClockwise,
  ClockCounterClockwise,
  Columns,
  Database,
  Eye,
  Graph,
  FileSql,
  MagnifyingGlass,
  Plus,
  SidebarSimple,
  Table,
  TerminalWindow,
  type Icon,
} from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { activateTab, currentTarget, findConnection, homeOf, newConsole, openDialog, refreshExplorer, showHistory } from "../actions";
import { openCatalog } from "../catalog";
import { placeName, type Target } from "../lib/databases";
import { ENGINES } from "../lib/engines";
import { search, type Searchable } from "../lib/search";
import type { CatalogTable } from "../lib/types";
import { openDdl, openErd } from "../objectActions";
import { setLayout, useApp } from "../store";
import { openTable } from "../tableActions";
import { Modal } from "./Modal";
import { iconOf } from "./TabBar";

const LIMIT = 50;

interface Item extends Searchable {
  key: string;
  icon: Icon;
  kind: string;
  open: () => void;
  /** Cmd+Enter. Hanya ada untuk tabel dan view. */
  ddl?: () => void;
}

export function SearchDialog() {
  const tabs = useApp((state) => state.tabs);
  const connections = useApp((state) => state.connections);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const target = useMemo(currentTarget, []);
  const connection = useMemo(() => findConnection(target?.connectionId ?? ""), [target]);
  const { tables, loading } = useTables(target);
  const place = connection && target ? placeName(connection, target.database) : "";

  const actions = useMemo((): Item[] => {
    const action = (label: string, icon: Icon, open: () => void): Item => ({ key: `aksi ${label}`, label, icon, kind: "aksi", bonus: 0, open });
    return [
      ...tabs.map((tab): Item => ({
        key: `tab ${tab.id}`,
        label: tab.name,
        detail: connections.find((item) => item.id === tab.connectionId)?.name,
        icon: iconOf(tab),
        kind: "tab terbuka",
        bonus: 8,
        open: () => activateTab(tab.id),
      })),
      ...connections.map((item) => ({
        ...action(`Console baru di ${item.name}`, TerminalWindow, () => newConsole(homeOf(item))),
        key: `koneksi ${item.id}`,
      })),
      action("Tambah koneksi", Plus, () => openDialog({ kind: "connection", id: null })),
      ...(connections.length
        ? [
            ...(connection && target
              ? [...new Set([ENGINES[connection.engine].defaultSchema(connection), ...tables.map(({ schema }) => schema)])]
                  .filter(Boolean)
                  .map((schema) => action(`Diagram relasi ${schema}`, Graph, () => openErd(target, schema)))
              : []),
            action("Riwayat query", ClockCounterClockwise, showHistory),
            action("Muat ulang schema", ArrowClockwise, refreshExplorer),
            action("Tampilkan atau sembunyikan explorer", SidebarSimple, () =>
              setLayout({ tree: !useApp.getState().layout.tree }),
            ),
          ]
        : []),
    ];
  }, [tabs, connections, connection, target, tables]);

  const objects = useMemo(() => {
    if (!target) return [];
    return tables.flatMap(({ schema, table }): Item[] => {
      const view = table.kind === "view";
      const detail = `${schema} · ${place}`;
      const open = () => openTable(target, schema, table.name, view);
      const ddl = () => openDdl(target, schema, table.name);
      const base = { key: `${schema} ${table.name}`, open, ddl };
      return [
        { ...base, label: table.name, detail, icon: view ? Eye : Table, kind: view ? "view" : "tabel", bonus: 10 },
        ...table.columns.map((column) => ({
          ...base,
          key: `${base.key} ${column.name}`,
          label: column.name,
          detail: `${table.name} · ${detail}`,
          icon: Columns,
          kind: "kolom",
          bonus: -20,
        })),
      ];
    });
  }, [tables, target, place]);

  const found = useMemo(
    () => (query.trim() ? search(query, [...objects, ...actions], LIMIT) : actions.slice(0, LIMIT)),
    [query, objects, actions],
  );
  const current = Math.min(index, found.length - 1);
  useEffect(() => {
    list.current?.children[current]?.scrollIntoView({ block: "nearest" });
  }, [current, found]);

  const choose = (item: Item | undefined, ddl = false) => {
    if (!item || (ddl && !item.ddl)) return;
    openDialog(null);
    if (ddl) item.ddl!();
    else item.open();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 }[event.key];
    if (step && found.length) {
      event.preventDefault();
      // Satu langkah melewati ujung daftar kembali ke ujung lainnya.
      const next = current + step;
      setIndex(Math.abs(step) === 1 ? (next + found.length) % found.length : Math.max(0, Math.min(next, found.length - 1)));
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(found[current], event.metaKey);
    }
  };

  return (
    <Modal icon={MagnifyingGlass} title="Cari apa saja" wide>
      <div className="search">
        <input
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls="search-results"
          aria-activedescendant={found.length ? `found-${current}` : undefined}
          aria-label="Cari tabel, kolom, tab, atau aksi"
          placeholder="Nama tabel, kolom, tab, atau aksi"
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setIndex(0);
          }}
          onKeyDown={onKeyDown}
        />
        <ul ref={list} id="search-results" role="listbox" aria-label="Hasil pencarian">
          {found.map((item, at) => (
            <li
              key={item.key}
              id={`found-${at}`}
              role="option"
              aria-selected={at === current}
              onMouseMove={() => at !== current && setIndex(at)}
              onClick={(event) => choose(item, event.metaKey)}
            >
              <item.icon aria-hidden />
              <span>{item.label}</span>
              {item.detail && <small>{item.detail}</small>}
              <em>{item.kind}</em>
            </li>
          ))}
        </ul>
        {!found.length && (
          <p className="none">
            {loading ? "Membaca daftar tabel…" : `Tidak ada yang cocok dengan "${query.trim()}".`}
          </p>
        )}
      </div>
      <div className="actions hints">
        <span role="status">
          {connection ? (loading ? `Membaca tabel di ${place}…` : `Tabel dari koneksi ${place}`) : "Belum ada koneksi"}
          {connection && <Database className="conn" data-env={connection.environment} aria-hidden />}
        </span>
        <span className="gap" />
        <span>Enter membuka</span>
        <span>
          <FileSql aria-hidden />
          Cmd+Enter melihat DDL
        </span>
      </div>
    </Modal>
  );
}

/** Tabel dari semua schema di satu database. Muncul bertahap begitu tiap schema selesai dibaca. */
function useTables(target: Target | null) {
  const [state, setState] = useState<{ tables: { schema: string; table: CatalogTable }[]; loading: boolean }>({
    tables: [],
    loading: !!target,
  });
  useEffect(() => {
    const connection = target ? findConnection(target.connectionId) : undefined;
    if (!connection || !target) return;
    let current = true;
    const refresh = () => {
      if (!current) return;
      const { catalog, waiting } = openCatalog(connection, target.database);
      const { defaultSchema } = catalog;
      const schemas = [...catalog.schemas()].sort((a, b) => Number(b === defaultSchema) - Number(a === defaultSchema));
      const tables = schemas.flatMap((schema) => catalog.tables(schema).map((table) => ({ schema, table })));
      setState({ tables, loading: waiting.length > 0 });
      if (waiting.length) void Promise.race(waiting).then(refresh);
    };
    refresh();
    return () => {
      current = false;
    };
  }, [target]);
  return state;
}
