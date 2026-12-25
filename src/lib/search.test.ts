import { expect, test } from "vitest";
import { score, search } from "./search";

const find = (query: string, labels: string[]) =>
  search(query, labels.map((label) => ({ label, bonus: 0 })), 10).map((item) => item.label);

test("yang paling persis ada di atas", () => {
  expect(find("order", ["reorder", "order_items", "purchase_order", "order", "customers"])).toEqual([
    "order",
    "order_items",
    "purchase_order",
    "reorder",
  ]);
});

test("singkatan dari awal tiap potongan nama", () => {
  expect(find("oi", ["point", "order_items"])).toEqual(["order_items", "point"]);
  expect(find("oi", ["order_items", "customers"])).toEqual(["order_items"]);
});

test("semua kata harus cocok, boleh di keterangan", () => {
  expect(score("gudang stok", "stok", "gudang · lokal")).toBeGreaterThan(0);
  expect(score("gudang stok", "stok", "public · lokal")).toBe(0);
  expect(score("  ", "stok")).toBe(0);
});

test("jumlahnya dibatasi", () => {
  expect(search("a", Array.from({ length: 30 }, (_, i) => ({ label: `a${i}`, bonus: 0 })), 5)).toHaveLength(5);
});
