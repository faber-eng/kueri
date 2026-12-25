import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
} from "react";
import type { ResultColumn, Row } from "../lib/types";

const ROW_HEIGHT = 24;
const OVERSCAN = 8;
const CHAR_WIDTH = 7.8; // IBM Plex Mono 13px
const CELL_PADDING = 21;
/** Teks panjang dipotong di tampilan saja. Saat disalin, isinya tetap utuh. */
const MAX_CELL_CHARS = 300;

export interface GridHandle {
  selectedText: () => string | null;
}

interface Props {
  ref?: Ref<GridHandle>;
  columns: ResultColumn[];
  rows: Row[];
  rowCount: number;
  onSelectionChange: (hasSelection: boolean) => void;
}

interface Selection {
  row: number;
  column: number;
  wholeRow: boolean;
}

/** Grid baca saja. Hanya baris yang terlihat yang dirender, jadi puluhan ribu baris tetap ringan. */
export function ResultGrid({ ref, columns, rows, rowCount, onSelectionChange }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(0);
  const [selection, setSelection] = useState<Selection | null>(null);

  useLayoutEffect(() => {
    const element = scroller.current!;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => onSelectionChange(selection !== null), [selection !== null]);
  useEffect(() => () => onSelectionChange(false), []);

  // Lebar kolom ditaksir dari judul dan 200 baris pertama.
  const widths = useMemo(() => {
    const sample = rows.slice(0, 200);
    return columns.map((column, index) => {
      const longest = sample.reduce(
        (max, row) => Math.max(max, row[index]?.length ?? 4),
        Math.max(column.name.length, 4),
      );
      return Math.ceil(Math.min(longest, 48) * CHAR_WIDTH) + CELL_PADDING;
    });
  }, [columns, rows, rowCount > 0]);
  const numberWidth = Math.ceil(Math.max(String(rowCount).length, 2) * CHAR_WIDTH) + CELL_PADDING;
  const template = `${numberWidth}px ${widths.map((width) => `${width}px`).join(" ")}`;
  const totalWidth = numberWidth + widths.reduce((sum, width) => sum + width, 0);

  const selectedText = () => {
    if (!selection) return null;
    const row = rows[selection.row];
    return selection.wholeRow ? row.map((value) => value ?? "").join("\t") : (row[selection.column] ?? "");
  };
  useImperativeHandle(ref, () => ({ selectedText }));

  // Cmd+C lewat menu Edit bawaan macOS memicu event copy, bukan keydown. WebKit hanya mengirimnya
  // saat tidak ada teks terseleksi kalau beforecopy dibatalkan lebih dulu.
  const copyText = useRef(selectedText);
  copyText.current = selectedText;
  useEffect(() => {
    const element = scroller.current!;
    const allow = (event: Event) => event.preventDefault();
    const copy = (event: ClipboardEvent) => {
      const text = copyText.current();
      if (text === null) return;
      event.clipboardData?.setData("text/plain", text);
      event.preventDefault();
    };
    element.addEventListener("beforecopy", allow);
    element.addEventListener("copy", copy);
    return () => {
      element.removeEventListener("beforecopy", allow);
      element.removeEventListener("copy", copy);
    };
  }, []);

  const select = (row: number, column: number, wholeRow = false) => {
    row = Math.min(Math.max(row, 0), rowCount - 1);
    column = Math.min(Math.max(column, 0), columns.length - 1);
    setSelection({ row, column, wholeRow });
    // Pastikan sel yang dipilih terlihat, tidak tertutup header atau kolom nomor.
    const element = scroller.current!;
    const top = row * ROW_HEIGHT;
    const visible = element.clientHeight - ROW_HEIGHT;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + ROW_HEIGHT > element.scrollTop + visible) element.scrollTop = top + ROW_HEIGHT - visible;
    if (wholeRow) return;
    const left = widths.slice(0, column).reduce((sum, width) => sum + width, 0);
    const room = element.clientWidth - numberWidth;
    if (left < element.scrollLeft) element.scrollLeft = left;
    else if (left + widths[column] > element.scrollLeft + room) element.scrollLeft = left + widths[column] - room;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || !rowCount) return;
    const { row, column, wholeRow } = selection ?? { row: 0, column: 0, wholeRow: false };
    const page = Math.max(1, Math.floor(height / ROW_HEIGHT) - 2);
    const target: [number, number] | undefined = {
      ArrowUp: [row - 1, column] as [number, number],
      ArrowDown: [row + 1, column] as [number, number],
      ArrowLeft: [row, column - 1] as [number, number],
      ArrowRight: [row, column + 1] as [number, number],
      PageUp: [row - page, column] as [number, number],
      PageDown: [row + page, column] as [number, number],
      Home: [row, 0] as [number, number],
      End: [row, columns.length - 1] as [number, number],
    }[event.key];
    if (!target) return;
    event.preventDefault();
    if (!selection) select(0, 0);
    else select(target[0], target[1], wholeRow && target[1] === column);
  };

  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(rowCount, Math.ceil((scrollTop + height) / ROW_HEIGHT) + OVERSCAN);

  return (
    <div
      ref={scroller}
      className="grid"
      role="grid"
      tabIndex={0}
      aria-label="Baris hasil"
      aria-rowcount={rowCount + 1}
      aria-colcount={columns.length + 1}
      aria-activedescendant={selection ? `sel-${selection.row}-${selection.column}` : undefined}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      onKeyDown={onKeyDown}
    >
      <div className="grid-row head" role="row" aria-rowindex={1} style={{ gridTemplateColumns: template, width: totalWidth }}>
        <div className="number" role="columnheader" aria-label="Nomor baris">
          #
        </div>
        {columns.map((column, index) => (
          <div key={index} role="columnheader" className={column.numeric ? "right" : undefined} title={column.typeName}>
            {column.name}
          </div>
        ))}
      </div>
      <div className="grid-body" style={{ height: rowCount * ROW_HEIGHT, width: totalWidth }}>
        {rows.slice(first, last).map((row, offset) => {
          const index = first + offset;
          const selected = selection?.row === index;
          return (
            <div
              key={index}
              className={selected && selection.wholeRow ? "grid-row selected" : "grid-row"}
              role="row"
              aria-rowindex={index + 2}
              style={{ gridTemplateColumns: template, transform: `translateY(${index * ROW_HEIGHT}px)` }}
            >
              <div className="number" role="rowheader" onMouseDown={() => select(index, selection?.column ?? 0, true)}>
                {index + 1}
              </div>
              {row.map((value, column) => {
                const active = selected && !selection.wholeRow && selection.column === column;
                return (
                  <div
                    key={column}
                    id={`sel-${index}-${column}`}
                    role="gridcell"
                    aria-selected={active}
                    className={`${columns[column].numeric ? "right" : ""}${active ? " active" : ""}`}
                    onMouseDown={() => select(index, column)}
                  >
                    {value === null ? <i>NULL</i> : value.slice(0, MAX_CELL_CHARS)}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      {rowCount === 0 && <p className="grid-empty">Query berhasil, tapi tidak ada baris yang cocok.</p>}
    </div>
  );
}
