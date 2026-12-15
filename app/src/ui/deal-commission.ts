import type { NextDealTimeline } from "../../../shared/deals.ts";
import { partner } from "./deal-plan-model.ts";

type Commission = NextDealTimeline["commission"];
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const percentage = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 8 });
const money = (amount: string | null) => (amount === null ? "—" : dollars.format(Number(amount)));
const override = (share?: string | null) =>
  share == null ? "" : String(Number(((1 - Number(share)) * 100).toFixed(3)));
const complement = (percent: string) => (percent === "" ? null : (1 - Number(percent) / 100).toFixed(5));

export function commissionSave(saved: Commission, gross: string, partner: string, brokerage: string) {
  return {
    base_version: saved?.base_version ?? null,
    expected: saved?.expected ?? null,
    gross: gross || null,
    closing_share: complement(partner),
    agent_share: complement(brokerage),
  };
}

export function commissionCard(saved: Commission, parts: NextDealTimeline["commission_split"]) {
  return {
    basis: saved?.gross != null ? `${money(saved.gross)} gross` : `${money(saved?.expected ?? null)} (estimate)`,
    partner: override(saved?.closing_share),
    brokerage: override(saved?.agent_share),
    warning: parts.some((part) => part.share === null) ? "Outside shares leave less than the partner's share" : null,
    rows: parts.map(({ kind, party_id, name, share, amount }) => ({
      key: `${kind}:${party_id}`,
      name:
        kind === "closing_user" || kind === "partner"
          ? (partner(name.toLowerCase().split(" ")[0] ?? null) ?? name)
          : name,
      percent: share === null ? "—" : percentage.format(Number(share)),
      amount: money(amount),
    })),
  };
}
