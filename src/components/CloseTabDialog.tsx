import { Trash, Warning } from "@phosphor-icons/react";
import { closeTab, openDialog } from "../actions";
import { useApp } from "../store";
import { Modal } from "./Modal";

export function CloseTabDialog({ id }: { id: string }) {
  const name = useApp((state) => state.tabs.find((tab) => tab.id === id)?.name ?? "");
  return (
    <Modal icon={Warning} title={`Tutup ${name}`}>
      <div className="content">
        <p>Isi console ini akan dihapus dan tidak bisa dikembalikan.</p>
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
