import { type ReactNode, useCallback, useEffect, useMemo } from "react";
import { type PartySubject, recordViews } from "../../../../shared/relationships-core-wire.ts";
import { addressHref, type PartyAddress, referralsHref, type SourceFilters } from "./boot-address.ts";
import { earlierQuery } from "./boot-query.ts";
import { Block, Sheet, useWide } from "./page-parts.tsx";
import { follow, type Go, type Here, into, Panel, ReadFailure, RoleChoice, useOpened, viewNow } from "./page-view.tsx";
import { sourceKey } from "./rail-sources.tsx";
import { targetKey } from "./rail-targets.tsx";

/** The views that list people and firms, and open one of them in one role. */
type PartyView = "intro" | "ref";
const PAGES = {
  intro: {
    name: "Introductions",
    noun: "target",
    list: "Targets",
    opens: "a lead, client or vendor",
    roles: ["lead", "client", "vendor"],
    key: targetKey,
  },
  ref: {
    name: "Referrals",
    noun: "source",
    list: "Sources",
    opens: "a person or firm",
    roles: ["vendor", "client", "lead", "contact"],
    key: sourceKey,
  },
} as const;

/** An Engine released before a view still answers the earlier page. */
export function useEarlierPage(missing: boolean, view: PartyView) {
  useEffect(() => {
    if (missing) location.replace(`/relationships?${earlierQuery(location.search, view)}`);
  }, [missing, view]);
}
export const OpeningEarlier = ({ view }: { view: PartyView }) => (
  <Panel view={view}>
    <p role="status">Opening the earlier page…</p>
  </Panel>
);

export function useParties<Filters extends SourceFilters>(
  view: PartyView,
  { search, turn, pages, go }: Here,
  read: (search: string) => PartyAddress<Filters>,
) {
  const { noun, list, key } = PAGES[view];
  const { place, filters } = useMemo(() => read(search), [read, search]);
  const docked = useWide();
  const [drawer, openDrawer] = useOpened<"list">(turn);
  const hrefOf = useCallback(
    (about: PartySubject) => addressHref(search, { kind: "record", about }, filters, view),
    [search, filters, view],
  );
  const named = new URLSearchParams(search).has("view");
  /** Without a view in the address, each role opens where its own record page does. */
  const roleHref = useCallback(
    (about: PartySubject) =>
      addressHref(search, { kind: "record", about }, filters, named ? view : recordViews[about.context]),
    [search, filters, named, view],
  );
  const filter = useCallback(
    (next: Filters) => {
      const where = place.kind === "record" ? place : ({ kind: "list" } as const);
      go(addressHref(search, where, next, view), { replace: true });
    },
    [go, search, place, view],
  );
  const about = place.kind === "record" ? place.about : null;
  const selected = about && key(about, about.context);
  const listHref = addressHref(search, { kind: "list" }, filters, view);
  const all = (
    <a
      className="v2-btn v2-btn--quiet rmap-back"
      href={listHref}
      onClick={(event) => follow(event, go, listHref, viewNow(pages.current, selected ?? ""))}
    >
      ‹ All {noun}s
    </a>
  );
  /** Whether the list is on the page. Otherwise a drawer holds it. */
  const listed = docked || place.kind === "list";
  const back = listed ? (
    all
  ) : (
    <button
      type="button"
      id={`open${list}`}
      className="v2-btn v2-btn--quiet rmap-back"
      aria-haspopup="dialog"
      onClick={() => openDrawer("list")}
    >
      {list}
    </button>
  );
  const failure = (error: Error, again: () => void, busy: boolean) => (
    <ReadFailure error={error} again={again} busy={busy} noun={noun} all={all} />
  );
  return {
    search,
    go,
    place,
    about,
    filters,
    filter,
    filtered: Object.values(filters).some(Boolean),
    hrefOf,
    roleHref,
    named,
    selected,
    all,
    back,
    listed,
    drawer: drawer !== null,
    closeDrawer: () => openDrawer(null),
    failure,
  };
}

/** Introductions covers every role, so a record that holds none is a contact, which only Referrals lists. */
function ToReferrals({ href, go }: { href: string; go: Go }) {
  useEffect(() => go(href, { replace: true }), [href, go]);
  return <p role="status">Loading…</p>;
}

export function PartyPanel({
  view,
  parties: { search, go, place, roleHref, all, listed, drawer, closeDrawer, failure },
  bar,
  rail,
  headlineOf,
  children,
}: {
  view: PartyView;
  parties: Omit<ReturnType<typeof useParties>, "filter" | "filters">;
  bar: ReactNode;
  rail: ReactNode;
  headlineOf: Parameters<typeof RoleChoice>[0]["headlineOf"];
  children: ReactNode;
}) {
  const { name, list, opens, roles } = PAGES[view];
  return (
    <Panel view={view} place={place.kind === "list" ? "list" : "record"}>
      {listed && into("relationshipsFilters", bar)}
      {listed && rail}
      {!listed && drawer && (
        <Sheet title={list} onClose={closeDrawer}>
          <div className="rmap rmap-drawer">
            <div className="rmap-filters">{bar}</div>
            {rail}
          </div>
        </Sheet>
      )}
      {place.kind === "role" && (
        <RoleChoice
          view={view}
          party={place.party}
          roles={roles}
          headlineOf={headlineOf}
          hrefOf={roleHref}
          go={go}
          failure={failure}
          none={
            view === "intro" ? (
              <ToReferrals href={referralsHref(search, place.party)} go={go} />
            ) : (
              <Block state="empty" title="This record is not a lead, client or vendor">
                {all}
              </Block>
            )
          }
        />
      )}
      {place.kind === "invalid" && (
        <Block state="unknown" title="This link doesn’t match a record">
          <p>
            {name} opens {opens}. The address names something else.
          </p>
          {all}
        </Block>
      )}
      {children}
    </Panel>
  );
}
