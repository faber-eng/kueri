import { LockSimple } from "@phosphor-icons/react";
import { ENGINES } from "../lib/engines";
import { ENVIRONMENTS } from "../lib/types";
import { useApp } from "../store";

export function StatusBar() {
  const message = useApp((state) => state.message);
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
          <span>{ENGINES[connection.engine].label}</span>
          {connection.readOnly && (
            <span>
              <LockSimple aria-hidden />
              Read-only
            </span>
          )}
        </>
      )}
      <span className="notice" role="status">
        {message}
      </span>
    </footer>
  );
}
