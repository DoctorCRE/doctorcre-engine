import type { CommissionShareInput, DealCommissionWrite, NextDealTimeline } from "../../../shared/deals.ts";
import { partner } from "./deal-plan-model.ts";

type Commission = NextDealTimeline["commission"];
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const percentage = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 8 });
const money = (amount: string | null) => (amount === null ? "—" : dollars.format(Number(amount)));
const override = (share?: string | null) =>
  share == null ? "" : String(Number(((1 - Number(share)) * 100).toFixed(3)));
const complement = (percent: string) => (percent === "" ? null : (1 - Number(percent) / 100).toFixed(5));
export const percentInput = (share?: string | null) =>
  share == null ? "" : String(Number((Number(share) * 100).toFixed(3)));
const fraction = (percent: string) => (Number(percent) / 100).toFixed(5);

export function commissionSave(
  saved: Commission,
  fields: { gross: string; expected: string; feeRate: string; partner: string; brokerage: string },
  outside?: readonly CommissionShareInput[],
): DealCommissionWrite {
  return {
    base_version: saved?.base_version ?? null,
    expected: fields.expected || null,
    fee_rate: fields.feeRate === "" ? null : fraction(fields.feeRate),
    gross: fields.gross || null,
    closing_share: complement(fields.partner),
    agent_share: complement(fields.brokerage),
    ...(outside === undefined
      ? {}
      : {
          shares: outside.map(({ party_id, kind, share }) => ({ party_id, kind, share: fraction(share) })),
        }),
  };
}

export function commissionCard(saved: Commission, parts: NextDealTimeline["commission_split"]) {
  return {
    basis: saved?.gross != null ? `${money(saved.gross)} gross` : `${money(saved?.expected ?? null)} (estimate)`,
    feeRate: saved?.fee_rate == null ? null : `${percentage.format(Number(saved.fee_rate))} fee rate`,
    partner: override(saved?.closing_share),
    brokerage: override(saved?.agent_share),
    warning: parts.some((part) => part.share === null) ? "Outside shares leave less than the partner's share" : null,
    rows: parts.map(({ kind, party_id, name, share, amount }, index) => ({
      key: `${kind}:${party_id}:${index}`,
      name:
        kind === "closing_user" || kind === "partner"
          ? (partner(name.toLowerCase().split(" ")[0] ?? null) ?? name)
          : name,
      percent: share === null ? "—" : percentage.format(Number(share)),
      amount: money(amount),
    })),
  };
}
