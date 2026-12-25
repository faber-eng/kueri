import { quoteIdentifier } from "./engines";
import { literal, type Value } from "./table";
import type { Engine, ForeignKey, TableColumn } from "./types";

/** Tabel lain yang bisa dibuka dari satu baris, beserta filter untuk menemukan pasangannya. */
export interface Related {
  /** keluar: baris ini menunjuk ke sana. masuk: baris di sana menunjuk ke sini. */
  direction: "keluar" | "masuk";
  schema: string;
  table: string;
  where: string;
  /** Kolom di baris ini yang menjadi penghubungnya. */
  columns: string[];
  /** Nama foreign key, untuk membedakan dua hubungan ke tabel yang sama. */
  name: string;
}

/** MySQL di macOS menyimpan sebagian nama tabel dalam huruf kecil. */
const sameTable = (engine: Engine, a: string[], b: string[]) =>
  a.every((name, i) => (engine === "mysql" ? name.toLowerCase() === b[i].toLowerCase() : name === b[i]));

export function relatedRows(
  engine: Engine,
  schema: string,
  table: string,
  columns: TableColumn[],
  values: Value[],
  keys: ForeignKey[],
): Related[] {
  const here = [schema, table];
  /** null kalau ada penghubung yang kosong, karena NULL tidak menunjuk ke mana-mana. */
  const filter = (mine: string[], theirs: string[]) => {
    const parts = mine.map((name, i) => {
      const index = columns.findIndex((column) => column.name === name);
      const value = values[index] ?? null;
      return value === null
        ? null
        : `${quoteIdentifier(theirs[i], engine)} = ${literal(value, columns[index].typeName, engine)}`;
    });
    return parts.includes(null) ? null : parts.join(" AND ");
  };
  const found: Related[] = [];
  const add = (item: Omit<Related, "where">, where: string | null) => where && found.push({ ...item, where });
  for (const key of keys) {
    if (!sameTable(engine, [key.schema, key.table], here)) continue;
    const { name, columns, targetSchema, targetTable, targetColumns } = key;
    add({ direction: "keluar", schema: targetSchema, table: targetTable, columns, name }, filter(columns, targetColumns));
  }
  for (const key of keys) {
    if (!sameTable(engine, [key.targetSchema, key.targetTable], here)) continue;
    const { name, columns, targetColumns } = key;
    add({ direction: "masuk", schema: key.schema, table: key.table, columns: targetColumns, name }, filter(targetColumns, columns));
  }
  return found;
}
