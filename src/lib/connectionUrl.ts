import type { Connection, SslMode } from "./types";

const SSL_MODES: SslMode[] = ["disable", "prefer", "require", "verify-ca", "verify-full"];

export interface ParsedUrl {
  fields: Partial<Connection>;
  password: string | null;
}

/** Baca URL postgresql://user:password@host:port/database?sslmode=require. */
export function parseConnectionUrl(text: string): ParsedUrl | null {
  const match = /^postgres(?:ql)?:\/\/(?:([^:@/]*)(?::([^@/]*))?@)?(\[[^\]]+\]|[^:/?]*)(?::(\d+))?(?:\/([^?]*))?(?:\?(.*))?$/.exec(
    text.trim(),
  );
  if (!match) return null;
  try {
    const [user, password, host, port, database] = match.slice(1, 6).map((part) => part && decodeURIComponent(part));
    const sslMode = new URLSearchParams(match[6]).get("sslmode") as SslMode | null;
    const fields: Partial<Connection> = { port: port ? Number(port) : 5432 };
    if (user) fields.user = user;
    if (host) fields.host = host.replace(/^\[|\]$/g, "");
    if (database) fields.database = database;
    if (sslMode && SSL_MODES.includes(sslMode)) fields.sslMode = sslMode;
    return { fields, password: password || null };
  } catch {
    return null; // Tanda persen yang tidak valid.
  }
}
