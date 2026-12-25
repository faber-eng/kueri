import { describe, expect, it } from "vitest";
import { qualifiedName, splitStatements, statementAt } from "./sql";

const texts = (sql: string) => splitStatements(sql).map((statement) => statement.sql);

describe("splitStatements", () => {
  it("memecah per titik koma dan membuang bagian kosong", () => {
    expect(texts("SELECT 1;\n\n;SELECT 2")).toEqual(["SELECT 1", "SELECT 2"]);
  });

  it("mengabaikan titik koma di string, identifier, dan komentar", () => {
    const sql = `SELECT 'a;''b', "x;y" -- c;d\n, 1 /* e; /* f; */ g; */ FROM t`;
    expect(texts(`${sql};`)).toEqual([sql]);
  });

  it("mengenali backslash hanya di string E", () => {
    expect(texts(String.raw`SELECT E'a\';b'; SELECT 2`)).toHaveLength(2);
    expect(texts(String.raw`SELECT 'a\'; SELECT 2`)).toHaveLength(2);
  });

  it("mengabaikan isi dollar quote", () => {
    const body = "DO $x$ BEGIN PERFORM 1; PERFORM '$$'; END $x$";
    expect(texts(`${body}; SELECT $1`)).toEqual([body, "SELECT $1"]);
  });

  it("tidak menganggap komentar sebagai statement", () => {
    expect(texts("SELECT 1;\n-- selesai\n")).toEqual(["SELECT 1"]);
    expect(texts("-- a\n/* b */")).toEqual([]);
  });

  it("tetap selesai kalau string belum ditutup", () => {
    expect(texts("SELECT 'abc; SELECT 2")).toEqual(["SELECT 'abc; SELECT 2"]);
  });
});

describe("statementAt", () => {
  const sql = "SELECT 1;\n\nSELECT 2;\n";
  it("memilih statement di posisi kursor", () => {
    expect(statementAt(sql, 0)?.sql).toBe("SELECT 1");
    expect(statementAt(sql, 9)?.sql).toBe("SELECT 1");
    expect(statementAt(sql, 10)?.sql).toBe("SELECT 2");
    expect(statementAt(sql, sql.length)?.sql).toBe("SELECT 2");
    expect(statementAt("  ", 1)).toBeNull();
  });

  it("menyimpan posisi asli supaya letak error bisa dihitung", () => {
    const found = statementAt(sql, 15)!;
    expect(sql.slice(found.from, found.to)).toBe("SELECT 2;");
  });
});

it("memberi tanda kutip hanya kalau perlu", () => {
  expect(qualifiedName("public", "orders")).toBe("orders");
  expect(qualifiedName("public", "order")).toBe('"order"');
  expect(qualifiedName("gudang", 'Stok "A"')).toBe('gudang."Stok ""A"""');
});
