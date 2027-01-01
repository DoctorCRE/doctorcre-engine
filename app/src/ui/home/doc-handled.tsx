import { type UseQueryResult, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { DealDecisions } from "../../../../shared/doc-deal-decisions.ts";
import type {
  HandledEffect,
  DocHandled as HandledFeed,
  HandledHomeNote,
  HandledItem,
  HandledReceipt,
  UndoHandled,
} from "../../../../shared/doc-handled.ts";
import { mountLiveRefresh } from "../live-channel.ts";
import { formatClock } from "../primitives/formatters.ts";
import { DecisionNoteUndo } from "./deal-decision-workbench.tsx";
import { homeDocChatHref } from "./home-doc-note.ts";
import { DisclosureChevron } from "./queue-icons.tsx";

const path = "/api/engine/doc/handled";
const queryKey = ["home-doc-handled"] as const;
const reasons: Record<HandledItem["reason"], string> = {
  conversation: "Same thread",
  compound: "Matched deal",
  client: "Client deal",
  studio: "Auto-filed",
  judgment: "Doc judgment",
  vendor_facts: "Verified vendor facts",
  log_call: "Logged from the call",
  next_step: "Saved from the call",
  phase_move: "Updated from the call",
  playbook_step: "Marked playbook step done",
  deal_fact: "Updated deal",
  deal_contact: "Updated deal contacts",
};
const unavailable = "Doc's handled updates are unavailable right now.";

type Period = "today" | "yesterday" | "week";
const periodLabels: Record<Period, string> = { today: "today", yesterday: "yesterday", week: "this week" };
const periodTabs: Record<Period, string> = { today: "Today", yesterday: "Yesterday", week: "This week" };
const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", weekday: "short" });
const names = new Intl.ListFormat("en-US", { type: "conjunction" });
type UndoAttempt = { state: "uncertain"; request: UndoHandled } | { state: "saving" | "changed" | "refused" };
const mailErrors = {
  changed: "This filing changed after Doc handled it. Open the email to review the current filing.",
  refused: "Could not undo this filing. Open the email to review it.",
};
const updateErrors = {
  changed: "This update changed after Doc handled it. Open the source to review it.",
  refused: "Could not undo this update. Open the source to review it.",
};

function undoError(state: UndoAttempt["state"] | undefined, kind: HandledEffect["kind"]) {
  if (state === "uncertain") return "Could not confirm Undo. Retry to check the same request.";
  if (state === "refused" || state === "changed") return (kind === "mail_link" ? mailErrors : updateErrors)[state];
}

async function request(url: string, init: RequestInit): Promise<Response> {
  const { sessionFetch } = await import(new URL("./ui-private-session.generated.js", import.meta.url).href);
  const deadline = AbortSignal.timeout(10_000);
  return sessionFetch(url, {
    ...init,
    signal: init.signal ? AbortSignal.any([init.signal, deadline]) : deadline,
  });
}

async function readHandled(signal: AbortSignal, range?: { day: string } | { days: "7" }): Promise<HandledFeed> {
  const params = new URLSearchParams({ view: "updates", deal_facts: "1", deal_contacts: "1", ...range });
  const response = await request(`${path}?${params}`, { signal });
  if (!response.ok) throw Error(unavailable);
  const result: HandledFeed = await response.json();
  if (!Array.isArray(result?.items) || typeof result.count !== "number" || !/^\d{4}-\d{2}-\d{2}$/.test(result.day))
    throw Error(unavailable);
  return result;
}

function effectId(effect: HandledEffect) {
  switch (effect.kind) {
    case "mail_link":
      return `mail:${effect.change_id}`;
    case "vendor_facts":
      return `vendor:${effect.source_activity_id}`;
    case "call_effect":
      return `call:${effect.source_session_id}:${effect.effect_key}`;
    case "playbook_step":
      return `playbook:${effect.id}`;
    case "deal_fact":
      return `deal-fact:${effect.id}`;
    case "deal_contact":
      return `deal-contact:${effect.id}`;
  }
}

async function saveUndo(input: UndoHandled) {
  try {
    const response = await request(`${path}/undo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    if (response.status === 404) return "unavailable";
    if (response.status === 409 && (await response.json())?.error === "version_conflict") return "changed";
    if (response.status >= 500 || response.status === 408) return "uncertain";
    if (!response.ok) return "refused";

    const receipt: HandledReceipt = await response.json();
    if (receipt?.state === "undone" && receipt.effect && effectId(receipt.effect) === effectId(input.effect))
      return "undone";
  } catch {
    return "uncertain";
  }
  return "uncertain";
}

function previousDay(day: string) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function handledNotes(feed: HandledFeed | undefined, readOnly: boolean) {
  return readOnly ? [] : [...new Map(feed?.home_notes?.map((note) => [note.turn_id, note])).values()];
}

function summary(feed: HandledFeed | undefined, period: Period, readOnly: boolean) {
  const count = (feed?.count ?? 0) + handledNotes(feed, readOnly).length;
  if (!count) return `Doc’s handled updates from ${periodLabels[period]}`;
  return `Doc handled ${count} ${count === 1 ? "update" : "updates"} ${periodLabels[period]}`;
}

function HandledTime({ time, week }: { time: string; week: boolean }) {
  const at = new Date(time);
  return (
    <time dateTime={time}>
      {week && `${weekday.format(at)} `}
      {formatClock(at)}
    </time>
  );
}

function HandledNoteRow({ note, week }: { note: HandledHomeNote; week: boolean }) {
  return (
    <li className="home-handled-row">
      <strong>{note.text}</strong>
      <div className="home-handled-meta">
        <HandledTime time={note.time} week={week} />
      </div>
      <div className="home-handled-actions">
        <a href={homeDocChatHref(note)}>Open in Ask Doc</a>
        {note.source_href && <a href={note.source_href}>Open record</a>}
      </div>
    </li>
  );
}

function Unavailable({ reload }: { reload: () => void }) {
  return (
    <div className="home-handled-unavailable">
      <span role="status">{unavailable}</span>
      <button type="button" className="v2-btn v2-btn--quiet" onClick={reload}>
        Try again
      </button>
    </div>
  );
}

function HandledRow({
  item,
  attempt,
  readOnly,
  week,
  undo,
}: {
  item: HandledItem;
  attempt?: UndoAttempt | undefined;
  readOnly: boolean;
  week: boolean;
  undo: (control: HTMLButtonElement) => void;
}) {
  const subjectId = useId();
  const phase = attempt?.state;
  const call = item.effect.kind === "call_effect";
  const sourceLabel = call
    ? "Open call"
    : (item.effect.kind === "playbook_step" || item.effect.kind === "deal_fact") &&
        !item.source.href.startsWith("/doc-chats?email=")
      ? "Open deal"
      : "Open email";
  const badge = item.state === "undone" ? "Undone" : item.state === "changed" || phase === "changed" ? "Changed" : null;
  const error = undoError(phase, item.effect.kind);
  return (
    <li className="home-handled-row">
      <strong id={subjectId}>{item.subject}</strong>
      <div>
        {"destinations" in item ? (
          item.destinations.map((vendor) => (
            <div key={vendor.vendor_id}>
              <a href={`/vendors?record=${encodeURIComponent(vendor.vendor_id)}`}>{vendor.name}</a>
            </div>
          ))
        ) : (
          <a href={`/deals?deal=${encodeURIComponent(item.destination.deal_id)}`}>{item.destination.name}</a>
        )}
      </div>
      {item.reason === "deal_contact" && (
        <p>
          {item.remains.length
            ? `${names.format(item.remains)} stayed in your contacts.`
            : `“${item.evidence_summary}”`}
        </p>
      )}
      <div className="home-handled-meta">
        {reasons[item.reason]} · <HandledTime time={item.time} week={week} />
      </div>
      <div className="home-handled-actions">
        <a href={item.source.href}>{sourceLabel}</a>
        {badge && <span className="home-handled-badge">{badge}</span>}
        {!badge && (
          <button
            type="button"
            className="v2-btn v2-btn--quiet"
            disabled={readOnly}
            aria-disabled={phase === "saving" || undefined}
            aria-describedby={item.reason === "log_call" ? subjectId : undefined}
            onClick={(event) => undo(event.currentTarget)}
          >
            {phase === "saving" ? "Undoing…" : phase === "uncertain" ? "Retry Undo" : "Undo"}
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
    </li>
  );
}

function HandledList({
  feed,
  period,
  readOnly,
  attempts,
  undo,
}: {
  feed: UseQueryResult<HandledFeed>;
  period: Period;
  readOnly: boolean;
  attempts: ReadonlyMap<string, UndoAttempt>;
  undo: (effect: HandledEffect, control: HTMLButtonElement) => Promise<void>;
}) {
  if (feed.isPending) return <p role="status">Loading handled updates…</p>;
  const rows = [
    ...(feed.data?.items.map((item) => ({ item, time: item.time })) ?? []),
    ...handledNotes(feed.data, readOnly).map((note) => ({ note, time: note.time })),
  ].sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  if (!rows.length) return feed.isSuccess ? <p role="status">No handled updates {periodLabels[period]}.</p> : null;
  const week = period === "week";
  return (
    <>
      {readOnly && !!feed.data?.count && <p>Read-only session</p>}
      <ul aria-label="Handled updates">
        {rows.map((row) =>
          "note" in row ? (
            <HandledNoteRow key={row.note.turn_id} note={row.note} week={week} />
          ) : (
            <HandledRow
              key={effectId(row.item.effect)}
              item={row.item}
              attempt={attempts.get(effectId(row.item.effect))}
              readOnly={readOnly || feed.isError}
              week={week}
              undo={(control) => void undo(row.item.effect, control)}
            />
          ),
        )}
      </ul>
    </>
  );
}

export function DocHandled({
  notes,
  ...props
}: Parameters<typeof HandledFeedPanel>[0] & {
  notes: DealDecisions["handled"] | undefined;
}) {
  return (
    <>
      <HandledFeedPanel {...props} />
      {props.show && !!notes?.length && (
        <details className="home-handled">
          <summary className="v2-btn v2-btn--quiet home-handled-trigger">
            Reversible timeline notes ({notes.length})
          </summary>
          <ul className="home-handled-panel">
            {notes.map((note) => (
              <li key={note.effect.change_id}>
                <a href={`/deals?deal=${note.deal_id}&tab=activity&activity=${note.effect.activity_id}`}>
                  Open timeline note
                </a>{" "}
                {!props.readOnly && <DecisionNoteUndo note={note} refresh={props.refreshHome} disabled={false} />}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function useHandledFeeds(day: string, chosen: Period | null, readOnly: boolean) {
  const today = useQuery({ queryKey: [...queryKey, "today", day], queryFn: ({ signal }) => readHandled(signal) });
  const emptyToday = today.isSuccess && today.data.items.length === 0 && !handledNotes(today.data, readOnly).length;
  const shownDay = today.data?.day ?? day;
  const previous = previousDay(shownDay);
  // A quiet day still shows what Doc handled earlier in the week, so the line only disappears after a quiet week.
  const week = useQuery({
    queryKey: [...queryKey, "week", shownDay],
    queryFn: ({ signal }) => readHandled(signal, { days: "7" }),
    enabled: emptyToday || chosen === "week",
  });
  // An Engine deployed before the week read answers with one day and no `since`, so Yesterday stands in for the week.
  const recent: Period = week.isSuccess && !week.data.since ? "yesterday" : "week";
  const defaultPeriod: Period = emptyToday ? recent : "today";
  const period = chosen === "week" ? recent : chosen;
  const yesterday = useQuery({
    queryKey: [...queryKey, "yesterday", previous],
    queryFn: ({ signal }) => readHandled(signal, { day: previous }),
    enabled: defaultPeriod === "yesterday" || period === "yesterday",
  });
  const feeds = { today, yesterday, week };
  const periods: Period[] = recent === "week" ? ["today", "yesterday", "week"] : ["today", "yesterday"];
  return { period, periods, defaultPeriod, overview: feeds[defaultPeriod], active: feeds[period ?? defaultPeriod] };
}

function HandledFeedPanel({
  day,
  show,
  phone,
  readOnly,
  refreshHome,
}: {
  day: string;
  show: boolean;
  phone: boolean;
  readOnly: boolean;
  refreshHome: () => Promise<unknown>;
}) {
  const cache = useQueryClient();
  const [chosen, setPeriod] = useState<Period | null>(null);
  const [attempts, setAttempts] = useState<ReadonlyMap<string, UndoAttempt>>(() => new Map());
  const [missingUpdate, setMissingUpdate] = useState<"filing" | "update" | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const panel = useId();
  const { period, periods, defaultPeriod, overview, active } = useHandledFeeds(day, chosen, readOnly);
  const expanded = period !== null;

  useEffect(() => {
    if (!readOnly && show) return mountLiveRefresh(document, ["doc-turn"], () => cache.invalidateQueries({ queryKey }));
  }, [cache, readOnly, show]);

  useLayoutEffect(() => {
    if (phone && show && expanded) dialog.current?.showModal();
  }, [phone, show, expanded]);

  function close() {
    setPeriod(null);
    setMissingUpdate(null);
    trigger.current?.focus();
  }

  function remember(id: string, attempt?: UndoAttempt) {
    setAttempts((current) => {
      const next = new Map(current);
      if (attempt) next.set(id, attempt);
      else next.delete(id);
      return next;
    });
  }

  async function undo(effect: HandledEffect, control: HTMLButtonElement) {
    const id = effectId(effect);
    const prior = attempts.get(id);
    if (readOnly || prior?.state === "saving" || prior?.state === "changed") return;
    const input = prior?.state === "uncertain" ? prior.request : { idempotency_key: crypto.randomUUID(), effect };
    remember(id, { state: "saving" });
    const state = await saveUndo(input);
    if (state === "uncertain" || state === "refused") {
      remember(id, state === "uncertain" ? { state, request: input } : { state });
      return;
    }
    if (document.activeElement === control) (closeButton.current ?? trigger.current)?.focus();
    if (state === "changed") {
      remember(id, { state });
      void cache.invalidateQueries({ queryKey });
      return;
    }
    if (state === "unavailable") {
      cache.setQueriesData<HandledFeed>({ queryKey }, (feed) => {
        const missing = feed?.items.find((item) => effectId(item.effect) === id);
        if (!feed || !missing) return undefined;
        return {
          ...feed,
          count: feed.count - Number(missing.state === "applied"),
          items: feed.items.filter((item) => item !== missing),
        };
      });
      setMissingUpdate(effect.kind === "mail_link" ? "filing" : "update");
    }
    await Promise.all([cache.invalidateQueries({ queryKey }), refreshHome()]);
    remember(id);
  }

  if (!show) return null;
  if (!period && overview.isError)
    return (
      <div className="home-handled">
        <Unavailable reload={() => void overview.refetch()} />
      </div>
    );
  if (!period && !overview.data?.items.length && !handledNotes(overview.data, readOnly).length) return null;
  const contents = period && (
    <>
      <fieldset className="v2-segmented" aria-label="Handled updates day">
        {periods.map((option) => (
          <button
            key={option}
            type="button"
            className="v2-segment"
            aria-pressed={period === option}
            onClick={() => setPeriod(option)}
          >
            {periodTabs[option]}
          </button>
        ))}
      </fieldset>
      {missingUpdate && <p role="alert">This {missingUpdate} is no longer available.</p>}
      {active.isError && <Unavailable reload={() => void active.refetch()} />}
      <HandledList feed={active} period={period} readOnly={readOnly} attempts={attempts} undo={undo} />
    </>
  );
  return (
    <fieldset
      className="home-handled"
      aria-label="Doc’s handled updates"
      onKeyDown={(event) => {
        if (event.key === "Escape" && expanded && !phone) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      <button
        type="button"
        className="v2-btn v2-btn--quiet home-handled-trigger"
        ref={trigger}
        aria-expanded={expanded}
        aria-controls={panel}
        aria-haspopup={phone ? "dialog" : undefined}
        onClick={() => (period ? close() : setPeriod(defaultPeriod))}
      >
        {summary(overview.isError ? undefined : overview.data, defaultPeriod, readOnly)}
        <DisclosureChevron />
      </button>
      {phone ? (
        <dialog
          id={panel}
          ref={dialog}
          className="v2-sheet home-handled-sheet"
          aria-label="Doc’s handled updates"
          closedby="any"
          onClose={close}
        >
          <header className="v2-pane-band">
            <strong>Doc’s handled updates</strong>
            <button
              type="button"
              className="v2-btn v2-btn--quiet"
              ref={closeButton}
              onClick={() => dialog.current?.close()}
            >
              Close
            </button>
          </header>
          <div className="v2-pane-body home-handled-panel">{contents}</div>
        </dialog>
      ) : (
        <div id={panel} hidden={!expanded} className="home-handled-panel">
          {contents}
        </div>
      )}
    </fieldset>
  );
}
