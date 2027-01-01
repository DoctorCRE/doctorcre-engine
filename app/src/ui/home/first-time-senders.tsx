import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type {
  FirstTimeSenders as Feed,
  FirstTimeSenderEmail,
  FirstTimeSenderReceipt,
} from "../../../../shared/first-time-senders.ts";
import { formatClock } from "../primitives/formatters.ts";
import { DisclosureChevron } from "./queue-icons.tsx";

export type SenderRequest = (path: string, init?: RequestInit) => Promise<Response>;

const path = "/api/engine/home/first-time-senders";
const queryKey = ["home-first-time-senders"] as const;
const unavailable = "Emails from new senders are unavailable right now.";

async function sessionRequest(url: string, init: RequestInit = {}): Promise<Response> {
  const { sessionFetch } = await import(new URL("./ui-private-session.generated.js", import.meta.url).href);
  const deadline = AbortSignal.timeout(10_000);
  return sessionFetch(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, deadline]) : deadline });
}

export function newSendersLine(count: number) {
  return `${count} ${count === 1 ? "email" : "emails"} from new senders in the last 7 days`;
}

/** The name a lead starts with: the sender's display name, else the address before the @. */
export function leadName({ sender, sender_name }: Pick<FirstTimeSenderEmail, "sender" | "sender_name">) {
  return sender_name?.trim() || sender.slice(0, sender.indexOf("@"));
}

type Decision = { state: "not_ours" } | { state: "lead"; partyId: string } | { state: "failed"; message: string };

const failed = (message: string): Decision => ({ state: "failed", message });

async function decide(request: SenderRequest, action: "lead" | "not-ours", body: object): Promise<Decision> {
  let response: Response;
  try {
    response = await request(`${path}/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idempotency_key: crypto.randomUUID(), ...body }),
    });
  } catch (error) {
    console.warn("Could not save a decision about a new sender.", error);
    return failed("Could not save. Try again.");
  }
  const answer: (FirstTimeSenderReceipt & { error?: string }) | null = response.headers
    .get("content-type")
    ?.includes("application/json")
    ? await response.json()
    : null;
  if (response.ok && answer?.state === "kept" && answer.party_id) return { state: "lead", partyId: answer.party_id };
  if (response.ok && answer?.state === "not_ours") return { state: "not_ours" };
  if (answer?.error === "sender_known") return failed("This address already belongs to a contact.");
  if (response.status === 409 || response.status === 404) return failed("This email was already decided.");
  return failed("Could not save. Try again.");
}

function SenderRow({
  item,
  readOnly,
  request,
  settled,
}: {
  item: FirstTimeSenderEmail;
  readOnly: boolean;
  request: SenderRequest;
  settled: (lead?: { name: string; partyId: string }) => Promise<unknown>;
}) {
  const [name, setName] = useState(() => leadName(item));
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const nameId = useId();

  async function act(action: "lead" | "not-ours") {
    if (saving) return;
    setSaving(true);
    setFailure(null);
    const result = await decide(request, action, {
      message_id: item.message_id,
      ...(action === "lead" && { name }),
    });
    setSaving(false);
    if (result.state === "failed") setFailure(result.message);
    else await settled(result.state === "lead" ? { name: name.trim(), partyId: result.partyId } : undefined);
  }

  return (
    <li className="home-handled-row">
      <details>
        <summary>
          <strong>{item.subject.trim() || "Email"}</strong>
          <div className="home-handled-meta">
            {item.sender_name ? `${item.sender_name} · ` : ""}
            {item.sender} · <time dateTime={item.received_at}>{formatClock(new Date(item.received_at))} CT</time>
          </div>
        </summary>
        <p>{item.preview || "No message text."}</p>
        {!readOnly && (
          <div className="home-handled-actions">
            <label htmlFor={nameId}>Lead name</label>
            <input id={nameId} value={name} onChange={(event) => setName(event.target.value)} />
            <button
              type="button"
              className="v2-btn v2-btn--quiet"
              aria-disabled={saving || !name.trim() || undefined}
              onClick={() => name.trim() && void act("lead")}
            >
              Start a lead
            </button>
            <button
              type="button"
              className="v2-btn v2-btn--quiet"
              aria-disabled={saving || undefined}
              onClick={() => void act("not-ours")}
            >
              Not ours
            </button>
          </div>
        )}
      </details>
      {failure && <p role="alert">{failure}</p>}
    </li>
  );
}

/** One quiet line a day for mail from senders nothing on file knows; each opens to Start a lead or Not ours. */
export function FirstTimeSenders({
  show,
  phone,
  readOnly,
  request = sessionRequest,
}: {
  show: boolean;
  phone: boolean;
  readOnly: boolean;
  request?: SenderRequest;
}) {
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const [started, setStarted] = useState<{ name: string; partyId: string } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const panel = useId();
  const feed = useQuery({
    queryKey,
    enabled: show,
    queryFn: async ({ signal }): Promise<Feed> => {
      const response = await request(path, { signal });
      const result: Feed | null = response.ok ? await response.json() : null;
      if (!Array.isArray(result?.items) || typeof result.count !== "number") throw Error(unavailable);
      return result;
    },
  });

  useLayoutEffect(() => {
    if (phone && open) dialog.current?.showModal();
  }, [phone, open]);

  if (!show || (!open && !started && !feed.data?.count)) return null;

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  const items = feed.data?.items ?? [];
  const contents = (
    <>
      {started && (
        <p role="status">
          Lead started. <a href={`/leads/${encodeURIComponent(started.partyId)}`}>Open {started.name}</a>
        </p>
      )}
      {feed.isError && <p role="status">{unavailable}</p>}
      {items.length ? (
        <ul aria-label="Emails from new senders">
          {items.map((item) => (
            <SenderRow
              key={item.message_id}
              item={item}
              readOnly={readOnly}
              request={request}
              settled={(lead) => {
                if (lead) setStarted(lead);
                return cache.invalidateQueries({ queryKey });
              }}
            />
          ))}
        </ul>
      ) : (
        feed.isSuccess && <p role="status">No emails from new senders in the last 7 days.</p>
      )}
    </>
  );
  return (
    <fieldset className="home-handled" aria-label="Emails from new senders">
      <button
        type="button"
        className="v2-btn v2-btn--quiet home-handled-trigger"
        ref={trigger}
        aria-expanded={open}
        aria-controls={panel}
        aria-haspopup={phone ? "dialog" : undefined}
        onClick={() => (open ? close() : setOpen(true))}
      >
        {newSendersLine(feed.data?.count ?? 0)}
        <DisclosureChevron />
      </button>
      {phone ? (
        <dialog
          id={panel}
          ref={dialog}
          className="v2-sheet home-handled-sheet"
          aria-label="Emails from new senders"
          closedby="any"
          onClose={close}
        >
          <header className="v2-pane-band">
            <strong>Emails from new senders</strong>
            <button type="button" className="v2-btn v2-btn--quiet" onClick={() => dialog.current?.close()}>
              Close
            </button>
          </header>
          <div className="v2-pane-body home-handled-panel">{contents}</div>
        </dialog>
      ) : (
        <div id={panel} hidden={!open} className="home-handled-panel">
          {contents}
        </div>
      )}
    </fieldset>
  );
}
