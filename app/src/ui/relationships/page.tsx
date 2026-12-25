import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { type MouseEvent, useCallback, useMemo, useRef } from "react";
import type { Exclusions, Subject } from "../../../../shared/relationships-core-wire.ts";
import type { SeatRow } from "../../../../shared/relationships-team-wire.ts";
import { createBoundedRoot } from "../error-boundary.tsx";
import { mountAutoRefresh, mountLiveRefresh } from "../js/auto-refresh.ts";
import { sessionFetch } from "../js/private-session.ts";
import { mountLiveRefresh as subscribeLive } from "../live-channel.ts";
import { icon } from "../primitives/index.ts";
import { addressHref, decided, type MapAddress, readAddress, type SeatFilters, viewHref } from "./boot-address.ts";
import { mapView } from "./boot-query.ts";
import { createRelationshipsClient } from "./client.ts";
import type { RelationshipsClient } from "./evidence-pane.tsx";
import { IntroPage } from "./page-intro.tsx";
import { Block, Retry, refusedAs } from "./page-parts.tsx";
import {
  everything,
  follow,
  type Go,
  into,
  isReadOnly,
  type MapView,
  nobody,
  type PageProps,
  Panel,
  Pending,
  ReadFailure,
  RoleChoice,
  standing,
  useAddress,
  useArrival,
  useBook,
  useDecision,
  useStatusLine,
  viewNow,
} from "./page-view.tsx";
import { SeatFilterBar, type SeatPlace, SeatRail, seatKey } from "./rail.tsx";
import { TeamDecision } from "./team.tsx";
import { refusal } from "./wire.ts";

const READ_LIMIT_MS = 30_000;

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

/** Referrals still opens its earlier page, so arrows only move focus. */
const Tabs = ({ shown, search, go }: { shown: MapView; search: string; go: Go }) => (
  <div role="tablist" aria-label="Relationship views" className="rmap-tabs">
    {VIEWS.map(([view, label], index) => (
      <a
        key={view}
        id={`tab-${view}`}
        role="tab"
        className="v2-tab"
        href={viewHref(search, view)}
        aria-selected={view === shown}
        tabIndex={view === shown ? 0 : -1}
        onClick={(event) => view !== "ref" && follow(event, go, viewHref(search, view))}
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

const AllSeats = ({ href, onOpen }: { href: string; onOpen?: (event: MouseEvent<HTMLAnchorElement>) => void }) => (
  <a className="v2-btn v2-btn--quiet rmap-back" href={href} onClick={onOpen}>
    ‹ All seats
  </a>
);

const Updating = ({ again, busy }: { again: () => void; busy: boolean }) => (
  <Block state="unknown" title="Relationships is updating">
    <p>Deal team will be here shortly. Introductions and Referrals still work.</p>
    <Retry onAgain={again} busy={busy} />
  </Block>
);

const seatFailure = (error: Error, again: () => void, busy: boolean) =>
  refusedAs(error) === "view_unavailable" ? (
    <Updating again={again} busy={busy} />
  ) : (
    <ReadFailure
      error={error}
      again={again}
      busy={busy}
      noun="seat"
      all={<AllSeats href={addressHref(location.search, { kind: "list" }, {})} />}
    />
  );

function seatOf(place: MapAddress["place"], seat: SeatRow | null | undefined): SeatPlace | null {
  if (seat) return { deal_id: seat.deal.id, service: seat.service };
  const asked = place.kind === "record" ? decided(place) : null;
  return asked?.kind === "deal" && asked.service ? { deal_id: asked.id, service: asked.service } : null;
}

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
  reading: ReturnType<typeof useSeat>;
  excluded: Exclusions;
  readOnly: boolean;
  again: () => void;
  onExclude: (next: Exclusions) => void;
} & Pick<Parameters<typeof TeamDecision>[0], "back" | "hrefOf" | "onSeat" | "refresh">) {
  const { data: decision, error } = shown;
  if (!decision)
    return (
      <Pending
        noun="seat"
        label="Seat"
        back={links.back}
        failure={error && seatFailure(error, again, shown.isFetching)}
        onRestore={narrowed ? () => onExclude(nobody) : null}
      />
    );
  return (
    <TeamDecision
      key={subject}
      api={api}
      decision={decision}
      full={full}
      excluded={excluded}
      {...standing(shown, "seat", readOnly, again)}
      busy={shown.isPlaceholderData}
      onExclude={onExclude}
      {...links}
    />
  );
}

const useSeat = (api: RelationshipsClient, place: MapAddress["place"], excluded: Exclusions) =>
  useDecision("team", place.kind === "record" ? decided(place) : null, excluded, api.teamDecision);

function TeamPage({ api, here, refresh }: PageProps) {
  const readOnly = isReadOnly();
  const { search, excluded, pages, go } = here;
  const { place, filters } = useMemo(() => readAddress(search), [search]);
  const again = () => void refresh();
  const book = useBook("team", filters, api.book, here);
  const reading = useSeat(api, place, excluded);
  const { shown } = reading;
  useArrival(book.ready && (place.kind !== "record" || !(shown.isPending || shown.isPlaceholderData)), here);
  useStatusLine(Math.max(book.updated, shown.dataUpdatedAt), book.rail.pages?.at(-1)?.total, "seat", readOnly);

  const recordHref = useCallback(
    (about: Subject) => addressHref(search, { kind: "record", about }, filters),
    [search, filters],
  );
  const hrefOf = ({ deal, service }: SeatRow) => recordHref({ kind: "deal", id: deal.id, service });
  const filter = useCallback(
    (next: SeatFilters) => {
      const where = place.kind === "record" ? place : ({ kind: "list" } as const);
      go(addressHref(search, where, next), { replace: true });
    },
    [go, search, place],
  );

  if (book.missing)
    return (
      <Panel view="team">
        <Updating again={again} busy={book.rail.busy} />
      </Panel>
    );

  const selected = seatOf(place, shown.data?.body.seat);
  const listHref = addressHref(search, { kind: "list" }, filters);
  const row = selected ? seatKey({ deal: { id: selected.deal_id, name: "" }, service: selected.service }) : "";
  const back = (
    <AllSeats href={listHref} onOpen={(event) => follow(event, go, listHref, viewNow(pages.current, row))} />
  );
  const openSeat = (event: MouseEvent, seat: SeatRow) => follow(event, go, hrefOf(seat));
  return (
    <Panel view="team" place={place.kind === "list" ? "list" : "record"}>
      {into("relationshipsFilters", <SeatFilterBar filters={filters} onFilter={filter} />)}
      <SeatRail
        book={{ ...book.rail, again }}
        filtered={Object.values(filters).some(Boolean)}
        selected={selected}
        hrefOf={hrefOf}
        onOpen={openSeat}
        onClear={() => filter({})}
      />
      {place.kind === "role" && (
        <RoleChoice
          view="team"
          party={place.party}
          // A lead has no deal team.
          roles={["client", "vendor"]}
          headlineOf={async (about, signal) => (await api.teamDecision(about, nobody, signal)).headline}
          hrefOf={recordHref}
          go={go}
          failure={seatFailure}
          none={
            <Block state="empty" title="This record is not a client or vendor">
              <AllSeats href={addressHref(search, { kind: "list" }, {})} />
            </Block>
          }
        />
      )}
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
          onExclude={here.exclude}
          refresh={refresh}
        />
      )}
    </Panel>
  );
}

function RelationshipsPage({ api }: { api: RelationshipsClient }) {
  const cache = useQueryClient();
  const here = useAddress(useRef(1));
  const refresh = useCallback(() => cache.refetchQueries({ queryKey: everything, type: "active" }), [cache]);
  const view = mapView(here.search) ?? "team";
  const props = { api, here, refresh };
  return (
    <>
      {into("relationshipsTabs", <Tabs shown={view} search={here.search} go={here.go} />)}
      {view === "intro" ? <IntroPage {...props} /> : <TeamPage {...props} />}
    </>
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
