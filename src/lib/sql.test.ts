import { describe, expect, it } from "vitest";
import { qualifiedName } from "./engines";
import { missingWhere, splitStatements, statementAt, appendStatement, historyBlocker } from "./sql";
import type { Connection, Engine } from "./types";

const texts = (sql: string, engine: Engine = "postgres") => splitStatements(sql, engine).map((statement) => statement.sql);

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

describe("splitStatements di MySQL", () => {
  it("mengenali backslash dan backtick", () => {
    expect(texts(String.raw`SELECT 'it\'s; a', "x\";y"; SELECT 2`, "mysql")).toHaveLength(2);
    expect(texts("SELECT `a;b` FROM t; SELECT 2", "mysql")).toEqual(["SELECT `a;b` FROM t", "SELECT 2"]);
  });

  it("membedakan komentar dari operator minus", () => {
    expect(texts("SELECT 5--1; # a;b\n-- c;d\nSELECT 2", "mysql")).toEqual(["SELECT 5--1", "# a;b\n-- c;d\nSELECT 2"]);
    expect(texts("/* a /* b */ SELECT 1; SELECT 2", "mysql")).toHaveLength(2);
    expect(texts("/*!40101 SET NAMES utf8mb4 */; SELECT $$;", "mysql")).toHaveLength(2);
  });

  it("mengikuti DELIMITER", () => {
    const body = "CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END";
    const sql = `SELECT 0;\n-- buat\nDELIMITER //\n${body} //\ndelimiter ;\nCALL p();`;
    expect(texts(sql, "mysql")).toEqual(["SELECT 0", body, "CALL p()"]);
  });
});

describe("statementAt", () => {
  const sql = "SELECT 1;\n\nSELECT 2;\n";
  it("memilih statement di posisi kursor", () => {
    expect(statementAt(sql, 0, "postgres")?.sql).toBe("SELECT 1");
    expect(statementAt(sql, 9, "postgres")?.sql).toBe("SELECT 1");
    expect(statementAt(sql, 10, "postgres")?.sql).toBe("SELECT 2");
    expect(statementAt(sql, sql.length, "postgres")?.sql).toBe("SELECT 2");
    expect(statementAt("  ", 1, "postgres")).toBeNull();
  });

  it("menyimpan posisi asli supaya letak error bisa dihitung", () => {
    const found = statementAt(sql, 15, "postgres")!;
    expect(sql.slice(found.from, found.to)).toBe("SELECT 2;");
  });
});

describe("missingWhere", () => {
  const check = (sql: string, engine: Engine = "postgres") => missingWhere(sql, engine);

  it("menemukan UPDATE dan DELETE tanpa WHERE", () => {
    expect(check("DELETE FROM orders")).toBe("DELETE");
    expect(check("-- where\nupdate t set a = 'where'")).toBe("UPDATE");
    expect(check("UPDATE t SET a = (SELECT b FROM u WHERE u.id = 1)")).toBe("UPDATE");
    expect(check("WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x WHERE a = 1")).toBe("DELETE");
    expect(check("WITH x AS (SELECT 1 WHERE true) DELETE FROM t USING x")).toBe("DELETE");
    expect(check("EXPLAIN (ANALYZE) DELETE FROM t")).toBe("DELETE");
    expect(check("DELETE FROM t # where", "mysql")).toBe("DELETE");
  });

  it("membiarkan yang aman", () => {
    for (const sql of [
      "DELETE FROM t WHERE id = 1",
      "UPDATE t SET a = 1 FROM (SELECT 1) x WHERE t.id = 1",
      "SELECT * FROM t FOR UPDATE",
      "INSERT INTO t VALUES (1) ON CONFLICT (id) DO UPDATE SET a = 1",
      "CREATE TABLE a (b int REFERENCES c ON DELETE CASCADE)",
      "SELECT 'DELETE FROM t'",
      "EXPLAIN DELETE FROM t",
      "GRANT UPDATE ON t TO u",
    ]) {
      expect(check(sql), sql).toBeNull();
    }
  });
});

it("memberi tanda kutip hanya kalau perlu", () => {
  const postgres = { engine: "postgres", database: "toko" } as Connection;
  expect(qualifiedName(postgres, "public", "orders")).toBe("orders");
  expect(qualifiedName(postgres, "public", "order")).toBe('"order"');
  expect(qualifiedName(postgres, "gudang", 'Stok "A"')).toBe('gudang."Stok ""A"""');

  const mysql = { engine: "mysql", database: "toko" } as Connection;
  expect(qualifiedName(mysql, "toko", "Orders")).toBe("Orders");
  expect(qualifiedName(mysql, "toko", "order")).toBe("`order`");
  expect(qualifiedName({ ...mysql, database: "" }, "toko", "a`b")).toBe("toko.`a``b`");
});

describe("appendStatement", () => {
  const append = (text: string, sql: string, engine: Engine = "postgres") => {
    const { from, to, insert, cursor } = appendStatement(text, sql, engine);
    const result = text.slice(0, from) + insert + text.slice(to);
    // Komentar di atas statement ikut dianggap bagian dari statement itu.
    expect(statementAt(result, cursor, engine)?.sql.replace("-- catatan\n\n", "")).toBe(sql);
    return result;
  };
  it("tidak menyatu dengan statement sebelumnya", () => {
    expect(append("", "SELECT 2")).toBe("SELECT 2;");
    expect(append("SELECT 1;\n\n\n", "SELECT 2")).toBe("SELECT 1;\n\nSELECT 2;");
    expect(append("SELECT 1\n", "SELECT 2")).toBe("SELECT 1;\n\nSELECT 2;");
    expect(append("SELECT 1 -- satu", "SELECT 2")).toBe("SELECT 1 -- satu\n;\n\nSELECT 2;");
    expect(append("-- catatan", "SELECT 2")).toBe("-- catatan\n\nSELECT 2;");
  });
  it("procedure MySQL memakai DELIMITER", () => {
    const sql = "CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END";
    expect(append("SELECT 1", sql, "mysql")).toBe(`SELECT 1;\n\nDELIMITER $$\n${sql}$$\nDELIMITER ;`);
  });
});

describe("historyBlocker", () => {
  it.each([
    "CREATE USER budi PASSWORD 'abc'",
    "ALTER ROLE budi WITH ENCRYPTED PASSWORD 'abc'",
    "CREATE USER budi IDENTIFIED BY 'abc'",
    "ALTER USER budi IDENTIFIED WITH caching_sha2_password BY 'abc'",
    "SET PASSWORD FOR budi = 'abc'",
    "SELECT * FROM dblink('host=x password=abc', 'SELECT 1')",
    "CREATE SUBSCRIPTION s CONNECTION 'postgresql://budi:abc@x/y' PUBLICATION p",
  ])("%s", (sql) => expect(historyBlocker(sql)).toContain("password"));
  it.each([
    "CREATE TABLE users (id int, password varchar(80) DEFAULT '')",
    "SELECT password FROM users WHERE password = 'x'",
    "UPDATE users SET password = NULL WHERE id = 1",
  ])("%s", (sql) => expect(historyBlocker(sql)).toBeNull());
  it("query raksasa", () => expect(historyBlocker("x".repeat(100_001))).toContain("panjang"));
});
