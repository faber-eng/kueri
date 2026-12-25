import type { Icon } from "@phosphor-icons/react";
import { useEffect, useRef, type ReactNode } from "react";
import { openDialog } from "../actions";
import type { Environment } from "../lib/types";

interface Props {
  icon: Icon;
  title: string;
  wide?: boolean;
  environment?: Environment;
  children: ReactNode;
}

/** Memakai <dialog> bawaan browser, jadi jebakan fokus dan tombol Escape sudah ditangani. */
export function Modal({ icon: Glyph, title, wide, environment, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={wide ? "wide" : undefined}
      data-env={environment}
      aria-labelledby="dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        openDialog(null);
      }}
    >
      <h2 id="dialog-title">
        <Glyph aria-hidden />
        {title}
      </h2>
      {children}
    </dialog>
  );
}
