import type { KeyboardEvent, PointerEvent } from "react";

interface Props {
  label: string;
  /** vertical: garis tegak yang mengatur lebar. horizontal: garis datar yang mengatur tinggi panel di bawahnya. */
  direction: "vertical" | "horizontal";
  size: number;
  min: number;
  max: number;
  onResize: (size: number) => void;
}

export function Splitter({ label, direction, size, min, max, onResize }: Props) {
  const vertical = direction === "vertical";
  const resize = (value: number) => onResize(Math.round(Math.min(max, Math.max(min, value))));

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const handle = event.currentTarget;
    const start = vertical ? event.clientX : event.clientY;
    handle.setPointerCapture(event.pointerId);
    const move = (e: globalThis.PointerEvent) => resize(vertical ? size + e.clientX - start : size - e.clientY + start);
    const stop = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const step = { ArrowRight: 16, ArrowUp: 16, ArrowLeft: -16, ArrowDown: -16 }[event.key];
    if (!step) return;
    event.preventDefault();
    resize(size + step);
  };

  return (
    <div
      className={`splitter ${direction}`}
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={direction}
      aria-valuenow={size}
      aria-valuemin={min}
      aria-valuemax={max}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    />
  );
}
