import { useState, useSyncExternalStore } from "react";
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

const dateIconMonth = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short" });
const dateIconDay = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", day: "numeric" });

/** Today's month and day on a calendar page that opens Calendar. */
function CalendarDateIcon({ today }: { today: string }) {
  const parsed = Date.parse(today);
  if (!Number.isFinite(parsed)) return null;
  const date = new Date(parsed);
  return (
    <a className="home-date-icon" href="/calendar" aria-label="Calendar">
      <span className="home-date-icon-month">{dateIconMonth.format(date)}</span>
      <span className="home-date-icon-day">{dateIconDay.format(date)}</span>
    </a>
  );
}

export function HomeActions({ today, inert = false }: { today: string; inert?: boolean }) {
  const slot = useSyncExternalStore(subscribeWide, topbarSlot, () => null);
  const actions = (
    <section aria-label="Home actions" className="home-utility" inert={inert || undefined}>
      <div className="home-utility-date">
        <h1 tabIndex={-1} aria-label={formatFullCentralDate(today)}>
          <time dateTime={today}>
            <span className="home-phone-hide">{formatFullCentralDate(today)}</span>
            <span className="home-phone-only">{formatShortCentralDate(today)}</span>
          </time>
        </h1>
        <CalendarDateIcon today={today} />
      </div>
    </section>
  );
  return slot ? createPortal(actions, slot) : actions;
}

/** Covering the other partner's Home sits in the account menu's Workspace group, out of the top bar. */
export function CoverMenuItem({ partner, disabled, cover }: { partner: string; disabled: boolean; cover: () => void }) {
  const [group] = useState(() => document.getElementById("accountWorkspaceControls"));
  if (!group) return null;
  return createPortal(
    <button
      type="button"
      className="home-cover-entry"
      disabled={disabled}
      onClick={() => {
        document.getElementById("accountMenu")?.setAttribute("hidden", "");
        document.getElementById("selfAvatar")?.setAttribute("aria-expanded", "false");
        cover();
      }}
    >
      Cover {partner}
    </button>,
    group,
  );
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
