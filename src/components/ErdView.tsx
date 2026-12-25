import {
  ArrowClockwise,
  ArrowsIn,
  Columns,
  Graph,
  Key,
  LinkSimple,
  MagnifyingGlassMinus,
  MagnifyingGlassPlus,
  Table,
} from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { loadObject, type ErdData } from "../objectActions";
import { layout, type Box, type Line } from "../lib/erd";
import { formatNumber } from "../lib/format";
import type { ErdTab } from "../store";
import { openTable } from "../tableActions";
import { IconButton } from "./IconButton";
import { ObjectLoader } from "./ObjectLoader";

const MIN_ZOOM = 0.2;
const MAX_ZOOM = 2;
const clamp = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

export function ErdView({ tab }: { tab: ErdTab }) {
  return <ObjectLoader tab={tab}>{(data: ErdData) => <Diagram tab={tab} data={data} />}</ObjectLoader>;
}

function Diagram({ tab, data }: { tab: ErdTab; data: ErdData }) {
  const [allColumns, setAllColumns] = useState(false);
  const [zoom, setZoom] = useState(1);
  /** Tabel yang ditunjuk atau difokuskan. Garisnya ditonjolkan. */
  const [active, setActive] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const diagram = useMemo(() => layout(tab.schema, data.tables, data.foreignKeys, allColumns), [tab.schema, data, allColumns]);
  const { boxes, lines, width, height } = diagram;

  const fit = () => {
    const { clientWidth, clientHeight } = area.current!;
    setZoom(clamp(Math.min(1, clientWidth / width, clientHeight / height)));
    area.current!.scrollTo(0, 0);
  };
  // Cubitan di trackpad datang sebagai wheel dengan ctrlKey. React mendaftarkan wheel sebagai passive,
  // jadi zoom bawaan browser hanya bisa dicegah dari listener sendiri.
  useEffect(() => {
    const element = area.current;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      setZoom((current) => clamp(current * Math.exp(-event.deltaY / 100)));
    };
    element?.addEventListener("wheel", onWheel, { passive: false });
    return () => element?.removeEventListener("wheel", onWheel);
  }, []);

  const isActive = (line: Line) => line.from === active || line.to === active;
  const linked = new Set(lines.filter(isActive).flatMap((line) => [line.from, line.to]));
  const own = boxes.filter((box) => !box.external).length;
  return (
    <div className="table-view">
      <div className="toolbar">
        <IconButton icon={ArrowClockwise} label="Muat ulang" onClick={() => void loadObject(tab.id)} />
        <span className="divider" />
        <IconButton icon={MagnifyingGlassMinus} label="Perkecil" disabled={zoom <= MIN_ZOOM} onClick={() => setZoom(clamp(zoom / 1.25))} />
        <button type="button" title="Kembali ke ukuran asli" onClick={() => setZoom(1)}>
          {Math.round(zoom * 100)}%
        </button>
        <IconButton icon={MagnifyingGlassPlus} label="Perbesar" disabled={zoom >= MAX_ZOOM} onClick={() => setZoom(clamp(zoom * 1.25))} />
        <IconButton icon={ArrowsIn} label="Paskan ke layar" disabled={!boxes.length} onClick={fit} />
        <span className="divider" />
        <label className="check">
          <input type="checkbox" checked={allColumns} onChange={(event) => setAllColumns(event.target.checked)} />
          Semua kolom
        </label>
        <span className="gap" />
        <span className="dim">
          {formatNumber(own)} tabel, {formatNumber(lines.length)} foreign key
        </span>
      </div>
      {boxes.length > 0 && !lines.length && (
        <div className="banner">
          <LinkSimple aria-hidden />
          <span>Belum ada foreign key di schema ini, jadi tabelnya tidak terhubung.</span>
        </div>
      )}
      {boxes.length ? (
        <div ref={area} className="erd" tabIndex={0} role="region" aria-label={`Diagram relasi ${tab.schema}`}>
          <div style={{ width: width * zoom, height: height * zoom }}>
            <div className="canvas" style={{ width, height, transform: `scale(${zoom})` }}>
              <svg width={width} height={height} aria-hidden>
                <defs>
                  {/* Warna panah tidak bisa mengikuti garisnya di semua versi WebKit, jadi ada dua. */}
                  {["erd-end", "erd-end-active"].map((id) => (
                    <marker key={id} id={id} viewBox="0 0 8 8" refX="8" refY="4" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto">
                      <path d="M0 0L8 4L0 8Z" />
                    </marker>
                  ))}
                </defs>
                {/* Yang ditonjolkan digambar terakhir supaya tidak tertutup garis lain. */}
                {[...lines.filter((line) => !isActive(line)), ...lines.filter(isActive)].map((line) => (
                  <path
                    key={line.key}
                    d={line.path}
                    className={isActive(line) ? "active" : undefined}
                    markerEnd={isActive(line) ? "url(#erd-end-active)" : "url(#erd-end)"}
                  >
                    <title>{line.title}</title>
                  </path>
                ))}
              </svg>
              {boxes.map((box) => (
                <TableBox
                  key={box.key}
                  box={box}
                  types={allColumns}
                  linked={linked.has(box.key)}
                  targets={lines.filter((line) => line.from === box.key).map((line) => line.to)}
                  onActive={(on) => setActive(on ? box.key : null)}
                  onOpen={() => openTable(tab.connectionId, box.schema, box.name, false)}
                />
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="message">
          <Graph className="big" aria-hidden />
          <p>Schema {tab.schema} belum punya tabel.</p>
        </div>
      )}
    </div>
  );
}

interface TableBoxProps {
  box: Box;
  types: boolean;
  linked: boolean;
  targets: string[];
  onActive: (on: boolean) => void;
  onOpen: () => void;
}

function TableBox({ box, types, linked, targets, onActive, onOpen }: TableBoxProps) {
  const title = box.external ? box.key : box.name;
  const label = targets.length ? `Buka data ${title}, merujuk ke ${[...new Set(targets)].join(", ")}` : `Buka data ${title}`;
  return (
    <div
      className={["box", linked && "linked", box.external && "external"].filter(Boolean).join(" ")}
      style={{ left: box.x, top: box.y, width: box.width, height: box.height }}
      onMouseEnter={() => onActive(true)}
      onMouseLeave={() => onActive(false)}
    >
      <button type="button" aria-label={label} title={`Buka data ${title}`} onClick={onOpen} onFocus={() => onActive(true)} onBlur={() => onActive(false)}>
        <Table aria-hidden />
        <span>{title}</span>
      </button>
      {(box.columns.length > 0 || box.hidden > 0) && (
        <ul>
          {box.columns.map((column) => (
            <li key={column.name}>
              {column.primaryKey ? (
                <Key aria-label="Primary key" />
              ) : column.foreignKey ? (
                <LinkSimple aria-label="Foreign key" />
              ) : (
                <Columns aria-hidden />
              )}
              <span>{column.name}</span>
              {types && <small>{column.typeName}</small>}
            </li>
          ))}
          {box.hidden > 0 && <li className="dim">{box.hidden} kolom lain</li>}
        </ul>
      )}
    </div>
  );
}
