import { z } from "zod";
import { BUSINESS_TIME_ZONE } from "../../js/business-date.js";

// Zod probes dynamic code support when constructing object schemas.
z.config({ jitless: true });

const money = z.int().nonnegative();
const ceiling = money.positive().nullable();
const placeFields = { key: z.string(), name: z.string() };
const placeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("city"), ...placeFields, radius_miles: z.int() }),
  z.object({ kind: z.enum(["region", "zip"]), ...placeFields }),
]);
const interestSchema = z.object({ id: z.string(), name: z.string() });
const placement = z.enum(["facebook", "instagram"]);
const adVersion = z.object({
  headline: z.string(),
  call_to_action: z.enum(["LEARN_MORE", "CONTACT_US", "SIGN_UP"]),
  special_ad_category: z.enum(["none", "housing"]).default("none"),
  audience: z.object({
    places: z.array(placeSchema),
    age_min: z.int(),
    age_max: z.int(),
    interests: z.array(interestSchema),
  }),
  placements: z.array(placement),
  starts_at: z.iso.datetime({ offset: true }),
  ends_at: z.iso.datetime({ offset: true }),
  daily_cap_cents: money.positive(),
  lifetime_cap_cents: money.positive(),
  meta_daily_budget_cents: money,
});
const adStatus = z.enum([
  "draft",
  "approved",
  "launching",
  "live",
  "paused",
  "stopped",
  "ended",
  "failed",
  "discarded",
]);
const ad = z.object({
  id: z.string(),
  name: z.string(),
  status: adStatus,
  reason: z.string().nullable(),
  post: z.object({ id: z.string(), handle: z.string() }),
  tracked_link: z.url({ protocol: /^https?$/ }),
  latest_version: z.int(),
  version: adVersion,
  spend: z.object({ today_cents: money, total_cents: money }),
  pending_control: z.object({ action: z.enum(["pause", "resume", "stop"]) }).nullable(),
});
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export const platformLabels: Record<string, string> = {
  linkedin: "LinkedIn",
  instagram: "Instagram",
  facebook: "Facebook",
  x: "X",
};

export const adsSchema = z.object({
  month: z.object({ month, ceiling_cents: ceiling, committed_cents: money, spent_cents: money }),
  ads_connection: z.enum(["ready", "missing"]),
  can_approve: z.boolean(),
  ads: z.array(ad),
  promotable_posts: z.array(z.object({ id: z.string(), handle: z.string(), format: z.string(), text: z.string() })),
});
const results = z.object({
  spend_cents: money,
  impressions: z.int(),
  link_clicks: z.int(),
  human_clicks: z.int(),
  leads: z.int(),
  cost_per_lead_cents: money.nullable(),
});
const inquiryCounts = z.object({
  new_lead: z.int().nonnegative(),
  known_contact: z.int().nonnegative(),
  needs_review: z.int().nonnegative(),
});
export const paidScorecardSchema = z.object({
  month,
  ceiling_cents: ceiling,
  paid: results.extend({ inquiries: inquiryCounts.optional() }),
  organic: results.pick({ human_clicks: true, leads: true }).extend({ inquiries: inquiryCounts.optional() }),
  ads: z.array(results.extend({ ad_id: z.string(), name: z.string(), status: adStatus })),
  // Optional so the App reads an Engine from before the answers were counted.
  heard_about: z
    .object({
      answers: z.array(z.object({ answer: z.string(), inquiries: z.int().nonnegative() })),
      other: z.int().nonnegative(),
      unanswered: z.int().nonnegative(),
    })
    .optional(),
});
export type PaidAds = z.infer<typeof adsSchema>;
export type PaidScorecard = z.infer<typeof paidScorecardSchema>;
export type Ad = z.infer<typeof ad>;
export type AdVersion = z.infer<typeof adVersion>;

export function dollars(cents: number) {
  if (cents < 0) return "$0.00";
  const amount = BigInt(cents);
  return `$${(amount / 100n).toLocaleString("en-US")}.${String(amount % 100n).padStart(2, "0")}`;
}

export function centsFromDollars(text: string) {
  const match = /^\$?([0-9]{1,3}(,[0-9]{3})*|[0-9]+)(\.[0-9]{2})?$/.exec(text);
  const whole = match?.[1];
  if (!whole || match[0] !== text) return null;
  const cents = Number(BigInt(whole.replaceAll(",", "")) * 100n + BigInt(match[3]?.slice(1) ?? "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}

export const metaDailyBudget = (dailyCap: number) => Number((BigInt(dailyCap) * 4n) / 7n);

const centralDay = new Intl.DateTimeFormat("en-US", {
  timeZone: BUSINESS_TIME_ZONE,
  weekday: "short",
  month: "short",
  day: "numeric",
});
const centralTime = new Intl.DateTimeFormat("en-US", {
  timeZone: BUSINESS_TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
});
const centralDateTime = (instant: string) => {
  const date = new Date(instant);
  return `${centralDay.format(date).replace(",", "")}, ${centralTime.format(date)}`;
};
const or = new Intl.ListFormat("en-US", { type: "disjunction" });
const and = new Intl.ListFormat("en-US");

function flightLength(start: string, end: string) {
  const minutes = Math.ceil((Date.parse(end) - Date.parse(start)) / 60_000);
  const unit = (count: number, name: string) => (count ? `${count} ${name}${count === 1 ? "" : "s"}` : "");
  return [
    unit(Math.floor(minutes / 1440), "day"),
    unit(Math.floor((minutes % 1440) / 60), "hour"),
    unit(minutes % 60, "minute"),
  ]
    .filter(Boolean)
    .join(" ");
}

export function approvalLines({ version }: { version: AdVersion; now: Date | string }) {
  const { audience, placements, starts_at, ends_at, daily_cap_cents, lifetime_cap_cents, meta_daily_budget_cents } =
    version;
  const places = or.format(
    audience.places.map((place) =>
      place.kind === "city" ? `within ${place.radius_miles} miles of ${place.name}` : `in ${place.name}`,
    ),
  );
  const interests = audience.interests.length
    ? `, interested in ${or.format(audience.interests.map(({ name }) => name))}`
    : "";
  const platforms = and.format(placements.map((platform) => (platform === "facebook" ? "Facebook" : "Instagram")));
  const daily = dollars(daily_cap_cents);
  return [
    `People aged ${audience.age_min}–${audience.age_max} ${places}${interests}`,
    ...(version.special_ad_category === "housing" ? ["Housing special ad category"] : []),
    `${platforms} feeds`,
    `${centralDateTime(starts_at)} to ${centralDateTime(ends_at)} Central, ${flightLength(starts_at, ends_at)}`,
    `At most ${daily} a day and ${dollars(lifetime_cap_cents)} in total`,
    `Meta's daily budget is set to ${dollars(meta_daily_budget_cents)}, so even its busiest day stays under ${daily}`,
  ];
}

const badges = {
  draft: { tone: "quiet", label: "Draft" },
  approved: { tone: "info", label: "Building at Meta" },
  launching: { tone: "info", label: "Building at Meta" },
  live: { tone: "ok", label: "Running" },
  paused: { tone: "warn", label: "Paused" },
  stopped: { tone: "danger", label: "Stopped" },
  ended: { tone: "quiet", label: "Ended" },
  failed: { tone: "danger", label: "Did not launch" },
  discarded: { tone: "quiet", label: "Discarded" },
} as const;

export function adBadge({ status, pending_control }: Pick<Ad, "status" | "pending_control">) {
  if (pending_control?.action === "pause")
    return { tone: "warn", label: "Pause asked, waiting for Meta to confirm" } as const;
  if (pending_control?.action === "stop")
    return { tone: "warn", label: "Stop asked, waiting for Meta to confirm" } as const;
  return badges[status];
}

const reasons = new Map([
  ["partner_stop", "Stopped by a partner"],
  ["partner_stop_all", "Stopped with every ad"],
  ["lifetime_cap", "Reached its total cap"],
  ["monthly_ceiling", "The month's ceiling was reached"],
  ["meta_disapproved", "Meta did not approve the ad"],
  ["flight_passed", "Its end time passed before it launched"],
  ["launch_unconfirmed", "Meta did not finish building it within an hour, so nothing ran"],
  ["meta_mismatch", "Meta's copy did not match what was approved, so nothing ran"],
  ["needs_ads_token", "The ads connection needs attention"],
]);

export function reasonWords(reason: string | null) {
  if (!reason) return "";
  if (reason.startsWith("meta_refused_")) return "Meta refused it";
  return reasons.get(reason) ?? reason.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
}

export function capMeter({ spent_cents, cap_cents }: { spent_cents: number; cap_cents: number }) {
  return {
    percent: Math.min(100, Number((BigInt(spent_cents) * 100n) / BigInt(cap_cents))),
    label: `${dollars(spent_cents)} of ${dollars(cap_cents)}`,
  };
}
