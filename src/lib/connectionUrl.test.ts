import { expect, it } from "vitest";
import { parseConnectionUrl } from "./connectionUrl";

it("membaca URL lengkap", () => {
  expect(parseConnectionUrl("postgresql://app:p%40ss@db.example.com:6432/toko?sslmode=require")).toEqual({
    fields: { user: "app", host: "db.example.com", port: 6432, database: "toko", sslMode: "require" },
    password: "p@ss",
  });
});

it("memakai port bawaan dan mengabaikan bagian yang kosong", () => {
  expect(parseConnectionUrl("postgres://localhost/toko")).toEqual({
    fields: { host: "localhost", port: 5432, database: "toko" },
    password: null,
  });
});

it("menolak yang bukan URL PostgreSQL", () => {
  expect(parseConnectionUrl("mysql://localhost/toko")).toBeNull();
  expect(parseConnectionUrl("localhost")).toBeNull();
  expect(parseConnectionUrl("postgres://a:%zz@localhost/toko")).toBeNull();
});
