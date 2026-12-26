import { FileCsv, FolderOpen, Stop, Warning, WarningCircle } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { notify, openDialog } from "../actions";
import * as api from "../lib/api";
import { formatNumber } from "../lib/format";
import { fileColumns, guessMapping, missing, repeated, targetsOf } from "../lib/importing";
import { quoteIdentifier } from "../lib/engines";
import { fullName, insertPrefix } from "../lib/table";
import type { AppError, CsvPreview, EmptyCell } from "../lib/types";
import { useApp, type TableTab } from "../store";
import { loadTable, perform } from "../tableActions";
import { Modal } from "./Modal";

const DELIMITERS = [
  [",", "Koma"],
  [";", "Titik koma"],
  ["\t", "Tab"],
];
const EMPTY: [EmptyCell, string][] = [
  ["null", "NULL"],
  ["default", "Nilai default kolomnya"],
  ["text", "Teks kosong"],
];

export function ImportDialog({ tabId }: { tabId: string }) {
  const tab = useApp((state) => state.tabs.find((item) => item.id === tabId));
  return tab?.kind === "table" && tab.columns ? <Content tab={tab} columns={tab.columns} /> : null;
}

function Content({ tab, columns }: { tab: TableTab; columns: NonNullable<TableTab["columns"]> }) {
  const connection = useApp((state) => state.connections.find((item) => item.id === tab.connectionId))!;
  const { engine } = connection;
  const [name, setName] = useState<string | null>(null);
  const [preview, setPreview] = useState<CsvPreview | null>(null);
  const [delimiter, setDelimiter] = useState(",");
  const [header, setHeader] = useState(true);
  const [mapping, setMapping] = useState<(string | null)[]>([]);
  const [empty, setEmpty] = useState<EmptyCell>("null");
  const [error, setError] = useState<AppError | null>(null);
  const [written, setWritten] = useState<number | null>(null);
  const working = written !== null;

  const read = async (chosen: string | null) => {
    setError(null);
    try {
      const result = await api.previewCsv(chosen);
      setPreview(result);
      setDelimiter(result.delimiter);
      setMapping(guessMapping(result.rows, header, columns));
    } catch (reason) {
      setPreview(null);
      setError(api.toAppError(reason));
    }
  };
  const choose = async () => {
    try {
      const chosen = await api.chooseCsv();
      if (chosen === null) return;
      setName(chosen);
      await read(null);
    } catch (reason) {
      setError(api.toAppError(reason));
    }
  };

  // Menutup dialog lewat Escape ikut menghentikan import yang masih berjalan.
  const running = useRef(false);
  const stop = () => {
    const sessionId = useApp.getState().tabs.find((item) => item.id === tab.id)?.sessionId;
    if (running.current && sessionId) void api.cancelQuery(sessionId).catch(() => {});
  };
  useEffect(() => stop, []);

  const target = fullName(engine, tab.schema, tab.table);
  const targets = targetsOf(mapping, tab.resultColumns);
  const doubled = repeated(mapping);
  const absent = missing(mapping, columns);

  const start = async () => {
    setError(null);
    setWritten(0);
    running.current = true;
    const names = targets.map(({ column }) => quoteIdentifier(column.name, engine));
    const options = { delimiter, header, empty, engine, targets, insert: insertPrefix(target, names) };
    const result = await perform(tab.id, "import", (sessionId) => api.importCsv(sessionId, options, setWritten));
    running.current = false;
    setWritten(null);
    if (!result) return;
    if ("error" in result) return setError(result.error);
    openDialog(null);
    await loadTable(tab.id);
    notify(`${formatNumber(result.value)} baris masuk ke ${tab.table}.`);
  };

  const names = preview ? fileColumns(preview.rows, header) : [];
  const samples = preview ? preview.rows.slice(header ? 1 : 0, header ? 3 : 2) : [];
  return (
    <Modal icon={FileCsv} title={`Import CSV ke ${tab.table}`} environment={connection.environment} wide>
      <div className="content import">
        <fieldset disabled={working}>
          <legend>File</legend>
          <div className="fields">
            <div className="field full file">
              <button type="button" className="bordered" autoFocus onClick={() => void choose()}>
                <FolderOpen aria-hidden />
                {name === null ? "Pilih file CSV" : "Ganti file"}
              </button>
              <span className={name === null ? "dim" : "mono"}>{name ?? "Belum ada file yang dipilih."}</span>
            </div>
            {name !== null && (
              <>
                <div className="field">
                  <label htmlFor="import-delimiter">Pemisah kolom</label>
                  <select id="import-delimiter" value={delimiter} onChange={(event) => (setDelimiter(event.target.value), void read(event.target.value))}>
                    {DELIMITERS.map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="import-empty">Sel kosong diisi</label>
                  <select id="import-empty" value={empty} onChange={(event) => setEmpty(event.target.value as EmptyCell)}>
                    {EMPTY.map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={header}
                    onChange={(event) => {
                      setHeader(event.target.checked);
                      if (preview) setMapping(guessMapping(preview.rows, event.target.checked, columns));
                    }}
                  />
                  Baris pertama berisi nama kolom
                </label>
              </>
            )}
          </div>
        </fieldset>
        {preview && (
          <fieldset disabled={working}>
            <legend>Kolom</legend>
            <div className="fields">
              <table className="full">
                <thead>
                  <tr>
                    <th>Di file</th>
                    <th>Contoh isi</th>
                    <th>Masuk ke</th>
                  </tr>
                </thead>
                <tbody>
                  {names.map((title, index) => (
                    <tr key={index}>
                      <td className="mono">{title}</td>
                      <td className="mono dim">{samples.map((row) => row[index] ?? "(kosong)").join(", ")}</td>
                      <td>
                        <select
                          aria-label={`Tujuan ${title}`}
                          aria-invalid={doubled.includes(mapping[index])}
                          value={mapping[index] ?? ""}
                          onChange={(event) =>
                            setMapping(mapping.map((item, at) => (at === index ? event.target.value || null : item)))
                          }
                        >
                          <option value="">Lewati</option>
                          {columns
                            .filter((column) => !column.generated)
                            .map((column) => (
                              <option key={column.name} value={column.name}>
                                {column.name}
                              </option>
                            ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {doubled.length > 0 && (
                <p className="error full">Satu kolom hanya bisa diisi sekali. Yang dobel: {doubled.join(", ")}.</p>
              )}
              {absent.length > 0 && (
                <p className="note full">
                  <Warning aria-hidden />
                  Wajib diisi tapi belum dipasangkan: {absent.join(", ")}.
                </p>
              )}
            </div>
          </fieldset>
        )}
        {error && (
          <div className="result error" role="alert">
            <WarningCircle aria-hidden />
            <span>
              {error.kind === "cancelled" ? "Import dibatalkan. Tidak ada baris yang masuk." : error.message}
              {error.detail && <small>{error.detail}</small>}
              {error.kind === "database" && <small>Tidak ada baris yang masuk.</small>}
            </span>
          </div>
        )}
      </div>
      <div className="actions">
        {working ? (
          <>
            <span className="dim" role="status">
              {written ? `${formatNumber(written)} baris dikirim…` : "Menyiapkan…"}
            </span>
            <span className="gap" />
            <button type="button" className="bordered" onClick={stop}>
              <Stop aria-hidden />
              Batalkan import
            </button>
          </>
        ) : (
          <>
            <span className="dim">Semua baris masuk sekaligus, atau tidak sama sekali.</span>
            <span className="gap" />
            <button type="button" className="bordered" onClick={() => openDialog(null)}>
              Batal
            </button>
            <button type="button" className="primary" disabled={!preview || !targets.length || doubled.length > 0} onClick={() => void start()}>
              <FileCsv aria-hidden />
              Import
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}
