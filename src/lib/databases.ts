import { ENGINES } from "./engines";
import type { Connection } from "./types";

/**
 * Satu database di satu koneksi. `database` kosong berarti database bawaan koneksinya, jadi tab dan
 * node explorer tetap menunjuk ke tempat yang benar walaupun database bawaannya diganti.
 */
export interface Target {
  connectionId: string;
  database: string;
}

type Place = Pick<Connection, "engine" | "database" | "databases">;

export const toDatabase = (connection: Place, name: string) => (name === connection.database ? "" : name);
export const databaseName = (connection: Place, database: string) => database || connection.database;

/** Nama untuk judul dan pesan. Database hanya disebut kalau bukan bawaan koneksinya. */
export const placeName = (connection: Connection, database: string) =>
  database ? `${connection.name} / ${database}` : connection.name;

/** Yang dicentang, sebelum tahu apa saja yang ada di server. null berarti semuanya. */
export function chosenDatabases(connection: Place): string[] | null {
  return connection.databases ?? (ENGINES[connection.engine].databaseLevel ? [connection.database] : null);
}

/** Dari semua database di server, yang tampil di explorer. */
export function shownDatabases(connection: Place, all: string[]): string[] {
  const chosen = chosenDatabases(connection);
  return chosen ? all.filter((name) => chosen.includes(name)) : all;
}

/** Yang disimpan setelah memilih. null dipakai kalau pilihannya sama dengan bawaan. */
export function toChoice(connection: Place, all: string[], chosen: string[]): string[] | null {
  if (!ENGINES[connection.engine].databaseLevel) return chosen.length === all.length ? null : chosen;
  return chosen.length === 1 && chosen[0] === connection.database ? null : chosen;
}

/** Database untuk console baru: bawaan koneksinya, kecuali kalau itu disembunyikan. */
export function homeDatabase(connection: Place): string {
  const chosen = chosenDatabases(connection);
  if (!ENGINES[connection.engine].databaseLevel || !chosen?.length || chosen.includes(connection.database)) return "";
  return chosen[0];
}

/** Pilihan lama disesuaikan setelah koneksinya diedit. */
export function choiceAfterEdit(before: Place, after: Place): string[] | null {
  if (!before.databases || before.engine !== after.engine) return null;
  if (!after.database || before.databases.includes(after.database) || before.database === after.database) {
    return before.databases;
  }
  // Database bawaan yang baru diisi pasti ingin dilihat.
  return [...before.databases, after.database].sort();
}
