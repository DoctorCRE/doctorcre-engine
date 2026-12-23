import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { Partner } from "../../../../shared/directory.ts";
import type { DraftText } from "../../../../shared/doc.ts";
import type { HomeContact } from "../../../../shared/home.ts";
import { DraftSteering } from "../draft-steering.tsx";
import { createLeadClient } from "../lead-management/client.ts";
import { useEmailEditor } from "./email-composer.tsx";
import { EmailVoiceCues } from "./email-voice-cues.tsx";
import type { QueueMove } from "./move-queue.ts";

export type PaneEdits = {
  draft?: { source: string; text: Partial<DraftText>; undo: DraftText | undefined };
  question?: { key: string; question: string; typed: boolean };
};
export const EditContext = createContext<PaneEdits | null>(null);
const leadClient = createLeadClient();

function invitation(move: QueueMove): [subject: string, message: string] {
  if (move.kind === "warm_reply")
    return [
      "Thanks for getting back to me",
      "Thanks for your reply. Would you have a few minutes this week to talk through your plans?",
    ];
  if (move.category === "Vendor Outreach")
    return [
      "Introduction",
      "I work with healthcare practices on their real estate and would like to learn more about what you do. Would you have a few minutes for a quick call?",
    ];
  if (move.kind === "item") return ["Checking in", "How have things been going for you?"];
  if (move.category === "Vendor Nurture")
    return [
      "Time to catch up?",
      "What’s coming up for your clients this season? I’d love to compare notes and hear where a connection might help.",
    ];
  return [
    "Checking in",
    "How are your plans for the practice coming along? Would it help to talk through your space needs this week?",
  ];
}

// A specialty reads "in"; a job title reads "as", so a title is never mistaken for a field of work.
function workPhrase({ kind, vertical, title }: HomeContact, firm: string | null) {
  const role = vertical ? ` in ${vertical}` : kind === "person" && title ? ` as ${title}` : "";
  return `your work${role}${firm ? ` at ${firm}` : ""}`;
}

function draftFor(move: QueueMove, contact: HomeContact, sender: string) {
  const { name, kind, company, vertical, location } = contact;
  const greeting = kind === "company" ? `${name} team` : name.trim().replace(/^(Dr\. )?([^ ]+).*$/, "$1$2");
  const [subject, ask] = invitation(move);
  const firm = kind === "company" ? name : company !== name ? company : null;
  const title = kind === "person" ? contact.title : null;
  const context =
    firm || vertical || title || location
      ? `I’m curious about ${workPhrase(contact, firm)}${location ? ` in ${location}` : ""}. `
      : "";
  return { subject, body: `Hi ${greeting},\n\n${context}${ask}\n\nBest,\n${sender}` };
}

export function OutreachDraft({ move, actor }: { move: QueueMove; actor: Partner | null | undefined }) {
  if (!move.contact || !actor) return null;
  const sender = actor.charAt(0).toUpperCase() + actor.slice(1);
  return (
    <DraftFields
      key={JSON.stringify([actor, move.id, move.contact.email])}
      recipients={[move.contact]}
      initial={draftFor(move, move.contact, sender)}
      sender={sender}
    />
  );
}

export function DraftFields({
  recipients,
  initial,
  sender,
  review,
}: {
  recipients: readonly Pick<HomeContact, "name" | "email">[];
  initial: DraftText;
  sender?: string;
  review?: { source: string; recheck: () => Promise<boolean>; refresh: () => Promise<boolean> };
}) {
  const [editor] = useState(() => ({ kind: "local" as const, editor_id: crypto.randomUUID() }));
  const edits = useContext(EditContext);
  const source = review?.source ?? JSON.stringify([recipients, initial]);
  const previous = edits?.draft?.source === source ? edits.draft : undefined;
  const [text, setText] = useState({ ...initial, ...previous?.text });
  const [undo, setUndo] = useState<DraftText | undefined>(previous?.undo);
  const [cc, setCc] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [checking, setChecking] = useState(false);
  const handoff = useRef<HTMLAnchorElement>(null);
  const email = recipients.map(({ email }) => email && encodeURIComponent(email).replaceAll("%40", "@")).join(",");
  const { subject, body } = text;
  useEffect(() => {
    if (!email) return;
    const lookup = new AbortController();
    void leadClient
      .outreachPartnerCc(lookup.signal)
      .then(({ cc }) => {
        if (!lookup.signal.aborted) setCc(cc);
      })
      .catch(() => {
        if (!lookup.signal.aborted) setCc(null);
      });
    return () => lookup.abort();
  }, [email]);
  const href =
    email &&
    cc &&
    `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}&cc=${encodeURIComponent(cc)}`;
  async function openMail() {
    if (!review || !handoff.current) return;
    const link = handoff.current;
    const reviewed = link.href;
    setChecking(true);
    try {
      if ((await review.recheck()) && link.isConnected && link.href === reviewed) link.click();
      else setNotice("This draft changed. Mail stayed closed.");
    } catch {
      setNotice("Couldn’t verify this draft. Mail stayed closed.");
    } finally {
      setChecking(false);
    }
  }
  function update(next: DraftText, previous?: DraftText) {
    if (edits) {
      const changed = {
        ...(next.subject !== initial.subject && { subject: next.subject }),
        ...(next.body !== initial.body && { body: next.body }),
      };
      edits.draft = { source, text: changed, undo: review ? undefined : previous };
    }
    setText(next);
    setUndo(previous);
    setNotice("");
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(`Subject: ${subject}\n\n${body}`);
      setNotice("Copied");
    } catch {
      setNotice("Couldn’t copy. Select the draft and copy it manually.");
    }
  }
  async function refresh() {
    if (!review) return;
    setChecking(true);
    if (!(await review.refresh())) setNotice("Current suggestion unavailable. Your draft is still here.");
    setChecking(false);
  }
  const writing = useEmailEditor(
    review
      ? null
      : {
          target: editor,
          text,
          basis: JSON.stringify([source, email, cc]),
          disabled: checking,
          apply: ({ subject, body }) => update({ subject, body }, text),
          undo: undo && (() => update(undo)),
        },
  );
  const actions = (
    <div className="home-outreach-actions">
      <button type="button" className="v2-btn v2-btn--secondary" onClick={copy}>
        Copy draft
      </button>
      {href && review ? (
        <>
          <button
            className="v2-btn v2-btn--primary"
            type="button"
            disabled={checking || !subject.trim() || !body.trim()}
            onClick={openMail}
          >
            Open in Mail
          </button>
          <a hidden ref={handoff} href={href}>
            Open reviewed draft
          </a>
        </>
      ) : (
        href && (
          <a className="v2-btn v2-btn--primary" href={href}>
            Open in Mail
          </a>
        )
      )}
      {review && (
        <button type="button" className="v2-btn v2-btn--quiet" disabled={checking} onClick={refresh}>
          Review current facts
        </button>
      )}
      <span role="status">{notice}</span>
    </div>
  );
  return (
    <section
      className="home-outreach"
      data-dirty={subject !== initial.subject || body !== initial.body || undefined}
      aria-label="Draft email"
    >
      {!review && <h3>Draft email</h3>}
      <div>
        To · {recipients.map(({ name, email }) => name + " · " + (email ?? "Add email on record")).join(", ")}
        {review && <div>Cc · {cc ?? "Partner address unavailable"}</div>}
      </div>
      {recipients.length === 2 && <strong>Both recipients will see each other's address</strong>}
      {review && actions}
      <label>
        Subject
        <input
          className="v2-field"
          value={subject}
          onChange={(event) => update({ ...text, subject: event.currentTarget.value })}
        />
      </label>
      <EmailVoiceCues draft={text} sender={sender ?? null} />
      <label>
        Message
        <textarea
          className="v2-field"
          rows={9}
          onSelect={(event) => writing.select(event.currentTarget)}
          value={body}
          onChange={(event) => update({ ...text, body: event.currentTarget.value })}
        />
      </label>
      {writing.composer}
      {!writing.bound && (
        <DraftSteering
          target={editor}
          liveVersion={undefined}
          owner={editor}
          text={text}
          apply={(next) => update(next, text)}
          undo={undo && (() => update(undo))}
        />
      )}
      {!review && actions}
    </section>
  );
}
