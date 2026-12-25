import { ArrowClockwise, WarningCircle } from "@phosphor-icons/react";
import { useEffect, type ReactNode } from "react";
import { loadObject } from "../objectActions";
import type { ObjectTab } from "../store";

/** Memuat isi tab struktur, dan menampilkan kondisi memuat atau gagal. */
export function ObjectLoader<T>({ tab, children }: { tab: ObjectTab; children: (data: T) => ReactNode }) {
  const { id, loaded } = tab;
  useEffect(() => {
    if (!loaded) void loadObject(id);
  }, [loaded, id]);

  if (loaded?.status === "ready") return children(loaded.data as T);
  if (loaded?.status === "error") {
    return (
      <div className="message" role="alert">
        <WarningCircle className="big" aria-hidden />
        <p>{loaded.error.message}</p>
        <button type="button" className="bordered" onClick={() => void loadObject(id)}>
          <ArrowClockwise aria-hidden />
          Coba lagi
        </button>
      </div>
    );
  }
  return (
    <div className="message">
      <p>Memuat {tab.name}…</p>
    </div>
  );
}
