import { ArrowClockwise, Copy, TerminalWindow } from "@phosphor-icons/react";
import { copyText, newConsole } from "../actions";
import { loadObject } from "../objectActions";
import { useApp, type DdlTab } from "../store";
import { IconButton } from "./IconButton";
import { ObjectLoader } from "./ObjectLoader";
import { SqlText } from "./SqlEditor";

export function DdlView({ tab }: { tab: DdlTab }) {
  const engine = useApp((state) => state.connections.find((item) => item.id === tab.connectionId)?.engine) ?? "postgres";
  const sql = tab.loaded?.status === "ready" ? (tab.loaded.data as string) : null;
  return (
    <div className="table-view">
      <div className="toolbar">
        <IconButton
          icon={ArrowClockwise}
          label="Muat ulang"
          disabled={tab.loaded?.status === "loading"}
          onClick={() => void loadObject(tab.id)}
        />
        <span className="divider" />
        <button type="button" disabled={!sql} onClick={() => sql && void copyText(sql)}>
          <Copy aria-hidden />
          Salin DDL
        </button>
        <button type="button" disabled={!sql} onClick={() => sql && newConsole(tab.connectionId, sql)}>
          <TerminalWindow aria-hidden />
          Buka di console
        </button>
        <span className="gap" />
        <span className="dim">
          {tab.schema}.{tab.table}
        </span>
      </div>
      <ObjectLoader tab={tab}>
        {(text: string) => <SqlText text={text} engine={engine} label={`DDL ${tab.schema}.${tab.table}`} />}
      </ObjectLoader>
    </div>
  );
}
