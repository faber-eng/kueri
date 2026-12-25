import { expect, test } from "vitest";
import { layout, type Box } from "./erd";
import type { CatalogTable, ForeignKey } from "./types";

const table = (name: string, ...columns: string[]): CatalogTable => ({
  name,
  kind: "table",
  columns: ["id", ...columns].map((column) => ({
    name: column,
    typeName: "int",
    primaryKey: column === "id",
    foreignKey: column.endsWith("_id"),
  })),
});
const key = (from: string, to: string, targetSchema = "public"): ForeignKey => ({
  name: `${from}_${to}`,
  schema: "public",
  table: from,
  columns: [`${to}_id`],
  targetSchema,
  targetTable: to,
  targetColumns: ["id"],
});
const overlap = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const check = (boxes: Box[]) => {
  for (const a of boxes) for (const b of boxes) if (a !== b) expect(overlap(a, b), `${a.key} ${b.key}`).toBe(false);
};
const at = (boxes: Box[], name: string) => boxes.find((box) => box.name === name)!;

test("tabel yang ditunjuk ada di kiri, dan yang tanpa relasi di bawah", () => {
  const { boxes, lines } = layout(
    "public",
    [table("item", "orders_id", "product_id"), table("orders", "customer_id", "note"), table("customer"), table("product"), table("log")],
    [key("item", "orders"), key("item", "product"), key("orders", "customer")],
    false,
  );
  expect(at(boxes, "customer").x).toBeLessThan(at(boxes, "orders").x);
  expect(at(boxes, "orders").x).toBeLessThan(at(boxes, "item").x);
  expect(at(boxes, "log").y).toBeGreaterThan(Math.max(...["item", "orders", "product"].map((name) => at(boxes, name).y)));
  expect(lines).toHaveLength(3);
  expect(at(boxes, "orders")).toMatchObject({ hidden: 1 });
  expect(at(boxes, "orders").columns.map((column) => column.name)).toEqual(["id", "customer_id"]);
  check(boxes);
});

test("relasi melingkar, ke diri sendiri, dan ke schema lain", () => {
  const { boxes, lines } = layout(
    "public",
    [table("a", "b_id"), table("b", "a_id"), table("tree", "tree_id")],
    [key("a", "b"), key("b", "a"), key("tree", "tree"), key("a", "stok", "gudang")],
    true,
  );
  expect(lines).toHaveLength(4);
  expect(boxes.find((box) => box.external)).toMatchObject({ key: "gudang.stok", columns: [{ name: "id" }] });
  expect(lines.every((line) => !line.path.includes("NaN"))).toBe(true);
  check(boxes);
});

test("view tidak ikut, dan schema besar tetap cepat tanpa tumpang tindih", () => {
  const tables = Array.from({ length: 400 }, (_, i) => table(`t${i}`, `t${i >> 1}_id`));
  const keys = tables.slice(1, 300).map((_, i) => key(`t${i + 1}`, `t${(i + 1) >> 1}`));
  const started = performance.now();
  const { boxes } = layout("public", [...tables, { ...table("v"), kind: "view" }], keys, true);
  expect(performance.now() - started).toBeLessThan(500);
  expect(boxes).toHaveLength(400);
  check(boxes);
});

test("schema kosong", () => {
  expect(layout("public", [], [], false)).toMatchObject({ boxes: [], lines: [] });
});
