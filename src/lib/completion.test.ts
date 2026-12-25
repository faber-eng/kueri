import { describe, expect, it } from "vitest";
import { suggest, type Catalog } from "./completion";
import type { CatalogTable, Engine } from "./types";

const table = (name: string, columns: string, kind: CatalogTable["kind"] = "table"): CatalogTable => ({
  name,
  kind,
  columns: columns.split(" ").map((item) => ({
    name: item.replace(/[*>]/, ""),
    typeName: "int",
    primaryKey: item.startsWith("*"),
    foreignKey: item.startsWith(">"),
  })),
});
const tables: Record<string, CatalogTable[]> = {
  utama: [table("customers", "*id nama kota"), table("orders", "*id >customer_id total"), table("Aneh", "Kolom order")],
  gudang: [table("stok", "*kode jumlah")],
};
const catalog: Catalog = {
  defaultSchema: "utama",
  schemas: () => Object.keys(tables),
  tables: (schema) => tables[schema] ?? [],
};

/** Tanda | adalah kursor. Keyword dibuang supaya hasilnya mudah dibaca. */
function run(sql: string, engine: Engine = "postgres", source = catalog) {
  return suggest(sql.replace("|", ""), sql.indexOf("|"), engine, source);
}
const names = (sql: string, engine?: Engine, source?: Catalog) =>
  (run(sql, engine, source)?.items ?? []).filter((item) => item.type !== "keyword").map((item) => item.insert);
const keywords = (sql: string, engine?: Engine) =>
  (run(sql, engine)?.items ?? []).filter((item) => item.type === "keyword").map((item) => item.insert);

const CUSTOMERS = ["id", "nama", "kota"];
const ORDERS = ["id", "customer_id", "total"];
const TABLES = ["customers", "orders", '"Aneh"', "utama", "gudang"];

describe("nama tabel", () => {
  it.each([
    "SELECT * FROM |",
    "SELECT * FROM cu|",
    "SELECT * FROM orders o JOIN |",
    "SELECT * FROM orders o, |",
    "SELECT * FROM orders o JOIN customers c ON c.id = o.customer_id, |",
    "UPDATE |",
    "INSERT INTO |",
    "DELETE FROM |",
    "DELETE FROM orders USING |",
    "TRUNCATE |",
    "DROP TABLE IF EXISTS |",
    "ALTER TABLE |",
    "CREATE INDEX i ON |",
    "SELECT 1; SELECT * FROM |",
    "SELECT * FROM | WHERE id = 1",
    "EXPLAIN ANALYZE SELECT * FROM |",
  ])("%s", (sql) => expect(names(sql)).toEqual(TABLES));

  it("isi schema setelah titik", () => {
    expect(names("SELECT * FROM gudang.|")).toEqual(["stok"]);
    expect(names("SELECT * FROM gudang.| WHERE x = 1")).toEqual(["stok"]);
    expect(names("SELECT * FROM salah.|")).toEqual([]);
  });
  it("CTE ikut ditawarkan", () => {
    expect(names("WITH baru AS (SELECT 1) SELECT * FROM |")[0]).toBe("baru");
  });
  it("FROM di dalam fungsi bukan tabel", () => {
    expect(names("SELECT extract(year FROM |) FROM orders")).toEqual([...ORDERS, "orders"]);
    expect(names("SELECT * FROM orders WHERE total IS DISTINCT FROM |")).toEqual([...ORDERS, "orders"]);
  });
});

describe("kolom", () => {
  it.each([
    ["SELECT o.| FROM orders o", ORDERS],
    ["SELECT o.to| FROM orders AS o", ORDERS],
    ["SELECT O.| FROM orders o", ORDERS],
    ["SELECT orders.| FROM orders", ORDERS],
    ["SELECT * FROM orders o JOIN customers c ON c.|", CUSTOMERS],
    ["SELECT * FROM orders o JOIN customers c ON c.| WHERE o.id = 1", CUSTOMERS],
    ["SELECT s.| FROM gudang.stok s", ["kode", "jumlah"]],
    ["SELECT customers.|", CUSTOMERS],
    ["SELECT * FROM (orders o JOIN customers c ON c.|)", CUSTOMERS],
    ["UPDATE orders o SET total = o.|", ORDERS],
    ["DELETE FROM orders o USING customers c WHERE c.|", CUSTOMERS],
    ["SELECT * FROM orders o WHERE EXISTS (SELECT 1 FROM customers c WHERE c.id = o.|)", ORDERS],
    ["SELECT x.| FROM orders o", []],
    ["SELECT a.| FROM orders a UNION SELECT 1 FROM customers a", ORDERS],
    ["SELECT 1 FROM orders a UNION SELECT a.| FROM customers a", CUSTOMERS],
  ])("%s", (sql, expected) => expect(names(sql)).toEqual(expected));

  it("tanpa alias, kolom muncul sebelum nama tabel", () => {
    expect(names("SELECT | FROM orders")).toEqual([...ORDERS, "orders"]);
    expect(names("INSERT INTO orders (|")).toEqual([...ORDERS, "orders"]);
    expect(names("INSERT INTO orders (id) VALUES (|")).toEqual([]);
    expect(names("INSERT INTO orders (id) SELECT | FROM customers")).toEqual([...CUSTOMERS, "customers"]);
  });
  it("kolom yang ada di dua tabel ditulis lengkap", () => {
    const sql = "SELECT * FROM orders o JOIN customers c ON true WHERE |";
    expect(names(sql)).toEqual(["o.id", "customer_id", "total", "c.id", "nama", "kota", "o", "c"]);
    expect(names("SELECT * FROM orders o JOIN customers c USING (|)")).toContain("id");
  });
  it("SET di PostgreSQL hanya menerima kolom tabel yang di-update", () => {
    expect(names("UPDATE orders SET | FROM customers c")).toEqual([...ORDERS, "orders"]);
    expect(names("UPDATE orders SET total = 1, | FROM customers c")).toEqual([...ORDERS, "orders"]);
  });
  it("subquery dan CTE", () => {
    expect(names("SELECT x.| FROM (SELECT id, total AS jumlah, count(*) n, total + 1 FROM orders) x")).toEqual(["id", "jumlah", "n"]);
    expect(names("SELECT x.| FROM (SELECT * FROM orders) x")).toEqual(ORDERS);
    expect(names("SELECT x.| FROM (SELECT DISTINCT o.*, c.nama FROM orders o, customers c) x")).toEqual([...ORDERS, "nama"]);
    expect(names("WITH b AS (SELECT nama FROM customers) SELECT b.| FROM b")).toEqual(["nama"]);
    expect(names("WITH a AS (SELECT 1 x), b (p, q) AS (SELECT * FROM a) SELECT b.| FROM b")).toEqual(["p", "q"]);
    expect(names("WITH RECURSIVE t AS (SELECT id FROM orders UNION ALL SELECT t.| FROM t) SELECT 1")).toEqual(["id"]);
    expect(names("WITH RECURSIVE t AS (SELECT * FROM t) SELECT t.| FROM t")).toEqual([]);
  });
  it("subquery di FROM tidak melihat tabel di luarnya", () => {
    expect(names("SELECT * FROM orders o JOIN (SELECT | FROM customers) x ON true")).toEqual([...CUSTOMERS, "customers"]);
  });
});

describe("tanda kutip", () => {
  it("nama yang butuh kutip ditulis dengan kutip", () => {
    expect(names('SELECT a.| FROM "Aneh" a')).toEqual(['"Kolom"', '"order"']);
    expect(names("SELECT a.| FROM Aneh a")).toEqual([]);
    expect(names("SELECT a.| FROM aneh a", "mysql")).toEqual(["Kolom", "`order`"]);
  });
  it("kutip yang belum ditutup tidak menelan sisa query", () => {
    const result = run('SELECT a."Ko| FROM "Aneh" a')!;
    expect(result.items.map((item) => item.insert)).toEqual(['Kolom"', 'order"']);
    expect([result.from, result.to]).toEqual([10, 12]);
    expect(run('SELECT a."Ko|" FROM "Aneh" a')!.to).toBe(13);
  });
});

describe("tidak menyarankan apa pun", () => {
  it.each([
    "SELECT 'cu|' FROM orders",
    "SELECT 'cu|",
    "SELECT 1 -- cu|",
    "SELECT 1 /* cu| */",
    "SELECT total AS t| FROM orders",
    "SELECT * FROM orders o|",
    "SELECT 12|",
    'SELECT * FROM "Aneh"|',
    "SELECT total::nu| FROM orders",
  ])("%s", (sql) => expect(run(sql)).toBeNull());
});

describe("keyword", () => {
  it("mengikuti huruf yang diketik", () => {
    expect(keywords("sel|")).toEqual(["select"]);
    expect(keywords("SEL|")).toEqual(["SELECT"]);
    expect(keywords("SELECT * FROM orders WH|")).toEqual(["WHERE", "WHEN"]);
    expect(keywords("SELECT 1; up|")).toEqual(["update"]);
    expect(keywords("SELECT * FROM (sel|")).toEqual(["select"]);
  });
  it("sesuai database-nya", () => {
    expect(keywords("SELECT * FROM orders WHERE nama il|")).toEqual(["ilike"]);
    expect(keywords("SELECT * FROM orders WHERE nama il|", "mysql")).toEqual([]);
  });
  it("yang sudah lengkap ditandai", () => {
    expect(run("SELECT * FROM orders|")!.exact).toBe(true);
    expect(run("SELECT * FROM order|")!.exact).toBe(false);
  });
});

it("USE mengganti database bawaan di MySQL", () => {
  const empty = { ...catalog, defaultSchema: "" };
  expect(names("SELECT * FROM |", "mysql", empty)).toEqual(["utama", "gudang"]);
  expect(names("USE gudang;\nSELECT * FROM |", "mysql", empty)).toEqual(["stok", "utama", "gudang"]);
});

it("cepat untuk query panjang", () => {
  const sql = `SELECT ${"a.id + (1), ".repeat(5000)} a.| FROM orders a`;
  const started = performance.now();
  expect(names(sql)).toEqual(ORDERS);
  expect(performance.now() - started).toBeLessThan(200);
});
