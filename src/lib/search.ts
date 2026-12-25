/** Pencocokan untuk "cari apa saja". Makin besar nilainya, makin atas letaknya. */

/** Nilai satu kata terhadap satu teks, atau 0 kalau tidak cocok. */
function matchWord(word: string, text: string): number {
  if (text === word) return 100;
  if (text.startsWith(word)) return 80;
  const at = text.indexOf(word);
  if (at > 0) {
    // Cocok di awal potongan nama, misalnya "item" di order_items.
    for (let i = at; i > 0; i = text.indexOf(word, i + 1)) if (/[^a-z0-9]/.test(text[i - 1])) return 60;
    return 40;
  }
  // Huruf yang terlewat hanya boleh kalau tiap huruf memulai potongan nama: "oi" menemukan order_items.
  const initials = text
    .split(/[^a-z0-9]+/)
    .map((part) => part[0] ?? "")
    .join("");
  return word.length > 1 && initials.startsWith(word) ? 50 : 0;
}

/**
 * Semua kata harus ditemukan, di label atau di keterangannya. Yang cocok di keterangan saja nilainya kecil,
 * jadi "gudang stok" menemukan tabel stok di schema gudang.
 */
export function score(query: string, label: string, detail = ""): number {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const [name, note] = [label.toLowerCase(), detail.toLowerCase()];
  let total = 0;
  for (const word of words) {
    const best = Math.max(matchWord(word, name), note.includes(word) ? 10 : 0);
    if (!best) return 0;
    total += best;
  }
  // Untuk nilai yang sama, nama yang lebih pendek lebih mungkin yang dicari.
  return words.length ? total / words.length - Math.min(name.length, 60) / 20 : 0;
}

export interface Searchable {
  label: string;
  detail?: string;
  /** Jenis yang lebih sering dicari diberi nilai tambah. */
  bonus: number;
}

export function search<T extends Searchable>(query: string, items: T[], limit: number): T[] {
  return items
    .map((item) => ({ item, value: score(query, item.label, item.detail) }))
    .filter(({ value }) => value > 0)
    .sort((a, b) => b.value + b.item.bonus - a.value - a.item.bonus || a.item.label.localeCompare(b.item.label))
    .slice(0, limit)
    .map(({ item }) => item);
}
