import type { RelationshipOutcomes } from "../../../shared/relationship-outcomes.ts";
import type { dom } from "./dom.ts";

const coverageLabels = [
  ["lender", "lender"],
  ["counsel", "attorney"],
  ["contractor", "contractor"],
] as const;
const coverageRoles = new Set<unknown>(coverageLabels.map(([role]) => role));
const coverageList = new Intl.ListFormat("en-US", { type: "disjunction" });
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const measure = (value: unknown) =>
  value === "unknown" || (typeof value === "number" && Number.isFinite(value) && value >= 0);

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

function coverageLines(gaps: RelationshipOutcomes["gaps"]) {
  const groups = new Map<string, Set<string>>();
  for (const { market, missing } of gaps) {
    const labels = coverageLabels.filter(([role]) => missing.includes(role)).map(([, label]) => label);
    const roles = coverageList.format(labels).replace(", or ", " or ");
    const markets = groups.get(roles) ?? new Set<string>();
    markets.add(market);
    groups.set(roles, markets);
  }
  return Array.from(groups, ([roles, markets]) => `No ${roles} yet: ${Array.from(markets).join(", ")}`);
}

function referralDetails({
  introductions,
  meetings,
  engagements,
  wins,
  collected_receipts,
}: RelationshipOutcomes["referrals"][number]) {
  return [
    `${introductions} ${introductions === 1 ? "introduction" : "introductions"}`,
    typeof meetings === "number" && `Meetings ${meetings}`,
    typeof engagements === "number" && `Engagements ${engagements}`,
    typeof wins === "number" && `Linked deal wins ${wins}`,
    typeof collected_receipts === "number" && `Collected deal receipts ${dollars.format(collected_receipts)}`,
  ]
    .filter(Boolean)
    .join(" · ");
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
              coverageLines(value.gaps).map((line) => el("li", null, line)),
            )
          : el("p", null, "No coverage gaps."),
      ),
      el(
        "section",
        null,
        el("h3", null, "Confirmed referrals"),
        value.referrals.length
          ? el(
              "ul",
              null,
              value.referrals.map((referral) =>
                el(
                  "li",
                  null,
                  el("strong", null, referral.direction === "inbound" ? "Help received" : "Help given"),
                  ` · ${referralDetails(referral)}`,
                ),
              ),
            )
          : el("p", null, "No confirmed referrals."),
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
