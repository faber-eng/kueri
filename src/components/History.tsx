import { ArrowClockwise, Check, ClockCounterClockwise, Copy, Database, Prohibit, Trash, WarningCircle } from "@phosphor-icons/react";
import { useEffect, useState, type KeyboardEvent } from "react";
import { copyText, openDialog } from "../actions";
import * as api from "../lib/api";
import { formatWhen } from "../lib/format";
import type { AppError, HistoryEntry } from "../lib/types";
import { useApp, type ConsoleTab } from "../store";
import { IconButton } from "./IconButton";
import { pasteStatement } from "./SqlEditor";

/** Sama dengan batas di store.rs. */
const PAGE = 200;
const STATUS = {
  ok: { icon: Check, label: "Berhasil" },
  error: { icon: WarningCircle, label: "Gagal" },
  cancelled: { icon: Prohibit, label: "Dibatalkan" },
};

export function History({ tab }: { tab: ConsoleTab }) {
  const connections = useApp((state) => state.connections);
  const version = useApp((state) => state.historyVersion);
  const [everywhere, setEverywhere] = useState(false);
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [attempt, setAttempt] = useState(0);
  const connectionId = everywhere ? null : tab.connectionId;

  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), 150);
    return () => clearTimeout(timer);
  }, [typed]);

  useEffect(() => {
    let current = true;
    api.listHistory(connectionId, search).then(
      (found) => {
        if (!current) return;
        setEntries(found);
        setError(null);
      },
      (reason) => current && setError(api.toAppError(reason)),
    );
    return () => {
      current = false;
    };
  }, [connectionId, search, version, attempt]);

  const remove = async (id: number) => {
    try {
      await api.deleteHistory(id);
      setEntries((list) => list && list.filter((entry) => entry.id !== id));
    } catch (reason) {
      setError(api.toAppError(reason));
    }
  };

  return (
    <div className="history">
      <div className="toolbar">
        <input
          type="search"
          aria-label="Cari di riwayat"
          placeholder="Cari di riwayat"
          spellCheck={false}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
        <label className="labelled">
          <input type="checkbox" checked={everywhere} onChange={(event) => setEverywhere(event.target.checked)} />
          Semua koneksi
        </label>
        <span className="gap" />
        <button
          type="button"
          disabled={!entries?.length}
          onClick={() => openDialog({ kind: "clearHistory", connectionId })}
        >
          <Trash aria-hidden />
          Hapus riwayat
        </button>
      </div>
      {error ? (
        <div className="message" role="alert">
          <WarningCircle className="big" aria-hidden />
          <p>Riwayat tidak bisa dibaca. {error.message}</p>
          <button type="button" className="bordered" onClick={() => setAttempt(attempt + 1)}>
            <ArrowClockwise aria-hidden />
            Coba lagi
          </button>
        </div>
      ) : !entries ? (
        <div className="message">Membaca riwayat…</div>
      ) : !entries.length ? (
        <div className="message">
          <ClockCounterClockwise className="big" aria-hidden />
          <p>
            {search
              ? `Tidak ada query yang memuat "${search}".`
              : "Riwayat masih kosong. Query yang kamu jalankan dari console akan muncul di sini."}
          </p>
        </div>
      ) : (
        <>
          <ul onKeyDown={moveFocus} aria-label="Riwayat query">
            {entries.map((entry) => (
              <Entry
                key={entry.id}
                entry={entry}
                connection={everywhere ? connections.find((item) => item.id === entry.connectionId) : undefined}
                onPaste={() => pasteStatement(tab, entry.sql)}
                onRemove={() => void remove(entry.id)}
              />
            ))}
          </ul>
          {entries.length === PAGE && (
            <p className="note">Hanya {PAGE} query terbaru yang tampil. Pakai pencarian untuk menemukan yang lebih lama.</p>
          )}
        </>
      )}
    </div>
  );
}

interface EntryProps {
  entry: HistoryEntry;
  connection?: { name: string; environment: string };
  onPaste: () => void;
  onRemove: () => void;
}

function Entry({ entry, connection, onPaste, onRemove }: EntryProps) {
  const { icon: Glyph, label } = STATUS[entry.status];
  const short = entry.sql.slice(0, 500).replace(/\s+/g, " ");
  return (
    <li className={entry.status}>
      <Glyph aria-label={label} />
      <button type="button" className="paste" title={`Tempel ke console\n\n${entry.sql.slice(0, 1500)}`} onClick={onPaste}>
        {short}
      </button>
      {connection && (
        <span className="origin" data-env={connection.environment}>
          <Database className="conn" aria-hidden />
          {connection.name}
        </span>
      )}
      <span className="detail" title={entry.detail}>
        {entry.detail}
      </span>
      <time dateTime={new Date(entry.ranAt).toISOString()}>{formatWhen(entry.ranAt)}</time>
      <IconButton icon={Copy} label="Salin query" onClick={() => void copyText(entry.sql)} />
      <IconButton icon={Trash} label="Hapus dari riwayat" onClick={onRemove} />
    </li>
  );
}

/** Panah atas dan bawah pindah antar query, supaya tidak perlu melewati tombol salin dan hapus. */
function moveFocus(event: KeyboardEvent<HTMLUListElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>(".paste")];
  const row = (event.target as HTMLElement).closest("li");
  const index = buttons.findIndex((button) => row?.contains(button));
  buttons[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
}
