import { dropExplorerSession, explorerSession, notify } from "./actions";
import * as api from "./lib/api";
import type { Catalog } from "./lib/completion";
import { ENGINES } from "./lib/engines";
import type { CatalogTable, Connection } from "./lib/types";

/** Nama schema, tabel, dan kolom untuk autocomplete. Dimuat saat pertama kali dibutuhkan. */

interface Entry {
  data: unknown;
  /** Selesai saat data terisi atau gagal dimuat. null kalau sudah selesai. */
  loading: Promise<void> | null;
  failedAt: number;
}

/** Setelah gagal, jangan mencoba lagi di setiap huruf yang diketik. */
const RETRY_AFTER_MS = 30_000;
const cache = new Map<string, Map<string, Entry>>();

export const forgetCatalog = (connectionId: string) => void cache.delete(connectionId);

function read<T>(connectionId: string, key: string, load: (session: string) => Promise<T>, waiting: Promise<void>[]) {
  let entries = cache.get(connectionId);
  if (!entries) cache.set(connectionId, (entries = new Map()));
  let entry = entries.get(key);
  if (!entry || (entry.failedAt && Date.now() - entry.failedAt > RETRY_AFTER_MS)) {
    const created: Entry = { data: undefined, loading: null, failedAt: 0 };
    created.loading = explorerSession(connectionId)
      .then(load)
      .then((data) => void (created.data = data))
      .catch((reason) => {
        const error = api.toAppError(reason);
        if (error.kind !== "database") dropExplorerSession(connectionId);
        // Beberapa bagian bisa gagal bersamaan karena sebab yang sama, cukup satu pesan.
        const known = [...entries.values()].some((item) => item !== created && item.failedAt);
        created.failedAt = Date.now();
        if (!known) notify(`Autocomplete tidak bisa membaca tabel: ${error.message}`);
      })
      .finally(() => (created.loading = null));
    entries.set(key, (entry = created));
  }
  if (entry.loading) waiting.push(entry.loading);
  return entry.data as T | undefined;
}

/** `waiting` terisi dengan bagian yang sedang dimuat, begitu bagian itu dibaca. */
export function openCatalog(connection: Connection): { catalog: Catalog; waiting: Promise<void>[] } {
  const waiting: Promise<void>[] = [];
  const { id, engine } = connection;
  return {
    waiting,
    catalog: {
      defaultSchema: ENGINES[engine].defaultSchema(connection),
      schemas: () => read(id, "schemas", api.listSchemas, waiting) ?? [],
      tables: (schema) =>
        read<CatalogTable[]>(id, `tables ${schema}`, (session) => api.loadCatalog(session, schema), waiting) ?? [],
    },
  };
}

/** Coba lagi bagian yang gagal, karena autocomplete diminta langsung oleh pengguna. */
export function retryFailed(connectionId: string) {
  for (const [key, entry] of cache.get(connectionId) ?? []) {
    if (entry.failedAt) cache.get(connectionId)!.delete(key);
  }
}
