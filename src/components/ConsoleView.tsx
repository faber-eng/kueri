import { Database, Play, Stop } from "@phosphor-icons/react";
import { cancelRun, runStatement, setTabConnection } from "../actions";
import { setLayout, useApp, type Tab } from "../store";
import { ResultPanel } from "./ResultPanel";
import { Splitter } from "./Splitter";
import { SqlEditor } from "./SqlEditor";

export function ConsoleView({ tab }: { tab: Tab }) {
  const connections = useApp((state) => state.connections);
  const layout = useApp((state) => state.layout);
  const engine = connections.find((connection) => connection.id === tab.connectionId)?.engine ?? "postgres";
  const running = tab.run?.status === "running";
  return (
    <div className="console">
      <div className="toolbar">
        <button
          type="button"
          className="primary"
          disabled={running}
          title="Jalankan statement di posisi kursor (Cmd+Enter)"
          onClick={() => void runStatement(tab.id)}
        >
          <Play aria-hidden />
          Jalankan
        </button>
        <button type="button" disabled={!running} title="Batalkan query (Cmd+.)" onClick={() => void cancelRun(tab.id)}>
          <Stop aria-hidden />
          Batalkan
        </button>
        <span className="gap" />
        <label className="connection">
          <Database className="conn" aria-hidden />
          <select
            aria-label="Koneksi console"
            value={tab.connectionId}
            disabled={running}
            onChange={(event) => setTabConnection(tab.id, event.target.value)}
          >
            {connections.map((connection) => (
              <option key={connection.id} value={connection.id}>
                {connection.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <SqlEditor tab={tab} engine={engine} />
      {layout.results && (
        <>
          <Splitter
            label="Tinggi panel hasil"
            direction="horizontal"
            size={layout.resultHeight}
            min={120}
            max={700}
            onResize={(resultHeight) => setLayout({ resultHeight })}
          />
          <ResultPanel tab={tab} height={layout.resultHeight} />
        </>
      )}
    </div>
  );
}
