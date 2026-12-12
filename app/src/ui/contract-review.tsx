import type { PlanContractReview } from "../../../shared/deals.ts";

function allowance(value: number | null) {
  return value == null
    ? "Allowance unknown"
    : "$" + value.toLocaleString("en-US", { minimumFractionDigits: 2 }) + " per sq ft";
}

export function ContractReview({ review }: { review: PlanContractReview }) {
  const { kind, terms, offers, lenders, steps, dates, workflow } = review;
  const title = kind === "lease" ? "Build-out review" : kind === "land" ? "Site feasibility" : "Purchase diligence";
  return (
    <details className="contract-review">
      <summary>{title}</summary>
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
    </details>
  );
}
