import { Plus, TerminalWindow, X } from "@phosphor-icons/react";
import { useEffect, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { activateTab, newConsole, requestCloseTab } from "../actions";
import { useApp } from "../store";
import { IconButton } from "./IconButton";

export function TabBar() {
  const activeTab = useApp((state) => state.activeTab);
  const ids = useApp(useShallow((state) => state.tabs.map((tab) => tab.id)));
  const names = useApp(useShallow((state) => state.tabs.map((tab) => tab.name)));
  const open = useApp(useShallow((state) => state.tabs.map((tab) => tab.transaction !== "none")));
  const hasConnections = useApp((state) => state.connections.length > 0);
  const active = useRef<HTMLDivElement>(null);

  useEffect(() => {
    active.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTab]);

  return (
    <div className="tabs">
      {ids.map((id, index) => (
        <div key={id} ref={id === activeTab ? active : undefined} className={id === activeTab ? "tab active" : "tab"}>
          <button type="button" aria-current={id === activeTab} onClick={() => activateTab(id)}>
            <TerminalWindow aria-hidden />
            {names[index]}
            {open[index] && <span className="uncommitted" role="img" aria-label="Belum di-commit" title="Belum di-commit" />}
          </button>
          <IconButton icon={X} label={`Tutup ${names[index]}${id === activeTab ? " (Cmd+W)" : ""}`} onClick={() => requestCloseTab(id)} />
        </div>
      ))}
      {hasConnections && <IconButton icon={Plus} label="Console baru (Cmd+T)" onClick={() => newConsole()} />}
    </div>
  );
}
