import { QueryClient, useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  type DecisionWatchCommand,
  decisionWatchKinds,
  type WatchItem as LegacyWatchItem,
  type WatchComparison,
  watchStates,
} from "../../../shared/doc-watches.ts";
import type { HomeDocTarget } from "../../../shared/home-doc-note.ts";
import { openDoc } from "./doc-companion.ts";
import type { DocLinkRequest } from "./doc-link.ts";

// Zod probes dynamic code support when compiling object schemas unless jitless is set.
z.config({ jitless: true });

const watchChoice = z.object({
  kind: z.enum(decisionWatchKinds),
  key: z.string(),
  title: z.string(),
  source: z.string(),
  scope: z.array(z.string()),
  href: z.string().regex(/^\/(?:deals|clients|doc-chats|calendar)\?/),
  basis: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
type WatchChoice = z.infer<typeof watchChoice>;
const watchState = z.enum(watchStates);
const watchComparison = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("date"),
    label: z.enum(["Notice date", "Follow-up due"]),
    previous: z.string(),
    observed: z.string(),
    deltaDays: z.int(),
  }),
  z.object({
    kind: z.literal("amount"),
    label: z.literal("Allowance gap"),
    expectedCents: z.number(),
    observedCents: z.number(),
    areaSqft: z.number(),
    deltaCents: z.number(),
  }),
]) satisfies z.ZodType<WatchComparison>;
const watchItem = z.object({
  id: z.guid(),
  version: z.number(),
  state: watchState,
  choice: watchChoice.nullable(),
  summary: z.string(),
  draft: z.string().nullable(),
  comparison: watchComparison.nullable().optional(),
  note: z.string().nullable(),
  stale: z.boolean(),
  checked: z.string().nullable(),
  snoozed: z.string().nullable(),
  docOnly: z.boolean(),
  history: z.array(z.object({ at: z.string(), state: watchState })),
}) satisfies z.ZodType<Omit<LegacyWatchItem, "choice"> & { choice: WatchChoice | null }>;
type WatchItem = z.infer<typeof watchItem>;
export type WatchForNote = Pick<WatchItem, "id" | "version" | "summary"> & {
  title: string;
  href: string;
  refresh(): Promise<WatchForNote | null>;
};

const path = "/api/engine/doc/watches";
const decisionPath = "/api/engine/doc/deal-decisions/watch";
const report = z.object({ items: z.array(watchItem), choices: z.array(watchChoice) });
const names = {
  meeting: "Meeting brief",
  thread: "Follow-up",
  lease: "Lease notice",
  stalled: "Stalled deal",
  deadline: "Deadline",
};
const labels = {
  ready: "Ready for review",
  outcome: "Confirm outcome",
  verify: "Needs verification",
  waiting: "Watching",
  withdrawn: "Follow-up withdrawn",
  unavailable: "Check source",
  paused: "Paused",
  ended: "Ended",
};
const date = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const when = (value: string) => date.format(new Date(value));
type Submit = (command: object) => Promise<boolean>;
type DecisionIntent = Omit<DecisionWatchCommand, "idempotency_key">;
type SubmitDecision = (intent: DecisionIntent) => Promise<boolean>;
type WatchAction = DecisionIntent["action"];
type PendingDecision = { target: DecisionIntent["target"]; intent: string; body: string };
const decisionTarget = z.union([
  z.templateLiteral(["thread:", z.guid()]),
  z.templateLiteral(["stalled:", z.guid()]),
  z.templateLiteral(["deadline:", z.guid(), ":", z.guid()]),
]) satisfies z.ZodType<DecisionIntent["target"]>;

function decisionSource(choice: WatchChoice | null) {
  if (!choice?.basis) return;
  const target = decisionTarget.safeParse(choice.key);
  if (target.success) return { target: target.data, basis: choice.basis };
}

function customWatch(choice: WatchChoice) {
  return choice.kind === "meeting" || choice.kind === "thread" || choice.kind === "lease";
}

function Choose({
  choices,
  endedTargets,
  busy,
  submit,
  submitDecision,
}: {
  choices: WatchChoice[];
  endedTargets: ReadonlySet<string>;
  busy: boolean;
  submit: Submit;
  submitDecision: SubmitDecision;
}) {
  const [key, select] = useState(choices[0]?.key ?? "");
  const choice = key ? choices.find((c) => c.key === key) : choices[0];
  const [invalid, explain] = useState("");
  const source = decisionSource(choice ?? null);
  const legacy = choice && customWatch(choice);
  const act = (action: WatchAction) => {
    if (source) void submitDecision({ ...source, action, watch: null });
  };
  if (!choices.length) return <p>No new sources available. Check back after mail or calendar sync.</p>;
  return (
    <form
      className="watch-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!choice) return;
        if (!legacy) {
          act("create");
          return;
        }
        const data = new FormData(event.currentTarget);
        const area = Number(data.get("area"));
        const target = String(data.get("rate") ?? "");
        if (Boolean(area) !== Boolean(target)) {
          explain("Enter both the confirmed area and target rate, or leave both empty.");
          return;
        }
        const due = String(data.get("due") ?? "");
        const command = {
          action: "create",
          key: choice.key,
          docOnly: data.has("private"),
          ...(area ? { area, target: Math.round(Number(target) * 100) } : {}),
          ...(due ? { detail: data.get("detail"), due: new Date(due).toISOString() } : {}),
        };
        void submit(command);
      }}
    >
      <label>
        Watch this
        <select
          value={choice?.key ?? ""}
          onChange={(e) => {
            select(e.currentTarget.value);
            explain("");
          }}
        >
          {!choice && <option value="">Choose a current source</option>}
          {choices.map((c) => (
            <option key={c.key} value={c.key}>
              {names[c.kind]} · {c.title} · {c.source}
            </option>
          ))}
        </select>
      </label>
      {choice && (
        <div className="watch-form" key={choice.key}>
          <strong>{choice.title}</strong>
          <small>{choice.source}</small>
          {choice.kind === "thread" ? (
            <>
              <p>
                Check this mailbox thread until a new message arrives. Prepare a private follow-up if nothing changes by
                the time you choose.
              </p>
              <label>
                Waiting for
                <input name="detail" required maxLength={160} placeholder="the revised floor plan" />
              </label>
              <label>
                Check after
                <input type="datetime-local" name="due" required />
              </label>
            </>
          ) : choice.kind === "meeting" ? (
            <>
              <p>
                Keep a brief current until the meeting starts, then ask what was agreed. To compare the recorded
                improvement allowance, confirm the same premises and area basis for both amounts.
              </p>
              <label>
                Confirmed area (sf)
                <input type="number" name="area" min="1" max="10000000" />
              </label>
              <label>
                Target ($/sf)
                <input type="number" name="rate" step="0.01" min="0" max="1000000" />
              </label>
            </>
          ) : choice.kind === "lease" ? (
            <p>
              Check recorded option dates across lease versions until you end the watch. Verify the signed documents
              before relying on a date. No reminder will be created.
            </p>
          ) : null}
          {legacy && (
            <label className="watch-check">
              <input name="private" type="checkbox" />
              Show only in Doc
            </label>
          )}
          {invalid && <p role="alert">{invalid}</p>}
          {(legacy || source) && (
            <button type="submit" className="v2-btn v2-btn--primary" disabled={busy}>
              Start watching
            </button>
          )}
          {source && !endedTargets.has(source.target) && (
            <details>
              <summary>Watch controls</summary>
              <WatchActions busy={busy} act={act} />
            </details>
          )}
        </div>
      )}
    </form>
  );
}

function WatchActions({ item, busy, act }: { item?: WatchItem; busy: boolean; act: (action: WatchAction) => void }) {
  const [ending, end] = useState(false);
  return (
    <fieldset className="watch-actions" disabled={busy}>
      {item?.state === "paused" ? (
        <button type="button" onClick={() => act("resume")}>
          Resume
        </button>
      ) : (
        <>
          <button type="button" onClick={() => act("pause")}>
            Pause
          </button>
          <button type="button" onClick={() => act(item?.snoozed ? "show" : "snooze")}>
            {item?.snoozed ? "Show now" : "Snooze 1 hour"}
          </button>
        </>
      )}
      <button type="button" onClick={() => act("delivery")}>
        {item?.docOnly ? "Show on Home" : "Doc only"}
      </button>
      {ending ? (
        <>
          <button type="button" onClick={() => act("end")}>
            {item ? "End and keep saved drafts" : "Confirm end"}
          </button>
          <button type="button" onClick={() => end(false)}>
            Cancel
          </button>
        </>
      ) : (
        <button type="button" onClick={() => end(true)}>
          {item ? "End watch" : "End follow-up"}
        </button>
      )}
    </fieldset>
  );
}
function Review({
  item,
  busy,
  submit,
  submitDecision,
  close,
  noteAction,
}: {
  item: WatchItem;
  busy: boolean;
  submit: Submit;
  submitDecision: SubmitDecision;
  close: () => boolean;
  noteAction?: ReactNode;
}) {
  const [edit, setEdit] = useState<{ version: number; text: string }>();

  const [saved, mark] = useState(false);
  const [outcome, setOutcome] = useState("");
  const { state, choice, id, version } = item;
  const source = decisionSource(choice);
  const changed = edit && edit.version !== version;
  const act = (action: WatchAction) =>
    void (source ? submitDecision({ ...source, action, watch: { id, version } }) : submit({ id, version, action }));

  return (
    <article className="watch-card">
      <strong>{choice?.title ?? "Private watch"}</strong>
      <small>
        {labels[state]}
        {item.checked && " · " + when(item.checked)}
      </small>
      {item.snoozed && <small>Snoozed until {when(item.snoozed)}</small>}
      <p>{item.summary}</p>
      {noteAction}
      {choice && (
        <a
          href={choice.href}
          onClick={(e) => {
            if (choice.kind === "thread" && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
              e.preventDefault();
              if (close()) openDoc(choice.href, { label: choice.title });
            }
          }}
        >
          {choice.source}
        </a>
      )}
      {state !== "unavailable" && item.note && (
        <details>
          <summary>{item.stale ? "Previous private draft" : "Saved private draft"}</summary>
          <p>{item.note}</p>
        </details>
      )}
      {choice && state === "outcome" && !edit && (
        <div className="watch-form">
          <label>
            What did you agree to?
            <input
              maxLength={1200}
              value={outcome}
              onChange={(event) => setOutcome(event.currentTarget.value)}
              placeholder="Next step, owner and date"
            />
          </label>
          <button
            type="button"
            className="v2-btn v2-btn--secondary"
            disabled={busy || !outcome.trim()}
            onClick={() =>
              setEdit({
                version,
                text:
                  "Thank you for meeting. Here’s what I captured.\n\n" +
                  outcome.trim() +
                  "\n\nPlease let me know if anything needs correcting.",
              })
            }
          >
            Prepare recap
          </button>
        </div>
      )}
      {edit ? (
        <div className="watch-form">
          <label>
            Private draft
            <textarea
              rows={6}
              maxLength={4000}
              value={edit.text}
              onChange={(e) => setEdit({ ...edit, text: e.currentTarget.value })}
            />
          </label>
          {changed && (
            <p role="alert">
              This watch changed. Your edits are here for comparison. Review the latest evidence before starting again.
            </p>
          )}
          <div className="watch-actions">
            <button
              className="v2-btn v2-btn--primary"
              type="button"
              disabled={busy || changed || (!item.draft && state !== "outcome") || !edit.text.trim()}
              onClick={async () => {
                if (await submit({ action: "save", id, version: edit.version, text: edit.text })) {
                  setEdit(undefined);
                  mark(true);
                }
              }}
            >
              {state === "outcome" ? "Save private recap and end watch" : "Save private draft"}
            </button>
            <button type="button" onClick={() => setEdit(undefined)}>
              Discard edits
            </button>
          </div>
        </div>
      ) : (
        choice &&
        item.draft && (
          <button
            className="v2-btn v2-btn--secondary"
            type="button"
            disabled={busy}
            onClick={() => {
              mark(false);
              setEdit({ version, text: (!item.stale && item.note) || item.draft || "" });
            }}
          >
            Review draft
          </button>
        )
      )}
      {saved && !item.stale && <small role="status">Saved privately. Nothing sent.</small>}
      <details>
        <summary>Activity and controls</summary>
        {item.history.map((h, i) => (
          <small key={h.at + h.state + String(i)}>
            {when(h.at)} · {labels[h.state]}
          </small>
        ))}
        {state !== "ended" && state !== "unavailable" && (source || !choice || customWatch(choice)) && (
          <WatchActions item={item} act={act} busy={busy || !!edit} />
        )}
      </details>
    </article>
  );
}

function useWatches(
  request: DocLinkRequest,
  open: boolean,
  visible: boolean,
  ref: { current: HTMLDialogElement | null },
) {
  // Scope this cache to a single mounted partner surface, including outside the Home query provider.
  const [cache] = useState(() => new QueryClient());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<PendingDecision>();
  const posting = useRef(false);
  const {
    data: latest,
    refetch,
    isError,
  } = useQuery(
    {
      queryKey: ["doc-watches", open],
      enabled: visible && !busy,
      // eslint-disable-next-line no-restricted-syntax -- Query makes a single attempt per read and disables draft saves after a failure.
      retry: false,
      gcTime: 0,
      // eslint-disable-next-line no-restricted-syntax -- One Query refresh per visible minute, stopped on close or unmount.
      refetchInterval: 60000,
      queryFn: async ({ signal }) => {
        const res = await request(`${path}?view=decisions${open ? "&choose=1" : ""}`, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
          cache: "no-store",
        });
        if (res.status === 401 || res.status === 403) return null;
        if (!res.ok) throw Error("Unavailable");
        return report.parse(await res.json());
      },
    },
    cache,
  );
  const data = latest ?? undefined;
  useEffect(() => {
    if (!visible) return;
    const refresh = (event: Event) => {
      if (event instanceof CustomEvent && event.detail !== ref.current) void refetch();
    };
    window.addEventListener("doctorcre-watches", refresh);
    return () => window.removeEventListener("doctorcre-watches", refresh);
  }, [visible, refetch, ref]);
  const post = async (body: string, decision?: PendingDecision) => {
    if (posting.current) return false;

    posting.current = true;
    setError("");
    setBusy(true);
    let ok = false;
    let status = 0;
    try {
      const res = await request(decision ? decisionPath : path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(15000),
      });
      status = res.status;
      ok = res.ok && z.object({ ok: z.literal(true) }).safeParse(await res.json()).success;
    } catch {
      ok = false;
    }
    const uncertain = !ok && (status < 400 || status >= 500);
    if (decision) setPending(uncertain ? decision : undefined);
    const next = await refetch();
    if (next.data === null) setPending(undefined);
    posting.current = false;
    setBusy(false);
    if (ok) window.dispatchEvent(new CustomEvent("doctorcre-watches", { detail: ref.current }));
    else if (status === 409) setError("This watch changed. Review the latest source and try again.");
    else if (decision && uncertain) setError("Could not confirm the watch change.");
    else setError("Could not save. Check the latest source and try again.");
    return ok;
  };
  const submit: Submit = (command) => post(JSON.stringify(command));
  const submitDecision: SubmitDecision = (intent) => {
    const serialized = JSON.stringify(intent);
    const decision =
      pending?.intent === serialized
        ? pending
        : {
            target: intent.target,
            intent: serialized,
            body: JSON.stringify({ ...intent, idempotency_key: crypto.randomUUID() }),
          };
    return post(decision.body, decision);
  };
  const canRetry =
    pending &&
    (data?.items.some((item) => item.choice?.key === pending.target) ||
      data?.choices.some((choice) => choice.key === pending.target));
  const resendDecision = canRetry ? () => void post(pending.body, pending) : undefined;
  return { data, error, setError, busy, submit, submitDecision, resendDecision, refetch, isError, latest };
}
function watchList(
  data: z.infer<typeof report> | undefined,
  scope: string | undefined,
  home: boolean,
  isError: boolean,
  coveredWatchIds: ReadonlySet<string>,
  clearedNotes: readonly HomeDocTarget[] | undefined,
) {
  const matches = (c: WatchChoice | null) => !!scope && !!c?.scope.includes(scope);
  const ordered = (data?.items ?? [])
    .filter((i) => !home || !i.docOnly)
    .sort((a, b) => Number(matches(b.choice)) - Number(matches(a.choice)));
  const eligible = (watch: WatchItem) =>
    !isError &&
    !watch.snoozed &&
    !!watch.choice &&
    ["outcome", "ready", "verify", "withdrawn"].includes(watch.state) &&
    (!home ||
      (!coveredWatchIds.has(watch.id) &&
        !clearedNotes?.some(
          (target) => target.kind === "watch" && target.id === watch.id && target.version === watch.version,
        ))) &&
    (home || !scope || matches(watch.choice));
  const highlight = ordered.find(eligible);
  const choices = (data?.choices ?? [])
    .filter((c) => !data?.items.some((i) => i.state !== "ended" && i.choice?.key === c.key))
    .sort((a, b) => Number(matches(b)) - Number(matches(a)));
  const endedTargets = new Set(
    (data?.items ?? []).flatMap((item) => (item.state === "ended" && item.choice ? [item.choice.key] : [])),
  );
  return { ordered, highlight, choices, endedTargets, eligible };
}

function preview(item: WatchItem | undefined, count: number) {
  if (item) return item.choice?.title + " · " + item.summary;
  if (!count) return "Ask Doc to keep track";
  return count === 1 ? "1 private watch" : count + " private watches";
}

export function DocWatches({
  request,
  scope,
  home = false,
  move = false,
  visible = true,
  coveredWatchIds,
  clearedNotes,
  leaveNote,
}: {
  request: DocLinkRequest;
  scope?: string | undefined;
  home?: boolean;
  move?: boolean;
  visible?: boolean;
  coveredWatchIds?: ReadonlySet<string> | readonly string[] | undefined;
  clearedNotes?: readonly HomeDocTarget[] | undefined;
  leaveNote?: ((watch: WatchForNote, opener: HTMLElement) => void) | undefined;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { data, error, setError, busy, submit, submitDecision, resendDecision, refetch, isError, latest } = useWatches(
    request,
    open,
    visible && (!move || open),
    ref,
  );
  const { ordered, highlight, choices, endedTargets, eligible } = watchList(
    data,
    scope,
    home,
    isError,
    new Set(coveredWatchIds),
    clearedNotes,
  );
  const close = () => {
    if (!ref.current?.querySelector("textarea") || window.confirm("Close and discard your unsaved watch edits?")) {
      ref.current?.close();
      return true;
    }
    return false;
  };
  function watchForNote(item: WatchItem): WatchForNote | null {
    if (!item.choice || !eligible(item)) return null;
    const { id, version, summary, choice } = item;
    return {
      id,
      version,
      summary,
      title: choice.title,
      href: choice.href,
      async refresh() {
        const fresh = await refetch();
        const current = fresh.data?.items.find((watch) => watch.id === id && !watch.docOnly);
        return !fresh.isError && current ? watchForNote(current) : null;
      },
    };
  }
  function noteAction(item: WatchItem) {
    if (!leaveNote) return;
    const watch = watchForNote(item);
    if (!watch) return;
    return (
      <button
        className="v2-btn v2-btn--quiet"
        type="button"
        disabled={busy}
        onClick={() => {
          if (launcher.current && close()) leaveNote(watch, launcher.current);
        }}
      >
        Leave note
      </button>
    );
  }
  const idle = !open && !highlight && !move;
  if (!visible || (idle && (home || (!scope && !ordered.length)))) return null;
  return (
    <>
      <button
        ref={launcher}
        type="button"
        className="watch-launch"
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(true);
          ref.current?.showModal();
        }}
      >
        <strong>{highlight ? labels[highlight.state] : "Watch this"}</strong>
        <span>{preview(highlight, ordered.length)}</span>
      </button>
      <dialog
        ref={ref}
        className="watch-dialog"
        aria-label="Doc watches"
        onCancel={(e) => {
          e.preventDefault();
          close();
        }}
        onClose={() => setOpen(false)}
      >
        {open && (
          <>
            <header>
              <h2>Doc watches</h2>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setError("");
                  void refetch();
                }}
              >
                Refresh
              </button>
              <button type="button" onClick={close}>
                Close
              </button>
            </header>
            <p>Private to you. Doc can prepare drafts here. Nothing is sent or shared.</p>
            {error && <p role="alert">{error}</p>}
            {resendDecision && (
              <button type="button" disabled={busy || isError} onClick={resendDecision}>
                Retry watch change
              </button>
            )}
            {isError && <p role="alert">Could not verify the latest sources. Refresh before saving.</p>}
            {latest === null && <p role="alert">Sign in again to view private watches.</p>}
            {latest === undefined && !isError && !error && <p role="status">Checking sources…</p>}
            {data && (
              <>
                <details open={!ordered.length} className="watch-new">
                  <summary>New watch</summary>
                  <Choose
                    choices={choices}
                    endedTargets={endedTargets}
                    submit={submit}
                    submitDecision={submitDecision}
                    busy={busy || isError}
                  />
                </details>
                {ordered.map((item) => (
                  // Remounting when the source is lost drops private wording held in the editor.
                  <Review
                    key={item.choice ? item.id : item.id + ":no-source"}
                    item={item}
                    busy={busy || isError}
                    submit={submit}
                    submitDecision={submitDecision}
                    close={close}
                    noteAction={noteAction(item)}
                  />
                ))}
              </>
            )}
          </>
        )}
      </dialog>
    </>
  );
}
