import { QueryClient, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  type WatchChoice,
  type WatchComparison,
  type WatchItem,
  watchKinds,
  watchStates,
} from "../../../shared/doc-watches.ts";
import { openDoc } from "./doc-companion.ts";
import type { DocLinkRequest } from "./doc-link.ts";

// Zod probes dynamic code support when compiling object schemas unless jitless is set.
z.config({ jitless: true });

const watchChoice = z.object({
  kind: z.enum(watchKinds),
  key: z.string(),
  title: z.string(),
  source: z.string(),
  scope: z.array(z.string()),
  href: z.string().regex(/^\/(?:deals|clients|doc-chats|calendar)\?/),
}) satisfies z.ZodType<WatchChoice>;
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
}) satisfies z.ZodType<WatchItem>;

const path = "/api/engine/doc/watches";
const report = z.object({ items: z.array(watchItem), choices: z.array(watchChoice) });
const names = { meeting: "Meeting brief", thread: "Follow-up", lease: "Lease notice" };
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

function Choose({ choices, busy, submit }: { choices: WatchChoice[]; busy: boolean; submit: Submit }) {
  const [key, select] = useState(choices[0]?.key ?? "");
  const choice = key ? choices.find((c) => c.key === key) : choices[0];
  const [invalid, explain] = useState("");
  if (!choices.length) return <p>No new sources available. Check back after mail or calendar sync.</p>;
  return (
    <form
      className="watch-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!choice) return;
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
          ) : (
            <p>
              Check recorded option dates across lease versions until you end the watch. Verify the signed documents
              before relying on a date. No reminder will be created.
            </p>
          )}
          <label className="watch-check">
            <input name="private" type="checkbox" />
            Show only in Doc
          </label>
          {invalid && <p role="alert">{invalid}</p>}
          <button type="submit" className="v2-btn v2-btn--primary" disabled={busy}>
            Start watching
          </button>
        </div>
      )}
    </form>
  );
}

function Controls({ item, busy, submit }: { item: WatchItem; busy: boolean; submit: Submit }) {
  const [ending, end] = useState(false);
  const { id, version, state } = item;
  const done = state === "ended";
  const act = (action: string) => void submit({ id, version, action });
  return (
    <details>
      <summary>Activity and controls</summary>
      {item.history.map((h, i) => (
        <small key={h.at + h.state + String(i)}>
          {when(h.at)} · {labels[h.state]}
        </small>
      ))}
      {!done && (
        <fieldset className="watch-actions" disabled={busy}>
          {state === "paused" ? (
            <button type="button" onClick={() => act("resume")}>
              Resume
            </button>
          ) : (
            <>
              <button type="button" onClick={() => act("pause")}>
                Pause
              </button>
              <button type="button" onClick={() => act(item.snoozed ? "show" : "snooze")}>
                {item.snoozed ? "Show now" : "Snooze 1 hour"}
              </button>
            </>
          )}
          <button type="button" onClick={() => act("delivery")}>
            {item.docOnly ? "Show on Home" : "Doc only"}
          </button>
          {ending ? (
            <>
              <button type="button" onClick={() => act("end")}>
                End and keep saved drafts
              </button>
              <button type="button" onClick={() => end(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" onClick={() => end(true)}>
              End watch
            </button>
          )}
        </fieldset>
      )}
    </details>
  );
}
function Review({
  item,
  busy,
  submit,
  close,
}: {
  item: WatchItem;
  busy: boolean;
  submit: Submit;
  close: () => boolean;
}) {
  const [edit, setEdit] = useState<{ version: number; text: string }>();

  const [saved, mark] = useState(false);
  const [outcome, setOutcome] = useState("");
  const { state, choice, id, version } = item;
  const changed = edit && edit.version !== version;

  return (
    <article className="watch-card">
      <strong>{choice?.title ?? "Private watch"}</strong>
      <small>
        {labels[state]}
        {item.checked && " · " + when(item.checked)}
      </small>
      {item.snoozed && <small>Snoozed until {when(item.snoozed)}</small>}
      <p>{item.summary}</p>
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
      {item.note && (
        <details>
          <summary>{item.stale ? "Previous private draft" : "Saved private draft"}</summary>
          <p>{item.note}</p>
        </details>
      )}
      {state === "outcome" && !edit && (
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
      <Controls item={item} submit={submit} busy={busy || !!edit} />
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
        const res = await request(path + (open ? "?choose=1" : ""), {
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
  const submit: Submit = async (command) => {
    if (posting.current) return false;

    posting.current = true;
    setError("");
    setBusy(true);
    let ok = false;
    try {
      const res = await request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(command),
        signal: AbortSignal.timeout(15000),
      });
      ok = res.ok && z.object({ ok: z.literal(true) }).safeParse(await res.json()).success;
    } catch {
      ok = false;
    }
    posting.current = false;
    await refetch();
    setBusy(false);
    if (!ok) setError("Could not save. Check the latest source and try again.");
    else window.dispatchEvent(new CustomEvent("doctorcre-watches", { detail: ref.current }));
    return ok;
  };
  return { data, error, setError, busy, submit, refetch, isError, latest };
}
function watchList(
  data: z.infer<typeof report> | undefined,
  scope: string | undefined,
  home: boolean,
  isError: boolean,
) {
  const matches = (c: WatchChoice | null) => !!scope && !!c?.scope.includes(scope);
  const ordered = (data?.items ?? [])
    .filter((i) => !home || !i.docOnly)
    .sort((a, b) => Number(matches(b.choice)) - Number(matches(a.choice)));
  const highlight = isError
    ? undefined
    : ordered.find(
        (i) =>
          !i.snoozed &&
          ["outcome", "ready", "verify", "withdrawn"].includes(i.state) &&
          (home || !scope || matches(i.choice)),
      );
  const choices = (data?.choices ?? [])
    .filter((c) => !data?.items.some((i) => i.choice?.key === c.key))
    .sort((a, b) => Number(matches(b)) - Number(matches(a)));
  return { ordered, highlight, choices };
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
}: {
  request: DocLinkRequest;
  scope?: string | undefined;
  home?: boolean;
  move?: boolean;
  visible?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const { data, error, setError, busy, submit, refetch, isError, latest } = useWatches(
    request,
    open,
    visible && (!move || open),
    ref,
  );
  const { ordered, highlight, choices } = watchList(data, scope, home, isError);
  const close = () => {
    if (!ref.current?.querySelector("textarea") || window.confirm("Close and discard your unsaved watch edits?")) {
      ref.current?.close();
      return true;
    }
    return false;
  };
  if (!visible || (home && !move && !open && !highlight)) return null;
  return (
    <>
      <button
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
            {isError && <p role="alert">Could not verify the latest sources. Refresh before saving.</p>}
            {latest === null && <p role="alert">Sign in again to view private watches.</p>}
            {latest === undefined && !isError && !error && <p role="status">Checking sources…</p>}
            {data && (
              <>
                <details open={!ordered.length} className="watch-new">
                  <summary>New watch</summary>
                  <Choose choices={choices} submit={submit} busy={busy || isError} />
                </details>
                {ordered.map((item) => (
                  // Remounting when the source is lost drops private wording held in the editor.
                  <Review
                    key={item.choice ? item.id : item.id + ":no-source"}
                    item={item}
                    busy={busy || isError}
                    submit={submit}
                    close={close}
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
