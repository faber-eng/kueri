import { Timer, TreeStructure, Warning, WarningCircle } from "@phosphor-icons/react";
import { useMemo } from "react";
import { explain } from "../actions";
import { formatNumber, formatPrecise } from "../lib/format";
import { flatten, parsePlan } from "../lib/plan";
import type { Engine } from "../lib/types";
import { useApp, type ConsoleTab, type PlanRun } from "../store";
import { RunMessage } from "./ResultPanel";

export function PlanView({ tab }: { tab: ConsoleTab }) {
  const engine = useApp((state) => state.connections.find((item) => item.id === tab.connectionId)?.engine) ?? "postgres";
  const { plan } = tab;
  if (!plan) {
    return (
      <div className="message">
        <TreeStructure className="big" aria-hidden />
        <p>Lihat bagaimana server akan mengerjakan statement di posisi kursor, tanpa menjalankannya.</p>
        <button type="button" className="bordered" onClick={() => void explain(tab.id)}>
          <TreeStructure aria-hidden />
          Lihat rencana
        </button>
      </div>
    );
  }
  if (plan.status !== "done") return <RunMessage tab={tab} run={plan} />;
  return <Steps tab={tab} plan={plan} engine={engine} />;
}

function Steps({ tab, plan, engine }: { tab: ConsoleTab; plan: PlanRun; engine: Engine }) {
  const parsed = useMemo(() => {
    try {
      return parsePlan(plan.text, engine);
    } catch {
      return null; // Bentuknya tidak dikenal, misalnya dari versi server yang lebih baru.
    }
  }, [plan.text, engine]);
  if (!parsed) {
    return (
      <div className="message">
        <WarningCircle className="big" aria-hidden />
        <p>Bentuk rencana ini belum dikenal, jadi ditampilkan apa adanya.</p>
        <pre>{plan.text}</pre>
      </div>
    );
  }
  const { measured, execution, planning } = parsed;
  const steps = flatten(parsed.root);
  const heaviest = Math.max(...steps.map(({ node }) => node.share));
  return (
    <>
      <div className="banner">
        {measured ? <Timer aria-hidden /> : <TreeStructure aria-hidden />}
        <span>
          {measured
            ? `Query dijalankan dalam ${formatPrecise(execution ?? 0)} ms${planning === null ? "" : `, ditambah ${formatPrecise(planning)} ms untuk menyusun rencana`}.`
            : "Perkiraan server. Query belum dijalankan."}
        </span>
        {!measured && plan.canAnalyze && (
          <button
            type="button"
            className="bordered"
            title="Query dijalankan sampai selesai, tapi hasilnya tidak ditampilkan"
            onClick={() => void explain(tab.id, plan.statement)}
          >
            <Timer aria-hidden />
            Jalankan dan ukur
          </button>
        )}
      </div>
      <div className="plan" tabIndex={0} role="region" aria-label="Rencana query">
        <table>
          <thead>
            <tr>
              <th>Langkah</th>
              <th className="right">{measured ? "Porsi waktu" : "Porsi biaya"}</th>
              {measured && <th className="right">Waktu (ms)</th>}
              {measured && <th className="right">Baris</th>}
              <th className="right">Perkiraan baris</th>
              <th className="right">Biaya</th>
            </tr>
          </thead>
          <tbody>
            {steps.map(({ node, depth }, index) => (
              <tr key={index} className={node.share > 0 && node.share === heaviest ? "heaviest" : undefined}>
                <td style={{ paddingLeft: 12 + depth * 18 }}>
                  <span>{node.label}</span>
                  {node.loops === 0 && <small>Tidak dijalankan</small>}
                  {(node.loops ?? 0) > 1 && <small>Diulang {formatNumber(node.loops!)} kali</small>}
                  {node.details.map((detail, at) => (
                    <small key={at}>{detail}</small>
                  ))}
                  {node.misjudged && (
                    <small className="misjudged">
                      <Warning aria-hidden />
                      Perkiraan baris meleset {formatNumber(node.misjudged)} kali lipat
                    </small>
                  )}
                </td>
                <td className="share">
                  <div>
                    <span style={{ width: `${node.share * 100}%` }} />
                  </div>
                  {Math.round(node.share * 100)}%
                </td>
                {measured && <td className="right">{node.time === null ? "" : formatPrecise(node.time)}</td>}
                {measured && <td className="right">{node.actualRows === null ? "" : formatNumber(node.actualRows)}</td>}
                <td className="right">{node.rows === null ? "" : formatNumber(Math.round(node.rows))}</td>
                <td className="right">{node.cost === null ? "" : formatPrecise(node.cost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
