import { ArrowCounterClockwise, Check, Cylinder, Database, Play, Stop, TreeStructure } from "@phosphor-icons/react";
import { cancelRun, endTransaction, explain, homeOf, isBusy, runAtCursor, setManual, setTabTarget } from "../actions";
import { chosenDatabases, databaseName, toDatabase } from "../lib/databases";
import { ENGINES } from "../lib/engines";
import { setLayout, useApp, type ConsoleTab } from "../store";
import { ResultPanel } from "./ResultPanel";
import { Splitter } from "./Splitter";
import { SqlEditor } from "./SqlEditor";

export function ConsoleView({ tab }: { tab: ConsoleTab }) {
  const connections = useApp((state) => state.connections);
  const layout = useApp((state) => state.layout);
  const connection = connections.find((item) => item.id === tab.connectionId);
  const engine = connection?.engine ?? "postgres";
  // Yang tampil di explorer, ditambah database milik console ini kalau sedang disembunyikan.
  const current = connection ? databaseName(connection, tab.database) : "";
  const databases =
    connection && ENGINES[engine].databaseLevel
      ? [...new Set([...(chosenDatabases(connection) ?? []), current])].sort()
      : [];
  const inTransaction = tab.transaction !== "none";
  const finishFirst = inTransaction ? "Commit atau rollback dulu" : undefined;
  const running = isBusy(tab);
  return (
    <div className="console">
      <div className="toolbar">
        <button
          type="button"
          className="primary"
          disabled={running}
          title="Jalankan statement di posisi kursor (Cmd+Enter)"
          onClick={() => runAtCursor(tab.id)}
        >
          <Play aria-hidden />
          Jalankan
        </button>
        <button type="button" disabled={!running} title="Batalkan query (Cmd+.)" onClick={() => void cancelRun(tab.id)}>
          <Stop aria-hidden />
          Batalkan
        </button>
        <button
          type="button"
          disabled={running}
          title="Lihat cara server mengerjakan statement di posisi kursor (Cmd+E)"
          onClick={() => void explain(tab.id)}
        >
          <TreeStructure aria-hidden />
          Rencana
        </button>
        <span className="divider" />
        <label className="labelled" title={finishFirst ?? "Manual: perubahan baru permanen setelah commit"}>
          Transaksi
          <select
            value={tab.manual ? "manual" : "auto"}
            disabled={running || inTransaction}
            onChange={(event) => setManual(tab.id, event.target.value === "manual")}
          >
            <option value="auto">Auto</option>
            <option value="manual">Manual</option>
          </select>
        </label>
        {(tab.manual || inTransaction) && (
          <>
            <button
              type="button"
              disabled={running || tab.transaction !== "open"}
              title={tab.transaction === "failed" ? "Ada statement yang gagal, jadi hanya bisa di-rollback" : undefined}
              onClick={() => void endTransaction(tab.id, true)}
            >
              <Check aria-hidden />
              Commit
            </button>
            <button type="button" disabled={running || !inTransaction} onClick={() => void endTransaction(tab.id, false)}>
              <ArrowCounterClockwise aria-hidden />
              Rollback
            </button>
          </>
        )}
        <span className="gap" />
        <label className="labelled" title={finishFirst}>
          <Database className="conn" aria-hidden />
          <select
            aria-label="Koneksi console"
            value={tab.connectionId}
            disabled={running || inTransaction}
            onChange={(event) => {
              const next = connections.find((item) => item.id === event.target.value);
              if (next) setTabTarget(tab.id, homeOf(next));
            }}
          >
            {connections.map((connection) => (
              <option key={connection.id} value={connection.id}>
                {connection.name}
              </option>
            ))}
          </select>
        </label>
        {connection && databases.length > 1 && (
          <label className="labelled" title={finishFirst}>
            <Cylinder aria-hidden />
            <select
              aria-label="Database console"
              value={current}
              disabled={running || inTransaction}
              onChange={(event) =>
                setTabTarget(tab.id, { connectionId: connection.id, database: toDatabase(connection, event.target.value) })
              }
            >
              {databases.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
        )}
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
