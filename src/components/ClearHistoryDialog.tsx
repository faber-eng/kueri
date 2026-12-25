import { Trash, Warning } from "@phosphor-icons/react";
import { useState } from "react";
import { clearHistory, openDialog } from "../actions";
import { useApp } from "../store";
import { Modal } from "./Modal";

export function ClearHistoryDialog({ connectionId }: { connectionId: string | null }) {
  const connection = useApp((state) => state.connections.find((item) => item.id === connectionId));
  const [error, setError] = useState("");
  const where = connection ? `di ${connection.name}` : "di semua koneksi";
  return (
    <Modal icon={Warning} title="Hapus riwayat query" environment={connection?.environment}>
      <div className="content">
        <p>Semua riwayat query {where} akan dihapus, termasuk yang tidak tampil di pencarian. Ini tidak bisa dikembalikan.</p>
        {error && <p role="alert">Riwayat gagal dihapus. {error}</p>}
      </div>
      <div className="actions">
        <span className="gap" />
        <button type="button" className="bordered" autoFocus onClick={() => openDialog(null)}>
          Batal
        </button>
        <button type="button" className="bordered" onClick={() => void clearHistory(connectionId).then(setError)}>
          <Trash aria-hidden />
          Hapus riwayat
        </button>
      </div>
    </Modal>
  );
}
