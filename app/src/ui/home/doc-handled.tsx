import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import type {
  DocHandled as HandledFeed,
  HandledMail,
  HandledMailReceipt,
  UndoHandledMail,
} from "../../../../shared/doc-handled.ts";
import { formatClock } from "../primitives/formatters.ts";
import { DisclosureChevron } from "./queue-icons.tsx";

const path = "/api/engine/doc/handled";
const queryKey = ["home-doc-handled"] as const;
const reasons: Record<HandledMail["reason"], string> = {
  conversation: "Same thread",
  compound: "Matched deal",
  client: "Client deal",
  studio: "Auto-filed",
  judgment: "Doc judgment",
};
const unavailable = "Doc's handled updates are unavailable right now.";

type Period = "today" | "yesterday";
type UndoAttempt = { state: "saving" | "uncertain"; request: UndoHandledMail } | { state: "changed" | "refused" };

async function request(url: string, init: RequestInit): Promise<Response> {
  const { sessionFetch } = await import(new URL("./private-session.js", import.meta.url).href);
  const deadline = AbortSignal.timeout(10_000);
  return sessionFetch(url, {
    ...init,
    signal: init.signal ? AbortSignal.any([init.signal, deadline]) : deadline,
  });
}

async function readHandled(signal: AbortSignal, day?: string): Promise<HandledFeed> {
  const response = await request(day ? `${path}?day=${day}` : path, { signal });
  if (!response.ok) throw Error(unavailable);
  const result: HandledFeed = await response.json();
  if (!Array.isArray(result?.items) || typeof result.count !== "number" || !/^\d{4}-\d{2}-\d{2}$/.test(result.day))
    throw Error(unavailable);
  return result;
}

function previousDay(day: string) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function summary(feed: HandledFeed | undefined, period: Period) {
  if (!feed?.count) return `Doc’s handled updates from ${period}`;
  return `Doc handled ${feed.count} ${feed.count === 1 ? "update" : "updates"} ${period}`;
}

function Unavailable({ reload }: { reload: () => void }) {
  return (
    <div className="home-handled-unavailable">
      <span role="status">{unavailable}</span>
      <button type="button" className="v2-btn v2-btn--quiet" onClick={reload}>
        Retry
      </button>
    </div>
  );
}

function HandledRow({
  item,
  attempt,
  readOnly,
  undo,
}: {
  item: HandledMail;
  attempt?: UndoAttempt | undefined;
  readOnly: boolean;
  undo: (control: HTMLButtonElement) => void;
}) {
  const phase = attempt?.state;
  const badge = item.state === "undone" ? "Undone" : item.state === "changed" || phase === "changed" ? "Changed" : null;
  const error =
    phase === "changed"
      ? "This filing changed after Doc handled it. Open the email to review the current filing."
      : phase === "uncertain"
        ? "Could not confirm Undo. Retry to check the same request."
        : phase === "refused"
          ? "Could not undo this filing. Open the email to review it."
          : null;
  return (
    <li className="home-handled-row">
      <strong>{item.subject}</strong>
      <div>
        <a href={`/deals?deal=${encodeURIComponent(item.destination.deal_id)}`}>{item.destination.name}</a>
      </div>
      <div className="home-handled-meta">
        {reasons[item.reason]} · <time dateTime={item.time}>{formatClock(new Date(item.time))} CT</time>
      </div>
      <div className="home-handled-actions">
        <a href={item.source.href}>Open email</a>
        {badge && <span className="home-handled-badge">{badge}</span>}
        {!badge && (
          <button
            type="button"
            className="v2-btn v2-btn--quiet"
            disabled={readOnly}
            aria-disabled={phase === "saving" || undefined}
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

export function DocHandled({
  day,
  show,
  readOnly,
  refreshHome,
}: {
  day: string;
  show: boolean;
  readOnly: boolean;
  refreshHome: () => Promise<unknown>;
}) {
  const cache = useQueryClient();
  const [period, setPeriod] = useState<Period | null>(null);
  const [attempts, setAttempts] = useState<ReadonlyMap<string, UndoAttempt>>(() => new Map());
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useId();
  const today = useQuery({ queryKey: [...queryKey, "today", day], queryFn: ({ signal }) => readHandled(signal) });
  const emptyToday = today.isSuccess && today.data.items.length === 0;
  const previous = previousDay(today.data?.day ?? day);
  const yesterday = useQuery({
    queryKey: [...queryKey, "yesterday", previous],
    queryFn: ({ signal }) => readHandled(signal, previous),
    enabled: emptyToday || period === "yesterday",
  });
  const defaultPeriod = emptyToday ? "yesterday" : "today";
  const overview = emptyToday ? yesterday : today;
  const active = period === "yesterday" ? yesterday : today;

  function close() {
    setPeriod(null);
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

  async function undo(effect: HandledMail["effect"], control: HTMLButtonElement) {
    const id = effect.change_id;
    const prior = attempts.get(id);
    if (readOnly || prior?.state === "saving" || prior?.state === "changed") return;
    const input = prior?.state === "uncertain" ? prior.request : { idempotency_key: crypto.randomUUID(), effect };
    remember(id, { state: "saving", request: input });
    try {
      const response = await request(`${path}/undo`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!response.ok) {
        if (response.status === 409 && (await response.json())?.error === "version_conflict") {
          if (document.activeElement === control) trigger.current?.focus();
          remember(id, { state: "changed" });
          void cache.invalidateQueries({ queryKey });
        } else {
          remember(
            id,
            response.status >= 500 || response.status === 408
              ? { state: "uncertain", request: input }
              : { state: "refused" },
          );
        }
        return;
      }
      const receipt: HandledMailReceipt = await response.json();
      if (receipt?.state !== "undone" || receipt.effect?.kind !== effect.kind || receipt.effect.change_id !== id)
        throw Error("Could not confirm Undo.");
    } catch {
      remember(id, { state: "uncertain", request: input });
      return;
    }
    if (document.activeElement === control) trigger.current?.focus();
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
  if (!period && !overview.data?.items.length) return null;
  return (
    <fieldset
      className="home-handled"
      aria-label="Doc’s handled updates"
      onKeyDown={(event) => {
        if (event.key === "Escape" && period) {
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
        aria-expanded={period !== null}
        aria-controls={panel}
        onClick={() => (period ? close() : setPeriod(defaultPeriod))}
      >
        {summary(overview.isError ? undefined : overview.data, defaultPeriod)}
        <DisclosureChevron />
      </button>
      <div id={panel} hidden={!period} className="home-handled-panel">
        {period && (
          <>
            <fieldset className="v2-segmented" aria-label="Handled updates day">
              {(["today", "yesterday"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  className="v2-segment"
                  aria-pressed={period === option}
                  onClick={() => setPeriod(option)}
                >
                  {option === "today" ? "Today" : "Yesterday"}
                </button>
              ))}
            </fieldset>
            {active.isError && <Unavailable reload={() => void active.refetch()} />}
            {active.isPending && <p role="status">Loading handled updates…</p>}
            {active.data?.items.length ? (
              <>
                {readOnly && active.data.count > 0 && <p>Read-only session</p>}
                <ul aria-label="Handled updates">
                  {active.data.items.map((item) => (
                    <HandledRow
                      key={item.effect.change_id}
                      item={item}
                      attempt={attempts.get(item.effect.change_id)}
                      readOnly={readOnly || active.isError}
                      undo={(control) => void undo(item.effect, control)}
                    />
                  ))}
                </ul>
              </>
            ) : active.isSuccess ? (
              <p role="status">No handled updates {period}.</p>
            ) : null}
          </>
        )}
      </div>
    </fieldset>
  );
}
