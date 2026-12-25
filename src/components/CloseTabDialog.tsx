import { Trash, Warning } from "@phosphor-icons/react";
import { closeTab, openDialog } from "../actions";
import { useApp } from "../store";
import { Modal } from "./Modal";

export function CloseTabDialog({ id }: { id: string }) {
  const tab = useApp((state) => state.tabs.find((item) => item.id === id));
  if (!tab) return null;
  return (
    <Modal icon={Warning} title={`Tutup ${tab.name}`}>
      <div className="content">
        {tab.transaction !== "none" && <p>Transaksinya belum di-commit. Perubahannya akan di-rollback.</p>}
        {tab.content.trim() && <p>Isi console ini akan dihapus dan tidak bisa dikembalikan.</p>}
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
          Tutup dan hapus
        </button>
      </div>
    </Modal>
  );
}
