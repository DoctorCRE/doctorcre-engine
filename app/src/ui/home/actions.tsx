import { type ReactNode, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { formatFullCentralDate, formatShortCentralDate, isReplyQueueItem, type MovesFilter } from "./bento.ts";
import type { InboxItem } from "./inbox";

// On a computer the date and actions join the top bar, so the first task starts in the fold (flows B1).
const wideTopbar = "(min-width: 1024px)";
function subscribeWide(change: () => void) {
  const query = matchMedia(wideTopbar);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
}
function topbarSlot() {
  if (!matchMedia(wideTopbar).matches) return null;
  const topbar = document.getElementById("appTopbar");
  if (!topbar) return null;
  let slot = topbar.querySelector<HTMLElement>(":scope > .home-topbar-slot");
  if (!slot) {
    slot = document.createElement("div");
    slot.className = "home-topbar-slot";
    topbar.querySelector(".app-layout-title")?.after(slot);
  }
  return slot.isConnected ? slot : null;
}

export function HomeActions({
  today,
  cover,
  criticalPill,
  primaryAdd = true,
  restricted = false,
  inert = false,
}: {
  today: string;
  cover?: ReactNode;
  criticalPill?: ReactNode;
  primaryAdd?: boolean;
  restricted?: boolean;
  inert?: boolean;
}) {
  const slot = useSyncExternalStore(subscribeWide, topbarSlot, () => null);
  const add = useRef<HTMLDialogElement>(null);
  function quickAdd() {
    if (!document.querySelector(".quick-add-trigger[data-quick-add-trigger]")) add.current?.showModal();
  }
  const actions = (
    <section aria-label="Home actions" className="home-utility" inert={inert || undefined}>
      <div className="home-utility-date">
        <h1 tabIndex={-1} aria-label={formatFullCentralDate(today)}>
          <time dateTime={today}>
            <span className="home-phone-hide">{formatFullCentralDate(today)}</span>
            <span className="home-phone-only">{formatShortCentralDate(today)}</span>
          </time>
        </h1>
        {!restricted && criticalPill}
      </div>
      {!restricted && (
        <div className="home-utility-controls">
          {cover}
          <a href="/doc-chats#home=catch-up" aria-label="Ask Doc: Catch me up">
            <span className="home-phone-hide">Ask Doc: </span>Catch me up
          </a>
          <button
            type="button"
            className={primaryAdd ? "home-btn-primary" : undefined}
            aria-haspopup="dialog"
            data-quick-add-trigger=""
            aria-label="+ Add"
            onClick={quickAdd}
          >
            +<span className="home-phone-hide"> Add</span>
          </button>
          <dialog ref={add} className="home-quick-add" aria-labelledby="home-quick-add-title">
            <h2 id="home-quick-add-title">Quick add</h2>
            <a href="/doc-chats#home=next-step">Add a next step with Doc</a>
            <a
              href="/calls"
              onClick={(event) => {
                const call = document.querySelector<HTMLButtonElement>("#callModeButton:not([hidden]):not(:disabled)");
                if (!call) return;
                event.preventDefault();
                add.current?.close();
                call.click();
              }}
            >
              Record a call
            </a>
            <form method="dialog">
              <button type="submit">Close</button>
            </form>
          </dialog>
        </div>
      )}
    </section>
  );
  return slot ? createPortal(actions, slot) : actions;
}

export type QueueFilter = "all" | "reply" | "partner" | "doc";

export function inQueue(item: InboxItem, filter: QueueFilter) {
  if (filter === "all") return true;
  if (item.partnerAsk) return filter === "partner";
  if (isReplyQueueItem(item)) return filter === "reply";
  return filter === "doc" && item.dashboard_tile !== "waiting";
}

export function QueueFilters({
  active,
  select,
  partner,
}: {
  active: QueueFilter;
  select: (filter: QueueFilter) => void;
  partner: string;
}) {
  const filters: [QueueFilter, string][] = [
    ["all", "All"],
    ["reply", "Replies"],
    ["partner", `From ${partner}`],
    ["doc", "Doc"],
  ];
  return (
    <fieldset className="home-queue-filters" aria-label="Filter Action Queue">
      {filters.map(([filter, label]) => (
        <button type="button" key={filter} aria-pressed={active === filter} onClick={() => select(filter)}>
          {label}
        </button>
      ))}
    </fieldset>
  );
}

export function MovesFilters({ active, select }: { active: MovesFilter; select: (filter: MovesFilter) => void }) {
  const filters: [MovesFilter, string][] = [
    ["all", "All"],
    ["late", "Late"],
    ["today", "Today"],
    ["no_date", "No date"],
  ];
  return (
    <fieldset className="home-queue-filters" aria-label="Filter Your Moves">
      {filters.map(([filter, label]) => (
        <button type="button" key={filter} aria-pressed={active === filter} onClick={() => select(filter)}>
          {label}
        </button>
      ))}
    </fieldset>
  );
}
