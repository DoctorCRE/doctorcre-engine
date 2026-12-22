import { useState } from "react";
import { type BuildoutDraft, type DealBuildout, dollars } from "../../../shared/buildout.ts";
import { type DealEmailDraftFetch, useDealEmailDraftAction } from "./deal-email-draft.ts";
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
import { OnDemandSection } from "./on-demand-section.tsx";

const draftTitles = { missing_bid: "Missing-bid request", estoppel: "Estoppel request" } as const;

function Draft({ draft, deal, request }: { draft: BuildoutDraft; deal: string; request: DealEmailDraftFetch }) {
  const [notice, setNotice] = useState("");
  const { to, emails, subject, body } = draft;
  const title = `${draftTitles[draft.kind]} · ${to}`;
  const mailbox = useDealEmailDraftAction(
    {
      deal,
      request,
      source_kind: "buildout",
      label: title,
      recipients: emails,
      subject,
      body,
    },
    setNotice,
  );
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
  return (
    <section aria-label={title}>
      <h4>{title}</h4>
      <p>
        {emails.length ? emails.join(", ") : "No email on file. Copy the draft."} · {subject}
      </p>
      <textarea readOnly rows={8} value={body} aria-label={title} />
      <p className="deal-plan-buildout-actions">
        {mailbox.canSave && (
          <button type="button" disabled={mailbox.saving || mailbox.saved} onClick={() => void mailbox.save()}>
            {mailbox.saving ? "Saving draft…" : "Save mailbox draft"}
          </button>
        )}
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
export function BuildoutSection({
  deal,
  request,
  revision,
}: {
  deal: string;
  request: typeof fetch;
  revision: unknown;
}) {
  return (
    <OnDemandSection
      className="deal-plan-buildout"
      path={`/api/engine/buildout/${encodeURIComponent(deal)}`}
      request={request}
      revision={revision}
      summary={() => "Build-out and TI"}
      reading="Reading bids, allowance and dates…"
      failure="Couldn’t read the build-out records."
    >
      {(buildout: DealBuildout) => (
        <>
          <Comparison buildout={buildout} />
          <Dates buildout={buildout} />
          {buildout.drafts.map((draft) => (
            <Draft key={`${draft.kind}:${draft.to}:${draft.body}`} draft={draft} deal={deal} request={request} />
          ))}
          <p>Drafts only. Nothing is sent, paid, released or approved from here.</p>
        </>
      )}
    </OnDemandSection>
  );
}
