import { Eye, FileSql, Graph, Plus, Table, TerminalWindow, X, type Icon } from "@phosphor-icons/react";
import { useEffect, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { activateTab, hasUnsavedWork, newConsole, requestCloseTab } from "../actions";
import { useApp, type Tab } from "../store";
import { IconButton } from "./IconButton";

export function iconOf(tab: Tab): Icon {
  if (tab.kind === "table") return tab.view ? Eye : Table;
  return { console: TerminalWindow, ddl: FileSql, erd: Graph }[tab.kind];
}
function titleOf(tab: Tab): string {
  const place = tab.database && `${tab.database}: `;
  if (tab.kind === "console") return place + tab.name;
  if (tab.kind === "erd") return `${place}Diagram relasi ${tab.schema}`;
  const title = `${place}${tab.schema}.${tab.table}`;
  if (tab.kind === "ddl") return `DDL ${title}`;
  // Satu tabel bisa terbuka dua kali dengan filter berbeda.
  return tab.applied.where ? `${title}\nWHERE ${tab.applied.where}` : title;
}
/** Teks tanda titik di tab, atau null kalau semuanya sudah tersimpan. */
const unsavedOf = (tab: Tab) =>
  hasUnsavedWork(tab) ? (tab.kind === "console" ? "Belum di-commit" : "Belum di-submit") : null;

export function TabBar() {
  const activeTab = useApp((state) => state.activeTab);
  const ids = useApp(useShallow((state) => state.tabs.map((tab) => tab.id)));
  const names = useApp(useShallow((state) => state.tabs.map((tab) => tab.name)));
  const titles = useApp(useShallow((state) => state.tabs.map(titleOf)));
  const icons = useApp(useShallow((state) => state.tabs.map(iconOf)));
  const unsaved = useApp(useShallow((state) => state.tabs.map(unsavedOf)));
  const hasConnections = useApp((state) => state.connections.length > 0);
  const active = useRef<HTMLDivElement>(null);

  useEffect(() => {
    active.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTab]);

  return (
    <div className="tabs">
      {ids.map((id, index) => {
        const Glyph = icons[index];
        const mark = unsaved[index];
        return (
        <div key={id} ref={id === activeTab ? active : undefined} className={id === activeTab ? "tab active" : "tab"}>
          <button type="button" aria-current={id === activeTab} title={titles[index]} onClick={() => activateTab(id)}>
            <Glyph aria-hidden />
            {names[index]}
            {mark && <span className="uncommitted" role="img" aria-label={mark} title={mark} />}
          </button>
          <IconButton icon={X} label={`Tutup ${names[index]}${id === activeTab ? " (Cmd+W)" : ""}`} onClick={() => requestCloseTab(id)} />
        </div>
        );
      })}
      {hasConnections && <IconButton icon={Plus} label="Console baru (Cmd+T)" onClick={() => newConsole()} />}
    </div>
  );
}
