import { ArrowCounterClockwise, Check, Database, Play, Stop, TreeStructure } from "@phosphor-icons/react";
import { cancelRun, endTransaction, explain, isBusy, runAtCursor, setManual, setTabConnection } from "../actions";
import { setLayout, useApp, type ConsoleTab } from "../store";
import { ResultPanel } from "./ResultPanel";
import { Splitter } from "./Splitter";
import { SqlEditor } from "./SqlEditor";

export function ConsoleView({ tab }: { tab: ConsoleTab }) {
  const connections = useApp((state) => state.connections);
  const layout = useApp((state) => state.layout);
  const engine = connections.find((connection) => connection.id === tab.connectionId)?.engine ?? "postgres";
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
