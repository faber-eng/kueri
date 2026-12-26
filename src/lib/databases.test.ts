import { expect, test } from "vitest";
import { choiceAfterEdit, chosenDatabases, homeDatabase, shownDatabases, toChoice, toDatabase } from "./databases";

const pg = { engine: "postgres" as const, database: "toko", databases: null };
const my = { engine: "mysql" as const, database: "toko", databases: null };
const all = ["gudang", "postgres", "toko"];

test("bawaannya hanya database koneksi di PostgreSQL, dan semuanya di MySQL", () => {
  expect(shownDatabases(pg, all)).toEqual(["toko"]);
  expect(shownDatabases(my, all)).toEqual(all);
});

test("yang tampil hanya yang dicentang dan masih ada di server", () => {
  expect(shownDatabases({ ...pg, databases: ["gudang", "sudah_dihapus"] }, all)).toEqual(["gudang"]);
  expect(shownDatabases({ ...my, databases: ["toko"] }, all)).toEqual(["toko"]);
});

test("pilihan yang sama dengan bawaan disimpan sebagai bawaan", () => {
  expect(toChoice(pg, all, ["toko"])).toBeNull();
  expect(toChoice(pg, all, all)).toEqual(all);
  // Supaya database MySQL yang baru dibuat ikut tampil.
  expect(toChoice(my, all, all)).toBeNull();
  expect(toChoice(my, all, ["toko"])).toEqual(["toko"]);
});

test("console baru dibuka di database yang tampil", () => {
  expect(homeDatabase(pg)).toBe("");
  expect(homeDatabase({ ...pg, databases: ["gudang", "toko"] })).toBe("");
  expect(homeDatabase({ ...pg, databases: ["gudang"] })).toBe("gudang");
  expect(homeDatabase({ ...my, databases: ["gudang"] })).toBe("");
  expect(toDatabase(pg, "toko")).toBe("");
  expect(toDatabase(pg, "gudang")).toBe("gudang");
});

test("mengedit koneksi mempertahankan pilihan yang masih berlaku", () => {
  const before = { ...pg, databases: ["gudang", "toko"] };
  expect(choiceAfterEdit(before, before)).toEqual(["gudang", "toko"]);
  expect(choiceAfterEdit(before, { ...before, database: "arsip" })).toEqual(["arsip", "gudang", "toko"]);
  expect(choiceAfterEdit(before, { ...before, engine: "mysql" })).toBeNull();
  // Yang sengaja disembunyikan tidak muncul lagi hanya karena koneksinya diedit.
  const hidden = { ...pg, databases: ["gudang"] };
  expect(choiceAfterEdit(hidden, hidden)).toEqual(["gudang"]);
  expect(chosenDatabases({ ...pg, databases: choiceAfterEdit(pg, { ...pg, database: "arsip" }), database: "arsip" })).toEqual(["arsip"]);
});
