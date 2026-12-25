import { MySQL, PostgreSQL, SQLDialect } from "@codemirror/lang-sql";
import type { Engine } from "./types";

/** CodeMirror memecah daftar kata hanya di spasi, jadi baris baru harus dibuang dulu. */
function words(list: string): string {
  return list.trim().split(/\s+/).join(" ");
}

// Daftar keyword bawaan memuat ratusan kata yang jarang dipakai, termasuk yang umum sebagai nama kolom
// seperti id dan name. Cukup yang memang membentuk struktur query.
const KEYWORDS = words(`add all alter analyze and any as asc begin between by cascade case cast check column commit
    concurrently conflict constraint create cross current_date current_timestamp database default delete
    desc distinct do drop else end except exists explain extension false fetch filter first for foreign
    from full function grant group having if ilike in index inner insert intersect interval into is join
    key last lateral left like limit materialized natural not nothing null nulls offset on only or order
    outer over partition primary references release rename replace returning revoke right rollback row
    rows savepoint schema select sequence set show similar some start table temp temporary then to
    transaction trigger true truncate type union unique update using vacuum values view when where
    window with`);
export const dialects: Record<Engine, SQLDialect> = {
  postgres: SQLDialect.define({ ...PostgreSQL.spec, keywords: KEYWORDS }),
  mysql: SQLDialect.define({
    ...MySQL.spec,
    backslashEscapes: true, // Tidak ada di spec bawaannya, padahal 'it\\'s' sah di MySQL.
    keywords: `${KEYWORDS} auto_increment call delimiter describe duplicate engine ignore procedure rlike use xor`,
  }),
};
