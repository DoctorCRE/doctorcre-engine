import { useState } from "react";
import {
  type calendarPreview,
  dateLabel,
  type LeaseCandidateRead,
  type LeaseDraft,
  type LeaseField,
  termFields,
  termKeys,
} from "./deal-lease-review-data.ts";

const calendarLabels = {
  lease_commencement: "Lease commencement",
  rent_start: "Rent start",
  lease_end: "Lease expiration",
  option_notice: "Notice date",
};

function Delta({ before, after, date = false }: { before: string | null; after: string; date?: boolean }) {
  const label = (value: string | null) => (value ? (date ? dateLabel(value) : value) : "—");
  const same =
    (before ?? "") === after ||
    (before &&
      after &&
      /^\d+(?:\.\d+)?$/.test(before) &&
      /^\d+(?:\.\d+)?$/.test(after) &&
      Number(before) === Number(after));
  return (
    <>
      {label(before)} → {label(after)} · {same ? "Unchanged" : "Changed"}
    </>
  );
}

function SourcePages({ field, value }: { field: LeaseField | undefined; value: string | null | undefined }) {
  if (field?.status !== "found" || field.value !== value) return null;
  const pages = [...new Set(field.citations.map(({ page }) => page + 1))];
  return pages.length ? (
    <span className="lease-review-muted">
      {" "}
      · Saved file, {pages.length === 1 ? "page" : "pages"} {pages.join(", ")}
    </span>
  ) : null;
}

export function LeaseComparison({ read, draft }: { read: LeaseCandidateRead; draft: LeaseDraft }) {
  if (
    read.target.status !== "resolved" ||
    read.target.property_id !== draft.propertyId ||
    !read.target.suite_ids.every((id) => draft.suiteIds?.includes(id))
  )
    return null;
  const { prior, negotiated } = read;
  if (!prior && !negotiated) return null;
  return (
    <fieldset className="lease-review-section">
      <legend>Compare terms</legend>
      {prior && (
        <p>
          Saved version {prior.version} ·{" "}
          <a href={`/api/engine/documents/${prior.document_id}`}>{prior.evidence_ref}</a>
        </p>
      )}
      {negotiated && <p>Negotiated terms · Accepted offer, round {negotiated.round}</p>}
      <div className="lease-review-grid">
        {termKeys.map((key) => {
          const saved = prior?.terms[key];
          const agreed = negotiated?.terms[key];
          const next = draft.terms[key];
          if (saved == null && agreed == null && !next) return null;
          const date = termFields[key].type === "date";
          return (
            <div className="lease-review-field" key={key}>
              <strong>{termFields[key].label}</strong>
              {prior && (
                <p>
                  Saved · <Delta before={saved ?? null} after={next} date={date} />
                  <SourcePages field={prior.evidence?.terms[key]} value={saved} />
                </p>
              )}
              {agreed != null && (
                <p>
                  Negotiated · <Delta before={agreed} after={next} date={date} />
                </p>
              )}
            </div>
          );
        })}
      </div>
      {negotiated?.terms.commencement_days_after_delivery != null && (
        <p>Negotiated commencement · {negotiated.terms.commencement_days_after_delivery} days after delivery</p>
      )}
      {prior &&
        draft.options.map((option) => {
          const saved = prior.options.find(({ number }) => number === option.number);
          const cited = prior.evidence?.options.find(({ number }) => number === option.number);
          const after = (value: string) => (option.omitted ? "" : value);
          return (
            <div className="lease-review-field" key={option.number}>
              <strong>Option {option.number}</strong>
              <p>
                Type · <Delta before={saved?.kind ?? null} after={after(option.kind)} />
                <SourcePages field={cited?.kind} value={saved?.kind} />
              </p>
              <p>
                Notice · <Delta before={saved?.notice_on ?? null} after={after(option.notice_on)} date />
                <SourcePages field={cited?.notice_on} value={saved?.notice_on} />
              </p>
              <p>
                Terms · <Delta before={saved?.terms ?? null} after={after(option.terms)} />
                <SourcePages field={cited?.terms} value={saved?.terms} />
              </p>
            </div>
          );
        })}
    </fieldset>
  );
}

function calendarLabel(row: ReturnType<typeof calendarPreview>[number]) {
  return row.number === null ? calendarLabels[row.kind] : `Option ${row.number} notice`;
}

export function CalendarProposals({ dates }: { dates: ReturnType<typeof calendarPreview> }) {
  return (
    <fieldset className="lease-review-section">
      <legend>Calendar proposals</legend>
      <p>Saving proposes dates for this version. Confirmed dates stay on the calendar.</p>
      <div className="lease-review-grid">
        {dates.map((row) => (
          <div className="lease-review-field" key={`${row.kind}-${row.number}`}>
            <strong>{calendarLabel(row)}</strong>
            <p>
              {row.before ? dateLabel(row.before) : "—"} → {row.after ? dateLabel(row.after) : "No proposal"}
            </p>
          </div>
        ))}
      </div>
    </fieldset>
  );
}

export function ExecutionDraft({ file, dates }: { file: string; dates: ReturnType<typeof calendarPreview> }) {
  const [copyState, setCopyState] = useState("");
  const text = [
    "Subject: Lease execution review",
    "",
    "Hi Joe and Dell,",
    "",
    `I pulled the dates below from our review of ${file}. Please check them against the signed file before confirming the calendar.`,
    "",
    ...dates.flatMap((row) => (row.after ? [`${calendarLabel(row)}: ${dateLabel(row.after)}`] : [])),
    "",
    "Thanks",
  ].join("\n");

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopyState("Copied");
    } catch {
      setCopyState("Select the draft and copy it manually.");
    }
  }

  return (
    <fieldset className="lease-review-section">
      <legend>Execution email draft</legend>
      <textarea aria-label="Execution email draft" value={text} rows={6} readOnly />
      <div>
        <button className="btn" type="button" onClick={() => void copy()}>
          Copy execution email
        </button>{" "}
        <span role="status">{copyState}</span>
      </div>
    </fieldset>
  );
}
