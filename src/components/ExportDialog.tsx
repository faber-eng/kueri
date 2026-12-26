import { Copy, Export, Stop, WarningCircle } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { copyText, openDialog } from "../actions";
import { exportOptions, exportSource, saveExport } from "../exportActions";
import * as api from "../lib/api";
import { formatNumber } from "../lib/format";
import type { AppError, ExportFormat } from "../lib/types";
import { useApp, type Tab } from "../store";
import { Modal } from "./Modal";

const FORMATS: [ExportFormat, string][] = [
  ["csv", "CSV"],
  ["json", "JSON"],
  ["sql", "SQL INSERT"],
];
const DELIMITERS = [
  [",", "Koma"],
  [";", "Titik koma, untuk Excel berbahasa Indonesia"],
  ["\t", "Tab"],
];
const PREVIEW_ROWS = 5;

/** Pilihan terakhir dipakai lagi selama app terbuka. */
const last: { format: ExportFormat; delimiter: string } = { format: "csv", delimiter: "," };

export function ExportDialog({ tabId }: { tabId: string }) {
  const tab = useApp((state) => state.tabs.find((item) => item.id === tabId));
  return tab ? <Content tab={tab} /> : null;
}

function Content({ tab }: { tab: Tab }) {
  const connection = useApp((state) => state.connections.find((item) => item.id === tab.connectionId));
  const [format, setFormat] = useState(last.format);
  const [delimiter, setDelimiter] = useState(last.delimiter);
  // Sumbernya dibaca sekali per format: tab tidak bisa berubah selama dialog ini terbuka.
  const source = useMemo(() => exportSource(tab, format), [format]);
  const [target, setTarget] = useState(source?.target ?? "");
  const [everything, setEverything] = useState(!!source?.partial && !source.blocked);
  const [preview, setPreview] = useState("");
  const [error, setError] = useState<AppError | null>(null);
  const [written, setWritten] = useState<number | null>(null);
  const working = written !== null;
  const missingTarget = format === "sql" && !target.trim();
  const options = useMemo(
    () => source && exportOptions(tab, source, format, delimiter, target),
    [source, format, delimiter, target],
  );

  useEffect(() => {
    if (!source || !options) return;
    let current = true;
    api.exportText(source.columns, source.rows.slice(0, PREVIEW_ROWS), options).then(
      (text) => current && setPreview(text),
      (reason) => current && setError(api.toAppError(reason)),
    );
    return () => {
      current = false;
    };
  }, [source, options]);

  // Menutup dialog lewat Escape ikut menghentikan export yang masih berjalan.
  const running = useRef(false);
  const stop = () => {
    const sessionId = useApp.getState().tabs.find((item) => item.id === tab.id)?.sessionId;
    if (running.current && sessionId) void api.cancelQuery(sessionId).catch(() => {});
  };
  useEffect(() => stop, []);

  if (!source || !options) return null;

  const save = async () => {
    setError(null);
    setWritten(0);
    running.current = everything;
    const result = await saveExport(tab.id, { source, options, everything, onProgress: setWritten });
    running.current = false;
    setWritten(null);
    if (result === true) openDialog(null);
    else if (result !== false) setError(result);
  };
  const copy = async () => {
    try {
      void copyText(await api.exportText(source.columns, source.rows, options));
      openDialog(null);
    } catch (reason) {
      setError(api.toAppError(reason));
    }
  };

  const shown = formatNumber(source.rows.length);
  return (
    <Modal icon={Export} title={`Export ${source.name}`} environment={connection?.environment} wide>
      <div className="content export">
        <fieldset disabled={working}>
          <legend>Format</legend>
          <div className="fields">
            <div className="field full">
              <div className="segments">
                {FORMATS.map(([value, label]) => (
                  <label key={value}>
                    <input
                      type="radio"
                      name="format"
                      autoFocus={format === value}
                      checked={format === value}
                      onChange={() => setFormat((last.format = value))}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </div>
            {format === "csv" && (
              <div className="field wide">
                <label htmlFor="export-delimiter">Pemisah kolom</label>
                <select
                  id="export-delimiter"
                  value={delimiter}
                  onChange={(event) => setDelimiter((last.delimiter = event.target.value))}
                >
                  {DELIMITERS.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {format === "sql" && tab.kind === "console" && (
              <div className="field wide">
                <label htmlFor="export-target">Tabel tujuan</label>
                <input
                  id="export-target"
                  className="mono"
                  value={target}
                  spellCheck={false}
                  autoComplete="off"
                  aria-invalid={missingTarget}
                  onChange={(event) => setTarget(event.target.value)}
                />
                {missingTarget && <small className="error">Isi nama tabel untuk INSERT.</small>}
              </div>
            )}
          </div>
        </fieldset>
        {source.partial && (
          <fieldset disabled={working}>
            <legend>Baris</legend>
            <div className="fields">
              <div className="field full">
                <div className="segments">
                  <label>
                    <input
                      type="radio"
                      name="scope"
                      checked={everything}
                      disabled={!!source.blocked}
                      onChange={() => setEverything(true)}
                    />
                    {tab.kind === "table" && tab.applied.where ? "Semua yang cocok dengan filter" : "Semua baris"}
                  </label>
                  <label>
                    <input type="radio" name="scope" checked={!everything} onChange={() => setEverything(false)} />
                    {shown} baris yang tampil
                  </label>
                </div>
                {(source.blocked || (tab.kind === "console" && everything)) && (
                  <small>{source.blocked ?? "Query dijalankan ulang untuk mengambil semua barisnya."}</small>
                )}
              </div>
            </div>
          </fieldset>
        )}
        <div>
          <span id="export-preview">Pratinjau {Math.min(PREVIEW_ROWS, source.rows.length)} baris pertama</span>
          <pre tabIndex={0} aria-labelledby="export-preview">
            {missingTarget ? "" : preview}
          </pre>
        </div>
        {source.notes.map((note) => (
          <p key={note}>{note}</p>
        ))}
        {error && (
          <div className="result error" role="alert">
            <WarningCircle aria-hidden />
            <span>
              {error.kind === "cancelled" ? "Export dibatalkan. Tidak ada file yang disimpan." : error.message}
              {error.detail && <small>{error.detail}</small>}
            </span>
          </div>
        )}
      </div>
      <div className="actions">
        {working ? (
          <>
            <span className="dim" role="status">
              {written ? `${formatNumber(written)} baris ditulis…` : "Menyiapkan…"}
            </span>
            <span className="gap" />
            {everything && (
              <button type="button" className="bordered" onClick={stop}>
                <Stop aria-hidden />
                Batalkan export
              </button>
            )}
          </>
        ) : (
          <>
            <button
              type="button"
              className="bordered"
              disabled={everything || missingTarget}
              title={everything ? "Hanya baris yang tampil yang bisa disalin" : undefined}
              onClick={() => void copy()}
            >
              <Copy aria-hidden />
              Salin
            </button>
            <span className="gap" />
            <button type="button" className="bordered" onClick={() => openDialog(null)}>
              Batal
            </button>
            <button type="button" className="primary" disabled={missingTarget} onClick={() => void save()}>
              <Export aria-hidden />
              Simpan ke file
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}
