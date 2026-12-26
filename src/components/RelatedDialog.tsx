import { LinkSimple } from "@phosphor-icons/react";
import type { KeyboardEvent } from "react";
import { openDialog } from "../actions";
import type { Target } from "../lib/databases";
import type { Related } from "../lib/related";
import { openTable } from "../tableActions";
import { Modal } from "./Modal";

const GROUPS = [
  { direction: "keluar", title: "Ditunjuk oleh baris ini" },
  { direction: "masuk", title: "Menunjuk ke baris ini" },
] as const;

export function RelatedDialog({ target, title, items }: { target: Target; title: string; items: Related[] }) {
  return (
    <Modal icon={LinkSimple} title={`Data terkait ${title}`}>
      <div className="content choices" onKeyDown={moveFocus}>
        {GROUPS.map((group) => {
          const members = items.filter((item) => item.direction === group.direction);
          if (!members.length) return null;
          return (
            <section key={group.direction} aria-label={group.title}>
              <h3>{group.title}</h3>
              {members.map((item) => (
                <button
                  key={`${item.schema} ${item.table} ${item.name}`}
                  type="button"
                  autoFocus={item === items[0]}
                  title={`Foreign key ${item.name}`}
                  onClick={() => {
                    openDialog(null);
                    openTable(target, item.schema, item.table, false, item.where);
                  }}
                >
                  <LinkSimple aria-hidden />
                  <span>{item.table}</span>
                  <small>{item.where}</small>
                </button>
              ))}
            </section>
          );
        })}
      </div>
      <div className="actions">
        <span className="gap" />
        <button type="button" className="bordered" onClick={() => openDialog(null)}>
          Tutup
        </button>
      </div>
    </Modal>
  );
}

function moveFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  const buttons = [...event.currentTarget.querySelectorAll("button")];
  buttons[buttons.indexOf(document.activeElement as HTMLButtonElement) + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
}
