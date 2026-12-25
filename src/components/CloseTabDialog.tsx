import { Trash, Warning } from "@phosphor-icons/react";
import { closeTab, openDialog } from "../actions";
import { countChanges } from "../lib/table";
import { useApp } from "../store";
import { Modal } from "./Modal";

export function CloseTabDialog({ id }: { id: string }) {
  const tab = useApp((state) => state.tabs.find((item) => item.id === id));
  if (!tab) return null;
  return (
    <Modal icon={Warning} title={`Tutup ${tab.name}`}>
      <div className="content">
        {tab.transaction !== "none" && <p>Transaksinya belum di-commit. Perubahannya akan di-rollback.</p>}
        {tab.kind === "table" ? (
          <p>{countChanges(tab.changes)} perubahan belum di-submit dan akan hilang.</p>
        ) : (
          tab.kind === "console" &&
          tab.content.trim() && <p>Isi console ini akan dihapus dan tidak bisa dikembalikan.</p>
        )}
      </div>
      <div className="actions">
        <span className="gap" />
        <button type="button" className="bordered" autoFocus onClick={() => openDialog(null)}>
          Batal
        </button>
        <button
          type="button"
          className="bordered"
          onClick={() => {
            openDialog(null);
            closeTab(id);
          }}
        >
          <Trash aria-hidden />
          {tab.kind === "table" ? "Buang dan tutup" : "Tutup dan hapus"}
        </button>
      </div>
    </Modal>
  );
}
