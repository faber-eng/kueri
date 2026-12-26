import type { Connection, Engine } from "./types";

/** Semua perbedaan antar database yang perlu diketahui UI. Komponen cukup membaca dari sini. */
interface EngineInfo {
  label: string;
  port: number;
  /** Di MySQL koneksi boleh dibuka tanpa memilih database. */
  databaseRequired: boolean;
  /** Database berisi schema, dan satu session hanya bisa melihat satu database. */
  databaseLevel: boolean;
  urlExample: string;
  /** Schema yang dipakai kalau nama tabel ditulis tanpa schema. */
  defaultSchema: (connection: Connection) => string;
  quote: '"' | "`";
  /** Nama yang bisa ditulis tanpa tanda kutip. PostgreSQL mengubah huruf besar menjadi huruf kecil. */
  plainName: RegExp;
  /** Kata yang tidak bisa dipakai sebagai nama tanpa tanda kutip. */
  reserved: Set<string>;
}

const words = (text: string) => new Set(text.trim().split(/\s+/));

export const ENGINES: Record<Engine, EngineInfo> = {
  postgres: {
    label: "PostgreSQL",
    port: 5432,
    databaseRequired: true,
    databaseLevel: true,
    urlExample: "postgresql://user@host:5432/database",
    defaultSchema: () => "public",
    quote: '"',
    plainName: /^[a-z_][a-z0-9_$]*$/,
    reserved: words(`all analyse analyze and any array as asc asymmetric authorization binary both case cast
      check collate collation column concurrently constraint create cross current_catalog current_date
      current_role current_schema current_time current_timestamp current_user default deferrable desc distinct
      do else end except false fetch for foreign freeze from full grant group having ilike in initially inner
      intersect into is isnull join lateral leading left like limit localtime localtimestamp natural not
      notnull null offset on only or order outer overlaps placing primary references returning right select
      session_user similar some symmetric system_user table tablesample then to trailing true union unique user
      using variadic verbose when where window with`),
  },
  mysql: {
    label: "MySQL",
    port: 3306,
    databaseRequired: false,
    databaseLevel: false,
    urlExample: "mysql://user@host:3306/database",
    defaultSchema: (connection) => connection.database,
    quote: "`",
    plainName: /^[A-Za-z_][A-Za-z0-9_$]*$/,
    reserved: words(`accessible add all alter analyze and as asc asensitive before between bigint binary blob
      both by call cascade case change char character check collate column condition constraint continue convert
      create cross cube cume_dist current_date current_time current_timestamp current_user cursor database
      databases day_hour day_microsecond day_minute day_second dec decimal declare default delayed delete
      dense_rank desc describe deterministic distinct distinctrow div double drop dual each else elseif empty
      enclosed escaped except exists exit explain false fetch first_value float float4 float8 for force foreign
      from fulltext function generated get grant group grouping groups having high_priority hour_microsecond
      hour_minute hour_second if ignore in index infile inner inout insensitive insert int int1 int2 int3 int4
      int8 integer intersect interval into io_after_gtids io_before_gtids is iterate join json_table key keys
      kill lag last_value lateral lead leading leave left like limit linear lines load localtime localtimestamp
      lock long longblob longtext loop low_priority manual match maxvalue mediumblob mediumint mediumtext
      middleint minute_microsecond minute_second mod modifies natural not no_write_to_binlog nth_value ntile
      null numeric of on optimize optimizer_costs option optionally or order out outer outfile over parallel
      partition percent_rank precision primary procedure purge qualify range rank read reads read_write real
      recursive references regexp release rename repeat replace require resignal restrict return revoke right
      rlike row rows row_number schema schemas second_microsecond select sensitive separator set show signal
      smallint spatial specific sql sqlexception sqlstate sqlwarning sql_big_result sql_calc_found_rows
      sql_small_result ssl starting stored straight_join system table tablesample terminated then tinyblob
      tinyint tinytext to trailing trigger true undo union unique unlock unsigned update usage use using
      utc_date utc_time utc_timestamp values varbinary varchar varcharacter varying virtual when where while
      window with write xor year_month zerofill`),
  },
};

export function quoteIdentifier(name: string, engine: Engine): string {
  const { quote, plainName, reserved } = ENGINES[engine];
  if (plainName.test(name) && !reserved.has(name.toLowerCase())) return name;
  return quote + name.replaceAll(quote, quote + quote) + quote;
}

/** Nama tabel siap pakai di query. Schema tidak ditulis kalau sudah menjadi bawaan koneksinya. */
export function qualifiedName(connection: Connection, schema: string, table: string): string {
  const { engine } = connection;
  const name = quoteIdentifier(table, engine);
  if (schema === ENGINES[engine].defaultSchema(connection)) return name;
  return `${quoteIdentifier(schema, engine)}.${name}`;
}
