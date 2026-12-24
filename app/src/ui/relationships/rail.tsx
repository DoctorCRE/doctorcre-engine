import { type MouseEvent, useEffect, useState } from "react";
import type { Service } from "../../../../shared/relationships-core-wire.ts";
import type { SeatRow, SeatState, TeamBook } from "../../../../shared/relationships-team-wire.ts";
import type { SeatFilters } from "./boot-address.ts";
import { Block, counted, dueOf, marketOf, PARTNERS, Retry, SERVICES } from "./page-parts.tsx";

const STATES: Readonly<Record<SeatState, string>> = {
  open: "Client not asked",
  wants_names: "Client wants names",
  names_offered: "Names offered, waiting for the client",
  chosen: "Client chose someone",
  has_own: "Client has their own",
  declined: "Client declined help",
};
const stateOf = ({ state, provider }: SeatRow) =>
  provider && state === "chosen"
    ? `Client chose ${provider.name}`
    : provider && state === "has_own"
      ? `Client has ${provider.name}`
      : STATES[state];
export const seatKey = ({ deal, service }: Pick<SeatRow, "deal" | "service">) => `seat-${deal.id}-${service}`;

const SEARCH_PAUSE_MS = 250;

export function SeatFilterBar({ filters, onFilter }: { filters: SeatFilters; onFilter: (next: SeatFilters) => void }) {
  const [text, setText] = useState(filters.q ?? "");
  useEffect(() => {
    const q = filters.q ?? "";
    setText((typed) => (typed.trim() === q ? typed : q));
  }, [filters.q]);
  useEffect(() => {
    const q = text.trim() || undefined;
    if (q === filters.q) return;
    // eslint-disable-next-line no-restricted-syntax -- One search after each pause in typing, cleared on the next change or unmount.
    const pause = setTimeout(() => onFilter({ ...filters, q }), SEARCH_PAUSE_MS);
    return () => clearTimeout(pause);
  }, [text, filters, onFilter]);
  return (
    <>
      <label htmlFor="seatSearch">Search seats</label>
      <input
        id="seatSearch"
        className="v2-field"
        type="search"
        placeholder="Person, firm or deal"
        autoComplete="off"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <label htmlFor="seatService">Service</label>
      <select
        id="seatService"
        className="v2-field"
        value={filters.kind ?? ""}
        onChange={({ target }) => onFilter({ ...filters, kind: listed(SERVICES, target.value) })}
      >
        <option value="">All services</option>
        {Object.entries(SERVICES).map(([service, label]) => (
          <option key={service} value={service}>
            {label}
          </option>
        ))}
      </select>
      <label htmlFor="seatOwner">Owner</label>
      <select
        id="seatOwner"
        className="v2-field"
        value={filters.owner ?? ""}
        onChange={({ target }) => onFilter({ ...filters, owner: listed(PARTNERS, target.value) })}
      >
        <option value="">Joe and Dell</option>
        {Object.entries(PARTNERS).map(([partner, name]) => (
          <option key={partner} value={partner}>
            {name}
          </option>
        ))}
      </select>
    </>
  );
}

const isListed = <Key extends string>(labels: Readonly<Record<Key, string>>, value: string): value is Key =>
  Object.hasOwn(labels, value);
const listed = <Key extends string>(labels: Readonly<Record<Key, string>>, value: string) =>
  isListed(labels, value) ? value : undefined;

/** Each page repeats a group's full count, so later pages only add rows. */
function groupsOf(pages: TeamBook[]) {
  const groups = new Map<SeatState, { count: number; rows: SeatRow[] }>();
  for (const { state, count, rows } of pages.flatMap((page) => page.groups))
    groups.set(state, { count, rows: [...(groups.get(state)?.rows ?? []), ...rows] });
  return [...groups].filter(([, { count }]) => count > 0);
}

export function SeatLink({
  seat,
  id,
  href,
  current,
  onOpen,
}: {
  seat: SeatRow;
  id: string;
  href: string;
  current: boolean;
  onOpen: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  return (
    <a
      id={id}
      className={`v2-row rmap-seat${current ? " is-selected" : ""}`}
      href={href}
      aria-current={current ? "true" : undefined}
      onClick={onOpen}
    >
      <strong>{seat.deal.name}</strong>
      <span>
        {SERVICES[seat.service]} · {marketOf(seat)}
      </span>
      <span>{stateOf(seat)}</span>
      <span>{[dueOf(seat), seat.owner && PARTNERS[seat.owner]].filter(Boolean).join(" · ")}</span>
    </a>
  );
}

export type SeatPlace = { deal_id: string; service: Service };

export function SeatRail({
  book,
  filtered,
  selected,
  hrefOf,
  onOpen,
  onClear,
}: {
  book: {
    pages: TeamBook[] | undefined;
    error: Error | null;
    busy: boolean;
    more: (() => void) | undefined;
    again: () => void;
  };
  filtered: boolean;
  selected: SeatPlace | null;
  hrefOf: (seat: SeatRow) => string;
  onOpen: (event: MouseEvent<HTMLAnchorElement>, seat: SeatRow) => void;
  onClear: () => void;
}) {
  const { pages, error, busy, more, again } = book;
  const total = pages?.at(-1)?.total ?? 0;
  const groups = groupsOf(pages ?? []);
  const loaded = groups.reduce((sum, [, { rows }]) => sum + rows.length, 0);
  return (
    <section className="rmap-rail" id="rmapRail" aria-label="Seats" aria-busy={busy}>
      {error && pages && (
        <Block state="stale" title="This list may be out of date">
          <Retry onAgain={again} busy={busy} />
        </Block>
      )}
      {error && !pages && (
        <Block state="refused" title="Seats didn’t load">
          <p>{error.message}</p>
          <Retry onAgain={again} busy={busy} />
        </Block>
      )}
      {!error && !pages && <p role="status">Loading seats…</p>}
      {pages && total === 0 && (
        <Block state="empty" title={filtered ? "No seats match" : "No open seats"}>
          <p>
            {filtered
              ? "Try another name, service or owner."
              : "No deal plan needs a lender, attorney or other service."}
          </p>
          {filtered ? (
            <button type="button" className="v2-btn v2-btn--secondary" onClick={onClear}>
              Clear filters
            </button>
          ) : (
            <a className="v2-btn v2-btn--secondary" href="/deals">
              Open Deals
            </a>
          )}
        </Block>
      )}
      {groups.map(([state, { count, rows }]) => (
        <section key={state} aria-labelledby={`seats-${state}`}>
          <h3 id={`seats-${state}`}>
            {STATES[state]} <span className="v2-count">{count}</span>
          </h3>
          <ul>
            {rows.map((seat) => (
              <li key={seatKey(seat)}>
                <SeatLink
                  seat={seat}
                  id={seatKey(seat)}
                  href={hrefOf(seat)}
                  current={selected?.deal_id === seat.deal.id && selected.service === seat.service}
                  onOpen={(event) => onOpen(event, seat)}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}
      {more && (
        <button type="button" id="moreSeats" className="v2-btn v2-btn--secondary" onClick={more} disabled={busy}>
          Show more of {counted(total, "seat")} <span className="v2-count">{loaded} shown</span>
        </button>
      )}
    </section>
  );
}
