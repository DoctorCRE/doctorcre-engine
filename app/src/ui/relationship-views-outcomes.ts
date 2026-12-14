import type { RelationshipOutcomes } from "../../../shared/relationship-outcomes.ts";
import type { dom } from "./dom.ts";

const coverageRoles = new Set<unknown>(["lender", "counsel", "contractor"]);
const coverageList = new Intl.ListFormat("en-US", { type: "conjunction" });
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const measure = (value: unknown) =>
  value === "unknown" || value === "private" || (typeof value === "number" && Number.isFinite(value) && value >= 0);

function isReport(value: unknown): value is RelationshipOutcomes {
  return (
    record(value) &&
    Array.isArray(value.gaps) &&
    value.gaps.every(
      (gap) =>
        record(gap) &&
        typeof gap.market === "string" &&
        typeof gap.vertical === "string" &&
        Array.isArray(gap.missing) &&
        gap.missing.length > 0 &&
        gap.missing.every((role) => coverageRoles.has(role)),
    ) &&
    Array.isArray(value.referrals) &&
    value.referrals.every(
      (referral) =>
        record(referral) &&
        (referral.direction === "inbound" || referral.direction === "outbound") &&
        typeof referral.introductions === "number" &&
        [
          referral.introductions,
          referral.meetings,
          referral.engagements,
          referral.wins,
          referral.collected_receipts,
        ].every(measure),
    ) &&
    Array.isArray(value.conversations) &&
    value.conversations.every(
      (conversation) =>
        record(conversation) && typeof conversation.with === "string" && typeof conversation.about === "string",
    )
  );
}

export function renderRelationshipOutcomes({ el }: Pick<ReturnType<typeof dom>, "el">, value: unknown, open = false) {
  if (!isReport(value)) return null;
  return el(
    "details",
    { class: "relationship-outcomes", open: open ? "" : null },
    el("summary", null, "Team coverage and referral outcomes"),
    el(
      "div",
      { class: "relationship-outcomes__body" },
      el(
        "section",
        null,
        el("h3", null, "Coverage gaps"),
        value.gaps.length
          ? el(
              "ul",
              null,
              value.gaps.map(({ vertical, market, missing }) =>
                el("li", null, `${vertical} · ${market} · Missing ${coverageList.format(missing)}`),
              ),
            )
          : el("p", null, "No reportable gaps."),
      ),
      el(
        "section",
        null,
        el("h3", null, "Confirmed referrals"),
        value.referrals.length
          ? el(
              "ul",
              null,
              value.referrals.map(({ direction, introductions, meetings, engagements, wins, collected_receipts }) =>
                el(
                  "li",
                  null,
                  el("strong", null, direction === "inbound" ? "Help received" : "Help given"),
                  ` · ${introductions} introductions · Meetings ${meetings} · Engagements ${engagements} · Linked deal wins ${wins} · Collected deal receipts ${typeof collected_receipts === "number" ? dollars.format(collected_receipts) : collected_receipts}`,
                ),
              ),
            )
          : el("p", null, "No reportable outcomes."),
        el("p", null, "Small groups stay private."),
      ),
      el(
        "section",
        null,
        el("h3", null, "Next conversations"),
        value.conversations.length
          ? el(
              "ul",
              null,
              value.conversations.map((conversation) =>
                el("li", null, `Ask ${conversation.with} about an introduction to ${conversation.about}`),
              ),
            )
          : el("p", null, "No suggested conversations."),
      ),
    ),
  );
}
