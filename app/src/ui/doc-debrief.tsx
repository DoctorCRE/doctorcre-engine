import { useEffect, useState } from "react";
import { z } from "zod";
import type {
  ConfirmDebrief,
  DebriefProposal,
  DebriefResult,
  MaterializeDebrief,
  UndoDebrief,
} from "../../../shared/doc-debrief.ts";

const id = z.guid();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const lineId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const line = z.object({ line_id: lineId });
const plan = z.object({ id, revision: z.int().positive() });
const broker = line.extend({
  stop_ids: z.array(lineId),
  recipient_party_id: id,
  recipient: z.string(),
  subject: z.string(),
  body: z.string(),
});
export const reviewedBroker = broker.extend({ line_hash: hash, draft_turn_id: id.nullable() });
export const debriefProposal = z.object({
  kind: z.literal("debrief"),
  target: z.object({ ref: z.object({ kind: z.literal("deal"), id }), label: z.string() }),
  sources: z.object({
    deal_change_id: z.string(),
    phase: z.string().nullable(),
    evidence: z.array(z.object({ id, version: z.string() })),
    guidance_digest: hash,
    scope_hash: hash,
    open_plans: z.array(plan),
  }),
  lines: z.object({
    note: line.extend({ summary: z.string() }).nullable(),
    ask: line.extend({ note_line_id: lineId, recipient_id: id }).nullable(),
    tour: line
      .extend({
        plan: plan.nullable(),
        day: z.string(),
        start: z.string(),
        notes: z.string().nullable(),
        stops: z.array(line.extend({ property_id: id, time: z.string() })),
      })
      .nullable(),
    brokers: z.array(broker),
  }),
}) satisfies z.ZodType<DebriefProposal>;
const result = z.object({
  kind: z.literal("debrief"),
  deal_id: id,
  confirmation_id: id,
  note_id: id.nullable(),
  note_change_id: z.string().nullable(),
  link_change_id: z.string().nullable(),
  tour_id: id.nullable(),
  tour_revision: z.int().positive().nullable(),
  ask_id: id.nullable(),
  recipient_id: id.nullable(),
  draft_line_ids: z.array(lineId),
}) satisfies z.ZodType<DebriefResult>;
export const debriefReceipt = result.extend({ undone: z.literal(true).optional() });
const command = z.object({ idempotency_key: z.uuid() });
const confirm = command.extend({
  edits: debriefProposal.omit({ target: true }).extend({ proposal_hash: hash }),
}) satisfies z.ZodType<ConfirmDebrief>;
const prepare = command.extend({ confirmation_id: id, line_hash: hash }) satisfies z.ZodType<MaterializeDebrief>;
const undo = command.extend({ confirmation_id: id, result }) satisfies z.ZodType<UndoDebrief>;
const prepared = z.object({
  result: z.object({
    kind: z.literal("prepared"),
    conversation_id: id,
    draft: z.object({ kind: z.literal("doc_email"), turn_id: id, version: z.int().positive() }),
  }),
});
const deal = z.object({
  deal_id: id,
  properties: z.array(z.object({ id, name: z.string().nullable(), address: z.string() })),
});

type Lines = DebriefProposal["lines"];
type Tour = NonNullable<Lines["tour"]>;
type Broker = Lines["brokers"][number];
type Receipt = z.infer<typeof debriefReceipt>;
type Reviewed = z.infer<typeof reviewedBroker>;
type Storage = { read(): string; write(text: string): void };
type Props = {
  turnId: string;
  proposal: DebriefProposal | undefined;
  receipt: Receipt | undefined;
  lines: Reviewed[] | undefined;
  recipient: string;
  primary: boolean;
  request: <T>(
    path: string,
    schema: z.ZodType<T>,
    options: { body?: object; signal?: AbortSignal; boundRead?: boolean },
  ) => Promise<T>;
  storage: (action: string) => Storage;
  onSaved: (receipt: Receipt) => void;
  onAddStop: (target: DebriefProposal["target"], prompt: string) => void;
};

const quiet = "v2-btn v2-btn--quiet";
const secondary = "v2-btn v2-btn--secondary";

async function proposalHash(proposal: DebriefProposal) {
  const sorted = JSON.stringify(proposal, (_, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sorted));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function readPending<T>(storage: Storage, schema: z.ZodType<T>) {
  try {
    return schema.safeParse(JSON.parse(storage.read() || "null")).data;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
}

const refusal = z.object({ status: z.int().min(400).max(499), payload: z.object({ error: z.string() }) });

function refusalMessage(error: unknown, fallback: string) {
  const failure = refusal.safeParse(error).data;
  if (!failure || failure.status === 408 || failure.status === 429) return;
  if (failure.status === 404) return "This record is no longer available.";
  if (failure.payload.error === "already_confirmed") return "This debrief was saved. Reload the chat to see it.";
  if (failure.payload.error === "guidance_changed") return "The guidance changed. Ask Doc for a fresh debrief.";
  return fallback;
}

type Attempt<T> = { state: "pending" | "refused"; body: T };

function useCommand<T extends ConfirmDebrief | UndoDebrief | MaterializeDebrief>(
  storage: Storage,
  schema: z.ZodType<T>,
  refused: string,
) {
  const [attempt, setAttempt] = useState<Attempt<T> | undefined>(() => {
    const body = readPending(storage, schema);
    return body && { state: "pending", body };
  });
  const [busy, setBusy] = useState(false);
  const pending = attempt?.state === "pending" ? attempt.body : undefined;
  const uncertain = "Doc couldn’t verify the result. Retry to check.";
  const [notice, setNotice] = useState(pending ? uncertain : "");
  function edited() {
    setAttempt(undefined);
    setNotice("");
  }
  async function run(make: () => T | Promise<T>, submit: (body: T) => Promise<void>) {
    setBusy(true);
    setNotice("");
    try {
      const body = attempt?.body ?? (await make());
      storage.write(JSON.stringify(body));
      setAttempt({ state: "pending", body });
      await submit(body);
      storage.write("");
      setAttempt(undefined);
    } catch (error) {
      const message = refusalMessage(error, refused);
      if (message) {
        setAttempt((current) => current && { state: "refused", body: current.body });
        storage.write("");
      }
      setNotice(message ?? uncertain);
    } finally {
      setBusy(false);
    }
  }
  return { pending, busy, notice, run, edited };
}

function selectedLines(lines: Lines, removed: Set<string>): Lines {
  const note = lines.note && !removed.has(lines.note.line_id) ? lines.note : null;
  const stops = lines.tour?.stops.filter((stop) => !removed.has(stop.line_id)) ?? [];
  const tour = lines.tour && stops.length ? { ...lines.tour, stops } : null;
  const brokers = lines.brokers.flatMap((item) => {
    const stop_ids = stops.filter((stop) => item.stop_ids.includes(stop.line_id)).map((stop) => stop.line_id);
    return stop_ids.length ? [{ ...item, stop_ids }] : [];
  });
  return { note, ask: note ? lines.ask : null, tour, brokers };
}

function changedVisits(original: Lines, tour: Tour | null, item: Broker) {
  const before = original.brokers.find((old) => old.line_id === item.line_id);
  if (original.tour?.day !== tour?.day || before?.stop_ids.length !== item.stop_ids.length) return true;
  return tour?.stops.some(
    (stop) =>
      item.stop_ids.includes(stop.line_id) &&
      original.tour?.stops.find((old) => old.line_id === stop.line_id)?.time !== stop.time,
  );
}

function useProperties(dealId: string | undefined, request: Props["request"]) {
  const [properties, setProperties] = useState(new Map<string, string>());
  useEffect(() => {
    if (!dealId) return;
    const controller = new AbortController();
    void request(`/api/engine/deals/${dealId}`, deal, { signal: controller.signal, boundRead: true })
      .then((data) => {
        if (data.deal_id === dealId)
          setProperties(
            new Map(
              data.properties.map((item) => [item.id, item.name ? `${item.name} · ${item.address}` : item.address]),
            ),
          );
      })
      .catch(() => setProperties(new Map()));
    return () => controller.abort();
  }, [dealId, request]);
  return properties;
}

function Preview({
  proposal,
  turnId,
  recipient,
  primary,
  storage,
  request,
  onSaved,
  onAddStop,
}: Props & { proposal: DebriefProposal }) {
  const action = useCommand(
    storage("confirm"),
    confirm,
    "Nothing was saved. Check the visits and messages, or ask Doc for a fresh debrief if the deal changed.",
  );
  const [edits, setEdits] = useState<Lines>(() => action.pending?.edits.lines ?? proposal.lines);
  const [removed, setRemoved] = useState(new Set<string>());
  const [review, setReview] = useState(new Map<string, Broker>());
  const [deferred, setDeferred] = useState(false);
  const properties = useProperties(edits.tour ? proposal.target.ref.id : undefined, request);
  const selected = selectedLines(edits, removed);
  const { note, ask, tour, brokers } = selected;
  const locked = action.busy || !!action.pending;
  const visitName = (stop: Tour["stops"][number]) => properties.get(stop.property_id) ?? `Property ${stop.property_id}`;
  function edit(next: Partial<Lines>) {
    action.edited();
    setEdits({ ...edits, ...next });
  }
  function toggle(lineId: string) {
    action.edited();
    const next = new Set(removed);
    if (!next.delete(lineId)) next.add(lineId);
    setRemoved(next);
    markChanged(lineId);
  }
  function markChanged(stopId?: string) {
    const next = new Map(review);
    for (const item of edits.brokers) if (!stopId || item.stop_ids.includes(stopId)) next.set(item.line_id, item);
    setReview(next);
  }
  function updateBroker(item: Broker, change: Partial<Pick<Broker, "body" | "subject">>) {
    edit({ brokers: edits.brokers.map((old) => (old.line_id === item.line_id ? { ...old, ...change } : old)) });
  }
  function needsReview(item: Broker) {
    const old = proposal.lines.brokers.find((original) => original.line_id === item.line_id);
    const sameCopy = (before?: Broker) => before?.subject === item.subject && before.body === item.body;
    return changedVisits(proposal.lines, tour, item) && (sameCopy(old) || sameCopy(review.get(item.line_id)));
  }
  function save() {
    void action.run(
      async () => ({
        idempotency_key: crypto.randomUUID(),
        edits: {
          kind: "debrief",
          proposal_hash: await proposalHash(proposal),
          sources: proposal.sources,
          lines: selected,
        },
      }),
      async (body) => {
        const { result } = await request(`/turns/${turnId}/confirmation`, z.object({ result: debriefReceipt }), {
          body,
        });
        onSaved(result);
      },
    );
  }
  if (deferred)
    return (
      <p className="doc-chat__saved">
        Not now · Tour debrief
        <button type="button" className={quiet} onClick={() => setDeferred(false)}>
          Review
        </button>
      </p>
    );
  return (
    <section className="v2-decision-card doc-chat__proposal doc-chat__knowledge" aria-label="Review debrief">
      <h2>
        Review debrief · <a href={`/deals?deal=${proposal.target.ref.id}`}>{proposal.target.label}</a>
      </h2>
      <fieldset disabled={locked}>
        {note ? (
          <>
            <label>
              Shared deal note
              <textarea value={note.summary} onChange={(e) => edit({ note: { ...note, summary: e.target.value } })} />
            </label>
            {ask && (
              <div>
                <strong>{recipient} will see this heads-up</strong>
                <p style={{ whiteSpace: "pre-wrap" }}>{note.summary}</p>
              </div>
            )}
            <div>
              <button type="button" className={quiet} onClick={() => toggle(note.line_id)}>
                Remove note
              </button>
            </div>
          </>
        ) : (
          edits.note && (
            <button type="button" className={quiet} onClick={() => edits.note && toggle(edits.note.line_id)}>
              Restore note
            </button>
          )
        )}
        {edits.tour && (
          <TourEditor
            tour={edits.tour}
            stops={tour?.stops ?? []}
            visitName={visitName}
            toggle={toggle}
            change={(next, stop) => {
              if (next.day !== edits.tour?.day || stop) markChanged(stop);
              edit({ tour: next });
            }}
            add={() => {
              const visits = tour?.stops.map((stop) => `${visitName(stop)} at ${stop.time}`).join(", ");
              const keep = visits ? `Keep ${visits}. ` : "";
              onAddStop(proposal.target, `Update the tour debrief for ${edits.tour?.day}. ${keep}Add a stop at `);
            }}
          />
        )}
      </fieldset>
      {brokers.length > 0 && <h3>Private broker messages</h3>}
      {brokers.map((item) => {
        const visits = tour?.stops.flatMap((stop, index) =>
          item.stop_ids.includes(stop.line_id) ? [`Stop ${index + 1} · ${visitName(stop)} · ${stop.time}`] : [],
        );
        const previous = review.get(item.line_id);
        return (
          <fieldset key={item.line_id} disabled={locked} aria-label={item.recipient}>
            <strong>{item.recipient}</strong>
            <p className="doc-chat__proposal-for">Verified work email</p>
            {visits?.map((visit) => (
              <p key={visit}>{visit}</p>
            ))}
            {needsReview(item) && (
              <div role="status">
                Review this message against the changed visits. Update the subject or message before confirming.
              </div>
            )}
            {previous && changedVisits(proposal.lines, tour, item) && (
              <details>
                <summary>Wording before the visit changed</summary>
                <strong>{previous.subject}</strong>
                <p style={{ whiteSpace: "pre-wrap" }}>{previous.body}</p>
              </details>
            )}
            <label>
              Subject
              <input
                aria-label={`Subject for ${item.recipient}`}
                value={item.subject}
                onChange={(e) => updateBroker(item, { subject: e.target.value })}
              />
            </label>
            <label>
              Message
              <textarea
                aria-label={`Message for ${item.recipient}`}
                value={item.body}
                onChange={(e) => updateBroker(item, { body: e.target.value })}
              />
            </label>
          </fieldset>
        );
      })}
      <p>
        Confirm saves the selected note, tour plan, heads-up and private broker text together. It never sends email or
        publishes tour invitations.
      </p>
      {action.notice && <p role="alert">{action.notice}</p>}
      <div className="doc-chat__proposal-foot">
        <button
          type="button"
          className={primary ? "v2-btn v2-btn--primary" : secondary}
          disabled={action.busy || (!note && !tour) || brokers.some(needsReview)}
          onClick={save}
        >
          {action.busy ? "Saving…" : action.pending ? "Retry save" : "Confirm"}
        </button>
        {!locked && (
          <button type="button" className={quiet} onClick={() => setDeferred(true)}>
            Not now
          </button>
        )}
      </div>
    </section>
  );
}

function TourEditor({
  tour,
  stops,
  visitName,
  toggle,
  change,
  add,
}: {
  tour: Tour;
  stops: Tour["stops"];
  visitName: (stop: Tour["stops"][number]) => string;
  toggle: (id: string) => void;
  change: (tour: Tour, stop?: string) => void;
  add: () => void;
}) {
  return (
    <>
      <h3>{tour.plan ? `Edit tour plan · revision ${tour.plan.revision}` : "New tour plan"}</h3>
      {stops.length ? (
        <>
          <div className="doc-chat__knowledge-row">
            <label>
              Tour date
              <input type="date" value={tour.day} onChange={(e) => change({ ...tour, day: e.target.value })} />
            </label>
            <label>
              Start time
              <input type="time" value={tour.start} onChange={(e) => change({ ...tour, start: e.target.value })} />
            </label>
          </div>
          <label>
            Tour notes
            <textarea value={tour.notes ?? ""} onChange={(e) => change({ ...tour, notes: e.target.value || null })} />
          </label>
          <ol className="doc-chat__plan-lines">
            {stops.map((stop, index) => (
              <li key={stop.line_id}>
                <strong>{visitName(stop)}</strong>
                <div className="doc-chat__knowledge-row">
                  <label>
                    Visit time
                    <input
                      type="time"
                      aria-label={`Stop ${index + 1} time`}
                      value={stop.time}
                      onChange={(e) =>
                        change(
                          {
                            ...tour,
                            stops: tour.stops.map((row) =>
                              row.line_id === stop.line_id ? { ...row, time: e.target.value } : row,
                            ),
                          },
                          stop.line_id,
                        )
                      }
                    />
                  </label>
                  <button type="button" className={quiet} onClick={() => toggle(stop.line_id)}>
                    Remove stop {index + 1}
                  </button>
                </div>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <p>The tour plan won’t be saved without stops.</p>
      )}
      {tour.stops.map(
        (stop, index) =>
          !stops.includes(stop) && (
            <div className="doc-chat__proposal-foot" key={stop.line_id}>
              {visitName(stop)} · {stop.time}
              <button type="button" className={secondary} onClick={() => toggle(stop.line_id)}>
                Restore stop {index + 1}
              </button>
            </div>
          ),
      )}
      <div className="doc-chat__proposal-foot">
        <button type="button" className={secondary} onClick={add}>
          Add stop
        </button>
        <span>Ask Doc for a new preview with the property and visit time.</span>
      </div>
    </>
  );
}

function BrokerDraft({
  item,
  receipt,
  turnId,
  storage,
  request,
}: Pick<Props, "turnId" | "storage" | "request"> & {
  item: Reviewed;
  receipt: Receipt;
}) {
  const [href, setHref] = useState("");
  const label = item.draft_turn_id ? "Open draft" : "Prepare draft";
  const action = useCommand(
    storage(`draft:${item.line_id}`),
    prepare,
    "Doc couldn’t prepare this draft. Check the deal and work email.",
  );
  function open() {
    void action.run(
      () => ({
        idempotency_key: crypto.randomUUID(),
        confirmation_id: receipt.confirmation_id,
        line_hash: item.line_hash,
      }),
      async (body) => {
        const { result } = await request(`/turns/${turnId}/debrief/${item.line_id}/draft`, prepared, { body });
        setHref(`/doc-chats?chat=${result.conversation_id}&turn=${result.draft.turn_id}`);
      },
    );
  }
  return (
    <li>
      <strong>{item.recipient}</strong>
      <p>{item.subject}</p>
      <p style={{ whiteSpace: "pre-wrap" }}>{item.body}</p>
      {href ? (
        <a className="doc-chat__action" href={href}>
          Open draft
        </a>
      ) : (
        <button type="button" className={secondary} disabled={action.busy} onClick={open}>
          {action.busy ? "Preparing…" : action.pending ? "Retry draft" : label}
        </button>
      )}
      {action.notice && <p role="alert">{action.notice}</p>}
    </li>
  );
}

function Saved({ receipt, recipient, lines, turnId, storage, request, onSaved }: Props & { receipt: Receipt }) {
  const action = useCommand(
    storage("undo"),
    undo,
    "Doc couldn’t undo this debrief. A reply, new task, changed note or tour, published itinerary or prepared draft can prevent Undo.",
  );
  function reverse() {
    void action.run(
      () => ({
        idempotency_key: crypto.randomUUID(),
        confirmation_id: receipt.confirmation_id,
        result: receipt,
      }),
      async (body) => {
        await request(
          `/turns/${turnId}/debrief/undo`,
          z.object({
            result: z.object({
              kind: z.literal("debrief_undo"),
              confirmation_id: z.literal(receipt.confirmation_id),
              undone: z.literal(true),
            }),
          }),
          { body },
        );
        onSaved({ ...receipt, undone: true, draft_line_ids: [] });
      },
    );
  }
  return (
    <section className="v2-decision-card doc-chat__proposal" aria-label="Saved together">
      <h2>Saved together</h2>
      <div>
        {receipt.note_id && <p>Shared deal note</p>}
        {receipt.tour_id && <p>Tour plan · revision {receipt.tour_revision}</p>}
        {receipt.ask_id && <p>Heads-up for {recipient}</p>}
        <a className="doc-chat__action" href={`/deals?deal=${receipt.deal_id}`}>
          Open deal
        </a>
      </div>
      {receipt.draft_line_ids.length > 0 && (
        <>
          <h3>Private broker messages</h3>
          <p>Each draft opens in a separate chat for review. Nothing was sent.</p>
          {lines ? (
            <ol className="doc-chat__plan-lines">
              {lines.map((item) => (
                <BrokerDraft
                  key={item.line_id}
                  item={item}
                  receipt={receipt}
                  turnId={turnId}
                  storage={storage}
                  request={request}
                />
              ))}
            </ol>
          ) : (
            <p>Reload this chat if the saved messages don’t appear.</p>
          )}
        </>
      )}
      <div>
        <button type="button" className={secondary} disabled={action.busy} onClick={reverse}>
          {action.busy ? "Undoing…" : action.pending ? "Retry undo" : "Undo together"}
        </button>
      </div>
      {action.notice && <p role="alert">{action.notice}</p>}
    </section>
  );
}

export function DocDebrief(props: Props) {
  if (props.receipt?.undone) return <p className="doc-chat__saved">Undone</p>;
  if (props.receipt) return <Saved {...props} receipt={props.receipt} />;
  if (props.proposal) return <Preview {...props} proposal={props.proposal} />;
  return null;
}
