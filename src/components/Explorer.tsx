import {
  ArrowClockwise,
  CaretRight,
  Columns,
  Cylinder,
  Database,
  Eye,
  FileSql,
  FolderSimple,
  Graph,
  Key,
  LinkSimple,
  ListNumbers,
  LockSimple,
  PencilSimple,
  Plug,
  Plus,
  Rows,
  Table,
  TerminalWindow,
  type Icon,
} from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { openDdl, openErd } from "../objectActions";
import { openTable } from "../tableActions";
import { loadNode, newConsole, nodeKey, openDialog, previewTable, refreshExplorer, toggleNode } from "../actions";
import { databaseName, shownDatabases, toDatabase, type Target } from "../lib/databases";
import { ENGINES } from "../lib/engines";
import type { Connection, Relation, TableDetails } from "../lib/types";
import { useApp } from "../store";
import { IconButton } from "./IconButton";

export function Explorer({ width }: { width: number }) {
  const connections = useApp((state) => state.connections);
  const ready = useApp((state) => state.status === "ready");
  return (
    <aside className="explorer" style={{ width }} aria-label="Database explorer">
      <div className="heading">
        <h1>Database</h1>
        <IconButton icon={Plus} label="Tambah koneksi" onClick={() => openDialog({ kind: "connection", id: null })} />
        <IconButton
          icon={TerminalWindow}
          label="Console baru (Cmd+T)"
          disabled={!connections.length}
          onClick={() => newConsole()}
        />
        <IconButton
          icon={ArrowClockwise}
          label="Muat ulang schema"
          disabled={!connections.length}
          onClick={refreshExplorer}
        />
      </div>
      <div className="tree">
        {connections.map((connection) => (
          <ConnectionNode key={connection.id} connection={connection} />
        ))}
        {ready && !connections.length && (
          <div className="message">
            <Plug className="big" aria-hidden />
            <p>Belum ada koneksi.</p>
          </div>
        )}
      </div>
    </aside>
  );
}

const targetOf = ([connectionId, database]: string[]): Target => ({ connectionId, database });

function ConnectionNode({ connection }: { connection: Connection }) {
  const path = [connection.id];
  const { databaseLevel } = ENGINES[connection.engine];
  // Di PostgreSQL ada tingkat database sebelum schema. Di MySQL keduanya sama.
  const childOf = (name: string) =>
    databaseLevel ? (
      <DatabaseNode key={name} connection={connection} path={[connection.id, toDatabase(connection, name)]} />
    ) : (
      <SchemaNode key={name} path={[connection.id, "", name]} />
    );
  return (
    <Branch
      path={path}
      icon={Database}
      label={connection.name}
      environment={connection.environment}
      extra={
        <>
          <DatabaseCount connection={connection} />
          {connection.readOnly && (
            <span className="lock" title="Read-only">
              <LockSimple aria-label="Read-only" />
            </span>
          )}
          <IconButton
            icon={PencilSimple}
            label={`Edit koneksi ${connection.name}`}
            className="hover"
            onClick={() => openDialog({ kind: "connection", id: connection.id })}
          />
        </>
      }
    >
      <Loaded path={path} empty="Tidak ada database yang bisa dibuka.">
        {(all: string[]) => {
          const shown = shownDatabases(connection, all);
          if (!shown.length) return <div className="row leaf dim">Database yang dipilih tidak ada di server.</div>;
          return shown.map(childOf);
        }}
      </Loaded>
    </Branch>
  );
}

/** Jumlah database yang tampil, sekaligus tombol untuk memilihnya. Muncul setelah daftarnya terbaca. */
function DatabaseCount({ connection }: { connection: Connection }) {
  const node = useApp((state) => state.nodes[nodeKey([connection.id])]);
  if (node?.status !== "ready") return null;
  const all = node.data as string[];
  const text = `${shownDatabases(connection, all).length} dari ${all.length}`;
  return (
    <button
      type="button"
      className="count"
      title="Pilih database yang tampil"
      aria-label={`Pilih database ${connection.name}, ${text} tampil`}
      onClick={() => openDialog({ kind: "databases", connectionId: connection.id })}
    >
      {text}
    </button>
  );
}

function DatabaseNode({ connection, path }: { connection: Connection; path: string[] }) {
  return (
    <Branch path={path} icon={Cylinder} label={databaseName(connection, path[1])}>
      <Loaded path={path} empty="Tidak ada schema yang bisa dibaca.">
        {(schemas: string[]) => schemas.map((schema) => <SchemaNode key={schema} path={[...path, schema]} />)}
      </Loaded>
    </Branch>
  );
}

function SchemaNode({ path }: { path: string[] }) {
  return (
    <Branch
      path={path}
      icon={FolderSimple}
      label={path[2]}
      extra={
        <IconButton
          icon={Graph}
          label={`Diagram relasi ${path[2]}`}
          className="hover"
          onClick={() => openErd(targetOf(path), path[2])}
        />
      }
    >
      <Loaded path={path} empty="Schema ini belum punya tabel.">
        {(relations: Relation[]) =>
          relations.map((relation) => (
            <RelationNode key={relation.name} path={[...path, relation.name]} relation={relation} />
          ))
        }
      </Loaded>
    </Branch>
  );
}

function RelationNode({ path, relation }: { path: string[]; relation: Relation }) {
  const [, , schema, name] = path;
  const target = targetOf(path);
  return (
    <Branch
      path={path}
      icon={relation.kind === "view" ? Eye : Table}
      label={name}
      onOpen={() => openTable(target, schema, name, relation.kind === "view")}
      extra={
        <>
          <IconButton
            icon={FileSql}
            label={`Lihat DDL ${name}`}
            className="hover"
            onClick={() => openDdl(target, schema, name)}
          />
          <IconButton
            icon={TerminalWindow}
            label={`Lihat isi ${name} di console baru`}
            className="hover"
            onClick={() => previewTable(target, schema, name)}
          />
          <IconButton
            icon={Rows}
            label={`Buka data ${name}`}
            className="hover"
            onClick={() => openTable(target, schema, name, relation.kind === "view")}
          />
        </>
      }
    >
      <Loaded path={path}>
        {(details: TableDetails) => (
          <>
            <Group path={[...path, "kolom"]} count={details.columns.length}>
              {details.columns.map((column) => (
                <Leaf
                  key={column.name}
                  icon={column.primaryKey ? Key : column.foreignKey ? LinkSimple : Columns}
                  label={column.name}
                  note={column.typeName}
                  title={`${column.name} ${column.typeName}${column.nullable ? "" : " NOT NULL"}`}
                />
              ))}
            </Group>
            <Group path={[...path, "key"]} count={details.keys.length}>
              {details.keys.map((key) => (
                <Leaf key={key.name} icon={key.foreign ? LinkSimple : Key} label={key.name} title={key.definition} />
              ))}
            </Group>
            <Group path={[...path, "index"]} count={details.indexes.length}>
              {details.indexes.map((index) => (
                <Leaf key={index.name} icon={ListNumbers} label={index.name} title={index.definition} />
              ))}
            </Group>
          </>
        )}
      </Loaded>
    </Branch>
  );
}

function Group({ path, count, children }: { path: string[]; count: number; children: ReactNode }) {
  if (!count) return null;
  return (
    <Branch path={path} icon={FolderSimple} label={path[4]} note={String(count)}>
      {children}
    </Branch>
  );
}

interface BranchProps {
  path: string[];
  icon: Icon;
  label: string;
  note?: string;
  environment?: string;
  extra?: ReactNode;
  /** Dipanggil saat node diklik dua kali. */
  onOpen?: () => void;
  children: ReactNode;
}

function Branch({ path, icon: Glyph, label, note, environment, extra, onOpen, children }: BranchProps) {
  const key = nodeKey(path);
  const open = useApp((state) => state.expanded[key] ?? false);
  const selected = useApp((state) => state.selected === key);
  return (
    <>
      <div className={selected ? "row selected" : "row"} data-env={environment}>
        <button type="button" className="toggle" aria-expanded={open} title={onOpen ? `${label}, klik dua kali untuk membuka datanya` : label} onClick={() => toggleNode(path)} onDoubleClick={onOpen}>
          <CaretRight className="caret" aria-hidden />
          <Glyph className={environment ? "conn" : undefined} aria-hidden />
          <span>{label}</span>
          {note && <small>{note}</small>}
        </button>
        {extra}
      </div>
      {open && <div className="branch">{children}</div>}
    </>
  );
}

function Leaf({ icon: Glyph, label, note, title }: { icon: Icon; label: string; note?: string; title: string }) {
  return (
    <div className="row leaf" title={title}>
      <Glyph aria-hidden />
      <span>{label}</span>
      {note && <small>{note}</small>}
    </div>
  );
}

/** Menampilkan kondisi memuat, error, kosong, atau isi dari satu node. */
function Loaded<T>({ path, empty, children }: { path: string[]; empty?: string; children: (data: T) => ReactNode }) {
  const node = useApp((state) => state.nodes[nodeKey(path)]);
  if (!node || node.status === "loading") return <div className="row leaf dim">Memuat…</div>;
  if (node.status === "error") {
    return (
      <div className="failed" role="alert">
        <p>{node.error.message}</p>
        <button type="button" className="bordered" onClick={() => void loadNode(path)}>
          <ArrowClockwise aria-hidden />
          Coba lagi
        </button>
      </div>
    );
  }
  if (empty && Array.isArray(node.data) && !node.data.length) return <div className="row leaf dim">{empty}</div>;
  return children(node.data as T);
}
