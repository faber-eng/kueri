import { Copy, FloppyDisk, WarningCircle } from "@phosphor-icons/react";
import { useMemo, useState } from "react";
import { copyText, openDialog } from "../actions";
import { placeName } from "../lib/databases";
import type { AppError } from "../lib/types";
import { useApp } from "../store";
import { pendingStatements, submitChanges } from "../tableActions";
import { Modal } from "./Modal";

/** Menampilkan SQL yang persis akan dijalankan. */
export function SubmitDialog({ tabId }: { tabId: string }) {
  const tab = useApp((state) => state.tabs.find((item) => item.id === tabId));
  const connection = useApp((state) => state.connections.find((item) => item.id === tab?.connectionId));
  const [error, setError] = useState<AppError | null>(null);
  const table = tab?.kind === "table" ? tab : null;
  const statements = useMemo(() => (table ? pendingStatements(table) : []), [table?.changes, table?.columns]);
  if (!table || !connection) return null;

  const sql = statements.map((change) => `${change.sql};`).join("\n");
  const busy = table.work === "submit";
  const submit = async () => {
    setError(null);
    setError(await submitChanges(tabId));
  };
  return (
    <Modal icon={FloppyDisk} title={`Submit ${statements.length} perubahan ke ${placeName(connection, table.database)}`} environment={connection.environment} wide>
      <div className="content">
        <p>Semuanya dijalankan dalam satu transaksi. Kalau satu gagal, tidak ada yang tersimpan.</p>
        <pre className="preview" tabIndex={0} aria-label="SQL yang akan dijalankan">
          {sql}
        </pre>
        {error && (
          <div className="result error" role="alert">
            <WarningCircle aria-hidden />
            <span>
              {error.message}
              {error.detail && <small>{error.detail}</small>}
            </span>
          </div>
        )}
      </div>
      <div className="actions">
        <button type="button" className="bordered" onClick={() => void copyText(sql)}>
          <Copy aria-hidden />
          Salin SQL
        </button>
        <span className="gap" />
        <button type="button" className="bordered" onClick={() => openDialog(null)}>
          Batal
        </button>
        <button type="button" className="primary" autoFocus disabled={busy || !statements.length} onClick={() => void submit()}>
          <FloppyDisk aria-hidden />
          {busy ? "Menyimpan…" : "Submit"}
        </button>
      </div>
    </Modal>
  );
}
