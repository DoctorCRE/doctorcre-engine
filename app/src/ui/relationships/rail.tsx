import { type MouseEvent, type ReactNode, useEffect, useState } from "react";
import type { Partner } from "../../../../shared/directory.ts";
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

type Filters<Kind extends string> = {
  q?: string | undefined;
  kind?: Kind | undefined;
  owner?: Partner | undefined;
};

export function FilterBar<Kind extends string>({
  noun,
  placeholder,
  kind,
  filters,
  onFilter,
}: {
  noun: string;
  placeholder: string;
  kind: { id: string; label: string; every: string; names: Readonly<Record<Kind, string>> };
  filters: Filters<Kind>;
  onFilter: (next: Filters<Kind>) => void;
}) {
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
      <label htmlFor={`${noun}Search`}>Search {noun}s</label>
      <input
        id={`${noun}Search`}
        className="v2-field rmap-search"
        type="search"
        placeholder={placeholder}
        autoComplete="off"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <label htmlFor={kind.id}>{kind.label}</label>
      <select
        id={kind.id}
        className="v2-field rmap-narrow"
        value={filters.kind ?? ""}
        onChange={({ target }) => onFilter({ ...filters, kind: listed(kind.names, target.value) })}
      >
        <option value="">{kind.every}</option>
        {Object.entries<string>(kind.names).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <label htmlFor={`${noun}Owner`}>Owner</label>
      <select
        id={`${noun}Owner`}
        className="v2-field rmap-narrow"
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

const SEAT_KIND = { id: "seatService", label: "Service", every: "All services", names: SERVICES };
export const SeatFilterBar = (props: { filters: SeatFilters; onFilter: (next: SeatFilters) => void }) => (
  <FilterBar noun="seat" placeholder="Person, firm or deal" kind={SEAT_KIND} {...props} />
);

const isListed = <Key extends string>(labels: Readonly<Record<Key, string>>, value: string): value is Key =>
  Object.hasOwn(labels, value);
const listed = <Key extends string>(labels: Readonly<Record<Key, string>>, value: string) =>
  isListed(labels, value) ? value : undefined;

type BookPage<State, Row> = { groups: { state: State; count: number; rows: Row[] }[]; total: number };
export type Book<Page> = {
  pages: Page[] | undefined;
  error: Error | null;
  busy: boolean;
  more: (() => void) | undefined;
  again: () => void;
};

/** Each page repeats a group's full count, so later pages only add rows. */
function groupsOf<State, Row>(pages: BookPage<State, Row>[]) {
  const groups = new Map<State, { count: number; rows: Row[] }>();
  for (const { state, count, rows } of pages.flatMap((page) => page.groups))
    groups.set(state, { count, rows: [...(groups.get(state)?.rows ?? []), ...rows] });
  return [...groups].filter(([, { count }]) => count > 0);
}

/** One view's list: grouped, counted in full and loaded a page at a time. */
export function Rail<State extends string, Row>({
  noun,
  label,
  states,
  book: { pages, error, busy, more, again },
  empty,
  lead,
  keyOf,
  children,
}: {
  noun: string;
  label: string;
  states: Readonly<Record<State, string>>;
  book: Book<BookPage<State, Row>>;
  empty: ReactNode;
  /** What stands above the list, whatever the list holds. */
  lead?: ReactNode;
  keyOf: (row: Row) => string;
  children: (row: Row) => ReactNode;
}) {
  const total = pages?.at(-1)?.total ?? 0;
  const groups = groupsOf(pages ?? []);
  const loaded = groups.reduce((sum, [, { rows }]) => sum + rows.length, 0);
  return (
    <section className="rmap-rail" id="rmapRail" aria-label={label} aria-busy={busy}>
      {lead}
      {error && pages && (
        <Block state="stale" title="This list may be out of date">
          <Retry onAgain={again} busy={busy} />
        </Block>
      )}
      {error && !pages && (
        <Block state="refused" title={`${label} didn’t load`}>
          <p>{error.message}</p>
          <Retry onAgain={again} busy={busy} />
        </Block>
      )}
      {!error && !pages && <p role="status">Loading {noun}s…</p>}
      {pages && total === 0 && empty}
      {groups.map(([state, { count, rows }]) => (
        <section key={state} aria-labelledby={`${noun}s-${state}`}>
          <h3 id={`${noun}s-${state}`}>
            {states[state]} <span className="v2-count">{count}</span>
          </h3>
          <ul>
            {rows.map((row) => (
              <li key={keyOf(row)}>{children(row)}</li>
            ))}
          </ul>
        </section>
      ))}
      {more && (
        <button
          type="button"
          id={`more${label}`}
          className="v2-btn v2-btn--secondary rmap-more"
          onClick={more}
          disabled={busy}
        >
          Show more of {counted(total, noun)} <span className="v2-count">{loaded} shown</span>
        </button>
      )}
    </section>
  );
}

export const ClearFilters = ({ onClear }: { onClear: () => void }) => (
  <button type="button" className="v2-btn v2-btn--secondary" onClick={onClear}>
    Clear filters
  </button>
);

/** One row that opens a record. */
export const RowLink = ({
  id,
  href,
  name,
  current,
  onOpen,
  children,
}: {
  id: string;
  href: string;
  name: string;
  current: boolean;
  onOpen: (event: MouseEvent<HTMLAnchorElement>) => void;
  children: ReactNode;
}) => (
  <a
    id={id}
    className={`v2-row rmap-seat${current ? " is-selected" : ""}`}
    href={href}
    aria-current={current ? "true" : undefined}
    onClick={onOpen}
  >
    <strong>{name}</strong>
    {children}
  </a>
);

export function SeatLink({
  seat,
  ...link
}: { seat: SeatRow } & Omit<Parameters<typeof RowLink>[0], "name" | "children">) {
  return (
    <RowLink {...link} name={seat.deal.name}>
      <span>
        {SERVICES[seat.service]} · {marketOf(seat)}
      </span>
      {seat.state !== "open" && <span>{stateOf(seat)}</span>}
      <span>{[dueOf(seat), seat.owner && PARTNERS[seat.owner]].filter(Boolean).join(" · ")}</span>
    </RowLink>
  );
}

export type SeatPlace = { deal_id: string; service: Service };

export const SeatRail = ({
  book,
  filtered,
  selected,
  hrefOf,
  onOpen,
  onClear,
}: {
  book: Book<TeamBook>;
  filtered: boolean;
  selected: SeatPlace | null;
  hrefOf: (seat: SeatRow) => string;
  onOpen: (event: MouseEvent<HTMLAnchorElement>, seat: SeatRow) => void;
  onClear: () => void;
}) => (
  <Rail
    noun="seat"
    label="Seats"
    states={STATES}
    book={book}
    keyOf={seatKey}
    empty={
      <Block state="empty" title={filtered ? "No seats match" : "No open seats"}>
        <p>
          {filtered ? "Try another name, service or owner." : "No deal plan needs a lender, attorney or other service."}
        </p>
        {filtered ? (
          <ClearFilters onClear={onClear} />
        ) : (
          <a className="v2-btn v2-btn--secondary" href="/deals">
            Open Deals
          </a>
        )}
      </Block>
    }
  >
    {(seat) => (
      <SeatLink
        seat={seat}
        id={seatKey(seat)}
        href={hrefOf(seat)}
        current={selected?.deal_id === seat.deal.id && selected.service === seat.service}
        onOpen={(event) => onOpen(event, seat)}
      />
    )}
  </Rail>
);
