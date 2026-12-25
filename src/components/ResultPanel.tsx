import {
  CaretRight,
  Check,
  CheckCircle,
  ClockCounterClockwise,
  Copy,
  DownloadSimple,
  Export,
  Play,
  Prohibit,
  Stop,
  Table,
  TerminalWindow,
  TreeStructure,
  Warning,
  WarningCircle,
} from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { MORE_ROW_LIMIT, cancelRun, copyText, describe, openDialog, runStatement, setPane } from "../actions";
import { formatNumber, formatSeconds } from "../lib/format";
import type { ConsoleTab, PlanRun, Run } from "../store";
import { useApp } from "../store";
import { History } from "./History";
import { IconButton } from "./IconButton";
import { ResultGrid, type GridHandle } from "./ResultGrid";
import { PlanView } from "./PlanView";
import { errorOffset, goToError } from "./SqlEditor";

export function ResultPanel({ tab, height }: { tab: ConsoleTab; height: number }) {
  const grid = useRef<GridHandle>(null);
  const [hasSelection, setHasSelection] = useState(false);
  const { run, pane } = tab;
  const showGrid = pane === "hasil" && !!run && run.columns.length > 0 && run.status === "done";

  return (
    <section className="results" style={{ height }} aria-label="Hasil query">
      <div className="toolbar">
        <button type="button" aria-pressed={pane === "hasil"} onClick={() => setPane(tab.id, "hasil")}>
          <Table aria-hidden />
          Hasil
        </button>
        <button type="button" aria-pressed={pane === "rencana"} onClick={() => setPane(tab.id, "rencana")}>
          <TreeStructure aria-hidden />
          Rencana
        </button>
        <button type="button" aria-pressed={pane === "output"} onClick={() => setPane(tab.id, "output")}>
          <TerminalWindow aria-hidden />
          Output
        </button>
        <button type="button" aria-pressed={pane === "riwayat"} onClick={() => setPane(tab.id, "riwayat")}>
          <ClockCounterClockwise aria-hidden />
          Riwayat
        </button>
        <span className="gap" />
        {pane === "rencana" && tab.plan?.status === "done" && (
          <IconButton icon={Copy} label="Salin rencana asli" onClick={() => void copyText(tab.plan!.text)} />
        )}
        {showGrid && run.summary && (
          <>
            <span className="dim" role="status">
              {describe(run.summary)}
            </span>
            <IconButton
              icon={Copy}
              label="Salin sel atau baris terpilih (Cmd+C)"
              disabled={!hasSelection}
              onClick={() => {
                const text = grid.current?.selectedText();
                if (text != null) void copyText(text);
              }}
            />
            <IconButton
              icon={Export}
              label="Export hasil"
              disabled={!run.rowCount}
              onClick={() => openDialog({ kind: "export", tabId: tab.id })}
            />
          </>
        )}
      </div>
      {pane === "riwayat" ? (
        <History tab={tab} />
      ) : pane === "rencana" ? (
        <PlanView tab={tab} />
      ) : pane === "output" ? (
        <Output tab={tab} />
      ) : showGrid ? (
        <>
          {run.summary?.truncated && <Truncated tab={tab} run={run} />}
          <ResultGrid
            key={run.id}
            ref={grid}
            columns={run.columns}
            rows={run.rows}
            rowCount={run.rowCount}
            onSelectionChange={(selection) => setHasSelection(selection !== null)}
            empty="Query berhasil, tapi tidak ada baris yang cocok."
          />
        </>
      ) : (
        <RunMessage tab={tab} run={run} />
      )}
    </section>
  );
}

function Truncated({ tab, run }: { tab: ConsoleTab; run: Run }) {
  const canLoadMore = run.summary!.canLoadMore && run.rowCount < MORE_ROW_LIMIT;
  return (
    <div className="banner">
      <Warning aria-hidden />
      <span>Hasil dipotong di {formatNumber(run.rowCount)} baris.</span>
      {canLoadMore && (
        <button
          type="button"
          className="bordered"
          title="Query dijalankan ulang untuk mengambil lebih banyak baris"
          onClick={() => void runStatement(tab.id, run.statement, MORE_ROW_LIMIT)}
        >
          <DownloadSimple aria-hidden />
          Muat sampai {formatNumber(MORE_ROW_LIMIT)} baris
        </button>
      )}
    </div>
  );
}

/** Kondisi satu eksekusi selain hasilnya: belum ada, berjalan, dibatalkan, gagal, atau selesai tanpa baris. */
export function RunMessage({ tab, run }: { tab: ConsoleTab; run: Run | PlanRun | null }) {
  const connection = useApp((state) => state.connections.find((item) => item.id === tab.connectionId)?.name);

  if (!run) {
    return (
      <div className="message">
        <Play className="big" aria-hidden />
        <p>Belum ada hasil. Tekan Cmd+Enter untuk menjalankan statement di posisi kursor.</p>
      </div>
    );
  }
  if (run.status === "running") {
    return (
      <div className="message">
        <p>
          {tab.sessionId ? "Menjalankan query di" : "Menyambung ke"} {connection}, <Elapsed since={run.startedAt} />
        </p>
        <button type="button" className="bordered" onClick={() => void cancelRun(tab.id)}>
          <Stop aria-hidden />
          Batalkan query
        </button>
      </div>
    );
  }
  if (run.status === "cancelled") {
    return (
      <div className="message">
        <Prohibit className="big" aria-hidden />
        <p>Query dibatalkan.</p>
      </div>
    );
  }
  if (run.status === "error" && run.error) {
    const { message, detail, hint } = run.error;
    const offset = errorOffset(run);
    const line = offset === null ? 0 : tab.content.slice(0, offset).split("\n").length;
    return (
      <div className="message" role="alert">
        <WarningCircle className="big" aria-hidden />
        <p className="mono">{message}</p>
        {detail && <p>{detail}</p>}
        {hint && <p>Petunjuk server: {hint}</p>}
        {line > 0 && (
          <button type="button" className="bordered" onClick={() => goToError(tab, run)}>
            <CaretRight aria-hidden />
            Ke baris {line}
          </button>
        )}
      </div>
    );
  }
  const summary = "summary" in run ? run.summary : null;
  return (
    <div className="message">
      <CheckCircle className="big" aria-hidden />
      <p>{summary && describe(summary)}</p>
      {summary?.notices.map((notice, index) => (
        <p key={index} className="mono">
          {notice}
        </p>
      ))}
    </div>
  );
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(performance.now()), 100);
    return () => clearInterval(timer);
  }, []);
  return <span className="mono">{formatSeconds(Math.max(0, now - since))}</span>;
}

function Output({ tab }: { tab: ConsoleTab }) {
  const list = useRef<HTMLOListElement>(null);
  // Pakai kurung kurawal: scrollTo bisa mengembalikan Promise, dan React menganggapnya fungsi cleanup.
  useEffect(() => {
    list.current?.scrollTo(0, list.current.scrollHeight);
  }, [tab.log.length]);
  if (!tab.log.length) {
    return (
      <div className="message">
        <TerminalWindow className="big" aria-hidden />
        <p>Belum ada output. Pesan dari server muncul di sini setelah query dijalankan.</p>
      </div>
    );
  }
  return (
    <ol className="output" ref={list} tabIndex={0} aria-label="Output">
      {tab.log.map((entry, index) => (
        <li key={index} className={entry.ok ? undefined : "failed"}>
          <time>{entry.at}</time>
          {entry.ok ? <Check aria-hidden /> : <WarningCircle aria-label="Error" />}
          <span>{entry.text}</span>
        </li>
      ))}
    </ol>
  );
}
