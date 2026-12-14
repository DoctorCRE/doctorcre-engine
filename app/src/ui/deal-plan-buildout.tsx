import { useState } from "react";
import { type BuildoutDraft, type DealBuildout, dollars } from "../../../shared/buildout.ts";
import {
  allowanceText,
  answerText,
  changeOrderTotal,
  evidenceText,
  flagText,
  occupancyText,
  overageText,
  proofLabels,
  responsibilityText,
  timingText,
} from "./deal-plan-buildout-model.ts";

type Read = { state: "closed" | "loading" | "failed" } | { state: "read"; buildout: DealBuildout };

const draftTitles = { missing_bid: "Missing-bid request", estoppel: "Estoppel request" } as const;

function Draft({ draft }: { draft: BuildoutDraft }) {
  const [notice, setNotice] = useState("");
  const { to, emails, subject, body } = draft;
  const recipients = emails.map((email) => encodeURIComponent(email).replaceAll("%40", "@")).join(",");
  const href = `mailto:${recipients}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  async function copy() {
    try {
      await navigator.clipboard.writeText(`Subject: ${subject}\n\n${body}`);
      setNotice("Copied");
    } catch {
      setNotice("Couldn’t copy. Select the draft and copy it manually.");
    }
  }
  const title = `${draftTitles[draft.kind]} · ${to}`;
  return (
    <section aria-label={title}>
      <h4>{title}</h4>
      <p>
        {emails.length ? emails.join(", ") : "No email on file. Copy the draft."} · {subject}
      </p>
      <textarea readOnly rows={8} value={body} aria-label={title} />
      <p className="deal-plan-buildout-actions">
        <button type="button" onClick={copy}>
          Copy draft
        </button>
        <a href={href}>Open in Mail</a>
        <span role="status">{notice}</span>
      </p>
    </section>
  );
}

function Comparison({ buildout }: { buildout: DealBuildout }) {
  const { allowance, offer_allowance, trades, bids, change_orders, proof } = buildout;
  return (
    <>
      <h4>Allowance</h4>
      <p>{allowanceText(allowance ?? offer_allowance)}</p>
      {allowance && offer_allowance && <p>Accepted offer · {allowanceText(offer_allowance)}</p>}
      {buildout.flags.length > 0 && (
        <ul className="deal-plan-buildout-flags" aria-label="Exposure">
          {buildout.flags.map((flag) => (
            <li key={flagText(flag)}>
              <strong>{flagText(flag)}</strong>
            </li>
          ))}
        </ul>
      )}
      <h4>Bids</h4>
      {bids.length ? (
        <ul>
          {bids.map((bid) => (
            <li key={bid.file.id}>
              <strong>{bid.file.name}</strong>
              {bid.contractor && ` · ${bid.contractor}`}
              {" · "}
              {bid.readable
                ? bid.total_cents === null
                  ? "No price read"
                  : `${dollars(bid.total_cents)} total`
                : "Unreadable. Check the file by hand."}
              <br />
              {overageText(bid)}
              {bid.exclusions.length > 0 && (
                <>
                  <br />
                  Exclusions · {bid.exclusions.join("; ")}
                </>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p>No contractor bids filed yet.</p>
      )}
      {trades.length > 0 && (
        <>
          <h4>Scope by trade</h4>
          <ul>
            {trades.map(({ trade, responsibility }) => (
              <li key={trade}>
                <strong>{trade}</strong> · {responsibilityText[responsibility]}
                {bids.map((bid) => {
                  const answer = bid.answers[trade];
                  const text = `${bid.file.name}: ${answerText(answer)}`;
                  return (
                    <span key={bid.file.id} className="deal-plan-buildout-answer">
                      {answer?.state === "priced" || answer?.state === "included" ? text : <strong>{text}</strong>}
                    </span>
                  );
                })}
              </li>
            ))}
          </ul>
        </>
      )}
      <h4>Change orders</h4>
      {change_orders.length ? (
        <ul>
          {change_orders.map(({ file, cents }) => (
            <li key={file.id}>
              {file.name} · {cents === null ? "Amount unreadable" : dollars(cents)}
            </li>
          ))}
          {change_orders.length > 1 && <li>{changeOrderTotal(change_orders)}</li>}
        </ul>
      ) : (
        <p>None filed.</p>
      )}
      <h4>Reimbursement proof</h4>
      <ul>
        {proof.map(({ need, files }) => (
          <li key={need}>
            {proofLabels[need]} · {files.length ? files.map(({ name }) => name).join(", ") : "Still needed"}
          </li>
        ))}
      </ul>
    </>
  );
}

function Dates({ buildout }: { buildout: DealBuildout }) {
  const { delivery, rent_start, commencement, occupancy, estoppels } = buildout;
  return (
    <>
      <h4>Delivery, rent and occupancy</h4>
      <ul>
        <li>Delivery · {evidenceText(delivery)}</li>
        <li>Rent starts · {timingText(rent_start)}</li>
        <li>Commencement · {timingText(commencement)}</li>
        <li>Occupancy · {occupancyText(occupancy)}</li>
        <li>Estoppel · {estoppels.length ? estoppels.map(({ name }) => name).join(", ") : "None filed"}</li>
      </ul>
    </>
  );
}

/** A lease deal's build-out and TI exposure, read only when a partner opens it. */
export function BuildoutSection({ deal, request }: { deal: string; request: typeof fetch }) {
  const [read, setRead] = useState<Read>({ state: "closed" });
  async function load() {
    setRead({ state: "loading" });
    try {
      const response = await request(`/api/engine/buildout/${encodeURIComponent(deal)}`, {
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error();
      setRead({ state: "read", buildout: await response.json() });
    } catch {
      setRead({ state: "failed" });
    }
  }
  return (
    <details
      className="deal-plan-buildout"
      onToggle={(event) => {
        if (event.currentTarget.open && (read.state === "closed" || read.state === "failed")) void load();
      }}
    >
      <summary>Build-out and TI</summary>
      {read.state === "loading" && <p role="status">Reading bids, allowance and dates…</p>}
      {read.state === "failed" && (
        <p role="alert">
          Couldn’t read the build-out records.{" "}
          <button type="button" onClick={() => void load()}>
            Try again
          </button>
        </p>
      )}
      {read.state === "read" && (
        <>
          <Comparison buildout={read.buildout} />
          <Dates buildout={read.buildout} />
          {read.buildout.drafts.map((draft) => (
            <Draft key={`${draft.kind}:${draft.to}:${draft.body}`} draft={draft} />
          ))}
          <p>Drafts only. Nothing is sent, paid, released or approved from here.</p>
        </>
      )}
    </details>
  );
}
