import type { Icon } from "@phosphor-icons/react";
import type { ButtonHTMLAttributes } from "react";

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: Icon;
  /** Dipakai sebagai nama untuk screen reader sekaligus tooltip. */
  label: string;
}

export function IconButton({ icon: Glyph, label, className = "", ...rest }: Props) {
  return (
    <button type="button" className={`icon ${className}`} aria-label={label} title={label} {...rest}>
      <Glyph aria-hidden />
    </button>
  );
}
