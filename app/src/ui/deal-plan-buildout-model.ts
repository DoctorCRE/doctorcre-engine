import {
  type Allowance,
  type Bid,
  type BuildoutFlag,
  type ChangeOrder,
  type DatedEvidence,
  dollars,
  type Occupancy,
  type ProofItem,
  type Responsibility,
  type Timing,
  type TradeAnswer,
} from "../../../shared/buildout.ts";

const day = (on: string) =>
  new Date(`${on}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
const names = (items: string[]) => items.join(", ");

export function allowanceText(allowance: Allowance | null) {
  if (!allowance) return "Not recorded on the lease or accepted offer";
  if (allowance.unit === "lump_sum") return `${dollars(allowance.total_cents)} lump sum · ${allowance.source}`;
  const rate = `${dollars(allowance.per_sf_cents)} per sq ft`;
  if (allowance.total_cents === null || allowance.area_sf === null)
    return `${rate} · leased area not recorded · ${allowance.source}`;
  const area = [allowance.area_sf.toLocaleString("en-US"), allowance.area_basis, "sq ft"].filter(Boolean).join(" ");
  return `${rate} × ${area} = ${dollars(allowance.total_cents)} · ${allowance.source}`;
}

/** An unread change order keeps the total open instead of counting as $0. */
export function changeOrderTotal(orders: ChangeOrder[]) {
  const read = orders.flatMap(({ cents }) => (cents === null ? [] : [cents]));
  const sum = dollars(read.reduce((total, cents) => total + cents, 0));
  if (read.length === orders.length) return `Filed change orders · ${sum}`;
  const unread = orders.length - read.length;
  return read.length
    ? `Filed change orders · at least ${sum}, ${unread} unread`
    : `Filed change orders · ${unread} unread`;
}

export const answerText = (answer: TradeAnswer | undefined) =>
  answer?.state === "priced"
    ? dollars(answer.cents)
    : answer?.state === "included"
      ? "Included"
      : answer?.state === "excluded"
        ? "Excluded, not priced"
        : "Not priced";

export const responsibilityText: Record<Responsibility, string> = {
  landlord: "Landlord work",
  tenant: "Tenant work",
  unassigned: "Who does it is not in the lease",
};

export function overageText({ overage }: Bid) {
  switch (overage.state) {
    case "within":
      return `Within the allowance by ${dollars(overage.remaining_cents)}${overage.complete ? "" : " before open items"}`;
    case "over":
      return `Over the allowance by ${overage.at_least ? "at least " : ""}${dollars(overage.cents)}, paid by the tenant`;
    case "unknown":
      return overage.missing === "allowance"
        ? "Overage unknown until the allowance total is known"
        : "Overage unknown until the bid is priced";
  }
}

export function timingText(timing: Timing) {
  switch (timing.basis) {
    case "fixed":
      return `${day(timing.on)} · ${timing.source}`;
    case "after_delivery":
      return `${timing.days} days after delivery · ${timing.source}`;
    case "delivered":
      return `${day(timing.on)}, ${timing.days} days after delivery on ${day(timing.delivery.on)} · ${timing.source}`;
    case "unknown":
      return "Not recorded";
  }
}

export const evidenceText = (evidence: DatedEvidence | null) =>
  evidence ? `${day(evidence.on)} · ${evidence.source}` : "Not evidenced yet";

export function occupancyText(occupancy: Occupancy) {
  switch (occupancy.state) {
    case "evidenced":
      return evidenceText(occupancy);
    case "planned":
      return `Planned move-in ${day(occupancy.on)}`;
    case "unknown":
      return "Not recorded";
  }
}

export const proofLabels: Record<ProofItem["need"], string> = {
  paid_invoices: "Paid invoices or receipts",
  lien_waivers: "Lien waivers",
  certificate_of_occupancy: "Certificate of occupancy",
};

export function flagText(flag: BuildoutFlag) {
  switch (flag.kind) {
    case "unpriced_trades":
      return `Not priced in ${flag.bid}: ${names(flag.trades)}. These stay open, never $0.`;
    case "over_allowance":
      return `${flag.bid} runs ${flag.at_least ? "at least " : ""}${dollars(flag.cents)} over the allowance. The tenant pays the overage.`;
    case "tenant_work":
      return `Tenant work under the lease: ${names(flag.trades)}.`;
    case "unassigned_work":
      return `The lease does not say who does: ${names(flag.trades)}.`;
    case "allowance_mismatch":
      return `The lease allowance (${flag.lease}) differs from the accepted offer (${flag.offer}).`;
    case "area_missing":
      return "Leased area is not recorded, so the allowance total stays open.";
    case "rent_waits_on_delivery":
      return `Rent starts ${flag.days} days after delivery. No delivery is on file, so the date stays relative.`;
    case "rent_before_occupancy":
      return `Rent starts ${flag.days} days before occupancy.`;
  }
}
