import type { CatalogTable, ForeignKey } from "./types";

/**
 * Tata letak diagram relasi. Tabel yang ditunjuk ada di kiri dan yang menunjuk di kanan, jadi arah garis
 * selalu sama. Kelompok yang tidak berhubungan disusun ke bawah, dan tabel tanpa relasi paling bawah.
 */

export interface DiagramColumn {
  name: string;
  typeName: string;
  primaryKey: boolean;
  foreignKey: boolean;
}

export interface Box {
  key: string;
  schema: string;
  name: string;
  columns: DiagramColumn[];
  /** Kolom yang tidak ditampilkan. */
  hidden: number;
  /** Tabel dari schema lain, yang kolomnya tidak ikut dimuat. */
  external: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Line {
  key: string;
  from: string;
  to: string;
  title: string;
  path: string;
}

export interface Diagram {
  boxes: Box[];
  lines: Line[];
  width: number;
  height: number;
}

export const HEADER = 28;
export const ROW = 22;
const PADDING = 4;
const GAP_X = 90;
const GAP_Y = 24;
const MARGIN = 24;
/** Lebar satu huruf mono 13px, ditambah ikon dan jarak di kiri kanannya. */
const CHAR = 7.85;
const EXTRA = 50;

const keyOf = (schema: string, table: string) => `${schema}.${table}`;

export function layout(schema: string, tables: CatalogTable[], foreignKeys: ForeignKey[], allColumns: boolean): Diagram {
  const boxes = new Map<string, Box>();
  const pointed = new Map<string, Set<string>>();
  for (const key of foreignKeys) {
    const target = keyOf(key.targetSchema, key.targetTable);
    pointed.set(target, new Set([...(pointed.get(target) ?? []), ...key.targetColumns]));
  }
  const add = (schema: string, name: string, all: DiagramColumn[], external: boolean) => {
    const key = keyOf(schema, name);
    const columns = all.filter(
      (column) => allColumns || external || column.primaryKey || column.foreignKey || pointed.get(key)?.has(column.name),
    );
    const hidden = all.length - columns.length;
    const title = external ? key : name;
    const longest = Math.max(title.length, ...columns.map((column) => column.name.length + (allColumns ? column.typeName.length + 2 : 0)));
    const lines = columns.length + (hidden ? 1 : 0);
    const width = Math.round(Math.min(Math.max(longest * CHAR + EXTRA, 150), 360));
    const height = HEADER + lines * ROW + (lines ? PADDING * 2 : 0);
    boxes.set(key, { key, schema, name, columns, hidden, external, x: 0, y: 0, width, height });
  };
  for (const table of tables) if (table.kind === "table") add(schema, table.name, table.columns, false);
  const links = foreignKeys.filter((key) => boxes.has(keyOf(key.schema, key.table)));
  for (const { targetSchema, targetTable } of links) {
    const key = keyOf(targetSchema, targetTable);
    if (boxes.has(key)) continue;
    const columns = [...pointed.get(key)!].map((name) => ({ name, typeName: "", primaryKey: false, foreignKey: false }));
    add(targetSchema, targetTable, columns, true);
  }

  const targets = new Map<string, Set<string>>();
  const neighbours = new Map<string, Set<string>>();
  const connect = (map: Map<string, Set<string>>, from: string, to: string) =>
    map.set(from, (map.get(from) ?? new Set()).add(to));
  for (const link of links) {
    const from = keyOf(link.schema, link.table);
    const to = keyOf(link.targetSchema, link.targetTable);
    if (from === to) continue;
    connect(targets, from, to);
    connect(neighbours, from, to);
    connect(neighbours, to, from);
  }

  let top = MARGIN;
  let right = 0;
  for (const group of groups([...boxes.keys()].filter((key) => neighbours.has(key)), neighbours)) {
    const size = placeGroup(group.map((key) => boxes.get(key)!), targets, neighbours, top);
    top += size.height + GAP_Y * 2;
    right = Math.max(right, size.right);
  }

  // Tabel tanpa relasi berjajar, selebar diagram di atasnya.
  const limit = Math.max(right, 1000);
  let x = MARGIN;
  let rowHeight = 0;
  for (const box of boxes.values()) {
    if (neighbours.has(box.key)) continue;
    // Garis ke diri sendiri butuh ruang di kanan.
    if (x > MARGIN && x + box.width > limit) {
      x = MARGIN;
      top += rowHeight + GAP_Y;
      rowHeight = 0;
    }
    box.x = x;
    box.y = top;
    x += box.width + GAP_Y * 2;
    right = Math.max(right, box.x + box.width);
    rowHeight = Math.max(rowHeight, box.height);
  }

  const all = [...boxes.values()];
  return {
    boxes: all,
    lines: links.map((link) => connector(link, boxes)),
    width: right + MARGIN * 2,
    height: Math.max(0, ...all.map((box) => box.y + box.height)) + MARGIN,
  };
}

function groups(keys: string[], neighbours: Map<string, Set<string>>): string[][] {
  const seen = new Set<string>();
  const found: string[][] = [];
  for (const start of keys) {
    if (seen.has(start)) continue;
    seen.add(start);
    const group = [start];
    for (const key of group) {
      for (const next of neighbours.get(key)!) {
        if (seen.has(next)) continue;
        seen.add(next);
        group.push(next);
      }
    }
    found.push(group);
  }
  return found.sort((a, b) => b.length - a.length);
}

/** Jarak terjauh ke tabel yang tidak menunjuk ke mana-mana. Relasi yang melingkar diabaikan. */
function depths(keys: string[], targets: Map<string, Set<string>>): Map<string, number> {
  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const visit = (key: string): number => {
    const known = depth.get(key);
    if (known !== undefined) return known;
    visiting.add(key);
    let value = 0;
    for (const target of targets.get(key) ?? []) if (!visiting.has(target)) value = Math.max(value, visit(target) + 1);
    visiting.delete(key);
    depth.set(key, value);
    return value;
  };
  keys.forEach(visit);
  return depth;
}

function placeGroup(group: Box[], targets: Map<string, Set<string>>, neighbours: Map<string, Set<string>>, top: number) {
  const depth = depths(group.map((box) => box.key), targets);
  const layers: Box[][] = [];
  for (const box of group) (layers[depth.get(box.key)!] ??= []).push(box);
  const columns = layers.filter(Boolean);
  const height = (column: Box[]) => column.reduce((sum, box) => sum + box.height + GAP_Y, -GAP_Y);
  const tallest = Math.max(...columns.map(height));
  const stack = (column: Box[]) => {
    let y = top + (tallest - height(column)) / 2;
    for (const box of column) {
      box.y = Math.round(y);
      y += box.height + GAP_Y;
    }
  };
  let x = MARGIN;
  for (const column of columns) {
    for (const box of column) box.x = x;
    x += Math.max(...column.map((box) => box.width)) + GAP_X;
    stack(column);
  }
  // Dekatkan tiap tabel ke tetangganya beberapa kali, supaya garisnya jarang bersilangan.
  const byKey = new Map(group.map((box) => [box.key, box]));
  const middle = (box: Box) => {
    const near = [...neighbours.get(box.key)!].map((key) => byKey.get(key)!);
    return near.reduce((sum, item) => sum + item.y + item.height / 2, 0) / near.length;
  };
  for (let round = 0; round < 6; round++) {
    for (const column of round % 2 ? [...columns].reverse() : columns) {
      const wanted = new Map(column.map((box) => [box, middle(box)]));
      column.sort((a, b) => wanted.get(a)! - wanted.get(b)!);
      stack(column);
    }
  }
  return { height: tallest, right: x - GAP_X };
}

/** Tinggi satu kolom di dalam kotak. Kolom yang tidak tampil diwakili judulnya. */
function anchor(box: Box, column: string) {
  const index = box.columns.findIndex((item) => item.name === column);
  return box.y + (index < 0 ? HEADER / 2 : HEADER + PADDING + index * ROW + ROW / 2);
}

function connector(link: ForeignKey, boxes: Map<string, Box>): Line {
  const from = boxes.get(keyOf(link.schema, link.table))!;
  const to = boxes.get(keyOf(link.targetSchema, link.targetTable))!;
  const [y1, y2] = [anchor(from, link.columns[0]), anchor(to, link.targetColumns[0])];
  const end = to.x + to.width;
  // Biasanya dari sisi kiri tabel asal ke sisi kanan tujuan. Kalau tujuannya tidak di kiri (melingkar atau
  // ke diri sendiri), garisnya memutar lewat sisi kanan keduanya.
  const leftward = end < from.x;
  const start = leftward ? from.x : from.x + from.width;
  const bend = leftward ? Math.max(40, (start - end) / 2) : 36;
  const out = leftward ? start - bend : Math.max(start, end) + bend;
  const into = leftward ? end + bend : Math.max(start, end) + bend;
  return {
    key: `${link.table}.${link.name}`,
    from: from.key,
    to: to.key,
    title: `${link.table}.${link.columns.join(", ")} ke ${link.targetTable}.${link.targetColumns.join(", ")}`,
    path: `M${start} ${y1}C${out} ${y1} ${into} ${y2} ${end} ${y2}`,
  };
}
