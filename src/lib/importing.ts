import type { ResultColumn, Row, TableColumn } from "./types";

/** Nama untuk tiap kolom di file: dari baris judul, atau nomor urut kalau tidak ada judulnya. */
export const fileColumns = (rows: Row[], header: boolean): string[] =>
  rows[0].map((name, index) => (header && name?.trim()) || `Kolom ${index + 1}`);

const normal = (name: string) => name.trim().toLowerCase().replace(/[\s_-]+/g, "_");

/**
 * Tebakan awal pasangan kolom. Dengan judul dicocokkan dari namanya, tanpa judul dari urutannya.
 * Hasilnya nama kolom tabel untuk tiap kolom file, atau null kalau dilewati.
 */
export function guessMapping(rows: Row[], header: boolean, columns: TableColumn[]): (string | null)[] {
  const available = columns.filter((column) => !column.generated).map((column) => column.name);
  if (!header) return rows[0].map((_, index) => available[index] ?? null);
  const taken = new Set<string>();
  return rows[0].map((title) => {
    const free = available.filter((name) => !taken.has(name));
    const found = free.find((name) => name === title) ?? free.find((name) => normal(name) === normal(title ?? ""));
    if (found) taken.add(found);
    return found ?? null;
  });
}

/** Kolom tabel yang dipilih lebih dari sekali. */
export const repeated = (mapping: (string | null)[]) => [
  ...new Set(mapping.filter((name, index) => name !== null && mapping.indexOf(name) !== index)),
];

/** Kolom yang tidak punya nilai bawaan dan tidak boleh NULL, tapi tidak diisi dari file. */
export const missing = (mapping: (string | null)[], columns: TableColumn[]) =>
  columns
    .filter((column) => !column.nullable && !column.hasDefault && !column.generated && !mapping.includes(column.name))
    .map((column) => column.name);

export const targetsOf = (mapping: (string | null)[], columns: ResultColumn[]) =>
  mapping.flatMap((name, index) => {
    const column = columns.find((item) => item.name === name);
    return column ? [{ index, column }] : [];
  });
