import { expect, test } from "vitest";
import { relatedRows } from "./related";
import type { ForeignKey, TableColumn } from "./types";

const column = (name: string, typeName = "integer"): TableColumn => ({
  name,
  typeName,
  nullable: true,
  primaryKey: false,
  foreignKey: false,
  generated: false,
  hasDefault: false,
});
const key = (from: string, columns: string[], to: string, targetColumns: string[]): ForeignKey => {
  const [schema, table] = from.split(".");
  const [targetSchema, targetTable] = to.split(".");
  return { name: `${table}_fk`, schema, table, columns, targetSchema, targetTable, targetColumns };
};

const columns = [column("id", "bigint"), column("order", "varchar(5)"), column("induk")];
const keys = [
  key("public.item", ["induk"], "public.item", ["id"]),
  key("public.item", ["order"], "arsip.Pesanan", ["kode"]),
  key("public.stok", ["item_id"], "public.item", ["id"]),
];

test("foreign key keluar dan masuk, termasuk yang menunjuk ke tabelnya sendiri", () => {
  const found = relatedRows("postgres", "public", "item", columns, ["9007199254740993", "it's", "3"], keys);
  expect(found.map(({ direction, schema, table, where }) => [direction, `${schema}.${table}`, where])).toEqual([
    ["keluar", "public.item", "id = 3"],
    ["keluar", "arsip.Pesanan", "kode = 'it''s'"],
    ["masuk", "public.item", "induk = 9007199254740993"],
    ["masuk", "public.stok", "item_id = 9007199254740993"],
  ]);
});

test("NULL tidak menunjuk ke mana-mana, juga kalau hanya sebagian kolomnya", () => {
  const pair = [key("public.item", ["order", "induk"], "public.lain", ["a", "b"])];
  expect(relatedRows("postgres", "public", "item", columns, ["1", "x", null], pair)).toEqual([]);
  expect(relatedRows("postgres", "public", "item", columns, ["1", "x", "2"], pair)[0].where).toBe("a = 'x' AND b = 2");
});

test("nama tabel di MySQL dibandingkan tanpa melihat huruf besar", () => {
  const mixed = [key("toko.stok", ["item_id"], "toko.item", ["id"])];
  expect(relatedRows("mysql", "toko", "Item", columns, ["1", null, null], mixed)).toHaveLength(1);
  expect(relatedRows("postgres", "toko", "Item", columns, ["1", null, null], mixed)).toHaveLength(0);
});
