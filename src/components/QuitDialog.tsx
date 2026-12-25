import { SignOut, Warning } from "@phosphor-icons/react";
import { flushSaves, hasUnsavedWork, openDialog } from "../actions";
import { quit } from "../lib/api";
import { useApp } from "../store";
import { Modal } from "./Modal";

export function QuitDialog() {
  const tabs = useApp((state) => state.tabs);
  const names = tabs.filter(hasUnsavedWork).map((tab) => tab.name);
  return (
    <Modal icon={Warning} title="Masih ada perubahan yang belum disimpan">
      <div className="content">
        <p>
          Perubahan{names.length > 0 && ` di ${names.join(", ")}`} belum di-commit atau di-submit, dan akan hilang kalau
          Kueri ditutup sekarang.
        </p>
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
            flushSaves();
            void quit();
          }}
        >
          <SignOut aria-hidden />
          Buang dan keluar
        </button>
      </div>
    </Modal>
  );
}
