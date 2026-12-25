import { expect, it } from "vitest";
import { parseConnectionUrl } from "./connectionUrl";

it("membaca URL lengkap", () => {
  expect(parseConnectionUrl("postgresql://app:p%40ss@db.example.com:6432/toko?sslmode=require")).toEqual({
    fields: { engine: "postgres", user: "app", host: "db.example.com", port: 6432, database: "toko", sslMode: "require" },
    password: "p@ss",
  });
});

it("memakai port bawaan dan mengabaikan bagian yang kosong", () => {
  expect(parseConnectionUrl("postgres://localhost/toko")).toEqual({
    fields: { engine: "postgres", host: "localhost", port: 5432, database: "toko" },
    password: null,
  });
});

it("membaca URL MySQL", () => {
  expect(parseConnectionUrl("mysql://root@127.0.0.1/toko?ssl-mode=VERIFY_IDENTITY")).toEqual({
    fields: { engine: "mysql", user: "root", host: "127.0.0.1", port: 3306, database: "toko", sslMode: "verify-full" },
    password: null,
  });
});

it("menolak yang bukan URL database", () => {
  expect(parseConnectionUrl("https://localhost/toko")).toBeNull();
  expect(parseConnectionUrl("localhost")).toBeNull();
  expect(parseConnectionUrl("postgres://a:%zz@localhost/toko")).toBeNull();
});
