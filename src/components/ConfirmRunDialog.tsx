import { Play, Warning } from "@phosphor-icons/react";
import { openDialog, runStatement } from "../actions";
import { placeName } from "../lib/databases";
import type { Statement, UnsafeVerb } from "../lib/sql";
import { ENVIRONMENTS } from "../lib/types";
import { useApp } from "../store";
import { Modal } from "./Modal";

interface Props {
  tabId: string;
  statement: Statement;
  verb: UnsafeVerb;
}

export function ConfirmRunDialog({ tabId, statement, verb }: Props) {
  const tab = useApp((state) => state.tabs.find((item) => item.id === tabId && item.kind === "console"));
  const connection = useApp((state) => state.connections.find((item) => item.id === tab?.connectionId));
  if (tab?.kind !== "console" || !connection) return null;
  return (
    <Modal icon={Warning} title={`${verb} tanpa WHERE`} environment={connection.environment}>
      <div className="content">
        <p>
          Semua baris di tabel ini akan {verb === "DELETE" ? "dihapus" : "diubah"} di {placeName(connection, tab.database)} (
          {ENVIRONMENTS[connection.environment]}).{" "}
          {tab.manual || tab.transaction !== "none"
            ? "Masih bisa di-rollback sebelum commit."
            : "Mode transaksinya Auto, jadi langsung permanen."}
        </p>
        <pre>{statement.sql}</pre>
      </div>
      <div className="actions">
        <span className="gap" />
        <button type="button" className="bordered" autoFocus onClick={() => openDialog(null)}>
          Batal
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => {
            openDialog(null);
            void runStatement(tabId, statement);
          }}
        >
          <Play aria-hidden />
          Jalankan {verb}
        </button>
      </div>
    </Modal>
  );
}
