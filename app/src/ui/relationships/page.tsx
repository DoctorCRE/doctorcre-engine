import {
  keepPreviousData,
  QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { z } from "zod";
import type { Exclusions, Subject } from "../../../../shared/relationships-core-wire.ts";
import type { SeatRow } from "../../../../shared/relationships-team-wire.ts";
import { createBoundedRoot } from "../error-boundary.tsx";
import { mountAutoRefresh, mountLiveRefresh, updatedLabel } from "../js/auto-refresh.ts";
import { BUSINESS_TIME_ZONE } from "../js/business-date.ts";
import { privateSession, sessionFetch } from "../js/private-session.ts";
import { pageScroller } from "../js/touch-layout.ts";
import { mountLiveRefresh as subscribeLive } from "../live-channel.ts";
import { icon } from "../primitives/index.ts";
import { addressHref, decided, type MapAddress, readAddress, type SeatFilters, viewHref } from "./boot-address.ts";
import { createRelationshipsClient } from "./client.ts";
import type { RelationshipsClient } from "./evidence-pane.tsx";
import { Block, counted, HEADLINE, Retry, refusedAs } from "./page-parts.tsx";
import { SeatFilterBar, type SeatPlace, SeatRail, seatKey } from "./rail.tsx";
import { TeamDecision } from "./team.tsx";
import { recordId, refusal } from "./wire.ts";

const READ_LIMIT_MS = 30_000;
const everything = ["relationships"] as const;

/** Bounds each read, and names the 404 of an Engine released before these routes. */
async function request(path: string, init: RequestInit): Promise<Response> {
  const { signal } = init;
  const response = await sessionFetch(
    path,
    signal ? { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(READ_LIMIT_MS)]) } : init,
  );
  if (response.status !== 404) return response;
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => null);
  return refusal.safeParse(body).success ? response : Response.json({ error: "view_unavailable" }, { status: 404 });
}

const keptView = z.object({
  scroll: z.record(z.string(), z.number()),
  focus: z.string(),
  pages: z.number(),
});
type KeptView = z.infer<typeof keptView>;
const keptState = z.object({ relationships: keptView });
const keptIn = (state: unknown) => keptState.safeParse(state).data?.relationships ?? null;
const nobody: Exclusions = { people: [], firms: [] };
const leftOutState = z.object({ leftOut: z.object({ people: z.array(recordId), firms: z.array(recordId) }) });
const leftOutIn = (state: unknown): Exclusions => leftOutState.safeParse(state).data?.leftOut ?? nobody;
const panes = ["rmapRail", "rmapDecision", "rmapEvidence"];

function viewNow(pages: number, focus = document.activeElement?.id ?? ""): KeptView {
  const scroll: Record<string, number> = { page: pageScroller().scrollTop };
  for (const id of panes) scroll[id] = document.getElementById(id)?.scrollTop ?? 0;
  return { scroll, focus, pages };
}

function putBack({ scroll, focus }: KeptView) {
  pageScroller().scrollTop = scroll.page ?? 0;
  for (const id of panes) {
    const pane = document.getElementById(id);
    if (pane) pane.scrollTop = scroll[id] ?? 0;
  }
  if (focus) document.getElementById(focus)?.focus({ preventScroll: true });
}

type Arrival = { search: string; kept: KeptView | null; excluded: Exclusions; turn: number };
const arrival = (turn: number): Arrival => ({
  search: location.search,
  kept: keptIn(history.state),
  excluded: leftOutIn(history.state),
  turn,
});
type Go = (href: string, how?: { replace?: boolean; kept?: KeptView }) => void;

/** The address is the page's state. Each history entry also keeps who was left out, its scroll and its focus. */
function useAddress(pages: { current: number }) {
  const [here, setHere] = useState(() => arrival(0));
  useEffect(() => {
    const arrive = () => setHere(({ turn }) => arrival(turn + 1));
    const leave = () => history.replaceState({ ...history.state, relationships: viewNow(pages.current) }, "");
    addEventListener("popstate", arrive);
    addEventListener("pagehide", leave);
    return () => {
      removeEventListener("popstate", arrive);
      removeEventListener("pagehide", leave);
    };
  }, [pages]);
  const go = useCallback<Go>(
    (href, { replace = false, kept } = {}) => {
      if (replace) {
        history.replaceState(history.state, "", href);
        setHere((now) => ({ ...now, search: location.search }));
        return;
      }
      history.replaceState({ ...history.state, relationships: viewNow(pages.current) }, "");
      history.pushState(null, "", href);
      setHere(({ turn }) => ({ ...arrival(turn + 1), kept: kept ?? null }));
    },
    [pages],
  );
  const exclude = useCallback((excluded: Exclusions) => {
    history.replaceState({ ...history.state, leftOut: excluded }, "");
    setHere((now) => ({ ...now, excluded }));
  }, []);
  const address = useMemo(() => readAddress(here.search), [here.search]);
  return { ...here, address, go, exclude };
}

const VIEWS = [
  ["team", "Deal team"],
  ["intro", "Introductions"],
  ["ref", "Referrals"],
] as const;
const TAB_STEP: Readonly<Record<string, (index: number) => number>> = {
  ArrowRight: (index) => (index + 1) % VIEWS.length,
  ArrowLeft: (index) => (index + VIEWS.length - 1) % VIEWS.length,
  Home: () => 0,
  End: () => VIEWS.length - 1,
};

/** Introductions and Referrals still open their earlier page, so arrows only move focus. */
const Tabs = () => (
  <div role="tablist" aria-label="Relationship views" className="rmap-tabs">
    {VIEWS.map(([view, label], index) => (
      <a
        key={view}
        id={`tab-${view}`}
        role="tab"
        className="v2-tab"
        href={viewHref(location.search, view)}
        aria-selected={view === "team"}
        tabIndex={view === "team" ? 0 : -1}
        onKeyDown={(event) => {
          const next = VIEWS[TAB_STEP[event.key]?.(index) ?? -1];
          if (!next) return;
          event.preventDefault();
          document.getElementById(`tab-${next[0]}`)?.focus();
        }}
      >
        {label}
      </a>
    ))}
  </div>
);

const into = (id: string, node: ReactNode) => {
  const host = document.getElementById(id);
  return host && createPortal(node, host);
};

const opensHere = (event: MouseEvent) =>
  event.button === 0 && !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);

const AllSeats = ({ href, onOpen }: { href: string; onOpen?: (event: MouseEvent<HTMLAnchorElement>) => void }) => (
  <a className="v2-btn v2-btn--quiet rmap-back" href={href} onClick={onOpen}>
    ‹ All seats
  </a>
);

const ROLES = { client: "Client", vendor: "Vendor" } as const;

/** One party can be a client and an advisor. Each role is a different decision. A lead has no deal team. */
function RoleChoice({
  api,
  party,
  hrefOf,
  go,
}: {
  api: RelationshipsClient;
  party: string;
  hrefOf: (about: Subject) => string;
  go: Go;
}) {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: [...everything, "roles", party],
    queryFn: async ({ signal }) => {
      const asked = (["client", "vendor"] as const).map(async (context) => {
        const about = { kind: "party", id: party, context } as const;
        try {
          const { headline } = await api.teamDecision(about, { people: [], firms: [] }, signal);
          return [{ about, headline }];
        } catch (refused) {
          if (refusedAs(refused) === "context_mismatch") return [];
          throw refused;
        }
      });
      return (await Promise.all(asked)).flat();
    },
  });
  const only = data?.length === 1 ? data[0] : undefined;
  useEffect(() => {
    if (only) go(hrefOf(only.about), { replace: true });
  }, [only, go, hrefOf]);
  if (error) return <ReadFailure error={error} again={() => void refetch()} busy={isFetching} />;
  if (!data || only) return <p role="status">Loading…</p>;
  if (data.length === 0)
    return (
      <Block state="empty" title="This record is not a client or vendor">
        <AllSeats href={addressHref(location.search, { kind: "list" }, {})} />
      </Block>
    );
  return (
    <section className="rmap-roles" aria-labelledby={HEADLINE}>
      <h2 id={HEADLINE} tabIndex={-1}>
        Which role?
      </h2>
      <p>This record holds more than one role. Each opens its own decision.</p>
      <ul>
        {data.map(({ about, headline }) => (
          <li key={about.context}>
            <a
              className="v2-row rmap-seat"
              href={hrefOf(about)}
              onClick={(event) => {
                if (!opensHere(event)) return;
                event.preventDefault();
                go(hrefOf(about));
              }}
            >
              <strong>{ROLES[about.context]}</strong>
              <span>{headline}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

const Updating = ({ again, busy }: { again: () => void; busy: boolean }) => (
  <Block state="unknown" title="Relationships is updating">
    <p>Deal team will be here shortly. Introductions and Referrals still work.</p>
    <Retry onAgain={again} busy={busy} />
  </Block>
);

function ReadFailure({ error, again, busy }: { error: Error; again: () => void; busy: boolean }) {
  const refused = refusedAs(error);
  if (refused === "view_unavailable") return <Updating again={again} busy={busy} />;
  return (
    <Block state="refused" title={refused ? "This link doesn’t open a seat" : "Relationships didn’t load"}>
      <p>{error.message}</p>
      {refused ? (
        <AllSeats href={addressHref(location.search, { kind: "list" }, {})} />
      ) : (
        <Retry onAgain={again} busy={busy} />
      )}
    </Block>
  );
}

function useDecision(api: RelationshipsClient, place: MapAddress["place"], excluded: Exclusions) {
  const about = place.kind === "record" ? decided(place) : null;
  const subject = JSON.stringify(about);
  const narrowed = excluded.people.length + excluded.firms.length > 0;
  const read = (left: Exclusions) => ({
    queryKey: [...everything, "decision", subject, left],
    queryFn: ({ signal }: { signal: AbortSignal }) => {
      if (!about) throw new Error("No record to decide on");
      return api.teamDecision(about, left, signal);
    },
  });
  const full = useQuery({ ...read(nobody), enabled: about !== null });
  const left = useQuery({
    ...read(excluded),
    enabled: about !== null && narrowed,
    placeholderData: (before, query) => (query?.queryKey[2] === subject ? before : full.data),
  });
  return { subject, narrowed, full: full.data, shown: narrowed ? left : full };
}

const READ_ONLY = "Changes are not saved in read-only view.";
const STALE = "Refresh this seat before you change it.";
const COMPARING = "Updating this comparison.";

/** Loads as many pages as the history entry had, so its scroll and focus have somewhere to land. */
function useBook(api: RelationshipsClient, filters: SeatFilters, kept: KeptView | null, pages: { current: number }) {
  const book = useInfiniteQuery({
    queryKey: [...everything, "book", filters],
    queryFn: ({ pageParam, signal }) => api.book({ ...filters, cursor: pageParam }, signal),
    initialPageParam: "",
    getNextPageParam: (last) => last.next_cursor,
    placeholderData: keepPreviousData,
  });
  const loaded = book.data?.pages.length ?? 0;
  const { hasNextPage, fetchNextPage, isFetching, isError } = book;
  const short = loaded > 0 && loaded < (kept?.pages ?? 1) && hasNextPage && !isError;
  useEffect(() => {
    pages.current = Math.max(loaded, 1);
    if (short && !isFetching) void fetchNextPage();
  }, [loaded, short, isFetching, fetchNextPage, pages]);
  return { book, ready: !book.isPending && !short };
}

/** Puts scroll and focus back once per arrival, after everything it needs is on screen. */
function useArrival(settled: boolean, turn: number, kept: KeptView | null) {
  const arrived = useRef(-1);
  useEffect(() => {
    if (!settled || arrived.current === turn) return;
    arrived.current = turn;
    if (kept) return putBack(kept);
    if (turn === 0) return;
    pageScroller().scrollTop = 0;
    // A phone replaces the list with the seat, which leaves focus on nothing.
    if (!document.activeElement?.checkVisibility() || document.activeElement === document.body)
      document.getElementById(HEADLINE)?.focus({ preventScroll: true });
  }, [settled, turn, kept]);
}

function useStatusLine(updated: number, total: number | undefined, readOnly: boolean) {
  useEffect(() => {
    const [freshness, summary] = ["networkUpdated", "networkSummary"].map((id) => document.getElementById(id));
    if (freshness) freshness.textContent = updatedLabel(updated, BUSINESS_TIME_ZONE);
    if (summary)
      summary.textContent = [total === undefined ? "" : counted(total, "seat"), readOnly ? "Read-only view" : ""]
        .filter(Boolean)
        .join(" · ");
  }, [updated, total, readOnly]);
}

function seatOf(place: MapAddress["place"], seat: SeatRow | null | undefined): SeatPlace | null {
  if (seat) return { deal_id: seat.deal.id, service: seat.service };
  const asked = place.kind === "record" ? decided(place) : null;
  return asked?.kind === "deal" && asked.service ? { deal_id: asked.id, service: asked.service } : null;
}

type Reading = ReturnType<typeof useDecision>;

/** The seat before its first answer: loading, or why it did not load. */
const SeatPending = ({
  shown,
  back,
  again,
  onRestore,
}: {
  shown: Reading["shown"];
  back: ReactNode;
  again: () => void;
  onRestore: (() => void) | null;
}) => (
  <section className="rmap-decision" aria-label="Seat">
    {back}
    {shown.error ? (
      <ReadFailure error={shown.error} again={again} busy={shown.isFetching} />
    ) : (
      <p role="status">Loading this seat…</p>
    )}
    {shown.error && onRestore && (
      <button type="button" className="v2-btn v2-btn--quiet" onClick={onRestore}>
        Restore everyone left out
      </button>
    )}
  </section>
);

function SeatPane({
  api,
  reading: { subject, narrowed, full, shown },
  excluded,
  readOnly,
  again,
  onExclude,
  ...links
}: {
  api: RelationshipsClient;
  reading: Reading;
  excluded: Exclusions;
  readOnly: boolean;
  again: () => void;
  onExclude: (next: Exclusions) => void;
} & Pick<Parameters<typeof TeamDecision>[0], "back" | "hrefOf" | "onSeat" | "refresh">) {
  const { data: decision, isError: stale, isPlaceholderData: comparing } = shown;
  if (!decision)
    return (
      <SeatPending
        shown={shown}
        back={links.back}
        again={again}
        onRestore={narrowed ? () => onExclude(nobody) : null}
      />
    );
  const reasons = [readOnly && READ_ONLY, stale && STALE, comparing && COMPARING];
  return (
    <TeamDecision
      key={subject}
      api={api}
      decision={decision}
      full={full}
      excluded={excluded}
      off={reasons.find((reason) => reason !== false) ?? null}
      notice={
        stale && (
          <Block state="stale" title="This may be out of date">
            <p>The last refresh failed. Changes are off until it works.</p>
            <Retry onAgain={again} busy={shown.isFetching} />
          </Block>
        )
      }
      busy={comparing}
      onExclude={onExclude}
      {...links}
    />
  );
}

function RelationshipsPage({ api }: { api: RelationshipsClient }) {
  const cache = useQueryClient();
  const pages = useRef(1);
  const { address, kept, excluded, turn, search, go, exclude } = useAddress(pages);
  const { place, filters } = address;
  const refresh = useCallback(() => cache.refetchQueries({ queryKey: everything, type: "active" }), [cache]);
  const again = () => void refresh();
  const { book, ready } = useBook(api, filters, kept, pages);
  const reading = useDecision(api, place, excluded);
  const { shown } = reading;
  const readOnly = privateSession()?.readOnly === true;
  useArrival(ready && (place.kind !== "record" || !(shown.isPending || shown.isPlaceholderData)), turn, kept);
  useStatusLine(Math.max(book.dataUpdatedAt, shown.dataUpdatedAt), book.data?.pages.at(-1)?.total, readOnly);

  const recordHref = useCallback(
    (about: Subject) => addressHref(search, { kind: "record", about }, filters),
    [search, filters],
  );
  const hrefOf = ({ deal, service }: SeatRow) => recordHref({ kind: "deal", id: deal.id, service });
  const follow = (event: MouseEvent, href: string, kept?: KeptView) => {
    if (!opensHere(event)) return;
    event.preventDefault();
    go(href, kept && { kept });
  };
  const filter = useCallback(
    (next: SeatFilters) => {
      const where = place.kind === "record" ? place : ({ kind: "list" } as const);
      go(addressHref(search, where, next), { replace: true });
    },
    [go, search, place],
  );

  if (!book.data && ["view_unavailable", "not_found"].includes(refusedAs(book.error) ?? ""))
    return (
      <div className="rmap" id="rmapPanel" role="tabpanel" aria-labelledby="tab-team">
        <Updating again={again} busy={book.isFetching} />
      </div>
    );

  const selected = seatOf(place, shown.data?.body.seat);
  const listHref = addressHref(search, { kind: "list" }, filters);
  const row = selected ? seatKey({ deal: { id: selected.deal_id, name: "" }, service: selected.service }) : "";
  const back = <AllSeats href={listHref} onOpen={(event) => follow(event, listHref, viewNow(pages.current, row))} />;
  const openSeat = (event: MouseEvent, seat: SeatRow) => follow(event, hrefOf(seat));
  return (
    <div
      className="rmap"
      id="rmapPanel"
      role="tabpanel"
      aria-labelledby="tab-team"
      data-place={place.kind === "list" ? "list" : "record"}
    >
      {into("relationshipsFilters", <SeatFilterBar filters={filters} onFilter={filter} />)}
      <SeatRail
        book={{
          pages: book.data?.pages,
          error: book.error,
          busy: book.isFetching,
          more: book.hasNextPage ? () => void book.fetchNextPage() : undefined,
          again,
        }}
        filtered={Object.values(filters).some(Boolean)}
        selected={selected}
        hrefOf={hrefOf}
        onOpen={openSeat}
        onClear={() => filter({})}
      />
      {place.kind === "role" && <RoleChoice api={api} party={place.party} hrefOf={recordHref} go={go} />}
      {place.kind === "invalid" && (
        <Block state="unknown" title="This link doesn’t match a record">
          <p>The person, role, deal or service in the address don’t go together.</p>
          {back}
        </Block>
      )}
      {place.kind === "record" && (
        <SeatPane
          api={api}
          reading={reading}
          excluded={excluded}
          readOnly={readOnly}
          again={again}
          back={back}
          hrefOf={hrefOf}
          onSeat={openSeat}
          onExclude={exclude}
          refresh={refresh}
        />
      )}
    </div>
  );
}

export function mountRelationshipsMap() {
  const host = document.getElementById("relationshipsPage");
  const refreshButton = document.getElementById("networkRefresh");
  if (!host || !refreshButton) throw new Error("Relationships page is missing its host");
  const api = createRelationshipsClient(request);
  const cache = new QueryClient({
    defaultOptions: {
      // eslint-disable-next-line no-restricted-syntax -- Each read runs once; the partner retries, and live notices refresh.
      queries: { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false },
    },
  });
  const root = createBoundedRoot(host, "relationships");
  root.render(
    <QueryClientProvider client={cache}>
      {into("relationshipsTabs", <Tabs />)}
      <RelationshipsPage api={api} />
    </QueryClientProvider>,
  );
  const live = mountLiveRefresh({
    document,
    subscribe: subscribeLive,
    keys: everything,
    refresh: () => cache.refetchQueries({ queryKey: everything, type: "active" }),
  });
  const auto = mountAutoRefresh({ document, window, refresh: live.refresh, periodic: false });
  refreshButton.append(icon("refresh"));
  refreshButton.onclick = () => void auto.refresh();
  addEventListener("doctorcre-session-invalidated", () => {
    auto.dispose();
    root.unmount();
    cache.clear();
  });
}
