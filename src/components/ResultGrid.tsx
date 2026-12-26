import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { CaretDown, CaretUp } from "@phosphor-icons/react";
import type { ResultColumn, Row } from "../lib/types";

const ROW_HEIGHT = 24;
const OVERSCAN = 8;
const CHAR_WIDTH = 7.8; // IBM Plex Mono 13px
const CELL_PADDING = 21;
/** Teks panjang dipotong di tampilan saja. Saat disalin, isinya tetap utuh. */
const MAX_CELL_CHARS = 300;

/** Satu baris grid hanya muat satu baris teks, jadi baris baru ditandai supaya sisanya tidak dikira hilang. */
const preview = (value: string) => value.slice(0, MAX_CELL_CHARS).replace(/\r?\n/g, " ↵ ");

export interface GridHandle {
  selectedText: () => string | null;
  /** Mulai mengisi baris baru, yang selalu ada di paling atas. */
  editNewRow: (column: number) => void;
}

export interface Selection {
  row: number;
  column: number;
  wholeRow: boolean;
}

/** Tambahan untuk grid yang datanya bisa diubah. Semua keputusannya ada di pemanggil. */
export interface GridExtras {
  label: string;
  /** Baris contoh untuk menaksir lebar kolom, supaya lebarnya tidak berubah saat sel diedit. */
  sizing: Row[];
  rowInfo: (row: number) => { number: string; title?: string; mark?: "baru" | "ubah" | "hapus" };
  isChanged: (row: number, column: number) => boolean;
  /** Teks pengganti NULL. */
  nullText: (row: number, column: number) => string;
  canEdit: (row: number, column: number) => boolean;
  onEdit: (row: number, column: number, value: string | null) => void;
  columnIcon: (column: number) => ReactNode;
  sorted: (column: number) => "ascending" | "descending" | undefined;
  onSort: (column: number) => void;
  /** Cmd+klik di sel. */
  onFollow: (row: number, column: number) => void;
}

interface Props {
  ref?: Ref<GridHandle>;
  columns: ResultColumn[];
  rows: Row[];
  rowCount: number;
  onSelectionChange: (selection: Selection | null) => void;
  /** Isi grid saat tidak ada baris. */
  empty: ReactNode;
  extras?: GridExtras;
}

interface Editing {
  row: number;
  column: number;
  text: string;
  /** Sel yang dibuka lalu ditutup tanpa mengetik tidak dianggap diubah. */
  touched: boolean;
}

/** Hanya baca, kecuali kalau diberi extras. Hanya baris yang terlihat yang dirender, jadi puluhan ribu baris tetap ringan. */
export function ResultGrid({ ref, columns, rows, rowCount, onSelectionChange, empty, extras }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(0);
  const [picked, setSelection] = useState<Selection | null>(null);
  // Baris yang dipilih bisa hilang, misalnya baris baru yang dibatalkan.
  const selection = picked && picked.row < rowCount ? picked : null;
  const [editing, setEditingState] = useState<Editing | null>(null);
  // Salinan di ref dibutuhkan karena blur bisa datang sebelum React merender ulang.
  const editingNow = useRef<Editing | null>(null);
  const setEditing = (next: Editing | null) => {
    editingNow.current = next;
    setEditingState(next);
  };

  useLayoutEffect(() => {
    const element = scroller.current!;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Layout effect, supaya pemanggil sudah tahu sel barunya sebelum tombol berikutnya ditekan.
  // Kalau terlambat, "hapus baris" bisa mengenai baris yang dipilih sebelumnya.
  useLayoutEffect(() => onSelectionChange(selection), [selection]);
  useEffect(() => () => onSelectionChange(null), []);

  // Lebar kolom ditaksir dari judul dan 200 baris pertama.
  const sizing = extras?.sizing ?? rows;
  const widths = useMemo(() => {
    const sample = sizing.slice(0, 200);
    // Sisakan tempat untuk ikon kunci, panah urutan, dan kata "otomatis".
    const [room, least] = extras ? [4, 8] : [0, 4];
    return columns.map((column, index) => {
      const longest = sample.reduce(
        (max, row) => Math.max(max, row[index]?.length ?? 4),
        Math.max(column.name.length + room, least),
      );
      return Math.ceil(Math.min(longest, 48) * CHAR_WIDTH) + CELL_PADDING;
    });
  }, [columns, sizing, rowCount > 0]);
  const numberWidth = Math.ceil(Math.max(String(rowCount).length, 2) * CHAR_WIDTH) + CELL_PADDING;
  const template = `${numberWidth}px ${widths.map((width) => `${width}px`).join(" ")}`;
  const totalWidth = numberWidth + widths.reduce((sum, width) => sum + width, 0);

  const selectedText = () => {
    if (!selection) return null;
    const row = rows[selection.row];
    return selection.wholeRow ? row.map((value) => value ?? "").join("\t") : (row[selection.column] ?? "");
  };
  useImperativeHandle(ref, () => ({
    selectedText,
    editNewRow: (column) => {
      scroller.current!.scrollTop = 0;
      setSelection({ row: 0, column, wholeRow: false });
      setEditing({ row: 0, column, text: "", touched: false });
    },
  }));

  function edit(row: number, column: number, typed?: string) {
    setSelection({ row, column, wholeRow: false });
    setEditing({ row, column, text: typed ?? rows[row]?.[column] ?? "", touched: typed !== undefined });
  }

  /** Simpan isi editor, lalu pindah ke sel lain kalau diminta. */
  const finishEditing = (move?: [number, number]) => {
    const current = editingNow.current;
    if (!current) return;
    setEditing(null);
    if (current.touched) {
      const before = rows[current.row]?.[current.column];
      // textarea selalu memakai \n. Kembalikan ke \r\n kalau isi aslinya begitu.
      const text = before?.includes("\r\n") ? current.text.replaceAll("\n", "\r\n") : current.text;
      // Angka kosong tidak pernah sah, jadi mengosongkannya berarti NULL.
      extras?.onEdit(current.row, current.column, text === "" && columns[current.column].numeric ? null : text);
    }
    if (move) {
      select(current.row + move[0], current.column + move[1]);
      scroller.current?.focus();
    }
  };


  // Cmd+C lewat menu Edit bawaan macOS memicu event copy, bukan keydown. WebKit mengirimnya ke tempat
  // kursor teks berada, dan kursor itu tetap tertinggal di editor SQL walaupun fokusnya sudah di grid.
  // Karena itu event-nya ditangkap di document, lalu dilihat apakah grid ini yang sedang fokus.
  const copyText = useRef(selectedText);
  copyText.current = selectedText;
  useEffect(() => {
    const focused = () => document.activeElement === scroller.current;
    // Tanpa ini, WebKit tidak mengirim event copy saat tidak ada teks terseleksi.
    const allow = (event: Event) => {
      if (focused()) event.preventDefault();
    };
    const copy = (event: ClipboardEvent) => {
      if (!focused()) return;
      event.preventDefault();
      event.stopPropagation();
      const text = copyText.current();
      if (text !== null) event.clipboardData?.setData("text/plain", text);
    };
    // Potong dan tempel tidak berlaku di grid, jadi jangan sampai mengubah isi editor.
    const ignore = (event: ClipboardEvent) => {
      if (!focused()) return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener("beforecopy", allow, true);
    document.addEventListener("copy", copy, true);
    document.addEventListener("cut", ignore, true);
    document.addEventListener("paste", ignore, true);
    return () => {
      document.removeEventListener("beforecopy", allow, true);
      document.removeEventListener("copy", copy, true);
      document.removeEventListener("cut", ignore, true);
      document.removeEventListener("paste", ignore, true);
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
    if (extras?.canEdit(row, column) && selection && !wholeRow) {
      if (event.key === "Enter" || event.key === "F2") {
        event.preventDefault();
        return edit(row, column);
      }
      // Langsung mengetik berarti mengganti isi sel.
      if (event.key.length === 1) {
        event.preventDefault();
        return edit(row, column, event.key);
      }
    }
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
      aria-label={extras?.label ?? "Baris hasil"}
      aria-readonly={!extras}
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
          <div
            key={index}
            role="columnheader"
            className={column.numeric ? "right" : undefined}
            title={column.typeName}
            aria-sort={extras?.sorted(index)}
          >
            {extras ? (
              // Urutan juga bisa diketik di kolom ORDER BY, jadi judul tidak perlu ikut urutan Tab.
              <button type="button" tabIndex={-1} onClick={() => extras.onSort(index)}>
                {extras.columnIcon(index)}
                <span>{column.name}</span>
                {extras.sorted(index) === "ascending" && <CaretUp aria-hidden />}
                {extras.sorted(index) === "descending" && <CaretDown aria-hidden />}
              </button>
            ) : (
              column.name
            )}
          </div>
        ))}
      </div>
      <div className="grid-body" style={{ height: rowCount * ROW_HEIGHT, width: totalWidth }}>
        {rows.slice(first, last).map((row, offset) => {
          const index = first + offset;
          const selected = selection?.row === index;
          const info = extras?.rowInfo(index);
          return (
            <div
              key={index}
              className={`grid-row ${info?.mark ?? ""} ${selected && selection.wholeRow ? "selected" : ""}`}
              role="row"
              aria-rowindex={index + 2}
              style={{ gridTemplateColumns: template, transform: `translateY(${index * ROW_HEIGHT}px)` }}
            >
              <div
                className="number"
                role="rowheader"
                title={info?.title}
                onMouseDown={() => select(index, selection?.column ?? 0, true)}
              >
                {info?.number ?? index + 1}
              </div>
              {row.map((value, column) => {
                const active = selected && !selection.wholeRow && selection.column === column;
                return (
                  <div
                    key={column}
                    id={`sel-${index}-${column}`}
                    role="gridcell"
                    aria-selected={active}
                    className={`${columns[column].numeric ? "right" : ""}${active ? " active" : ""}${extras?.isChanged(index, column) ? " changed" : ""}`}
                    onMouseDown={(event) => {
                      select(index, column);
                      if (event.metaKey) extras?.onFollow(index, column);
                    }}
                    onDoubleClick={() => extras?.canEdit(index, column) && edit(index, column)}
                  >
                    {value === null ? <i>{extras?.nullText(index, column) ?? "NULL"}</i> : preview(value)}
                  </div>
                );
              })}
            </div>
          );
        })}
        {editing && (
          <CellEditor
            key={`${editing.row}-${editing.column}`}
            label={`Isi ${columns[editing.column].name}`}
            text={editing.text}
            style={{
              top: editing.row * ROW_HEIGHT,
              left: numberWidth + widths.slice(0, editing.column).reduce((sum, width) => sum + width, 0),
              minWidth: widths[editing.column],
            }}
            onChange={(text) => setEditing({ ...editing, text, touched: true })}
            onFinish={finishEditing}
            onCancel={() => {
              setEditing(null);
              scroller.current?.focus();
            }}
          />
        )}
      </div>
      {rowCount === 0 && <div className="grid-empty">{empty}</div>}
    </div>
  );
}

interface CellEditorProps {
  label: string;
  text: string;
  style: CSSProperties;
  onChange: (text: string) => void;
  onFinish: (move?: [number, number]) => void;
  onCancel: () => void;
}

/** Memakai textarea, bukan input, supaya teks yang punya baris baru tidak rusak saat diedit. */
function CellEditor({ label, text, style, onChange, onFinish, onCancel }: CellEditorProps) {
  const element = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    element.current!.focus();
    element.current!.setSelectionRange(text.length, text.length);
  }, []);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    // Cmd+Enter diteruskan ke tab, setelah isi selnya disimpan.
    if (event.key === "Enter" && event.metaKey) return onFinish([0, 0]);
    event.stopPropagation();
    if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      onFinish([1, 0]);
    } else if (event.key === "Tab") {
      event.preventDefault();
      onFinish([0, event.shiftKey ? -1 : 1]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
    } else if (event.key === "Home" || event.key === "End") {
      // Bawaan macOS menggulung grid, sehingga sel yang sedang diedit hilang dari layar.
      event.preventDefault();
      const { selectionStart, selectionEnd } = element.current!;
      const [start, end] = event.key === "Home" ? [0, event.shiftKey ? selectionEnd : 0] : [event.shiftKey ? selectionStart : text.length, text.length];
      element.current!.setSelectionRange(start, end);
    } else if (event.key === "PageUp" || event.key === "PageDown") {
      event.preventDefault();
    }
  };
  const lines = text.split("\n");
  const columns = Math.min(Math.max(...lines.map((line) => line.length)) + 2, 60);
  return (
    <textarea
      ref={element}
      className="cell-editor"
      aria-label={label}
      title="Enter untuk menyimpan, Shift+Enter untuk baris baru, Esc untuk batal"
      style={{ ...style, width: columns * CHAR_WIDTH + CELL_PADDING }}
      rows={Math.min(Math.max(lines.length, Math.ceil(text.length / 60)), 8)}
      spellCheck={false}
      value={text}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
      onBlur={() => onFinish()}
    />
  );
}
