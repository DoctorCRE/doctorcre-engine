import { useState } from "react";
import type { Partner } from "../../../../shared/directory.ts";
import type { HomeContact } from "../../../../shared/home.ts";
import type { QueueMove } from "./move-queue.ts";

function invitation(move: QueueMove): [subject: string, message: string] {
  if (move.kind === "warm_reply")
    return [
      "Thanks for getting back to me",
      "Thanks for your reply. Would you have a few minutes this week to talk through your plans?",
    ];
  const reason = move.kind === "item" ? [move.item.title, move.item.taskWhy].join(" ") : "";
  if (/\blunch\b/i.test(reason))
    return ["Lunch next week?", "Could we grab lunch next week? It would be good to catch up in person."];
  if (/\blender\b/i.test(reason) && /\bintro(?:duction)?\b/i.test(reason))
    return [
      "Following up on the lender introduction",
      "I wanted to follow up on the lender introduction. Is there anything I can do to help move the conversation along?",
    ];
  if (move.category === "Vendor Hunt")
    return [
      "A quick introduction",
      "I help healthcare practices find space as they grow. Could we compare notes on when a move first comes up with your clients?",
    ];
  if (/\b(?:intro|introduction)\b/i.test(reason))
    return [
      "A quick introduction",
      "Could we set up a short call to get acquainted and see where we might be able to help each other?",
    ];
  if (move.category === "Vendor Nurture")
    return [
      "Time to catch up?",
      "What’s coming up for your clients this season? I’d love to compare notes and hear where a connection might help.",
    ];
  if (/\b(?:lease|renewal)\b/i.test(reason))
    return [
      "Checking in on the lease",
      "How are the lease discussions going? I’d be happy to talk through the next steps this week.",
    ];
  return [
    "Checking in",
    "How are your plans for the practice coming along? Would it help to talk through your space needs this week?",
  ];
}

function draftFor(move: QueueMove, contact: HomeContact, sender: string) {
  const { name, kind, company, vertical, location } = contact;
  const greeting = kind === "company" ? `${name} team` : name.trim().replace(/^(Dr\. )?([^ ]+).*$/, "$1$2");
  const [subject, ask] = invitation(move);
  const firm = kind === "company" ? name : company !== name && company;
  const work = vertical ? `your work in ${vertical}` : "your work";
  const context =
    firm || vertical || location
      ? `I’m curious about ${work}${firm ? ` at ${firm}` : ""}${location ? ` in ${location}` : ""}. `
      : "";
  return { subject, message: `Hi ${greeting},\n\n${context}${ask}\n\nBest,\n${sender}` };
}

export function OutreachDraft({ move, actor }: { move: QueueMove; actor: Partner | null | undefined }) {
  if (!move.contact || !actor) return null;
  const sender = actor.charAt(0).toUpperCase() + actor.slice(1);
  return (
    <DraftFields
      key={JSON.stringify([actor, move.id, move.contact.email])}
      contact={move.contact}
      initial={draftFor(move, move.contact, sender)}
    />
  );
}

function DraftFields({ contact, initial }: { contact: HomeContact; initial: { subject: string; message: string } }) {
  const [subject, setSubject] = useState(initial.subject);
  const [message, setMessage] = useState(initial.message);
  const [notice, setNotice] = useState("");
  const { name, email } = contact;
  const href =
    email &&
    `mailto:${encodeURIComponent(email).replace("%40", "@")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(message)}`;
  async function copy() {
    try {
      await navigator.clipboard.writeText(`Subject: ${subject}\n\n${message}`);
      setNotice("Copied");
    } catch {
      setNotice("Couldn’t copy. Select the draft and copy it manually.");
    }
  }
  return (
    <section className="home-outreach" aria-label="Draft email" onChange={() => setNotice("")}>
      <h3>Draft email</h3>
      <div>
        To · {name} · {email ?? "Add email on record"}
      </div>
      <label>
        Subject
        <input className="v2-field" value={subject} onChange={(event) => setSubject(event.currentTarget.value)} />
      </label>
      <label>
        Message
        <textarea
          className="v2-field"
          rows={9}
          value={message}
          onChange={(event) => setMessage(event.currentTarget.value)}
        />
      </label>
      <div className="home-outreach-actions">
        <button type="button" className="v2-btn v2-btn--secondary" onClick={copy}>
          Copy draft
        </button>
        {href && (
          <a className="v2-btn v2-btn--primary" href={href}>
            Open in Mail
          </a>
        )}
        <span role="status">{notice}</span>
      </div>
    </section>
  );
}
