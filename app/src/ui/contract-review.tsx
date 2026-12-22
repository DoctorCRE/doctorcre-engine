import { useState } from "react";
import type { ContractComparison, PlanContractReview } from "../../../shared/deals.ts";
import { type DealEmailDraftFetch, useDealEmailDraftAction } from "./deal-email-draft.ts";
import { OnDemandSection } from "./on-demand-section.tsx";

const kindLabels = { change: "Changed", omission: "Missing", unreadable: "Verify" } as const;

function allowance(value: number | null) {
  return value == null
    ? "Allowance unknown"
    : "$" + value.toLocaleString("en-US", { minimumFractionDigits: 2 }) + " per sq ft";
}

function CounselNote({
  transmittal,
  deal,
  request,
}: {
  transmittal: ContractComparison["transmittal"];
  deal?: string | undefined;
  request?: DealEmailDraftFetch | undefined;
}) {
  const [notice, setNotice] = useState("");
  const { to, emails, subject, body } = transmittal;
  const mailbox = useDealEmailDraftAction(
    {
      deal,
      request,
      source_kind: "contract_review",
      label: "Note to counsel",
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
      setNotice("Couldn’t copy. Select the note and copy it manually.");
    }
  }
  return (
    <section aria-label="Note to counsel">
      <h4>Note to counsel</h4>
      <p>
        To · {to}
        {emails.length ? " · " + emails.join(", ") : ""}
      </p>
      <p>Subject · {subject}</p>
      <textarea readOnly rows={10} value={body} aria-label="Note to counsel" />
      <p>
        {mailbox.canSave && (
          <>
            <button type="button" disabled={mailbox.saving || mailbox.saved} onClick={() => void mailbox.save()}>
              {mailbox.saving ? "Saving draft…" : "Save mailbox draft"}
            </button>{" "}
          </>
        )}
        <button type="button" onClick={copy}>
          Copy note
        </button>{" "}
        <a href={href}>Open in Mail</a> <span role="status">{notice}</span>
      </p>
    </section>
  );
}

function Comparison({
  comparison,
  deal,
  request,
}: {
  comparison: ContractComparison;
  deal?: string | undefined;
  request?: DealEmailDraftFetch | undefined;
}) {
  const { draft, against, findings, unreadable_documents, questions, transmittal } = comparison;
  return (
    <section aria-label="Draft against agreed terms">
      <h4>Draft against agreed terms</h4>
      <p>
        {draft} · compared with {against.join(" and ")}
      </p>
      {unreadable_documents.map((file) => (
        <p key={file.id} role="note">
          <strong>
            {file.name} version {file.version} · {file.reason}.
          </strong>{" "}
          Nothing on unreadable pages is treated as missing.
        </p>
      ))}
      {findings.length > 0 && (
        <ul>
          {findings.map((finding) => (
            <li key={`${finding.clause}|${finding.agreed_citation}`}>
              <strong>
                {kindLabels[finding.kind]} · {finding.impact} impact
                {finding.page === null ? "" : ` · page ${finding.page}`}
              </strong>{" "}
              {finding.summary}
              <br />
              Agreed · {finding.agreed_citation}
              <br />
              Draft · {finding.draft_citation}
            </li>
          ))}
        </ul>
      )}
      {questions.length > 0 && (
        <>
          <h4>Open questions</h4>
          <ol>
            {questions.map((question) => (
              <li key={question}>{question}</li>
            ))}
          </ol>
        </>
      )}
      <CounselNote transmittal={transmittal} deal={deal} request={request} />
      <p>
        Drafts save to your mailbox for review; nothing is sent automatically. Only counsel or a partner records how
        each item is resolved.
      </p>
    </section>
  );
}

const reviewTitle = (kind: string | null) =>
  kind === "lease" ? "Build-out review" : kind === "land" ? "Site feasibility" : "Purchase diligence";

export function ContractReview({
  review,
  deal,
  request,
}: {
  review: PlanContractReview;
  deal?: string | undefined;
  request?: DealEmailDraftFetch | undefined;
}) {
  const { kind, terms, offers, lenders, steps, dates, workflow, comparison } = review;
  return (
    <>
      {!workflow || !steps.length ? (
        <p>Check Knowledge for approved steps that apply to this deal.</p>
      ) : (
        <p>Current playbook · revision {workflow.version}</p>
      )}
      {kind !== "lease" && (
        <p>
          {lenders.length
            ? "Lender on file · " + lenders.join(", ")
            : "Confirm cash or financing before assigning lender work."}
        </p>
      )}
      {kind === "lease" && (
        <>
          {terms ? (
            <>
              <p>
                Lease version {terms.version} · {allowance(terms.ti_per_sf)}
              </p>
              <p>Commencement · {terms.commencement_on ?? "Unconfirmed"}</p>
              <p>
                Rent starts ·{" "}
                {terms.rent_starts_on ??
                  (terms.rent_days_after_delivery == null
                    ? "Unconfirmed"
                    : terms.rent_days_after_delivery + " days after delivery. Verify the delivery record.")}
              </p>
            </>
          ) : (
            <p>Verify the executed lease, delivery and allowance.</p>
          )}
          {offers.map((offer) => (
            <p key={offer.id}>
              {offer.property} · accepted round {offer.round} · {allowance(offer.ti_per_sf)}
              {terms?.ti_per_sf != null && offer.ti_per_sf != null && terms.ti_per_sf !== offer.ti_per_sf && (
                <strong> · Reconcile the allowance</strong>
              )}
            </p>
          ))}
        </>
      )}
      {comparison && <Comparison comparison={comparison} deal={deal} request={request} />}
      {dates.length > 0 && <h4>Dates to verify</h4>}
      {dates.map((date) => (
        <p key={date.id}>
          {date.label} · {date.on} · {date.status} · {date.source}
          {date.outdated && <strong> · Source replaced</strong>}
          {date.conflict && <strong> · Resolve conflicting dates</strong>}
        </p>
      ))}
      {steps.map((step) => (
        <details key={step.key}>
          <summary>
            {step.label} · {step.owner_role || "Assign responsibility"}
          </summary>
          {step.track === "conditional" && <p>Confirm applicability before adding this work.</p>}
          <ul>
            {Array.from(new Set(step.subtasks), (task) => (
              <li key={task}>{task}</li>
            ))}
          </ul>
        </details>
      ))}
    </>
  );
}

type Read = { contract_review: PlanContractReview | null };

export function ContractReviewSection({
  deal,
  kind,
  request,
  revision,
}: {
  deal: string;
  kind: string | null;
  request: typeof fetch;
  revision: unknown;
}) {
  return (
    <OnDemandSection
      className="contract-review"
      path={`/api/engine/deals/${encodeURIComponent(deal)}/contract-review`}
      request={request}
      revision={revision}
      summary={() => reviewTitle(kind)}
      reading="Reading the playbook, terms and filed drafts…"
      failure="Couldn’t read the review."
    >
      {({ contract_review }: Read) =>
        contract_review ? (
          <ContractReview review={contract_review} deal={deal} request={request} />
        ) : (
          <p>This deal has no review now.</p>
        )
      }
    </OnDemandSection>
  );
}
