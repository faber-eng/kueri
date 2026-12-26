import { ArrowClockwise, Check, Cylinder } from "@phosphor-icons/react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { chooseDatabases, explorerSession, openDialog } from "../actions";
import { listDatabases, toAppError } from "../lib/api";
import { shownDatabases } from "../lib/databases";
import { useApp } from "../store";
import { Modal } from "./Modal";

/** Memilih database mana yang tampil di explorer. Daftarnya selalu dibaca ulang dari server. */
export function DatabasesDialog({ connectionId }: { connectionId: string }) {
  const connection = useApp((state) => state.connections.find((item) => item.id === connectionId))!;
  const [all, setAll] = useState<string[] | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setError("");
    explorerSession({ connectionId, database: "" })
      .then(listDatabases)
      .then((names) => {
        if (!current) return;
        setAll(names);
        setChosen(new Set(shownDatabases(connection, names)));
      })
      .catch((reason) => current && setError(toAppError(reason).message));
    return () => {
      current = false;
    };
    // Pilihan yang sedang diubah tidak boleh hilang kalau objek koneksinya diperbarui.
  }, [connectionId, attempt]);

  const visible = useMemo(() => {
    const words = query.trim().toLowerCase();
    return (all ?? []).filter((name) => name.toLowerCase().includes(words));
  }, [all, query]);

  const mark = (names: string[], on: boolean) =>
    setChosen((before) => {
      const after = new Set(before);
      for (const name of names) if (on) after.add(name); else after.delete(name);
      return after;
    });

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!all || !chosen.size || saving) return;
    setSaving(true);
    const failure = await chooseDatabases(connectionId, all, all.filter((name) => chosen.has(name)));
    if (!failure) return openDialog(null);
    setSaving(false);
    setError(failure);
  };

  return (
    <Modal icon={Cylinder} title={`Database di ${connection.name}`} environment={connection.environment}>
      <form className="content databases" id="databases-form" onSubmit={(event) => void save(event)}>
        <input
          autoFocus
          type="search"
          aria-label="Cari database"
          placeholder="Cari database"
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className="bulk">
          <button type="button" className="bordered" disabled={!visible.length} onClick={() => mark(visible, true)}>
            Centang semua
          </button>
          <button type="button" className="bordered" disabled={!visible.length} onClick={() => mark(visible, false)}>
            Kosongkan
          </button>
          <span role="status">{all && `${chosen.size} dari ${all.length} dipilih`}</span>
        </div>
        {!all && !error && <p className="dim">Membaca daftar database…</p>}
        {all && !visible.length && (
          <p className="dim">
            {all.length ? `Tidak ada database yang cocok dengan "${query.trim()}".` : "Tidak ada database yang bisa dibuka user ini."}
          </p>
        )}
        {visible.length > 0 && (
          <ul>
            {visible.map((name) => (
              <li key={name}>
                <label>
                  <input type="checkbox" checked={chosen.has(name)} onChange={(event) => mark([name], event.target.checked)} />
                  <span>{name}</span>
                  {name === connection.database && <small>bawaan koneksi</small>}
                </label>
              </li>
            ))}
          </ul>
        )}
      </form>
      <div className="actions">
        <p className={error ? "result error" : "result"} role="alert">
          {error || (all?.length && !chosen.size ? "Centang minimal satu database." : "")}
        </p>
        <span className="gap" />
        {!all && error && (
          <button type="button" className="bordered" onClick={() => setAttempt(attempt + 1)}>
            <ArrowClockwise aria-hidden />
            Coba lagi
          </button>
        )}
        <button type="button" className="bordered" onClick={() => openDialog(null)}>
          Batal
        </button>
        <button type="submit" form="databases-form" className="primary" disabled={!all || !chosen.size || saving}>
          <Check aria-hidden />
          Tampilkan
        </button>
      </div>
    </Modal>
  );
}
