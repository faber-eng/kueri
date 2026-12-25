import { expect, test } from "vitest";
import { flatten, parsePlan } from "./plan";

const postgres = (plan: object, extra = {}) => JSON.stringify([{ Plan: plan, ...extra }]);

test("PostgreSQL: perkiraan saja", () => {
  const plan = parsePlan(
    postgres({
      "Node Type": "Hash Join",
      "Join Type": "Left",
      "Total Cost": 100,
      "Plan Rows": 10,
      "Hash Cond": "(o.customer_id = c.id)",
      Plans: [
        { "Node Type": "Seq Scan", "Relation Name": "orders", Alias: "o", "Total Cost": 70, "Plan Rows": 1300 },
        { "Node Type": "Index Scan", "Index Name": "c_pkey", "Relation Name": "customers", Alias: "customers", "Total Cost": 10, "Plan Rows": 1 },
      ],
    }),
    "postgres",
  );
  const nodes = flatten(plan.root);
  expect(nodes.map(({ node, depth }) => `${depth} ${node.label}`)).toEqual([
    "0 Hash Left Join",
    "1 Seq Scan di orders o",
    "1 Index Scan memakai c_pkey di customers",
  ]);
  expect(nodes[0].node.details).toEqual(["Join: (o.customer_id = c.id)"]);
  expect(nodes.map(({ node }) => node.share)).toEqual([0.2, 0.7, 0.1]);
  expect(plan).toMatchObject({ measured: false, execution: null });
});

test("PostgreSQL: waktu dari pengulangan dan proses paralel", () => {
  const scan = { "Node Type": "Seq Scan", "Relation Name": "t", "Plan Rows": 100, "Actual Total Time": 30, "Actual Rows": 5000, "Actual Loops": 3 };
  const gather = { "Node Type": "Gather", "Workers Launched": 2, "Plan Rows": 15000, "Actual Total Time": 40, "Actual Rows": 15000, "Actual Loops": 1, Plans: [scan] };
  const { root, execution } = parsePlan(postgres(gather, { "Planning Time": 1, "Execution Time": 41 }), "postgres");
  // Tiga proses berjalan bersamaan selama 30 ms, bukan 90 ms.
  expect(root.children[0].time).toBe(30);
  expect(root.children[0].actualRows).toBe(15000);
  expect(root.children[0].misjudged).toBe(50);
  expect(root.misjudged).toBeNull();
  expect(root.share).toBeCloseTo(0.25);
  expect(execution).toBe(41);
});

test("MySQL: pohon dari teks", () => {
  const { root, measured, execution } = parsePlan(
    `-> Limit: 5 row(s)  (actual time=1.28..1.28 rows=5 loops=1)
    -> Nested loop inner join  (cost=58256 rows=1.88e+6) (actual time=0.612..1.13 rows=1300 loops=1)
        -> Table scan on c  (cost=5 rows=40) (actual time=0.43..0.433 rows=40 loops=1)
        -> Filter: (o.note = 'a
b')  (cost=4.5..4.53 rows=10.8) (actual time=0.0102..0.02 rows=32.5 loops=40)
            -> Index lookup on o using x (id=c.id)  (never executed)
`,
    "mysql",
  );
  const nodes = flatten(root).map(({ node }) => node);
  expect(nodes.map((node) => node.label)).toEqual([
    "Limit",
    "Nested loop inner join",
    "Table scan on c",
    "Filter",
    "Index lookup on o using x (id=c.id)",
  ]);
  expect(nodes[1]).toMatchObject({ cost: 58256, rows: 1.88e6, actualRows: 1300, misjudged: null });
  expect(nodes[4]).toMatchObject({ loops: 0, time: 0 });
  expect([measured, execution]).toEqual([true, 1.28]);
});

test("MySQL: filter dengan baris baru tetap terbaca biayanya", () => {
  const { root } = parsePlan("-> Filter: (t.a = 'x')  (cost=12.5 rows=3)\n    -> Table scan on t  (cost=10 rows=30)\n", "mysql");
  expect(root).toMatchObject({ label: "Filter", details: ["(t.a = 'x')"], cost: 12.5, rows: 3 });
  expect(root.children[0].share).toBe(0.8);
});

test("langkah yang dihentikan LIMIT tidak dianggap meleset, kecuali yang tetap membaca semuanya", () => {
  const step = (label: string, estimate: number, rows: number) =>
    `-> ${label}  (cost=1 rows=${estimate}) (actual time=1..1 rows=${rows} loops=1)`;
  const { root } = parsePlan(
    [step("Limit: 5 row(s)", 5, 5), "    " + step("Sort: n", 5000, 5), "        " + step("Table scan on t", 100, 9000)].join("\n"),
    "mysql",
  );
  expect(flatten(root).map(({ node }) => node.misjudged)).toEqual([null, null, 90]);
});
