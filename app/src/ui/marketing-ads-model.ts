import { z } from "zod";
import { type SpendMeasure, spendKnown } from "../../../shared/marketing-ads.ts";
import { MARKETING_ATTRIBUTION_ORIGINS, type MarketingAttribution } from "../../../shared/marketing-attribution.ts";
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
const instant = z.iso.datetime({ offset: true });
const spendMeasure: z.ZodType<SpendMeasure> = z.discriminatedUnion("state", [
  z.object({ state: z.literal("not_running") }),
  z.object({ state: z.literal("measured"), read_at: instant }),
  z.object({ state: z.literal("first_read_due"), activated_at: instant }),
  z.object({ state: z.literal("unavailable"), since: instant }),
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
  spend: z.object({ today_cents: money, total_cents: money, measure: spendMeasure }),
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
  inquiry_offers: z.array(z.object({ slug: z.string(), label: z.string() })).optional(),
});
const stageReadings = {
  // During an Engine rollout, missing readings show an em dash.
  page_views: z.int().nonnegative().optional(),
  qualified_conversations: z.int().nonnegative().optional(),
  cost_per_qualified_conversation_cents: money.nullable().optional(),
};
const results = z.object({
  spend_cents: money,
  impressions: z.int(),
  link_clicks: z.int(),
  human_clicks: z.int(),
  leads: z.int(),
  cost_per_lead_cents: money.nullable(),
  ...stageReadings,
  /** False while an ad that ran in the month has spend the Engine has not read, so spend and costs are lower bounds. */
  spend_complete: z.boolean(),
});
const inquiryCounts = z.object({
  new_lead: z.int().nonnegative(),
  known_contact: z.int().nonnegative(),
  needs_review: z.int().nonnegative(),
});
const attributionCount = z.int().nonnegative();
const attributionCounts = z.object({
  unique_inquiries: attributionCount,
  actual_responses: attributionCount,
  qualified_conversations: attributionCount,
  engagements: attributionCount,
  executed_representation: attributionCount,
  wins: attributionCount,
  collected_revenue_cents: attributionCount,
  first_touches: attributionCount,
  subsequent_touches: attributionCount,
});
export const marketingAttributionSchema = z.object({
  totals: attributionCounts,
  sources: z.array(
    attributionCounts.extend({
      origin: z.enum(MARKETING_ATTRIBUTION_ORIGINS),
      channel: z.string().nullable(),
      campaign_id: z.string().nullable(),
      ad_id: z.uuid().nullable(),
      ad_name: z.string().nullable(),
    }),
  ),
}) satisfies z.ZodType<MarketingAttribution>;

export const paidScorecardSchema = z.object({
  month,
  attribution: marketingAttributionSchema.optional(),
  ceiling_cents: ceiling,
  hub_views: z.int().nonnegative().optional(),
  paid: results.extend({ inquiries: inquiryCounts.optional() }),
  organic: results.pick({ human_clicks: true, leads: true }).extend({
    ...stageReadings,
    cost_per_qualified_conversation_cents: money
      .nullable()
      .transform(() => null)
      .optional(),
    inquiries: inquiryCounts.optional(),
  }),
  ads: z.array(
    results.extend({
      ad_id: z.string(),
      name: z.string(),
      status: adStatus,
      diagnosis: z.object({ primary_flag: z.string(), action: z.string() }).nullish(),
    }),
  ),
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
export const monthName = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long" });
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
  const maxAge = audience.age_max === 65 ? "65+" : audience.age_max;
  return [
    `People aged ${audience.age_min}–${maxAge} ${places}${interests}`,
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

/** Spend missing some readings is a lower bound, and with nothing read to back it, it is unknown. */
export const spendText = (cents: number, partial = false) =>
  !partial ? dollars(cents) : cents > 0 ? `at least ${dollars(cents)}` : "Unavailable";

export function capMeter({
  spent_cents,
  cap_cents,
  partial = false,
}: {
  spent_cents: number;
  cap_cents: number;
  partial?: boolean;
}) {
  return {
    percent:
      cap_cents > 0 ? Math.min(100, Number((BigInt(spent_cents) * 100n) / BigInt(cap_cents))) : spent_cents ? 100 : 0,
    label: `${spendText(spent_cents, partial)} of ${dollars(cap_cents)}`,
  };
}

export const adFilters = [
  { value: "all", label: "All" },
  { value: "live", label: "Live" },
  { value: "approval", label: "Needs approval" },
  { value: "draft", label: "Draft" },
  { value: "halted", label: "Paused / Stopped" },
] as const;
export type AdFilter = (typeof adFilters)[number]["value"];

const filterStatuses: Record<"live" | "draft" | "halted", ReadonlySet<Ad["status"]>> = {
  live: new Set(["approved", "launching", "live"]),
  draft: new Set(["draft"]),
  halted: new Set(["paused", "stopped", "ended", "failed", "discarded"]),
};

/** Needs approval is the drafts this viewer may approve; Draft is every draft. */
export function matchesAdFilter({ status }: Pick<Ad, "status">, filter: AdFilter, canApprove: boolean) {
  if (filter === "all") return true;
  if (filter === "approval") return canApprove && status === "draft";
  return filterStatuses[filter].has(status);
}

const count = new Intl.NumberFormat("en-US");
export const countText = (value: number) => count.format(value);

export const clickRate = (clicks: number, impressions: number) =>
  impressions > 0 ? `${((clicks * 100) / impressions).toFixed(2)}%` : "—";

export const costPer = (spentCents: number, results: number, partial = false) =>
  results > 0 ? spendText(Math.round(spentCents / results), partial) : "—";

type StageReadings = Pick<PaidScorecard["paid"], keyof typeof stageReadings>;
type Results = Pick<PaidScorecard["paid"], "spend_cents" | "impressions" | "link_clicks" | "leads"> &
  Partial<Pick<PaidScorecard["paid"], "spend_complete">> &
  StageReadings;

export const stageEstimateNote =
  "Stage estimates include existing clients and leads past New. A PDF request can count even if nobody spoke.";

export function stageReadingFacts(results: StageReadings | null, partial = false) {
  const { page_views, qualified_conversations, cost_per_qualified_conversation_cents } = results ?? {};
  return [
    { label: "Page views", value: page_views === undefined ? "—" : countText(page_views) },
    {
      label: "People by stage (estimate)",
      value: qualified_conversations === undefined ? "—" : countText(qualified_conversations),
    },
    {
      label: "Cost per person (estimate)",
      value:
        cost_per_qualified_conversation_cents == null ? "—" : spendText(cost_per_qualified_conversation_cents, partial),
    },
  ];
}

/** The month's funnel in the order Meta reads it; every value is "—" until the results arrive. */
export function summarizePaidDashboard(paid: Results | null, partial = false) {
  const lower = partial || paid?.spend_complete === false;
  return [
    { label: "Spend", value: paid ? spendText(paid.spend_cents, lower) : "—" },
    { label: "Impressions", value: paid ? countText(paid.impressions) : "—" },
    { label: "Link clicks", value: paid ? countText(paid.link_clicks) : "—" },
    { label: "CTR", value: paid ? clickRate(paid.link_clicks, paid.impressions) : "—" },
    { label: "Leads", value: paid ? countText(paid.leads) : "—" },
    { label: "Cost per lead", value: paid ? costPer(paid.spend_cents, paid.leads, lower) : "—" },
    ...stageReadingFacts(paid, lower),
  ];
}

/** The current month first, then the eleven before it. */
export function recentMonths(current: string, total = 12) {
  const [year = 0, month = 1] = current.split("-").map(Number);
  return Array.from({ length: total }, (_, back) => {
    const index = year * 12 + month - 1 - back;
    return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
  });
}

const savedAd = z.object({ ad_id: z.string() });
/** The ad a save touched, so the dashboard keeps it open; Stop every ad names none. */
export const savedAdId = (data: unknown) => savedAd.safeParse(data).data?.ad_id ?? null;

/** Words for spend the Engine has not read, so it never shows as $0; null when the figures are complete. */
export function spendGap(measure: SpendMeasure) {
  switch (measure.state) {
    case "not_running":
    case "measured":
      return null;
    case "first_read_due":
      return { short: "Not read yet", long: "First spend reading due" };
    case "unavailable":
      return { short: "Unavailable", long: `Spend not read since ${centralDateTime(measure.since)}` };
  }
}

const unread = (ad: Ad) => (ad.status === "live" || ad.status === "paused") && ad.spend.measure.state === "unavailable";
// The smallest total cap an ad can have, so less room than this blocks every approval.
const smallestTotalCap = 10000;
const nearCap = (spent: number, cap: number) => spent * 10 >= cap * 9;
const percentOf = (spent: number, cap: number) => Math.floor((spent * 100) / cap);

export type Attention = { key: string; subject: string; words: string };
/** Advice a partner reviews and acts on; nothing here raises a budget or adds an audience. */
export type AdRecommendation = { key: string; action: "pause" | "keep_caps"; ad: Ad; words: string };

function monthAttention({ month, ads }: Pick<PaidAds, "month" | "ads">): Attention[] {
  const { ceiling_cents: ceiling, committed_cents: committed, spent_cents: spent } = month;
  if (ceiling === null) return [];
  const name = monthName.format(new Date(`${month.month}-01T00:00:00Z`));
  const subject = `${name} ceiling`;
  const missing = ads.filter(unread).length;
  return [
    ...(ceiling - committed < smallestTotalCap
      ? [
          {
            key: "month-committed",
            subject,
            words: `${dollars(committed)} of ${dollars(ceiling)} is committed. A new ad needs at least ${dollars(smallestTotalCap)} uncommitted, so none can be approved this month.`,
          },
        ]
      : []),
    spent >= ceiling
      ? { key: "month-ceiling", subject, words: "Reached. Every running ad stops automatically." }
      : nearCap(spent, ceiling)
        ? {
            key: "month-ceiling",
            subject,
            words: `${percentOf(spent, ceiling)}% spent (${dollars(spent)} of ${dollars(ceiling)}). Running ads stop automatically at the ceiling.`,
          }
        : null,
    missing
      ? {
          key: "month-spend",
          subject: `${name} spend`,
          words: `${missing} running ${missing === 1 ? "ad has" : "ads have"} no recent spend reading, so ${spent > 0 ? `the month has spent at least ${dollars(spent)}` : "the month's spend is unavailable"}. Caps and the ceiling still apply.`,
        }
      : null,
  ].filter((item) => item !== null);
}

function adAttention(ad: Ad, connected: boolean, now: Date): Attention | null {
  const subject = `${ad.name} · version ${ad.latest_version}`;
  const key = `ad-${ad.id}`;
  if (ad.status === "draft" && Date.parse(ad.version.starts_at) <= now.getTime())
    return {
      key,
      subject,
      words: "Its start time has passed, so this version cannot be approved. Save a new version with a later start.",
    };
  if ((ad.status === "approved" || ad.status === "launching") && !connected)
    return { key, subject, words: "Approved and waiting for the Meta ad account before it is built." };
  const gap = unread(ad) && spendGap(ad.spend.measure);
  return gap
    ? { key, subject, words: `${gap.long}. Meta still holds its caps, and resuming waits for a fresh reading.` }
    : null;
}

function recommendation(ad: Ad): AdRecommendation | null {
  if (ad.status !== "live" || ad.pending_control) return null;
  if (unread(ad))
    return { key: `pause-${ad.id}`, action: "pause", ad, words: `Pause ${ad.name} until spend readings return.` };
  const { total_cents, measure } = ad.spend;
  const cap = ad.version.lifetime_cap_cents;
  return measure.state === "measured" && nearCap(total_cents, cap)
    ? {
        key: `keep-caps-${ad.id}`,
        action: "keep_caps",
        ad,
        words: `${ad.name} has spent ${percentOf(total_cents, cap)}% of its ${dollars(cap)} total cap and stops there. Spending more takes a new ad that a partner approves.`,
      }
    : null;
}

/** Which account, month or ad version is blocked and why, and advice drafted for a partner to review. */
export function paidAdsAttention(data: Pick<PaidAds, "month" | "ads_connection" | "ads">, now: Date) {
  const connected = data.ads_connection === "ready";
  const blocked: Attention[] = [
    ...(connected
      ? []
      : [
          {
            key: "ads-connection",
            subject: "Meta ad account",
            words: "The ads connection is not set up yet. Approved ads wait until it is.",
          },
        ]),
    ...monthAttention(data),
    ...data.ads.map((ad) => adAttention(ad, connected, now)).filter((item) => item !== null),
  ];
  const recommendations = data.ads.map(recommendation).filter((item) => item !== null);
  // A first reading still due, or a stopped ad's final one, leaves the month's spend a lower bound too.
  return { blocked, recommendations, partialSpend: data.ads.some(({ spend }) => !spendKnown(spend.measure)) };
}
