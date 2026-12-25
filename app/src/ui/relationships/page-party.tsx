import { type ReactNode, useCallback, useEffect, useMemo } from "react";
import type { PartySubject } from "../../../../shared/relationships-core-wire.ts";
import { addressHref, readTargetAddress, type TargetFilters } from "./boot-address.ts";
import { earlierQuery } from "./boot-query.ts";
import { Block, Sheet, useWide } from "./page-parts.tsx";
import { follow, type Here, into, Panel, ReadFailure, RoleChoice, useOpened, viewNow } from "./page-view.tsx";
import { sourceKey } from "./rail-sources.tsx";
import { targetKey } from "./rail-targets.tsx";

/** The views that list people and firms, and open one of them in one role. */
type PartyView = "intro" | "ref";
const PAGES = {
  intro: {
    name: "Introductions",
    noun: "target",
    list: "Targets",
    roles: ["lead", "client", "vendor"],
    key: targetKey,
  },
  ref: { name: "Referrals", noun: "source", list: "Sources", roles: ["vendor", "client", "lead"], key: sourceKey },
} as const;

/** An Engine released before a view still answers the earlier page. */
export function useEarlierPage(missing: boolean) {
  useEffect(() => {
    if (missing) location.replace(`/relationships?${earlierQuery(location.search)}`);
  }, [missing]);
}
export const OpeningEarlier = ({ view }: { view: PartyView }) => (
  <Panel view={view}>
    <p role="status">Opening the earlier page…</p>
  </Panel>
);

export function useParties(view: PartyView, { search, turn, pages, go }: Here) {
  const { noun, list, key } = PAGES[view];
  const { place, filters } = useMemo(() => readTargetAddress(search), [search]);
  const docked = useWide();
  const [drawer, openDrawer] = useOpened<"list">(turn);
  const hrefOf = useCallback(
    (about: PartySubject) => addressHref(search, { kind: "record", about }, filters, view),
    [search, filters, view],
  );
  const filter = useCallback(
    (next: TargetFilters) => {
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
    go,
    place,
    about,
    filters,
    filter,
    filtered: Object.values(filters).some(Boolean),
    hrefOf,
    selected,
    all,
    back,
    listed,
    drawer: drawer !== null,
    closeDrawer: () => openDrawer(null),
    failure,
  };
}

export function PartyPanel({
  view,
  parties: { go, place, hrefOf, all, listed, drawer, closeDrawer, failure },
  bar,
  rail,
  headlineOf,
  children,
}: {
  view: PartyView;
  parties: ReturnType<typeof useParties>;
  bar: ReactNode;
  rail: ReactNode;
  headlineOf: Parameters<typeof RoleChoice>[0]["headlineOf"];
  children: ReactNode;
}) {
  const { name, list, roles } = PAGES[view];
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
          <p>{name} opens a lead, client or vendor. The address names something else.</p>
          {all}
        </Block>
      )}
      {children}
    </Panel>
  );
}
