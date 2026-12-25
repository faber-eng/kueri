import { describe, expect, it } from "vitest";
import {
  NO_CHANGES,
  changeStatements,
  countChanges,
  literal,
  nextOrder,
  pageQuery,
  rowKey,
  toggleDelete,
  withInsertValue,
  withUpdate,
} from "./table";
import type { Connection, Engine, TableColumn } from "./types";

const column = (name: string, typeName: string, primaryKey = false): TableColumn => ({
  name,
  typeName,
  primaryKey,
  nullable: !primaryKey,
  foreignKey: false,
  generated: false,
  hasDefault: false,
});
const columns = [column("id", "bigint", true), column("name", "text"), column("Total", "numeric(12,2)")];
const connection = (engine: Engine) => ({ engine, database: "toko" }) as Connection;
const sql = (changes = NO_CHANGES, engine: Engine = "postgres") =>
  changeStatements(engine, "public", "orders", columns, changes).map((change) => change.sql);

describe("literal", () => {
  it("menulis nilai sesuai tipenya", () => {
    expect(literal(null, "text", "postgres")).toBe("NULL");
    expect(literal("", "text", "postgres")).toBe("''");
    expect(literal("9007199254740993", "bigint unsigned", "mysql")).toBe("9007199254740993");
    expect(literal("1.50", "numeric(12,2)", "postgres")).toBe("1.50");
    expect(literal("0.1", "real", "postgres")).toBe("'0.1'");
    expect(literal("{1,2}", "integer[]", "postgres")).toBe("'{1,2}'");
    expect(literal("101", "bit(3)", "postgres")).toBe("'101'");
    expect(literal("5", "bit(3)", "mysql")).toBe("5");
    expect(literal("0xff00", "varbinary(8)", "mysql")).toBe("0xff00");
    expect(literal("0xff00", "varchar(8)", "mysql")).toBe("'0xff00'");
  });

  it("tidak bisa ditembus kutip atau backslash", () => {
    expect(literal("1; DROP TABLE t", "bigint", "postgres")).toBe("'1; DROP TABLE t'");
    expect(literal("it's \\", "text", "postgres")).toBe("'it''s \\'");
    expect(literal("\\' OR 1=1", "text", "mysql")).toBe("'\\\\'' OR 1=1'");
  });
});

describe("changes", () => {
  const key = rowKey(["7", "lama", null], columns)!;

  it("melupakan perubahan yang kembali ke nilai semula", () => {
    const changed = withUpdate(NO_CHANGES, key, "name", "baru", "lama");
    expect(countChanges(changed)).toBe(1);
    expect(withUpdate(changed, key, "name", "lama", "lama")).toEqual(NO_CHANGES);
  });

  it("menghitung baris yang diubah lalu dihapus sebagai satu", () => {
    const changed = toggleDelete(withUpdate(NO_CHANGES, key, "name", "baru", "lama"), key);
    expect(countChanges(changed)).toBe(1);
    expect(sql(changed)).toEqual(["DELETE FROM public.orders WHERE id = 7"]);
    expect(countChanges(toggleDelete(changed, key))).toBe(1);
  });

  it("membuat SQL dengan urutan hapus, ubah, tambah", () => {
    let changes = { ...NO_CHANGES, inserts: [{ id: 2, values: {} }, { id: 1, values: {} }] };
    changes = withInsertValue(changes, 1, "name", "a") as typeof changes;
    const all = toggleDelete(withUpdate(changes, key, "Total", null, "1"), JSON.stringify(["9"]));
    expect(sql(all)).toEqual([
      "DELETE FROM public.orders WHERE id = 9",
      'UPDATE public.orders SET "Total" = NULL WHERE id = 7',
      "INSERT INTO public.orders (name) VALUES ('a')",
      "INSERT INTO public.orders DEFAULT VALUES",
    ]);
    expect(sql(all, "mysql").at(-1)).toBe("INSERT INTO public.orders () VALUES ()");
  });

  it("memakai semua kolom primary key", () => {
    const pair = [column("a", "int", true), column("b", "varchar(9)", true)];
    const changes = toggleDelete(NO_CHANGES, rowKey(["1", "x"], pair)!);
    expect(changeStatements("mysql", "toko", "order", pair, changes)[0].sql).toBe(
      "DELETE FROM toko.`order` WHERE a = 1 AND b = 'x'",
    );
  });
});

describe("pageQuery", () => {
  const query = (where: string, order: string, page = 0) =>
    pageQuery(connection("postgres"), "public", "orders", columns, { where, order, page });

  it("selalu mengurutkan sampai primary key", () => {
    expect(query("", "")).toBe('SELECT id, name, "Total" FROM public.orders ORDER BY id LIMIT 101 OFFSET 0');
    expect(query("name = 'a;b' -- catatan", "name DESC;", 2)).toBe(
      'SELECT id, name, "Total" FROM public.orders WHERE (name = \'a;b\' -- catatan\n)' +
        " ORDER BY name DESC\n, id LIMIT 101 OFFSET 200",
    );
  });

  it("menolak filter yang berisi statement lain", () => {
    expect(() => query("true); DELETE FROM orders; SELECT (1", "")).toThrow("satu ekspresi");
  });

  it("mengganti urutan lewat judul kolom", () => {
    const steps = ["", "", ""].reduce<string[]>((all) => [...all, nextOrder(all.at(-1) ?? "", "Total", "postgres")], []);
    expect(steps).toEqual(['"Total"', '"Total" DESC', ""]);
  });
});
