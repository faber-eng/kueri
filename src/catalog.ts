import { dropExplorerSession, explorerSession, notify } from "./actions";
import * as api from "./lib/api";
import type { Catalog } from "./lib/completion";
import type { Target } from "./lib/databases";
import { ENGINES } from "./lib/engines";
import type { CatalogTable, Connection } from "./lib/types";

/** Nama schema, tabel, dan kolom untuk autocomplete dan pencarian. Dimuat saat pertama kali dibutuhkan. */

interface Entry {
  data: unknown;
  /** Selesai saat data terisi atau gagal dimuat. null kalau sudah selesai. */
  loading: Promise<void> | null;
  failedAt: number;
}

/** Setelah gagal, jangan mencoba lagi di setiap huruf yang diketik. */
const RETRY_AFTER_MS = 30_000;
const cache = new Map<string, Map<string, Entry>>();

/** Kunci: koneksi, lalu database. */
const keyOf = ({ connectionId, database }: Target) => `${connectionId}\u0000${database}`;

/** Lupakan semua database di satu koneksi. */
export function forgetCatalog(connectionId: string) {
  for (const key of [...cache.keys()]) if (key.startsWith(`${connectionId}\u0000`)) cache.delete(key);
}

function read<T>(target: Target, key: string, load: (session: string) => Promise<T>, waiting: Promise<void>[]) {
  let entries = cache.get(keyOf(target));
  if (!entries) cache.set(keyOf(target), (entries = new Map()));
  let entry = entries.get(key);
  if (!entry || (entry.failedAt && Date.now() - entry.failedAt > RETRY_AFTER_MS)) {
    const created: Entry = { data: undefined, loading: null, failedAt: 0 };
    created.loading = explorerSession(target)
      .then(load)
      .then((data) => void (created.data = data))
      .catch((reason) => {
        const error = api.toAppError(reason);
        if (error.kind !== "database") dropExplorerSession(target);
        // Beberapa bagian bisa gagal bersamaan karena sebab yang sama, cukup satu pesan.
        const known = [...entries.values()].some((item) => item !== created && item.failedAt);
        created.failedAt = Date.now();
        if (!known) notify(`Daftar tabel tidak bisa dibaca: ${error.message}`);
      })
      .finally(() => (created.loading = null));
    entries.set(key, (entry = created));
  }
  if (entry.loading) waiting.push(entry.loading);
  return entry.data as T | undefined;
}

/** `waiting` terisi dengan bagian yang sedang dimuat, begitu bagian itu dibaca. */
export function openCatalog(connection: Connection, database: string): { catalog: Catalog; waiting: Promise<void>[] } {
  const waiting: Promise<void>[] = [];
  const { engine } = connection;
  const target = { connectionId: connection.id, database };
  return {
    waiting,
    catalog: {
      defaultSchema: ENGINES[engine].defaultSchema(connection),
      schemas: () => read(target, "schemas", api.listSchemas, waiting) ?? [],
      tables: (schema) =>
        read<CatalogTable[]>(target, `tables ${schema}`, (session) => api.loadCatalog(session, schema), waiting) ?? [],
    },
  };
}

/** Coba lagi bagian yang gagal, karena diminta langsung oleh pengguna. */
export function retryFailed(target: Target) {
  const entries = cache.get(keyOf(target));
  for (const [key, entry] of entries ?? []) {
    if (entry.failedAt) entries!.delete(key);
  }
}
