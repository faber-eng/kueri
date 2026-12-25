import type { Engine } from "./types";

/** Satu langkah di rencana query. Bentuknya sama untuk PostgreSQL dan MySQL. */
export interface PlanNode {
  label: string;
  /** Keterangan seperti filter, kunci join, dan urutan. */
  details: string[];
  /** Perkiraan server, sudah termasuk langkah di bawahnya. */
  cost: number | null;
  rows: number | null;
  /** Hanya ada setelah query-nya diukur. Jumlah dari semua pengulangan. */
  actualRows: number | null;
  /** Milidetik, sudah termasuk langkah di bawahnya. */
  time: number | null;
  loops: number | null;
  /** Bagian langkah ini saja, 0 sampai 1. Dari waktu kalau sudah diukur, selain itu dari biaya. */
  share: number;
  /** Seberapa jauh perkiraan barisnya meleset, misalnya 40 berarti 40 kali lipat. null kalau masih wajar. */
  misjudged: number | null;
  children: PlanNode[];
}

export interface Plan {
  root: PlanNode;
  measured: boolean;
  /** Waktu total, dalam milidetik. */
  planning: number | null;
  execution: number | null;
}

export function parsePlan(text: string, engine: Engine): Plan {
  const plan = engine === "postgres" ? fromPostgres(text) : fromMysql(text);
  addShares(plan.root, plan.measured);
  markMisjudged(plan.root, false);
  return plan;
}

type Draft = Omit<PlanNode, "share" | "misjudged">;
const finish = (draft: Draft): PlanNode => ({ ...draft, share: 0, misjudged: null });

/** Langkah yang harus membaca semua masukannya dulu, walaupun hasilnya hanya diambil sebagian. */
const READS_ALL = /sort|aggregate|hash|materialize|temporary/i;

/**
 * Selisih kecil atau jumlah baris yang sedikit tidak mengubah pilihan server, jadi tidak ditandai.
 * Begitu juga langkah yang memang dihentikan lebih awal oleh LIMIT di atasnya.
 */
function markMisjudged(node: PlanNode, limited: boolean) {
  const { rows, actualRows, loops, label } = node;
  if (rows !== null && actualRows !== null && loops) {
    const actual = actualRows / loops;
    const factor = Math.max(rows, 1) / Math.max(actual, 1);
    const off = Math.round(Math.max(factor, 1 / factor));
    if (Math.max(rows, actual) >= 100 && off >= 10 && !(limited && factor > 1)) node.misjudged = off;
  }
  const stopsEarly = /^limit/i.test(label) || (limited && !READS_ALL.test(label));
  for (const child of node.children) markMisjudged(child, stopsEarly);
}

function addShares(root: PlanNode, measured: boolean) {
  const all = flatten(root).map(({ node }) => node);
  const value = (node: PlanNode) => (measured ? node.time : node.cost) ?? 0;
  // LIMIT berhenti lebih awal, jadi biayanya bisa lebih kecil daripada langkah di bawahnya.
  const own = all.map((node) => Math.max(0, value(node) - node.children.reduce((sum, child) => sum + value(child), 0)));
  const total = own.reduce((sum, part) => sum + part, 0);
  all.forEach((node, i) => (node.share = total ? own[i] / total : 0));
}

export function flatten(node: PlanNode, depth = 0): { node: PlanNode; depth: number }[] {
  return [{ node, depth }, ...node.children.flatMap((child) => flatten(child, depth + 1))];
}

/* ---------- PostgreSQL: EXPLAIN (FORMAT JSON) ---------- */

type Json = Record<string, unknown>;
const text = (value: unknown) => (Array.isArray(value) ? value.join(", ") : String(value));

/** Keterangan yang ditampilkan, dengan urutan ini. Yang lain jarang membantu. */
const DETAILS: [string, string][] = [
  ["Index Cond", "Index"],
  ["Recheck Cond", "Periksa ulang"],
  ["Hash Cond", "Join"],
  ["Merge Cond", "Join"],
  ["Join Filter", "Filter join"],
  ["Filter", "Filter"],
  ["One-Time Filter", "Filter"],
  ["Sort Key", "Urut"],
  ["Presorted Key", "Sudah urut"],
  ["Group Key", "Kelompok"],
  ["Cache Key", "Kunci cache"],
];

function fromPostgres(source: string): Plan {
  const top = (JSON.parse(source) as Json[])[0];
  const execution = top["Execution Time"] as number | undefined;
  return {
    root: postgresNode(top.Plan as Json, 1),
    measured: execution !== undefined,
    planning: (top["Planning Time"] as number | undefined) ?? null,
    execution: execution ?? null,
  };
}

/** `processes` adalah jumlah proses yang mengerjakan langkah ini bersamaan. */
function postgresNode(json: Json, processes: number): PlanNode {
  const number = (key: string) => (typeof json[key] === "number" ? (json[key] as number) : null);
  const type = String(json["Node Type"]);
  const join = json["Join Type"];
  let label = type === "ModifyTable" ? String(json.Operation) : type;
  if (join && join !== "Inner") label = label.replace(/ Join$|$/, ` ${join} Join`);
  if (json.Strategy === "Hashed") label = `Hash ${label}`;
  const index = json["Index Name"];
  if (index) label += ` memakai ${index}`;
  const target = json["Relation Name"] ?? json["CTE Name"] ?? json["Function Name"];
  const alias = json.Alias;
  if (target) label += ` di ${target}${alias && alias !== target ? ` ${alias}` : ""}`;

  const details = DETAILS.flatMap(([key, name]) => (json[key] === undefined ? [] : [`${name}: ${text(json[key])}`]));
  if (json["Subplan Name"]) details.unshift(String(json["Subplan Name"]));
  const loops = number("Actual Loops");
  const removed = (number("Rows Removed by Filter") ?? 0) * (loops ?? 1);
  if (removed) details.push(`Dibuang filter: ${Math.round(removed)} baris`);
  if (json["Sort Method"]) {
    details.push(`${json["Sort Method"]}, ${json["Sort Space Used"]} kB di ${json["Sort Space Type"] === "Disk" ? "disk" : "memori"}`);
  }
  if ((number("Hash Batches") ?? 1) > 1) details.push(`Tidak muat di memori: ${json["Hash Batches"]} bagian lewat disk`);
  if (number("Shared Read Blocks")) details.push(`Dibaca dari luar cache: ${json["Shared Read Blocks"]} blok`);
  const workers = number("Workers Launched") ?? number("Workers Planned");
  if (workers !== null) details.push(`${workers} worker paralel`);

  // Loops menghitung semua proses, padahal mereka berjalan bersamaan.
  const below = processes * ((number("Workers Launched") ?? 0) + 1);
  const each = number("Actual Total Time");
  const perLoop = number("Actual Rows");
  return finish({
    label,
    details,
    cost: number("Total Cost"),
    rows: number("Plan Rows"),
    actualRows: perLoop === null || loops === null ? null : Math.round(perLoop * loops),
    time: each === null || loops === null ? null : (each * loops) / Math.min(processes, Math.max(loops, 1)),
    loops,
    children: ((json.Plans as Json[] | undefined) ?? []).map((child) => postgresNode(child, below)),
  });
}

/* ---------- MySQL: EXPLAIN FORMAT=TREE dan EXPLAIN ANALYZE ---------- */

const COST = /\s*\(cost=(?:[\d.e+-]+\.\.)?([\d.e+-]+?)(?: rows=([\d.e+-]+))?\)/;
const ACTUAL = /\s*\(actual time=[\d.e+-]+?\.\.([\d.e+-]+) rows=([\d.e+-]+) loops=(\d+)\)/;

function fromMysql(source: string): Plan {
  const roots: PlanNode[] = [];
  const open: { indent: number; node: PlanNode }[] = [];
  let measured = false;
  for (const line of source.split("\n")) {
    const start = /^(\s*)-> /.exec(line);
    if (!start) {
      // Teks di dalam filter bisa berisi baris baru.
      if (line.trim()) open.at(-1)?.node.details.push(line.trim());
      continue;
    }
    let rest = line.slice(start[0].length);
    const cost = COST.exec(rest);
    const actual = ACTUAL.exec(rest);
    const never = rest.includes("(never executed)");
    rest = rest.replace(ACTUAL, "").replace(COST, "").replace(/\s*\(never executed\)/, "");
    if (actual || never) measured = true;
    const loops = actual ? Number(actual[3]) : never ? 0 : null;
    const split = rest.indexOf(": ");
    const node = finish({
      label: split < 0 ? rest : rest.slice(0, split),
      details: split < 0 ? [] : [rest.slice(split + 2)],
      cost: cost ? Number(cost[1]) : null,
      rows: cost?.[2] ? Number(cost[2]) : null,
      actualRows: actual ? Math.round(Number(actual[2]) * loops!) : never ? 0 : null,
      time: actual ? Number(actual[1]) * loops! : never ? 0 : null,
      loops,
      children: [],
    });
    const indent = start[1].length;
    while (open.length && open.at(-1)!.indent >= indent) open.pop();
    (open.at(-1)?.node.children ?? roots).push(node);
    open.push({ indent, node });
  }
  if (!roots.length) throw new Error("Rencana dari server kosong.");
  const root =
    roots.length === 1
      ? roots[0]
      : finish({ label: "Query", details: [], cost: null, rows: null, actualRows: null, time: null, loops: null, children: roots });
  return { root, measured, planning: null, execution: measured ? root.time : null };
}
