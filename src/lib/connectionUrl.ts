import { ENGINES } from "./engines";
import type { Connection, SslMode } from "./types";

const SSL_MODES: SslMode[] = ["disable", "prefer", "require", "verify-ca", "verify-full"];
/** Nama mode SSL di client MySQL. */
const MYSQL_SSL_MODES: Record<string, SslMode> = {
  disabled: "disable",
  preferred: "prefer",
  required: "require",
  verify_ca: "verify-ca",
  verify_identity: "verify-full",
};

export interface ParsedUrl {
  fields: Partial<Omit<Connection, "ssh">>;
  password: string | null;
}

/** Baca URL seperti postgresql://user:password@host:port/database?sslmode=require, atau mysql://... */
export function parseConnectionUrl(text: string): ParsedUrl | null {
  const match = /^(postgres(?:ql)?|mysql|mariadb):\/\/(?:([^:@/]*)(?::([^@/]*))?@)?(\[[^\]]+\]|[^:/?]*)(?::(\d+))?(?:\/([^?]*))?(?:\?(.*))?$/.exec(
    text.trim(),
  );
  if (!match) return null;
  try {
    const [user, password, host, port, database] = match.slice(2, 7).map((part) => part && decodeURIComponent(part));
    const engine = match[1].startsWith("postgres") ? "postgres" : "mysql";
    const params = new URLSearchParams(match[7]);
    const mode = (params.get("sslmode") ?? params.get("ssl-mode") ?? "").toLowerCase();
    const sslMode = MYSQL_SSL_MODES[mode] ?? (mode as SslMode);
    const fields: Partial<Omit<Connection, "ssh">> = { engine, port: port ? Number(port) : ENGINES[engine].port };
    if (user) fields.user = user;
    if (host) fields.host = host.replace(/^\[|\]$/g, "");
    if (database) fields.database = database;
    if (SSL_MODES.includes(sslMode)) fields.sslMode = sslMode;
    return { fields, password: password || null };
  } catch {
    return null; // Tanda persen yang tidak valid.
  }
}
