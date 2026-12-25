import { useQuery } from "@tanstack/react-query";
import { lazy, type MouseEvent, type ReactNode, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import type { Exclusions, PartySubject } from "../../../../shared/relationships-core-wire.ts";
import type { IntroBody, IntroBookRow } from "../../../../shared/relationships-intro-wire.ts";
import { addressHref, readTargetAddress, type TargetFilters } from "./boot-address.ts";
import { earlierQuery } from "./boot-query.ts";
import type { HandoffProps } from "./client.ts";
import { IntroDecision } from "./intro.tsx";
import { connectorsOf } from "./intro-options.tsx";
import { Block, refusedAs, Sheet, useWide } from "./page-parts.tsx";
import {
  everything,
  follow,
  into,
  isReadOnly,
  nobody,
  type PageProps,
  Panel,
  Pending,
  ReadFailure,
  RoleChoice,
  standing,
  useArrival,
  useBook,
  useDecision,
  useStatusLine,
  viewNow,
} from "./page-view.tsx";
import { TargetFilterBar, TargetRail, targetKey } from "./rail-targets.tsx";

const Handoff = lazy(() => import("./handoff.tsx"));
const Review = lazy(() => import("./review.tsx"));

type About = HandoffProps["about"];

/** The same ask or permission as the page shows it now, so a sheet saves against the latest version. */
function latest(about: About, body: IntroBody | undefined): About {
  if (!body) return about;
  if (about.kind === "ask") {
    const connector = connectorsOf(body).find((one) => one.connector.id === about.connector.connector.id);
    return connector ? { ...about, connector } : about;
  }
  if (about.kind === "answer") {
    const ask = [...body.open_asks, ...connectorsOf(body).flatMap(({ open_ask }) => open_ask ?? [])].find(
      ({ id }) => id === about.ask.id,
    );
    return ask ? { ...about, ask } : about;
  }
  const permission = body.permissions.find(({ id }) => id === about.permission.id);
  return permission ? { ...about, permission } : about;
}

/** What one address has open. Going anywhere else closes it. */
function useOpened<Opened>(turn: number) {
  const [held, setHeld] = useState<{ turn: number; opened: Opened } | null>(null);
  const open = (opened: Opened | null) => setHeld(opened && { turn, opened });
  return [held?.turn === turn ? held.opened : null, open] as const;
}

/** How many introductions found in either partner's mail still wait for a yes or no. */
function ToConfirm({ api, onOpen }: { api: PageProps["api"]; onOpen: () => void }) {
  const { data, error } = useQuery({
    queryKey: [...everything, "claims"],
    queryFn: ({ signal }) => api.claimReview(null, signal),
  });
  if (refusedAs(error) === "view_unavailable") return null;
  return (
    <button
      type="button"
      id="toConfirm"
      className="v2-btn v2-btn--secondary rmap-confirm"
      aria-haspopup="dialog"
      onClick={onOpen}
    >
      To confirm {data && <span className="v2-count">{data.remaining}</span>}
    </button>
  );
}

const useTarget = (api: PageProps["api"], about: PartySubject | null, excluded: Exclusions) =>
  useDecision("intro", about, excluded, api.introDecision);

function TargetPane({
  reading: { narrowed, full, shown },
  again,
  failure,
  ...props
}: {
  reading: ReturnType<typeof useTarget>;
  again: () => void;
  failure: (error: Error, retry: () => void, busy: boolean) => ReactNode;
} & Pick<
  Parameters<typeof IntroDecision>[0],
  "api" | "kind" | "excluded" | "off" | "notice" | "back" | "onExclude" | "onHandoff" | "onReview"
>) {
  if (!shown.data)
    return (
      <Pending
        noun="target"
        label="Target"
        back={props.back}
        failure={shown.error && failure(shown.error, again, shown.isFetching)}
        onRestore={narrowed ? () => props.onExclude(nobody) : null}
      />
    );
  return <IntroDecision {...props} decision={shown.data} full={full} busy={shown.isPlaceholderData} />;
}

export function IntroPage({ api, here, refresh }: PageProps) {
  const readOnly = isReadOnly();
  const { search, excluded, turn, pages, go } = here;
  const { place, filters } = useMemo(() => readTargetAddress(search), [search]);
  const again = () => void refresh();
  const docked = useWide();
  const book = useBook("intro", filters, api.introBook, here);
  const about = place.kind === "record" ? place.about : null;
  const reading = useTarget(api, about, excluded);
  const { shown } = reading;
  const [drawer, openDrawer] = useOpened<"targets">(turn);
  const [sheet, openSheet] = useOpened<"review" | About>(turn);
  useArrival(book.ready && (!about || !(shown.isPending || shown.isPlaceholderData)), here);
  useStatusLine(Math.max(book.updated, shown.dataUpdatedAt), book.rail.pages?.at(-1)?.total, "target", readOnly);

  // An Engine released before this view still answers the earlier page.
  const missing = book.missing || (!shown.data && refusedAs(shown.error) === "view_unavailable");
  useEffect(() => {
    if (missing) location.replace(`/relationships?${earlierQuery(location.search)}`);
  }, [missing]);

  const hrefOf = useCallback(
    (to: PartySubject) => addressHref(search, { kind: "record", about: to }, filters, "intro"),
    [search, filters],
  );
  const filter = useCallback(
    (next: TargetFilters) => {
      const where = place.kind === "record" ? place : ({ kind: "list" } as const);
      go(addressHref(search, where, next, "intro"), { replace: true });
    },
    [go, search, place],
  );
  if (missing)
    return (
      <Panel view="intro">
        <p role="status">Opening the earlier page…</p>
      </Panel>
    );

  const listHref = addressHref(search, { kind: "list" }, filters, "intro");
  const selected = about && targetKey(about, about.context);
  const all = (
    <a
      className="v2-btn v2-btn--quiet rmap-back"
      href={listHref}
      onClick={(event) => follow(event, go, listHref, viewNow(pages.current, selected ?? ""))}
    >
      ‹ All targets
    </a>
  );
  const bar = <TargetFilterBar filters={filters} onFilter={filter} />;
  const rowHref = ({ target, kind }: IntroBookRow) => hrefOf({ kind: "party", id: target.id, context: kind });
  const rail = (
    <TargetRail
      book={{ ...book.rail, again }}
      filtered={Object.values(filters).some(Boolean)}
      selected={selected}
      lead={<ToConfirm api={api} onOpen={() => openSheet("review")} />}
      hrefOf={rowHref}
      onOpen={(event: MouseEvent, row) => follow(event, go, rowHref(row))}
      onClear={() => filter({})}
    />
  );
  const listed = docked || place.kind === "list";
  const back = listed ? (
    all
  ) : (
    <button
      type="button"
      id="openTargets"
      className="v2-btn v2-btn--quiet rmap-back"
      aria-haspopup="dialog"
      onClick={() => openDrawer("targets")}
    >
      Targets
    </button>
  );
  const failure = (error: Error, retry: () => void, busy: boolean) => (
    <ReadFailure error={error} again={retry} busy={busy} noun="target" all={all} />
  );
  const { off, notice } = standing(shown, "target", readOnly, again);
  const sheetProps = { api, off, refresh, onClose: () => openSheet(null) };
  return (
    <Panel view="intro" place={place.kind === "list" ? "list" : "record"}>
      {listed && into("relationshipsFilters", bar)}
      {listed && rail}
      {!listed && drawer && (
        <Sheet title="Targets" onClose={() => openDrawer(null)}>
          <div className="rmap rmap-drawer">
            <div className="rmap-filters">{bar}</div>
            {rail}
          </div>
        </Sheet>
      )}
      {place.kind === "role" && (
        <RoleChoice
          view="intro"
          party={place.party}
          roles={["lead", "client", "vendor"]}
          headlineOf={async (to, signal) => (await api.introDecision(to, nobody, signal)).headline}
          hrefOf={hrefOf}
          go={go}
          failure={failure}
          none={
            <Block state="empty" title="This record is not a lead, client or vendor">
              {all}
            </Block>
          }
        />
      )}
      {place.kind === "invalid" && (
        <Block state="unknown" title="This link doesn’t match a record">
          <p>Introductions opens a lead, client or vendor. The address names something else.</p>
          {all}
        </Block>
      )}
      {about && (
        <TargetPane
          key={reading.subject}
          api={api}
          kind={about.context}
          reading={reading}
          excluded={excluded}
          off={off}
          notice={notice}
          back={back}
          again={again}
          failure={failure}
          onExclude={here.exclude}
          onHandoff={openSheet}
          onReview={() => openSheet("review")}
        />
      )}
      <Suspense>
        {sheet === "review" && <Review {...sheetProps} off={readOnly ? off : null} />}
        {sheet && sheet !== "review" && <Handoff {...sheetProps} about={latest(sheet, shown.data?.body)} />}
      </Suspense>
    </Panel>
  );
}
