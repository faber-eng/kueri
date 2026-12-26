import {
  ArrowClockwise,
  ArrowUUpLeft,
  CaretLeft,
  CaretRight,
  Copy,
  Export,
  FileCsv,
  FileSql,
  FloppyDisk,
  Funnel,
  Key,
  LinkSimple,
  LockSimple,
  Plus,
  Prohibit,
  SortAscending,
  Stop,
  Trash,
  WarningCircle,
  X,
  type Icon,
} from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { copyText, findTable, openDialog } from "../actions";
import { openDdl } from "../objectActions";
import { formatNumber } from "../lib/format";
import { PAGE_SIZE, countChanges, nextOrder, rowKey, sortDirection } from "../lib/table";
import { relatedRows } from "../lib/related";
import type { Row, TableColumn } from "../lib/types";
import { useApp, type TableTab } from "../store";
import {
  addRow,
  cancelTableWork,
  countRows,
  discardChanges,
  loadTable,
  openTable,
  removeRow,
  setValue,
  undoChange,
  type RowRef,
} from "../tableActions";
import { IconButton } from "./IconButton";
import { ResultGrid, type GridExtras, type GridHandle, type Selection } from "./ResultGrid";

/** Satu baris di grid: isi dari server yang sudah ditimpa perubahan yang belum di-submit. */
interface Line {
  ref: RowRef;
  values: Row;
  mark?: "baru" | "ubah" | "hapus";
  /** Nama kolom yang diisi pengguna. */
  edited: Record<string, string | null>;
}

function linesOf({ changes, columns, rows }: TableTab): Line[] {
  if (!columns || !rows) return [];
  const inserts = changes.inserts.map(
    (row): Line => ({
      ref: { insert: row.id },
      values: columns.map((column) => row.values[column.name] ?? null),
      mark: "baru",
      edited: row.values,
    }),
  );
  const existing = rows.map((row): Line => {
    // Tanpa primary key, nomor urut cukup sebagai pengenal karena barisnya tidak bisa diedit.
    const key = rowKey(row, columns) ?? "";
    const edited = changes.updates[key] ?? {};
    return {
      ref: { key, row },
      values: columns.map((column, index) => (column.name in edited ? edited[column.name] : row[index])),
      mark: changes.deletes[key] ? "hapus" : changes.updates[key] ? "ubah" : undefined,
      edited,
    };
  });
  return [...inserts, ...existing];
}

const MARKS = {
  baru: { sign: "+", title: "Baris baru, belum di-submit" },
  ubah: { sign: "~", title: "Diubah, belum di-submit" },
  hapus: { sign: "−", title: "Akan dihapus saat submit" },
};

export function TableView({ tab }: { tab: TableTab }) {
  const connection = useApp((state) => state.connections.find((item) => item.id === tab.connectionId))!;
  const grid = useRef<GridHandle>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const { id, columns, rows, applied, work, changes } = tab;
  const { engine } = connection;

  // Dimuat saat pertama kali tampil, dan setelah koneksinya diubah.
  const unloaded = !rows && !work && !tab.error;
  useEffect(() => {
    if (unloaded) void loadTable(id);
  }, [unloaded, id]);

  const lines = useMemo(() => linesOf(tab), [changes, columns, rows]);
  const values = useMemo(() => lines.map((line) => line.values), [lines]);
  const count = countChanges(changes);
  const readOnly = connection.readOnly
    ? "Koneksi read-only"
    : tab.view
      ? "View hanya bisa dibaca"
      : columns && !columns.some((column) => column.primaryKey)
        ? "Tanpa primary key, hanya bisa dibaca"
        : null;
  const editable = !readOnly && !!rows && work !== "submit";

  const line = selection ? lines[selection.row] : undefined;
  const column = selection && !selection.wholeRow ? columns?.[selection.column] : undefined;
  const canSetNull = editable && !!line && line.mark !== "hapus" && !!column?.nullable && !column.generated;

  const relatedOf = (index: number) =>
    columns && lines[index] && lines[index].mark !== "baru"
      ? relatedRows(engine, tab.schema, tab.table, columns, lines[index].values, tab.foreignKeys)
      : [];
  /** Dari sel foreign key langsung ke baris yang ditunjuk. Selain itu, tampilkan semua pilihannya. */
  const follow = (index: number, at?: number) => {
    const items = relatedOf(index);
    const name = at === undefined ? undefined : columns?.[at]?.name;
    const direct = items.filter((item) => item.direction === "keluar" && name && item.columns.includes(name));
    if (direct.length === 1) openTable(tab, direct[0].schema, direct[0].table, false, direct[0].where);
    else if (items.length) openDialog({ kind: "related", target: { connectionId: tab.connectionId, database: tab.database }, title: tab.table, items });
  };
  const related = selection ? relatedOf(selection.row) : [];

  const newRow = () => {
    if (!columns) return;
    addRow(id);
    // Mulai dari kolom pertama yang memang harus diisi.
    const first = columns.findIndex((item) => !item.generated && !item.hasDefault);
    grid.current?.editNewRow(Math.max(first, 0));
  };
  const submit = () => {
    // Dibaca langsung dari state, karena isi sel bisa baru saja disimpan oleh Cmd+Enter yang sama.
    const now = findTable(id);
    if (now && !now.work && countChanges(now.changes)) openDialog({ kind: "submit", tabId: id });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!event.metaKey || event.ctrlKey || event.altKey) return;
    const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
    if (event.key === "Enter") {
      event.preventDefault();
      submit();
    } else if (typing) {
      return;
    } else if (event.key === "b" && selection) {
      event.preventDefault();
      follow(selection.row, selection.wholeRow ? undefined : selection.column);
    } else if (event.key === "Backspace" && editable && line) {
      event.preventDefault();
      removeRow(id, line.ref);
    } else if (event.key === "z" && !event.shiftKey) {
      event.preventDefault();
      undoChange(id);
    }
  };

  const extras: GridExtras = {
    label: `Data ${tab.schema}.${tab.table}`,
    sizing: rows ?? [],
    rowInfo: (index) => {
      const { mark } = lines[index];
      const number = index - changes.inserts.length + applied.page * PAGE_SIZE + 1;
      const text = mark === "baru" ? "" : String(number);
      return mark ? { number: `${MARKS[mark].sign}${text}`, title: MARKS[mark].title, mark } : { number: text };
    },
    isChanged: (index, at) => lines[index].mark === "ubah" && columns![at].name in lines[index].edited,
    nullText: (index, at) => {
      const { name, generated, hasDefault } = columns![at];
      const untouched = lines[index].mark === "baru" && !(name in lines[index].edited);
      return untouched && (generated || hasDefault) ? "otomatis" : "NULL";
    },
    canEdit: (index, at) => editable && !!lines[index] && lines[index].mark !== "hapus" && !columns![at].generated,
    onEdit: (index, at, value) => setValue(id, lines[index].ref, at, value),
    columnIcon: (at) =>
      columns![at].primaryKey ? <Key aria-label="Primary key" /> : columns![at].foreignKey ? <LinkSimple aria-label="Foreign key" /> : null,
    sorted: (at) => sortDirection(applied.order, columns![at].name, engine),
    onFollow: (index, at) => {
      if (columns![at].foreignKey) follow(index, at);
    },
    onSort: (at) => void loadTable(id, { order: nextOrder(applied.order, columns![at].name, engine), page: 0 }),
  };

  return (
    <div className="table-view" onKeyDown={onKeyDown}>
      <div className="toolbar">
        <IconButton icon={ArrowClockwise} label="Muat ulang" disabled={!!work} onClick={() => void loadTable(id, {}, true)} />
        <IconButton icon={Stop} label="Batalkan (Cmd+.)" disabled={!work} onClick={() => void cancelTableWork(id)} />
        <span className="divider" />
        {readOnly ? (
          <span className="dim reason">
            <LockSimple aria-hidden />
            {readOnly}
          </span>
        ) : (
          <>
            <IconButton icon={Plus} label="Tambah baris" disabled={!editable} onClick={newRow} />
            <IconButton
              icon={Trash}
              label={line?.mark === "hapus" ? "Batal menghapus baris (Cmd+Backspace)" : "Hapus baris terpilih (Cmd+Backspace)"}
              disabled={!editable || !line}
              onClick={() => line && removeRow(id, line.ref)}
            />
            <IconButton
              icon={Prohibit}
              label="Isi NULL di sel terpilih"
              disabled={!canSetNull}
              onClick={() => line && selection && setValue(id, line.ref, selection.column, null)}
            />
            <IconButton
              icon={ArrowUUpLeft}
              label="Urungkan perubahan terakhir"
              disabled={!tab.history.length || work === "submit"}
              onClick={() => undoChange(id)}
            />
            <IconButton
              icon={X}
              label="Batalkan semua perubahan"
              disabled={!count || work === "submit"}
              onClick={() => discardChanges(id)}
            />
            <button type="button" className={count ? "primary" : undefined} disabled={!count || !!work} title="Lihat SQL-nya dulu (Cmd+Enter)" onClick={submit}>
              <FloppyDisk aria-hidden />
              {count ? `Submit ${count} perubahan` : "Submit"}
            </button>
          </>
        )}
        <span className="divider" />
        <IconButton
          icon={LinkSimple}
          label="Buka data terkait (Cmd+B)"
          disabled={!related.length}
          onClick={() => selection && follow(selection.row, selection.wholeRow ? undefined : selection.column)}
        />
        <IconButton
          icon={FileSql}
          label="Lihat DDL"
          onClick={() => openDdl(tab, tab.schema, tab.table)}
        />
        <IconButton
          icon={Copy}
          label="Salin sel atau baris terpilih (Cmd+C)"
          disabled={!selection}
          onClick={() => {
            const text = grid.current?.selectedText();
            if (text != null) void copyText(text);
          }}
        />
        <IconButton
          icon={Export}
          label="Export data"
          disabled={!rows?.length || !!work}
          onClick={() => openDialog({ kind: "export", tabId: id })}
        />
        {!connection.readOnly && !tab.view && (
          <IconButton
            icon={FileCsv}
            label="Import CSV"
            disabled={!rows || !!work}
            onClick={() => openDialog({ kind: "import", tabId: id })}
          />
        )}
        <span className="gap" />
        <Pager tab={tab} />
      </div>
      <Filters tab={tab} columns={columns} />
      {tab.error && rows && (
        <div className="banner error" role="alert">
          <WarningCircle aria-hidden />
          <span>{[tab.error.message, tab.error.hint].filter(Boolean).join(" ")}</span>
        </div>
      )}
      {rows && columns ? (
        <ResultGrid
          key={tab.loadId}
          ref={grid}
          columns={tab.resultColumns}
          rows={values}
          rowCount={values.length}
          onSelectionChange={setSelection}
          extras={extras}
          empty={<Empty tab={tab} />}
        />
      ) : tab.error ? (
        <div className="message" role="alert">
          <WarningCircle className="big" aria-hidden />
          <p>{tab.error.message}</p>
          <button type="button" className="bordered" onClick={() => void loadTable(id)}>
            <ArrowClockwise aria-hidden />
            Coba lagi
          </button>
        </div>
      ) : (
        <div className="message">
          <p>
            Memuat {tab.schema}.{tab.table}…
          </p>
        </div>
      )}
    </div>
  );
}

function Pager({ tab }: { tab: TableTab }) {
  const { id, rows, applied, hasNext, total, work } = tab;
  if (!rows) return null;
  const first = applied.page * PAGE_SIZE + 1;
  const last = first + rows.length - 1;
  const range = rows.length ? `${formatNumber(first)} sampai ${formatNumber(last)}` : "0 baris";
  return (
    <>
      <span className="dim" role="status">
        {work === "rows" ? "Memuat…" : work === "count" ? "Menghitung…" : range}
        {!work && total !== null && rows.length > 0 && ` dari ${formatNumber(total)}`}
      </span>
      {total === null && !work && (
        <button type="button" title="Bisa lama di tabel besar" onClick={() => void countRows(id)}>
          Hitung total
        </button>
      )}
      <IconButton
        icon={CaretLeft}
        label="Halaman sebelumnya"
        disabled={!applied.page || !!work}
        onClick={() => void loadTable(id, { page: applied.page - 1 })}
      />
      <IconButton
        icon={CaretRight}
        label="Halaman berikutnya"
        disabled={!hasNext || !!work}
        onClick={() => void loadTable(id, { page: applied.page + 1 })}
      />
    </>
  );
}

function Filters({ tab, columns }: { tab: TableTab; columns: TableColumn[] | null }) {
  const { applied } = tab;
  const [where, setWhere] = useState(applied.where);
  const [order, setOrder] = useState(applied.order);
  // Urutan juga bisa berubah lewat judul kolom, dan filter lewat tombol hapus filter.
  useEffect(() => setWhere(applied.where), [applied.where]);
  useEffect(() => setOrder(applied.order), [applied.order]);
  const example = columns?.find((column) => !column.primaryKey)?.name ?? "nama_kolom";

  const field = (name: string, Glyph: Icon, value: string, saved: string, change: (text: string) => void, hint: string) => (
    <label>
      <Glyph aria-hidden />
      {name}
      <input
        value={value}
        placeholder={hint}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        onChange={(event) => change(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.metaKey) void loadTable(tab.id, { where, order, page: 0 });
          else if (event.key === "Escape") change(saved);
        }}
      />
      {value !== saved && <small>Enter untuk menerapkan</small>}
    </label>
  );
  return (
    <div className="filters">
      {field("WHERE", Funnel, where, applied.where, setWhere, `${example} IS NOT NULL`)}
      {field("ORDER BY", SortAscending, order, applied.order, setOrder, `${example} DESC`)}
    </div>
  );
}

function Empty({ tab }: { tab: TableTab }) {
  if (!tab.applied.where) return "Tabel ini belum punya baris.";
  return (
    <>
      <p>Tidak ada baris yang cocok dengan filter ini.</p>
      <button type="button" className="bordered" onClick={() => void loadTable(tab.id, { where: "", page: 0 })}>
        <X aria-hidden />
        Hapus filter
      </button>
    </>
  );
}
