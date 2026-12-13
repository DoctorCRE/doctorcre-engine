import { type ReactNode, useId } from "react";
import type { MeetingPrepBrief } from "../../../../shared/home.ts";
import { centralToday } from "../central-time.ts";

const monthDay = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });

function PrepDate({ at, due }: { at: string; due?: boolean }) {
  const day = at.length === 10 ? at : centralToday(new Date(at));
  return (
    <time dateTime={at}>
      {due && "Due "}
      {monthDay.format(new Date(day))}
    </time>
  );
}

function PrepSection({ title, children }: { title: string; children: ReactNode[] }) {
  const label = useId();
  if (children.length === 0) return null;
  return (
    <section aria-labelledby={label}>
      <h3 id={label}>{title}</h3>
      <ul>{children}</ul>
    </section>
  );
}

export function MeetingPrepDetails({ prep }: { prep: MeetingPrepBrief }) {
  const eventCounts = new Map<string, number>();
  return (
    <div className="home-meeting-prep">
      <p className="home-prep-summary">{prep.summary}</p>
      <PrepSection title="Check before the meeting">
        {(prep.checks ?? []).map((check) => (
          <li key={check}>{check}</li>
        ))}
      </PrepSection>
      <PrepSection title="Confirmed deadlines">
        {(prep.deadlines ?? []).map(({ id, label, due_on }) => (
          <li key={id}>
            <p>
              <a href={`/deals?${new URLSearchParams({ deal: prep.deal_id, critical_date: id })}`}>{label}</a>
            </p>
            <PrepDate at={due_on} due />
          </li>
        ))}
      </PrepSection>
      <PrepSection title="Recorded meeting outcomes">
        {(prep.meeting_outcomes ?? []).map(({ activity_id, at, text }) => (
          <li key={activity_id}>
            <p>{text}</p>
            <PrepDate at={at} />
          </li>
        ))}
      </PrepSection>
      <PrepSection title="Talking points">
        {prep.talking_points.map(({ step_id, what, due_on }) => (
          <li key={step_id}>
            <p>{what}</p>
            <PrepDate at={due_on} due />
          </li>
        ))}
      </PrepSection>
      <PrepSection title="Properties">
        {prep.properties.map(({ property_id, name, address }) => (
          <li key={property_id}>
            <p>{name ?? address}</p>
            {name && address.trim() && address !== name && <p className="home-prep-meta">{address}</p>}
          </li>
        ))}
      </PrepSection>
      <PrepSection title="Recent email arc">
        {prep.recent_emails.map(({ activity_id, subject, at, summary }) => (
          <li key={activity_id}>
            <p>
              <strong>{subject.trim() || "No subject"}</strong>
            </p>
            <PrepDate at={at} />
            {summary && <p>{summary}</p>}
          </li>
        ))}
      </PrepSection>
      <PrepSection title="Recent tours & meetings">
        {prep.recent_events.map(({ kind, title, at }) => {
          const event = `${kind}:${at}:${title}`;
          const count = (eventCounts.get(event) ?? 0) + 1;
          eventCounts.set(event, count);
          return (
            <li key={`${event}:${count}`}>
              <p>{title}</p>
              <p className="home-prep-meta">
                <span>{kind === "tour" ? "Tour" : "Meeting"}</span> · <PrepDate at={at} />
              </p>
            </li>
          );
        })}
      </PrepSection>
      <PrepSection title="Recent notes & calls">
        {prep.recent_notes.map(({ activity_id, kind, at, text }) => (
          <li key={activity_id}>
            <p className="home-prep-meta">
              <span>{kind === "note" ? "Note" : "Call"}</span> · <PrepDate at={at} />
            </p>
            <p>{text}</p>
          </li>
        ))}
      </PrepSection>
    </div>
  );
}
