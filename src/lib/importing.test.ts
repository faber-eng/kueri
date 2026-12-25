import { expect, test } from "vitest";
import { fileColumns, guessMapping, missing, repeated, targetsOf } from "./importing";
import type { TableColumn } from "./types";

const column = (name: string, extra: Partial<TableColumn> = {}): TableColumn => ({
  name,
  typeName: "text",
  nullable: true,
  primaryKey: false,
  foreignKey: false,
  generated: false,
  hasDefault: false,
  ...extra,
});
const columns = [
  column("id", { nullable: false, hasDefault: true }),
  column("full_name", { nullable: false }),
  column("total", { generated: true }),
  column("note"),
];

test("judul dicocokkan tanpa membedakan huruf besar, spasi, dan garis bawah", () => {
  const rows = [["Full Name", "ID", "total", "lain", "id"]];
  expect(guessMapping(rows, true, columns)).toEqual(["full_name", "id", null, null, null]);
});

test("tanpa judul dipasangkan menurut urutan, melewati kolom yang dihitung server", () => {
  const rows = [["1", "a", "b", "c"]];
  expect(guessMapping(rows, false, columns)).toEqual(["id", "full_name", "note", null]);
  expect(fileColumns(rows, false)).toEqual(["Kolom 1", "Kolom 2", "Kolom 3", "Kolom 4"]);
  expect(fileColumns([["a", null]], true)).toEqual(["a", "Kolom 2"]);
});

test("pasangan yang bermasalah", () => {
  expect(repeated(["id", null, "id", null])).toEqual(["id"]);
  expect(missing(["note"], columns)).toEqual(["full_name"]);
  expect(targetsOf([null, "note"], [{ name: "note", typeName: "text", numeric: false }])).toEqual([
    { index: 1, column: { name: "note", typeName: "text", numeric: false } },
  ]);
});
