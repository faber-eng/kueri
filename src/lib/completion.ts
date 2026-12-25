import { ENGINES, quoteIdentifier } from "./engines";
import { skipToken, splitStatements } from "./sql";
import type { CatalogTable, Engine } from "./types";

/**
 * Autocomplete dalam tiga langkah: pecah statement jadi token, cari tabel dan alias yang berlaku
 * di posisi kursor, lalu tawarkan isi yang cocok dengan posisi itu.
 */

export type SuggestionType =
  | "primary"
  | "foreign"
  | "column"
  | "alias"
  | "table"
  | "view"
  | "query"
  | "schema"
  | "keyword";

export interface Suggestion {
  /** Dicocokkan dengan yang sedang diketik. */
  label: string;
  /** Teks yang disisipkan. */
  insert: string;
  type: SuggestionType;
  detail: string;
  /** Makin besar makin atas, kalau kecocokannya sama. */
  boost: number;
}

export interface Suggestions {
  from: number;
  to: number;
  items: Suggestion[];
  /** Yang diketik sudah sama persis dengan salah satu saran. */
  exact: boolean;
}

export interface Catalog {
  defaultSchema: string;
  schemas: () => string[];
  /** Tabel di satu schema. Kosong kalau belum dimuat. */
  tables: (schema: string) => CatalogTable[];
}

interface Column {
  name: string;
  typeName: string;
  type: "primary" | "foreign" | "column";
}

/* ---------- token ---------- */

interface Token {
  kind: "name" | "quoted" | "value" | "symbol";
  text: string;
  /** Huruf kecil untuk name dan symbol, kosong untuk yang lain. Dipakai untuk mengenali keyword. */
  word: string;
  from: number;
  to: number;
}

const NAME = /[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*/y;
const NUMBER = /\d[\w.]*/y;

/** null kalau kursor ada di dalam string atau komentar, karena di situ tidak ada yang perlu disarankan. */
function tokenize(text: string, start: number, end: number, cursor: number, engine: Engine): Token[] | null {
  const { quote } = ENGINES[engine];
  const tokens: Token[] = [];
  let i = start;
  while (i < end) {
    if (/\s/.test(text[i])) {
      i++;
      continue;
    }
    const skipped = skipToken(text, i, engine);
    if (skipped) {
      const inside = i < cursor && (cursor < skipped.end || !isClosed(text, i, skipped.end));
      if (!skipped.comment && text[i] === quote) {
        let to = skipped.end;
        let closed = isClosed(text, i, to);
        if (inside) {
          // Tanda kutipnya mungkin belum ditutup, jadi jangan sampai menelan sisa query.
          const rest = /^[\w$]*/.exec(text.slice(cursor, end))![0].length;
          closed = text[cursor + rest] === quote;
          to = closed ? cursor + rest + 1 : cursor;
        }
        const name = text.slice(i + 1, closed ? to - 1 : to).replaceAll(quote + quote, quote);
        tokens.push({ kind: "quoted", text: name, word: "", from: i, to });
        i = to;
        continue;
      }
      if (inside) return null;
      if (!skipped.comment) tokens.push({ kind: "value", text: "", word: "", from: i, to: skipped.end });
      i = skipped.end;
      continue;
    }
    NAME.lastIndex = NUMBER.lastIndex = i;
    const name = NAME.exec(text)?.[0];
    const found = name ?? NUMBER.exec(text)?.[0] ?? text[i];
    const kind = name ? "name" : /\d/.test(text[i]) ? "value" : "symbol";
    tokens.push({ kind, text: found, word: kind === "value" ? "" : found.toLowerCase(), from: i, to: i + found.length });
    i += found.length;
  }
  return tokens;
}

function isClosed(text: string, from: number, to: number): boolean {
  if (text.startsWith("/*", from)) return to - from >= 4 && text.endsWith("*/", to) && text.slice(to - 2, to) === "*/";
  if (/['"`]/.test(text[from])) return to - from >= 2 && text[to - 1] === text[from];
  if (text[from] === "$") {
    const tag = text.slice(from, text.indexOf("$", from + 1) + 1);
    return to - from >= tag.length * 2 && text.slice(to - tag.length, to) === tag;
  }
  return text[to - 1] === "\n";
}

/* ---------- tabel dan alias yang berlaku ---------- */

interface Source {
  path: Token[];
  alias: Token | null;
  /** Terisi untuk subquery di FROM. */
  query: Scope | null;
}

interface Cte {
  name: Token;
  columns: Token[] | null;
  query: Scope | null;
}

/** Satu SELECT, UPDATE, atau sejenisnya, dengan tabel yang bisa dirujuk di dalamnya. */
interface Scope {
  parent: Scope | null;
  /** Subquery di FROM dan CTE tidak bisa melihat kolom dari query luarnya. */
  isolated: boolean;
  sources: Source[];
  ctes: Cte[];
  /** Isi daftar SELECT, dipecah per koma. */
  items: Token[][];
}

/** Satu tingkat kurung. */
interface Frame {
  scope: Scope;
  outer: Scope | null;
  isolated: boolean;
  /** Scope ini dibuat untuk frame ini dan belum dipakai oleh SELECT mana pun. */
  fresh: boolean;
  first: string;
  verb: boolean;
  clause: string;
  /** Berikutnya harus nama tabel. */
  expecting: boolean;
  /** Koma berikutnya memulai tabel baru. */
  list: boolean;
  /** Tabel yang baru dibaca, yang mungkin diikuti alias. */
  source: Source | null;
  cte: { stage: "name" | "body" | "after"; item: Cte | null } | null;
  /** Kurung setelah VALUES, yang isinya tidak bisa merujuk kolom. */
  values: boolean;
  /** Kurung setelah USING, yang kolomnya harus ditulis tanpa nama tabel. */
  using: boolean;
}

const newScope = (parent: Scope | null, isolated: boolean, ctes: Cte[] = []): Scope => ({
  parent,
  isolated,
  sources: [],
  ctes,
  items: [],
});

const newFrame = (scope: Scope, outer: Scope | null, change: Partial<Frame> = {}): Frame => ({
  scope,
  outer,
  isolated: false,
  fresh: false,
  first: "",
  verb: false,
  clause: "",
  expecting: false,
  list: false,
  source: null,
  cte: null,
  values: false,
  using: false,
  ...change,
});

const set = (text: string) => new Set(text.split(" "));
const QUERY_START = set("select with values insert update delete merge table");
/** Kata yang boleh ada sebelum nama tabel. */
const BEFORE_TABLE = set("only lateral if exists not ignore low_priority concurrently");
/** Tidak semua kata ini reserved, tapi setelah nama tabel artinya bukan alias. */
const NOT_ALIAS = set(
  "set values add drop alter rename modify change force use ignore partition cascade restrict owner enable disable begin commit rollback",
);
const ENDS_LIST = set(
  "set where group order having limit offset values returning window union except intersect for fetch add drop",
);

/** Keadaan tepat sebelum nama yang sedang diketik. */
type Position = Pick<Frame, "scope" | "first" | "clause" | "expecting" | "source" | "cte" | "values" | "using">;

/**
 * Baca seluruh statement, lalu kembalikan keadaan di token ke-`target`.
 * `gap` adalah token setelah titik yang belum selesai diketik. Di `SELECT o.| FROM orders o`,
 * FROM tetap sebuah keyword, bukan kolom milik o.
 */
function parse(tokens: Token[], target: number, gap: number, engine: Engine): Position | null {
  const { reserved } = ENGINES[engine];
  const isName = (token: Token | undefined) =>
    token?.kind === "quoted" || (token?.kind === "name" && !reserved.has(token.word));
  const top = newScope(null, true);
  const frames = [newFrame(top, null, { fresh: true, isolated: true })];
  let position: Position | null = null;

  for (let i = 0; i <= tokens.length; i++) {
    const frame = frames[frames.length - 1];
    if (i === target) position = { ...frame };
    if (i === tokens.length) break;
    const token = tokens[i];
    const { word } = token;
    const next = tokens[i + 1];

    if (word === "(") {
      if (frame.clause === "select") frame.scope.items.at(-1)?.push(token);
      const startsQuery = next?.word === "(" || (next?.kind === "name" && QUERY_START.has(next.word));
      if (frame.cte?.stage === "body" && frame.cte.item) {
        const { item } = frame.cte;
        if (!startsQuery && tokens[i - 1]?.word !== "as" && tokens[i - 1]?.word !== "materialized") {
          // Daftar nama kolom: WITH x (a, b) AS ...
          item.columns = [];
          while (tokens[i + 1] && tokens[i + 1].word !== ")") if (isName(tokens[++i])) item.columns.push(tokens[i]);
          i++;
          continue;
        }
        item.query = newScope(frame.scope, true);
        frame.cte = { stage: "after", item: null };
        frames.push(newFrame(item.query, frame.scope, { isolated: true, fresh: true }));
      } else if (frame.expecting && startsQuery) {
        const query = newScope(frame.scope, true);
        const source: Source = { path: [], alias: null, query };
        frame.scope.sources.push(source);
        frame.source = source;
        frame.expecting = false;
        frames.push(newFrame(query, frame.scope, { isolated: true, fresh: true }));
      } else {
        // Kurung biasa memakai scope yang sama. Kalau ternyata berisi SELECT, scope barunya dibuat di sana.
        frames.push(
          newFrame(frame.scope, frame.scope, {
            // FROM (a JOIN b ON ...)
            expecting: frame.expecting,
            list: frame.expecting,
            values: frame.values || frame.clause === "values",
            using: tokens[i - 1]?.word === "using",
          }),
        );
        frame.expecting = false;
        frame.source = null;
      }
      continue;
    }
    if (word === ")") {
      if (frames.length > 1) frames.pop();
      continue;
    }
    if (word === ",") {
      if (frame.cte) frame.cte = { stage: "name", item: null };
      else if (frame.clause === "select") frame.scope.items.push([]);
      else if (frame.list) frame.expecting = true;
      frame.source = null;
      continue;
    }

    if (frame.cte) {
      if (frame.cte.stage === "name" && word !== "recursive" && isName(token)) {
        const item: Cte = { name: token, columns: null, query: null };
        frame.scope.ctes.push(item);
        frame.cte = { stage: "body", item };
        continue;
      }
      if (word === "recursive" || word === "as" || word === "not" || word === "materialized") continue;
      frame.cte = null;
    }

    if (frame.expecting) {
      if (token.kind === "name" && BEFORE_TABLE.has(word)) continue;
      frame.expecting = false;
      if (isName(token)) {
        const path = [token];
        while (tokens[i + 1]?.word === ".") {
          i++;
          if (!isName(tokens[i + 1])) break;
          path.push(tokens[++i]);
        }
        frame.source = { path, alias: null, query: null };
        frame.scope.sources.push(frame.source);
        frame.fresh = false;
        continue;
      }
    } else if (frame.source) {
      if (word === "as") continue;
      const { source } = frame;
      frame.source = null;
      if (isName(token) && !NOT_ALIAS.has(word)) {
        source.alias = token;
        continue;
      }
    }

    if (token.kind !== "name" || (tokens[i - 1]?.word === "." && i !== gap)) {
      if (frame.clause === "select") frame.scope.items.at(-1)?.push(token);
      continue;
    }
    if (!frame.first && word !== "explain" && word !== "analyze") frame.first = word;

    if (word === "with" && !frame.verb && frame.first === "with") {
      frame.cte = { stage: "name", item: null };
    } else if (word === "select") {
      if (!frame.fresh) {
        // SELECT di dalam kurung, atau setelah UNION dan INSERT: tabel sebelumnya tidak berlaku lagi.
        frame.scope = newScope(frame.outer, frame.isolated, frame.verb ? frame.scope.ctes : []);
      }
      frame.scope.items = [[]];
      frame.fresh = false;
      frame.verb = true;
      frame.list = false;
      frame.clause = "select";
    } else if (word === "from" && frame.verb && !isDistinctFrom(tokens, i)) {
      frame.clause = "from";
      frame.expecting = frame.list = true;
    } else if (word === "join" || word === "straight_join") {
      frame.clause = "from";
      frame.expecting = frame.list = true;
    } else if (word === "update" && !frame.verb) {
      frame.clause = "update";
      frame.verb = frame.expecting = frame.list = true;
    } else if ((word === "insert" || word === "delete" || word === "replace" || word === "merge") && !frame.verb) {
      frame.verb = true;
      frame.clause = word;
    } else if (
      (word === "into" && frame.verb) ||
      word === "references" ||
      ((word === "table" || word === "view") && frame.first !== "create" && !frame.verb) ||
      ((word === "truncate" || word === "describe" || word === "desc") && frame.first === word && !frame.verb) ||
      (word === "on" && frame.first === "create") ||
      (word === "using" && frame.first === "delete" && next?.word !== "(")
    ) {
      frame.clause = word;
      frame.expecting = true;
      frame.list = word !== "into" && word !== "references" && word !== "on";
    } else if (ENDS_LIST.has(word)) {
      frame.clause = word;
      frame.list = false;
    } else if (frame.clause === "select") {
      frame.scope.items.at(-1)?.push(token);
    }
  }
  return position;
}

/** `a IS DISTINCT FROM b` membandingkan dua nilai, bukan menyebut tabel. */
function isDistinctFrom(tokens: Token[], i: number): boolean {
  return tokens[i - 1]?.word === "distinct" && (tokens[i - 2]?.word === "is" || tokens[i - 2]?.word === "not");
}

/* ---------- saran ---------- */

const BOTH = `SELECT|FROM|WHERE|GROUP BY|ORDER BY|HAVING|LIMIT|OFFSET|JOIN|LEFT JOIN|RIGHT JOIN|INNER JOIN|CROSS JOIN|ON|USING
|AS|AND|OR|NOT|IN|IS NULL|IS NOT NULL|LIKE|BETWEEN|EXISTS|DISTINCT|UNION|UNION ALL|EXCEPT|INTERSECT|WITH|WITH RECURSIVE
|CASE|WHEN|THEN|ELSE|END|ASC|DESC|INSERT INTO|VALUES|UPDATE|SET|DELETE FROM|CREATE TABLE|CREATE VIEW|CREATE INDEX
|ALTER TABLE|ADD COLUMN|DROP COLUMN|DROP TABLE|TRUNCATE TABLE|EXPLAIN|EXPLAIN ANALYZE|BEGIN|COMMIT|ROLLBACK|NULL|TRUE|FALSE
|DEFAULT|PRIMARY KEY|FOREIGN KEY|REFERENCES|INTERVAL|OVER|PARTITION BY`;
const KEYWORDS: Record<Engine, string[]> = {
  postgres: `${BOTH}|FULL JOIN|LATERAL|ILIKE|RETURNING|ON CONFLICT|DO NOTHING|DO UPDATE SET|NULLS FIRST|NULLS LAST`
    .replaceAll("\n", "")
    .split("|"),
  mysql: `${BOTH}|ON DUPLICATE KEY UPDATE|INSERT IGNORE INTO|REPLACE INTO|SHOW TABLES|SHOW CREATE TABLE|DESCRIBE|USE|CALL|DELIMITER`
    .replaceAll("\n", "")
    .split("|"),
};
const STARTS =
  /^(SELECT|WITH|INSERT|REPLACE|UPDATE|DELETE|CREATE|ALTER|DROP TABLE|TRUNCATE|EXPLAIN|BEGIN|COMMIT|ROLLBACK|SHOW|DESCRIBE|USE|CALL|DELIMITER)\b/;

export function suggest(text: string, cursor: number, engine: Engine, catalog: Catalog): Suggestions | null {
  const range = statementRange(text, cursor, engine);
  const tokens = tokenize(text, range.from, range.to, cursor, engine);
  if (!tokens) return null;

  // Nama yang sedang diketik, lalu mundur melewati titik: schema.tabel.kol|
  let index = tokens.findIndex((token) => token.to >= cursor);
  if (index < 0) index = tokens.length;
  else if (tokens[index].to === cursor && !/name|quoted/.test(tokens[index].kind)) {
    if (tokens[index].kind === "value" && cursor > tokens[index].from && /\d/.test(text[tokens[index].from])) return null;
    index++;
  }
  const current = tokens[index]?.from < cursor ? tokens[index] : null;
  const parents: Token[] = [];
  let target = index;
  while (tokens[target - 1]?.word === ".") {
    const parent = tokens[target - 2];
    if (parent?.kind !== "name" && parent?.kind !== "quoted") return null;
    parents.unshift(parent);
    target -= 2;
  }
  const before = tokens[target - 1];
  // Variabel @x dan cast ::tipe.
  if (before?.word === "@" || before?.word === ":") return null;

  const position = parse(tokens, target, parents.length && !current ? index : -1, engine);
  if (!position) return null;

  const quoted = current?.kind === "quoted";
  // Nama dalam tanda kutip yang sudah ditutup tepat sebelum kursor.
  if (quoted && current.to === cursor && cursor - current.from > 1 && text[cursor - 1] === ENGINES[engine].quote) return null;
  const from = current ? current.from + (quoted ? 1 : 0) : cursor;
  const to = quoted ? current.to : cursor;
  const typed = text.slice(from, cursor);
  const reader = new Reader(engine, withUse(text, range.from, engine, catalog));

  let items = parents.length
    ? reader.members(parents, position)
    : reader.names(position, before, typed, tokens, target);
  if (quoted) {
    // Tanda kutip pembuka sudah diketik, jadi tinggal isi dan penutupnya.
    const { quote } = ENGINES[engine];
    items = items
      .filter((item) => item.type !== "keyword")
      .map((item) => ({ ...item, insert: item.label.replaceAll(quote, quote + quote) + quote }));
  }
  if (!items.length) return null;
  const same = typed.toLowerCase();
  return { from, to, items, exact: !quoted && items.some((item) => item.insert.toLowerCase() === same) };
}

/** Batas statement di posisi kursor. Setelah titik koma, statement baru dianggap sudah dimulai. */
function statementRange(text: string, cursor: number, engine: Engine) {
  const statement = splitStatements(text, engine).filter((item) => item.from < cursor).at(-1);
  if (!statement) return { from: cursor, to: cursor };
  const terminated = statement.from + statement.sql.length < statement.to;
  if (terminated && cursor >= statement.to) return { from: statement.to, to: cursor };
  return { from: statement.from, to: Math.max(statement.to, cursor) };
}

/** Di MySQL, statement USE sebelum kursor mengganti database bawaan. */
function withUse(text: string, before: number, engine: Engine, catalog: Catalog): Catalog {
  if (engine !== "mysql") return catalog;
  for (const { sql } of splitStatements(text.slice(0, before), engine).reverse()) {
    const name = /^use\s+(`[^`]+`|[\w$]+)$/i.exec(sql)?.[1];
    if (name) return { ...catalog, defaultSchema: name.replaceAll("`", "") };
  }
  return catalog;
}

class Reader {
  constructor(
    private engine: Engine,
    private catalog: Catalog,
  ) {}

  /** PostgreSQL mengubah nama tanpa tanda kutip menjadi huruf kecil. MySQL mengabaikan besar kecilnya. */
  private matches(token: Token, name: string): boolean {
    if (this.engine === "mysql") return token.text.toLowerCase() === name.toLowerCase();
    return (token.kind === "quoted" ? token.text : token.word) === name;
  }

  private nameOf(token: Token): string {
    return this.engine === "postgres" && token.kind === "name" ? token.word : token.text;
  }

  private quote(name: string): string {
    return quoteIdentifier(name, this.engine);
  }

  private table(path: Token[]): CatalogTable | undefined {
    const name = path[path.length - 1];
    const parent = path[path.length - 2];
    const schema = parent
      ? this.catalog.schemas().find((item) => this.matches(parent, item))
      : this.catalog.defaultSchema;
    return schema ? this.catalog.tables(schema).find((item) => this.matches(name, item.name)) : undefined;
  }

  private tableColumns(path: Token[]): Column[] {
    return (this.table(path)?.columns ?? []).map((column) => ({
      name: column.name,
      typeName: column.typeName,
      type: column.primaryKey ? "primary" : column.foreignKey ? "foreign" : "column",
    }));
  }

  private findCte(name: Token, scope: Scope): Cte | undefined {
    for (let at: Scope | null = scope; at; at = at.parent) {
      const found = at.ctes.find((cte) => this.matches(name, this.nameOf(cte.name)));
      if (found) return found;
    }
  }

  private sourceColumns(source: Source, scope: Scope, seen: Set<Scope>): Column[] {
    if (source.query) return this.outputColumns(source.query, seen);
    const cte = source.path.length === 1 && this.findCte(source.path[0], scope);
    if (!cte) return this.tableColumns(source.path);
    const columns = cte.query ? this.outputColumns(cte.query, seen) : [];
    return cte.columns
      ? cte.columns.map((name, i) => ({ name: this.nameOf(name), typeName: columns[i]?.typeName ?? "", type: "column" }))
      : columns;
  }

  /** Kolom hasil sebuah subquery atau CTE, dibaca dari daftar SELECT-nya. */
  private outputColumns(scope: Scope, seen: Set<Scope>): Column[] {
    if (seen.has(scope)) return []; // CTE yang merujuk dirinya sendiri.
    const inside = new Set(seen).add(scope);
    const plain = (columns: Column[]) => columns.map((column) => ({ ...column, type: "column" as const }));
    return scope.items.flatMap((tokens): Column[] => {
      const item = tokens[0]?.word === "distinct" || tokens[0]?.word === "all" ? tokens.slice(1) : tokens;
      const last = item[item.length - 1];
      const previous = item[item.length - 2];
      if (!last) return [];
      if (last.word === "*") {
        if (item.length === 1) return plain(scope.sources.flatMap((source) => this.sourceColumns(source, scope, inside)));
        if (previous.word !== ".") return [];
        const source = scope.sources.find((candidate) => this.isNamed(candidate, item[item.length - 3]));
        return source ? plain(this.sourceColumns(source, scope, inside)) : [];
      }
      if (last.kind !== "name" && last.kind !== "quoted") return [];
      const { reserved } = ENGINES[this.engine];
      const isPath = item.every((token, i) => (i % 2 ? token.word === "." : token.word !== "."));
      if (isPath) {
        const owners = previous ? scope.sources.filter((source) => this.isNamed(source, item[item.length - 3])) : scope.sources;
        const found = owners
          .flatMap((source) => this.sourceColumns(source, scope, inside))
          .find((column) => this.matches(last, column.name));
        return [{ name: found?.name ?? this.nameOf(last), typeName: found?.typeName ?? "", type: "column" }];
      }
      const alias =
        previous.word === "as" ||
        (!reserved.has(last.word) &&
          (previous.kind === "value" ||
            previous.kind === "quoted" ||
            previous.word === "(" ||
            previous.word === "end" ||
            (previous.kind === "name" && !reserved.has(previous.word))));
      return alias ? [{ name: this.nameOf(last), typeName: "", type: "column" }] : [];
    });
  }

  private isNamed(source: Source, name: Token | undefined): boolean {
    const own = source.alias ?? source.path[source.path.length - 1];
    return !!name && !!own && this.matches(name, this.nameOf(own));
  }

  /** Sumber yang terlihat dari posisi kursor, dari query terdalam ke luar. */
  private visible(scope: Scope): { source: Source; scope: Scope }[] {
    const found = [];
    for (let at: Scope | null = scope; at; at = at.isolated ? null : at.parent) {
      for (const source of at.sources) found.push({ source, scope: at });
    }
    return found;
  }

  private tableItems(schema: string): Suggestion[] {
    return this.catalog.tables(schema).map((table) => ({
      label: table.name,
      insert: this.quote(table.name),
      type: table.kind,
      detail: table.kind === "view" ? "view" : "tabel",
      boost: 10,
    }));
  }

  private columnItems(columns: Column[], boost: number): Suggestion[] {
    return columns.map(({ name, typeName, type }) => ({
      label: name,
      insert: this.quote(name),
      type,
      detail: typeName,
      boost,
    }));
  }

  /** Setelah titik: kolom dari alias atau tabel, atau tabel dari schema. */
  members(parents: Token[], position: Position): Suggestion[] {
    const last = parents[parents.length - 1];
    const schema = this.catalog.schemas().find((name) => this.matches(last, name));
    if (position.expecting) return schema ? this.tableItems(schema) : [];
    if (parents.length === 1) {
      const owner = this.visible(position.scope).find(({ source }) => this.isNamed(source, last));
      if (owner) return this.columnItems(this.sourceColumns(owner.source, owner.scope, new Set()), 20);
    }
    // Tabelnya mungkin belum disebut di FROM, misalnya saat daftar SELECT ditulis lebih dulu.
    const columns = this.columnItems(this.tableColumns(parents), 20);
    return columns.length || !schema || parents.length > 1 ? columns : this.tableItems(schema);
  }

  names(position: Position, before: Token | undefined, typed: string, tokens: Token[], target: number): Suggestion[] {
    const { scope, clause } = position;
    const start = target === 0 || (target === 1 && before?.word === "explain");
    if (start) return this.keywords(typed, (keyword) => STARTS.test(keyword));
    if (before?.word === "as") {
      // Setelah AS biasanya nama baru, yang tidak bisa ditebak.
      return position.first === "create" ? this.keywords(typed, (keyword) => /^(SELECT|WITH)$/.test(keyword)) : [];
    }
    if (position.cte) return position.cte.stage === "after" ? this.keywords(typed) : [];
    if (position.expecting) {
      const ctes = [];
      for (let at: Scope | null = scope; at; at = at.parent) ctes.push(...at.ctes);
      return [
        ...ctes.map((cte): Suggestion => {
          const name = this.nameOf(cte.name);
          return { label: name, insert: this.quote(name), type: "query", detail: "CTE", boost: 20 };
        }),
        ...(this.catalog.defaultSchema ? this.tableItems(this.catalog.defaultSchema) : []),
        ...this.catalog.schemas().map(
          (name): Suggestion => ({ label: name, insert: this.quote(name), type: "schema", detail: "schema", boost: 0 }),
        ),
        ...(before?.word === "(" ? this.keywords(typed, (keyword) => keyword === "SELECT") : []),
      ];
    }
    // Satu huruf setelah nama tabel lebih mungkin sebuah alias daripada awal keyword.
    if (position.source) return typed.length === 1 ? [] : this.keywords(typed);
    if (position.values) return this.keywords(typed);

    let sources = this.visible(scope);
    // Di PostgreSQL, kolom yang diisi oleh SET harus milik tabel yang di-update dan ditulis tanpa nama tabel.
    const assigning = clause === "set" && (before?.word === "set" || before?.word === ",");
    if (assigning && this.engine === "postgres") sources = sources.slice(0, 1);
    const groups = sources.map(({ source, scope: owner }) => ({
      name: source.alias ?? source.path[source.path.length - 1],
      source,
      inner: owner === scope,
      columns: this.sourceColumns(source, owner, new Set()),
    }));
    const count = new Map<string, number>();
    for (const { columns } of groups) {
      for (const name of new Set(columns.map((column) => column.name))) count.set(name, (count.get(name) ?? 0) + 1);
    }
    const items: Suggestion[] = [];
    for (const { name, inner, columns } of groups) {
      const owner = name && this.nameOf(name);
      for (const item of this.columnItems(columns, inner ? 20 : 15)) {
        if (owner && groups.length > 1) {
          item.detail = item.detail ? `${owner}, ${item.detail}` : owner;
          // Kolom yang ada di beberapa tabel harus ditulis lengkap, kalau tidak server menolaknya.
          if (count.get(item.label)! > 1 && !position.using) item.insert = `${this.quote(owner)}.${item.insert}`;
        }
        items.push(item);
      }
    }
    if (!position.using) {
      for (const { name, source } of groups) {
        if (!name) continue;
        const table = source.path[source.path.length - 1];
        const label = this.nameOf(name);
        const detail = source.query ? "subquery" : source.alias ? this.nameOf(table) : "tabel";
        items.push({ label, insert: this.quote(label), type: "alias", detail, boost: 10 });
      }
    }
    const written = tokens[target + 1]?.word;
    return [...items, ...this.keywords(typed, (keyword) => !(keyword === "FROM" && written === "from"))];
  }

  /** Keyword hanya dicocokkan dari awal kata, dan mengikuti huruf besar atau kecil yang diketik. */
  private keywords(typed: string, allow: (keyword: string) => boolean = () => true): Suggestion[] {
    const lower = typed !== "" && typed === typed.toLowerCase();
    return KEYWORDS[this.engine]
      .filter((keyword) => keyword.startsWith(typed.toUpperCase()) && allow(keyword))
      .map((keyword) => {
        const label = lower ? keyword.toLowerCase() : keyword;
        return { label, insert: label, type: "keyword", detail: "", boost: 0 };
      });
  }
}
