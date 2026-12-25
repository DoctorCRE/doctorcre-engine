import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { type MouseEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { z } from "zod";
import type { Decision, Exclusions, PartySubject, Subject, View } from "../../../../shared/relationships-core-wire.ts";
import { updatedLabel } from "../js/auto-refresh.ts";
import { BUSINESS_TIME_ZONE } from "../js/business-date.ts";
import { privateSession } from "../js/private-session.ts";
import { pageScroller } from "../js/touch-layout.ts";
import type { RelationshipsClient } from "./evidence-pane.tsx";
import { Block, counted, HEADLINE, Retry, refusedAs } from "./page-parts.tsx";
import { recordId } from "./wire.ts";

/** Every read's key starts here, so one refresh reaches them all. */
export const everything = ["relationships"] as const;

const keptView = z.object({
  scroll: z.record(z.string(), z.number()),
  focus: z.string(),
  pages: z.number(),
});
export type KeptView = z.infer<typeof keptView>;
const keptState = z.object({ relationships: keptView });
const keptIn = (state: unknown) => keptState.safeParse(state).data?.relationships ?? null;
export const nobody: Exclusions = { people: [], firms: [] };
const leftOutState = z.object({ leftOut: z.object({ people: z.array(recordId), firms: z.array(recordId) }) });
const leftOutIn = (state: unknown): Exclusions => leftOutState.safeParse(state).data?.leftOut ?? nobody;
const panes = ["rmapRail", "rmapDecision", "rmapEvidence"];

export function viewNow(pages: number, focus = document.activeElement?.id ?? ""): KeptView {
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
  // What held focus may have been inside a sheet that Back does not reopen.
  if (focus) (document.getElementById(focus) ?? document.getElementById(HEADLINE))?.focus({ preventScroll: true });
}

type Arrival = { search: string; kept: KeptView | null; excluded: Exclusions; turn: number };
const arrival = (turn: number): Arrival => ({
  search: location.search,
  kept: keptIn(history.state),
  excluded: leftOutIn(history.state),
  turn,
});
export type Go = (href: string, how?: { replace?: boolean; kept?: KeptView }) => void;

/** The address is the page's state. Each history entry also keeps who was left out, its scroll and its focus. */
export function useAddress(pages: { current: number }) {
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
  return { ...here, pages, go, exclude };
}
export type Here = ReturnType<typeof useAddress>;

export type PageProps = {
  api: RelationshipsClient;
  here: Here;
  /** Settles once every read on screen has its latest answer. */
  refresh: () => Promise<unknown>;
};

/** What one address has open. Going anywhere else closes it. */
export function useOpened<Opened>(turn: number) {
  const [held, setHeld] = useState<{ turn: number; opened: Opened } | null>(null);
  const open = (opened: Opened | null) => setHeld(opened && { turn, opened });
  return [held?.turn === turn ? held.opened : null, open] as const;
}

const FILTERS: Readonly<Record<View, string>> = {
  team: "Seat filters",
  intro: "Target filters",
  ref: "Source filters",
};

/** The tab's panel. `place` says what a narrow screen shows in place of the list. */
export function Panel({
  view,
  place,
  children,
}: {
  view: View;
  place?: "list" | "record" | "coverage";
  children: ReactNode;
}) {
  useEffect(() => {
    document.getElementById("relationshipsFilters")?.setAttribute("aria-label", FILTERS[view]);
  }, [view]);
  return (
    <div className="rmap" id="rmapPanel" role="tabpanel" aria-labelledby={`tab-${view}`} data-place={place}>
      {children}
    </div>
  );
}

export const into = (id: string, node: ReactNode) => {
  const host = document.getElementById(id);
  return host && createPortal(node, host);
};

const opensHere = (event: MouseEvent) =>
  event.button === 0 && !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);

/** Follows a link inside the page, unless the partner asked for a new tab or window. */
export function follow(event: MouseEvent, go: Go, href: string, kept?: KeptView) {
  if (!opensHere(event)) return;
  event.preventDefault();
  go(href, kept && { kept });
}

type Read = { error: Error | null; isFetching: boolean };

export function ReadFailure({
  error,
  again,
  busy,
  noun,
  all,
}: {
  error: Error;
  again: () => void;
  busy: boolean;
  noun: string;
  /** The way back to the whole list. */
  all: ReactNode;
}) {
  const refused = refusedAs(error);
  return (
    <Block state="refused" title={refused ? `This link doesn’t open a ${noun}` : "Relationships didn’t load"}>
      <p>{error.message}</p>
      {refused ? all : <Retry onAgain={again} busy={busy} />}
    </Block>
  );
}

const ROLES: Readonly<Record<PartySubject["context"], string>> = { client: "Client", vendor: "Vendor", lead: "Lead" };

/** One party can hold more than one role. Each role is a different decision. */
export function RoleChoice({
  view,
  party,
  roles,
  headlineOf,
  hrefOf,
  go,
  failure,
  none,
}: {
  view: View;
  party: string;
  roles: readonly PartySubject["context"][];
  headlineOf: (about: PartySubject, signal: AbortSignal) => Promise<string>;
  hrefOf: (about: PartySubject) => string;
  go: Go;
  failure: (error: Error, again: () => void, busy: boolean) => ReactNode;
  /** Shown when the party holds none of these roles. */
  none: ReactNode;
}) {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: [...everything, "roles", view, party],
    queryFn: async ({ signal }) => {
      const asked = roles.map(async (context) => {
        const about = { kind: "party", id: party, context } as const;
        try {
          return [{ about, headline: await headlineOf(about, signal) }];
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
  if (error) return failure(error, () => void refetch(), isFetching);
  if (!data || only) return <p role="status">Loading…</p>;
  if (data.length === 0) return none;
  return (
    <section className="rmap-roles" aria-labelledby={HEADLINE}>
      <h2 id={HEADLINE} tabIndex={-1}>
        Which role?
      </h2>
      <p>This record holds more than one role. Each opens its own decision.</p>
      <ul>
        {data.map(({ about, headline }) => (
          <li key={about.context}>
            <a className="v2-row rmap-seat" href={hrefOf(about)} onClick={(event) => follow(event, go, hrefOf(about))}>
              <strong>{ROLES[about.context]}</strong>
              <span>{headline}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One record compared twice: with everybody, and with whoever is left out. */
export function useDecision<About extends Subject, Body>(
  view: View,
  about: About | null,
  excluded: Exclusions,
  decide: (about: About, left: Exclusions, signal: AbortSignal) => Promise<Decision<Body>>,
) {
  const subject = JSON.stringify(about);
  const narrowed = excluded.people.length + excluded.firms.length > 0;
  const read = (left: Exclusions) => ({
    queryKey: [...everything, "decision", view, subject, left],
    queryFn: ({ signal }: { signal: AbortSignal }) => {
      if (!about) throw new Error("No record to decide on");
      return decide(about, left, signal);
    },
  });
  const full = useQuery({ ...read(nobody), enabled: about !== null });
  const left = useQuery({
    ...read(excluded),
    enabled: about !== null && narrowed,
    placeholderData: (before, query) => (query?.queryKey[3] === subject ? before : full.data),
  });
  return { subject, narrowed, full: full.data, shown: narrowed ? left : full };
}

/** Known once the first read answers, so each page asks while it renders. */
export const isReadOnly = () => privateSession()?.readOnly === true;
const READ_ONLY = "Changes are not saved in read-only view.";
const COMPARING = "Updating this comparison.";

/** Why nothing can be saved on this decision now, and the notice when its last refresh failed. */
export function standing(
  { isError, isPlaceholderData, isFetching }: Read & { isError: boolean; isPlaceholderData: boolean },
  noun: string,
  readOnly: boolean,
  again: () => void,
) {
  const off = readOnly
    ? READ_ONLY
    : isError
      ? `Refresh this ${noun} before you change it.`
      : isPlaceholderData
        ? COMPARING
        : null;
  const notice = isError && (
    <Block state="stale" title="This may be out of date">
      <p>The last refresh failed. Changes are off until it works.</p>
      <Retry onAgain={again} busy={isFetching} />
    </Block>
  );
  return { off, notice };
}

/** The decision before its first answer: loading, or why it did not load. */
export const Pending = ({
  noun,
  label,
  back,
  failure,
  onRestore,
}: {
  noun: string;
  label: string;
  back: ReactNode;
  failure: ReactNode;
  onRestore: (() => void) | null;
}) => (
  <section className="rmap-decision" aria-label={label}>
    {back}
    {failure ?? <p role="status">Loading this {noun}…</p>}
    {failure && onRestore && (
      <button type="button" className="v2-btn v2-btn--quiet" onClick={onRestore}>
        Restore everyone left out
      </button>
    )}
  </section>
);

/** Loads as many pages as the history entry had, so its scroll and focus have somewhere to land. */
export function useBook<Filters extends object, Page extends { next_cursor: string | null }>(
  view: View,
  filters: Filters,
  read: (filters: Filters & { cursor: string }, signal: AbortSignal) => Promise<Page>,
  { kept, pages }: Pick<Here, "kept" | "pages">,
) {
  const book = useInfiniteQuery({
    queryKey: [...everything, "book", view, filters],
    queryFn: ({ pageParam, signal }) => read({ ...filters, cursor: pageParam }, signal),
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
  return {
    ready: !book.isPending && !short,
    /** An Engine released before this view has no list to give. */
    missing: !book.data && ["view_unavailable", "not_found"].includes(refusedAs(book.error) ?? ""),
    updated: book.dataUpdatedAt,
    rail: {
      pages: book.data?.pages,
      error: book.error,
      busy: isFetching,
      more: hasNextPage ? () => void fetchNextPage() : undefined,
    },
  };
}

/** Puts scroll and focus back once per arrival, after everything it needs is on screen. */
export function useArrival(settled: boolean, { turn, kept }: Pick<Here, "turn" | "kept">) {
  const arrived = useRef(-1);
  useEffect(() => {
    if (!settled || arrived.current === turn) return;
    arrived.current = turn;
    if (kept) return putBack(kept);
    if (turn === 0) return;
    pageScroller().scrollTop = 0;
    // A phone replaces the list with the record, which leaves focus on nothing.
    if (!document.activeElement?.checkVisibility() || document.activeElement === document.body)
      document.getElementById(HEADLINE)?.focus({ preventScroll: true });
  }, [settled, turn, kept]);
}

export function useStatusLine(updated: number, total: number | undefined, noun: string, readOnly: boolean) {
  useEffect(() => {
    const [freshness, summary] = ["networkUpdated", "networkSummary"].map((id) => document.getElementById(id));
    if (freshness) freshness.textContent = updatedLabel(updated, BUSINESS_TIME_ZONE);
    if (summary)
      summary.textContent = [total === undefined ? "" : counted(total, noun), readOnly ? "Read-only view" : ""]
        .filter(Boolean)
        .join(" · ");
  }, [updated, total, noun, readOnly]);
}
