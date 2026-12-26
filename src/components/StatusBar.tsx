import { LockSimple, PlugsConnected } from "@phosphor-icons/react";
import { databaseName } from "../lib/databases";
import { ENGINES } from "../lib/engines";
import { ENVIRONMENTS } from "../lib/types";
import { useApp } from "../store";

export function StatusBar() {
  const message = useApp((state) => state.message);
  const transaction = useApp((state) => state.tabs.find((tab) => tab.id === state.activeTab)?.transaction);
  const database = useApp((state) => state.tabs.find((tab) => tab.id === state.activeTab)?.database ?? "");
  const connection = useApp((state) => {
    const tab = state.tabs.find((item) => item.id === state.activeTab);
    return state.connections.find((item) => item.id === tab?.connectionId);
  });
  return (
    <footer className="status">
      {connection && (
        <>
          <b>{ENVIRONMENTS[connection.environment]}</b>
          <span>{connection.name}</span>
          {ENGINES[connection.engine].databaseLevel && <span title="Database">{databaseName(connection, database)}</span>}
          <span>{ENGINES[connection.engine].label}</span>
          {connection.ssh && (
            <span title={`Lewat ${connection.ssh.user}@${connection.ssh.host}`}>
              <PlugsConnected aria-hidden />
              SSH
            </span>
          )}
          {connection.readOnly && (
            <span>
              <LockSimple aria-hidden />
              Read-only
            </span>
          )}
        </>
      )}
      {transaction === "open" && <span>Transaksi terbuka</span>}
      {transaction === "failed" && <span className="error">Transaksi gagal, perlu rollback</span>}
      <span className="notice" role="status">
        {message}
      </span>
    </footer>
  );
}
