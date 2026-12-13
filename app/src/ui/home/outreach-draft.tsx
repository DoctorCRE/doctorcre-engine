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
    `mailto:${encodeURIComponent(email).replaceAll("%40", "@")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(message)}`;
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
