import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { markPageEntryLoaded, resolveDealroomBoot } from "../../js/boot-mode.js";
import { businessDay } from "../../js/business-date.js";
import { createCurrentRead, fetchRead } from "../../js/live-client.js";
import { TOUCH_LAYOUT } from "../../js/touch-layout.js";
import { Accounts } from "./marketing-accounts.tsx";
import { accountsFor, connectionWarning, signInNotice } from "./marketing-accounts-model.ts";
import { adsPath, PaidAdsTab } from "./marketing-ads.tsx";
import { adsSchema, paidScorecardSchema } from "./marketing-ads-model.ts";
import { Brain } from "./marketing-brain.tsx";
import {
  addDays,
  isHeld,
  postFocus,
  type QueueFocus,
  type QueueView,
  resolveQueueView,
  weekRange,
} from "./marketing-calendar-model.ts";
import { SyncNotice, TeamSnapshot, WeekSummary } from "./marketing-header.tsx";
import { LinkedInDay7 } from "./marketing-linkedin.tsx";
import { focuses, type Platform, platforms, Queue } from "./marketing-queue.tsx";
import { Scorecard } from "./marketing-scorecard.tsx";
import { Templates } from "./marketing-templates.tsx";
import { templateApproval, templateFormat } from "./marketing-templates-model.ts";
import { type PartnerView, resolvePartnerView, syncNoticeFor } from "./marketing-view.ts";
import { popover } from "./primitives/index.ts";

const text = z.string();
const nullableText = text.nullable();
const accountOwner = z.object({ id: text, slug: nullableText, name: text });
const marketingPartner = accountOwner.extend({ is_self: z.boolean() });
const qualityCheck = z.object({
  check_kind: text,
  provider: text,
  attempt: z.number(),
  result: z.enum(["passed", "flagged", "not_scored_short"]),
  score: z.number().nullable(),
  threshold: z.number().nullable(),
  word_count: z.number().nullable(),
  findings: z.array(z.union([text, z.looseObject({ pattern: text })])),
});
const coordinate = z.number().min(0).max(1);
const dimension = z.number().positive().max(1);
const point = z.object({ x: coordinate, y: coordinate });
const markup = { id: text.min(1).max(64), comment: text.trim().min(1).max(1000) };
const visualAnnotationSchema = z.discriminatedUnion("kind", [
  point.extend({ ...markup, kind: z.literal("pin") }),
  point.extend({ ...markup, kind: z.literal("box"), width: dimension, height: dimension }),
  z.object({ ...markup, kind: z.literal("path"), points: z.array(point).min(2).max(200) }),
]);
const visualRevision = z.object({
  id: text,
  position: z.int().min(1).max(20),
  document_id: text,
  note: nullableText,
  annotations: z.array(visualAnnotationSchema).max(30),
  requested_at: text,
});
const visualRevisionSchema = z.discriminatedUnion("status", [
  visualRevision.extend({ status: z.literal("open"), replaced_document_id: z.null(), resolved_at: z.null() }),
  visualRevision.extend({ status: z.literal("resolved"), replaced_document_id: nullableText, resolved_at: text }),
]);
const queuePost = z.object({
  id: text,
  social_account_id: text,
  account_handle: text,
  owner: accountOwner,
  platform: text,
  format: text,
  scheduled_at: text,
  published_at: nullableText,
  status: z.enum(["drafted", "scheduled", "publishing", "published", "failed", "cancelled"]),
  reason: nullableText,
  approval_mode: z.enum(["auto_window", "explicit_required"]),
  approval_reasons: z.array(text),
  rotation_override_note: nullableText,
  can_review: z.boolean(),
  paused_at: nullableText.default(null),
  approved_latest: z.boolean().default(false),
  visual_revisions: z.array(visualRevisionSchema).default([]),
  text: z.object({ version: z.number(), body: text }).nullable(),
  media: z.array(z.object({ position: z.number(), document_id: text, media_type: text, filename: text })),
  template: z.object({ id: text, name: text, format: text, is_approved: z.boolean() }).nullable(),
  idea: z
    .object({
      id: text,
      angle: text,
      hook: nullableText,
      pillar: nullableText,
      is_exploration: z.boolean(),
      builds_on_idea_id: nullableText,
      what_changed: nullableText,
      sources: z.array(z.object({ item_id: nullableText, spike_key: nullableText, title: nullableText })),
    })
    .nullable(),
  quality_checks: z.array(qualityCheck),
});
const reading = z.object({
  metric: text,
  value: z.number().nullable(),
  not_measured_reason: nullableText,
  source: nullableText,
  taken_at: nullableText,
});
const linkedInPost = z.object({
  post_id: text,
  account_handle: text,
  owner: accountOwner,
  published_at: text,
  text_preview: text,
  can_review: z.boolean(),
  has_hand_entry: z.boolean(),
  day_7_complete: z.boolean(),
  readings: z.array(reading),
});
const queueSchema = z.object({
  week_start: text,
  partners: z.array(marketingPartner),
  accounts: z.array(z.object({ id: text, platform: text, handle: text, owner: accountOwner })),
  posts: z.array(queuePost),
  linkedin_day_7: z.array(linkedInPost),
  detector_summary: z.object({
    total_checked: z.number(),
    passed: z.number(),
    flagged: z.number(),
    not_scored_short: z.number(),
  }),
});
const syncSchema = z.object({
  syncs: z.array(
    z.object({
      source: z.enum(["meta_insights", "linkedin_chrome"]),
      run_on: text,
      outcome: z.enum(["ok", "partial", "failed", "needs_sign_in"]),
      posts_read: z.number(),
      error: nullableText,
      started_at: text,
      finished_at: text,
      owner: accountOwner.nullable(),
    }),
  ),
});
const dayReading = z.object({ value: z.number().nullable(), not_measured_reason: nullableText });
const comparedPost = z.object({ id: text, published_at: text, engagement_per_view: z.number() });
const average = z.object({
  posts: z.number(),
  engagement_per_view: z.number(),
  platform_post_counts: z.record(text, z.number()),
});
const weekSchema = z.object({
  posts: z.array(
    z.object({
      id: text,
      social_account_id: text,
      platform: text,
      format: text,
      status: text,
      design_template_id: nullableText,
      idea_id: nullableText,
      day_7: z.record(text, dayReading).nullable(),
    }),
  ),
  day_7: z.object({
    accounts: z.array(
      z.object({ id: text, platform: text, handle: text, posts: z.number(), best: comparedPost, worst: comparedPost }),
    ),
  }),
  cold: z.object({
    practice_types: z.array(text),
    practice_stages: z.array(text),
    markets: z.array(z.object({ id: text, name: text })),
  }),
  lessons: z.object({
    revisions: z.array(
      z.object({
        item_id: text,
        version: z.number(),
        title: text,
        notes: nullableText,
        status: text,
        private_to_user_id: nullableText,
      }),
    ),
  }),
  demand: z.object({
    links: z.array(z.object({ code: text, destination: text, human_clicks: z.number() })),
    attributions: z.array(z.object({ party_id: text, post_id: text })),
    inquiries: z.array(z.object({ outcome: z.enum(["new_lead", "known_contact", "needs_review"]) })).optional(),
  }),
  stale_sources: z.array(text),
});
const templatesSchema = z.object({
  as_of: text,
  templates: z.array(
    z.object({
      id: text,
      name: text,
      format: text,
      is_approved: z.boolean(),
      introduced_on: text,
      retired_on: nullableText,
      fresh: z.boolean(),
      preview: z.boolean(),
      uses: z.object({ total: z.number(), last_used_at: nullableText }),
      cooldowns: z.array(
        z.object({
          social_account_id: text,
          platform: text,
          handle: text,
          owner: accountOwner,
          last_used_at: text,
          free_after: text,
        }),
      ),
      day_7: z.object({ posts: z.number(), engagement_per_view: z.number() }).nullable(),
    }),
  ),
});
const accountsSchema = z.object({
  accounts: z.array(
    z.object({
      id: text,
      platform: text,
      handle: text,
      owner: accountOwner.extend({ kind: z.enum(["person", "company"]) }),
      publisher: z.object({ direct_from: nullableText }),
      connection: z.object({
        state: z.enum(["connected", "expiring", "expired", "not_connected"]),
        signed_in_at: nullableText,
        expires_at: nullableText,
        signed_in_by: z.object({ slug: text, name: text }).nullable(),
        scopes: z.array(text),
      }),
      can_connect: z.boolean(),
    }),
  ),
});
const brainRuleTopic = z.enum(["marketing_claims", "marketing_playbook", "marketing_visuals", "marketing_voice"]);
const brainRevision = z.object({
  item_id: text,
  version: z.number(),
  title: text,
  notes: nullableText,
  is_private: z.boolean(),
});
const rankedPost = z.object({
  post_id: text,
  published_at: text,
  impressions: z.number(),
  rate: z.number(),
  rpi_vs_median: z.number().nullable(),
  wilson_lb_90: z.number(),
  // Labels added after the rankings shipped, so an older Engine still parses.
  social_account_id: text.optional(),
  account_handle: text.optional(),
  text_preview: nullableText.optional(),
});
const channelRanking = z.object({
  platform: text,
  basis: z.enum(["native", "engagement"]),
  median_rate: z.number(),
  mature_posts: z.number(),
  impressions: z.number(),
  sample_sufficient: z.boolean(),
  posts: z.array(rankedPost),
});
const brainSchema = z.object({
  week_start: text,
  channel_rankings: z.array(channelRanking).default([]),
  averages: z.object({
    ideas: z.array(average.extend({ idea_id: text, angle: text, hook: nullableText, pillar: nullableText })),
    templates: z.array(average.extend({ design_template_id: text, name: text, format: text })),
  }),
  knowledge: z.array(
    brainRevision.extend({
      topic: brainRuleTopic,
      effective_on: text,
      kind: text.optional(),
    }),
  ),
  pending: z
    .array(
      brainRevision.extend({
        topic: z.enum([...brainRuleTopic.options, "marketing_learning"]),
        status: z.enum(["draft", "proposed"]),
        kind: text,
      }),
    )
    .default([]),
});

export type QueuePost = z.infer<typeof queuePost>;
export type VisualAnnotation = z.infer<typeof visualAnnotationSchema>;
export type VisualRevision = z.infer<typeof visualRevisionSchema>;
export type LinkedInPost = z.infer<typeof linkedInPost>;
export type MarketingQueue = z.infer<typeof queueSchema>;
export type MarketingPartner = z.infer<typeof marketingPartner>;
export type Sync = z.infer<typeof syncSchema>["syncs"][number];
export type Week = z.infer<typeof weekSchema>;
export type Template = z.infer<typeof templatesSchema>["templates"][number];
export type MarketingBrain = z.infer<typeof brainSchema>;
export type ChannelRanking = z.infer<typeof channelRanking>;
export type SocialAccount = z.infer<typeof accountsSchema>["accounts"][number];
export type Read<T> = { state: "loading" } | { state: "failed" } | { state: "ready"; data: T };
export type Saved = { ok: true; data: unknown } | { ok: false; error: string };
export type Api = {
  save: (path: string, body: object) => Promise<Saved>;
  remove: (path: string) => Promise<Saved>;
  reloadQueue: () => Promise<MarketingQueue | undefined>;
  reloadWeek: () => Promise<Week | undefined>;
  reloadBrain: () => Promise<MarketingBrain | undefined>;
  today: string;
};
type Params = Record<string, string | null>;

const central = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", ...options });
const dayFormat = central({ weekday: "short", month: "short", day: "numeric" });
const timeFormat = central({ hour: "numeric", minute: "2-digit" });
const weekdayFormat = central({ weekday: "short" });
const monthDayFormat = central({ month: "short", day: "numeric" });
export const centralDay = (instant: string) => dayFormat.format(new Date(instant));
export const centralTime = (instant: string) => timeFormat.format(new Date(instant));
export const centralWeekday = (instant: string) => weekdayFormat.format(new Date(instant));
export const centralMonthDay = (instant: string) => monthDayFormat.format(new Date(instant));
export const dateLabel = (day: string, today: string) => (day === today ? "Today" : centralDay(`${day}T12:00:00Z`));
export const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

export { platformLabels } from "./marketing-ads-model.ts";

function mondayOf(day: string) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}
async function readJson<T>(path: string, schema: z.ZodType<T>, signal?: AbortSignal) {
  const response = await fetchRead(path, { headers: { accept: "application/json" }, ...(signal ? { signal } : {}) });
  if (!response.ok) throw new Error(`${path} ${response.status}`);
  const parsed = schema.safeParse(await response.json(), { jitless: true });
  if (!parsed.success) throw new Error(`${path} shape`);
  return parsed.data;
}

/** Reads `path` once it is set and again whenever it changes. A reload of the same path keeps showing the last answer. */
function useRead<T>(path: string | null, schema: z.ZodType<T>): [Read<T>, () => Promise<T | undefined>] {
  const [state, setState] = useState<{ path: string; read: Read<T> } | null>(null);
  const load = useCallback(() => {
    if (!path) return Promise.resolve(undefined);
    setState((current) =>
      current?.path === path && current.read.state === "ready" ? current : { path, read: { state: "loading" } },
    );
    const settle = (read: Read<T>) => setState((current) => (current?.path === path ? { path, read } : current));
    return readJson(path, schema).then(
      (data) => {
        settle({ state: "ready", data });
        return data;
      },
      () => {
        settle({ state: "failed" });
        return undefined;
      },
    );
  }, [path, schema]);
  useEffect(() => {
    if (path && state?.path !== path) void load();
  }, [path, state?.path, load]);
  return [state && state.path === path ? state.read : { state: "loading" }, load];
}

// A request whose outcome is unknown keeps its idempotency key, so trying again cannot save twice.
const unsettledKeys = new Map<string, string>();
function save(path: string, body: object): Promise<Saved> {
  return write("POST", path, body);
}

function remove(path: string): Promise<Saved> {
  return write("DELETE", path, {});
}

async function write(method: "POST" | "DELETE", path: string, body: object): Promise<Saved> {
  const intent = JSON.stringify([method, path, body]);
  const idempotency_key = unsettledKeys.get(intent) ?? crypto.randomUUID();
  unsettledKeys.set(intent, idempotency_key);
  let response: Response;
  try {
    response = await fetchRead(path, {
      method,
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ idempotency_key, ...body }),
    });
  } catch {
    return { ok: false, error: "not_sent" };
  }
  unsettledKeys.delete(intent);
  const data: unknown = await response.json().catch(() => null);
  if (response.ok) return { ok: true, data };
  const error = z.object({ error: text }).safeParse(data);
  return { ok: false, error: error.success ? error.data.error : `status_${response.status}` };
}

const tabs = [
  { id: "queue", label: "Queue" },
  { id: "scorecard", label: "Scorecard" },
  { id: "ads", label: "Paid ads" },
  { id: "templates", label: "Campaign Book" },
  { id: "accounts", label: "Accounts" },
] as const;
/** Views opened from Accounts rather than the tab bar; their addresses still work. */
const accountTools = ["brain", "linkedin"] as const;
type AccountTool = (typeof accountTools)[number];
type Tab = (typeof tabs)[number]["id"] | AccountTool;
const isAccountTool = (tab: Tab): tab is AccountTool => tab === "brain" || tab === "linkedin";
/** Brain & voice and LinkedIn day 7 open from Accounts, so Accounts stays the selected tab while they show. */
const primaryTabOf = (tab: Tab) => (isAccountTool(tab) ? "accounts" : tab);
const resolveTab = (value: string | null): Tab =>
  tabs.find((tab) => tab.id === value)?.id ?? accountTools.find((tool) => tool === value) ?? "queue";

function selectPartnerQueue(queue: Read<MarketingQueue>, view: PartnerView): Read<MarketingQueue> {
  if (queue.state !== "ready" || view.kind === "all") return queue;
  const { data } = queue;
  const matchesPost = (post: Pick<QueuePost, "owner" | "can_review">) =>
    view.kind === "mine" ? post.can_review : post.owner.id === view.id;
  const ownerIds = new Set(
    data.partners
      .filter((partner) => (view.kind === "mine" ? partner.is_self || partner.slug === null : partner.id === view.id))
      .map((partner) => partner.id),
  );
  return {
    state: "ready",
    data: {
      ...data,
      posts: data.posts.filter(matchesPost),
      linkedin_day_7: data.linkedin_day_7.filter(matchesPost),
      accounts: data.accounts.filter(({ owner }) => ownerIds.has(owner.id)),
    },
  };
}

function partnerViewOptions(partners: MarketingPartner[], view: PartnerView) {
  if (partners.length <= 1) return [];
  return [
    { id: "all", label: "All", checked: view.kind === "all" },
    { id: null, label: "Mine", checked: view.kind === "mine" },
    ...partners
      .filter((partner) => !partner.is_self)
      .map(({ id, slug, name }) => ({
        id: slug ?? id,
        label: name,
        checked: view.kind === "owner" && view.id === id,
      })),
  ];
}

type PartnerFilter = {
  options: ReturnType<typeof partnerViewOptions>;
  choose: (selection: string | null) => void;
};

function PartnerSwitcher({ options, choose }: PartnerFilter) {
  const scope = options.filter(({ id }) => id === "all" || id === null);
  if (scope.length === 0) return null;
  return (
    <fieldset className="v2-segmented marketing-scope" aria-label="Partner view">
      {scope.map(({ id, label, checked }) => (
        <button
          key={id ?? "mine"}
          type="button"
          className="v2-segment"
          aria-pressed={checked}
          onClick={() => choose(id)}
        >
          {label}
        </button>
      ))}
    </fieldset>
  );
}

const optional = (value: string, fallback: string) => (value === fallback ? null : value);
export const glyph = (d: string) => (
  <svg className="v2-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
    <path d={d} fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const views: { id: QueueView["mode"]; label: string }[] = [
  { id: "calendar", label: "Calendar" },
  { id: "list", label: "List" },
];

function openFilter(
  anchor: HTMLElement,
  partner: PartnerFilter | null,
  queue: {
    platform: Platform;
    focus: QueueFocus;
    setPlatform: (platform: Platform) => void;
    setFocus: (focus: QueueFocus) => void;
  } | null,
) {
  const menu = document.createElement("div");
  menu.className = "marketing-filter-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", queue ? "Filter posts" : "Filter");
  const group = <T extends string | null>(
    label: string,
    options: readonly { id: T; label: string }[],
    selected: T | undefined,
    pick: (id: T) => void,
  ) => {
    const section = document.createElement("div");
    section.setAttribute("role", "group");
    section.setAttribute("aria-label", label);
    const heading = document.createElement("p");
    heading.className = "marketing-menu-label";
    heading.textContent = label;
    heading.setAttribute("aria-hidden", "true");
    section.append(heading);
    for (const option of options) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "v2-menu-item";
      item.setAttribute("role", "menuitemradio");
      item.setAttribute("aria-checked", String(option.id === selected));
      item.textContent = option.label;
      item.addEventListener("click", () => {
        pick(option.id);
        handle.close();
      });
      section.append(item);
    }
    menu.append(section);
  };
  if (partner?.options.length)
    group("Partner", partner.options, partner.options.find(({ checked }) => checked)?.id, partner.choose);
  if (queue) {
    group("Channel", platforms, queue.platform, queue.setPlatform);
    group("Status", focuses, queue.focus, queue.setFocus);
  }
  const handle = popover(anchor, menu);
  menu.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
}

export function useMedia(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const change = () => setMatches(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, [query]);
  return matches;
}

const portal = (host: HTMLElement | null, node: ReactNode) => host && createPortal(node, host);

/** Each step the band takes, in order, while its controls at full size need more room than it has. */
const bandSteps = ["is-tight", "is-compact", "is-glyph"] as const;

/** Shortens the warning's words, then tightens the spacing, and drops the warning to its glyph only when neither is enough. */
function fitBand(band: HTMLElement) {
  const scope = band.querySelector(".marketing-scope");
  const over = () => band.scrollWidth - band.clientWidth + (scope ? scope.scrollWidth - scope.clientWidth : 0) > 0;
  band.classList.remove(...bandSteps);
  for (const step of bandSteps) if (over()) band.classList.add(step);
}

/** An explicit non-Mine partner in the address waits for the partner list before its accounts show. */
function visibleAccounts(
  read: Read<z.infer<typeof accountsSchema>>,
  view: PartnerView,
  mine: boolean,
): Read<SocialAccount[]> {
  if (read.state !== "ready") return read;
  if (view.kind === "mine" && !mine) return { state: "loading" };
  return { state: "ready", data: accountsFor({ accounts: read.data.accounts, view }) };
}

/** Sources with no good run in 48 hours; none until the week loads. */
const staleSources = (brief: Read<Week>) => (brief.state === "ready" ? brief.data.stale_sources : []);

/** The band's one warning from the reads that have arrived; nothing shows while the accounts load. */
function bandWarning({
  accounts,
  syncs,
  partners,
  view,
  stale,
  now,
}: {
  accounts: Read<SocialAccount[]>;
  syncs: Read<Sync[]>;
  partners: MarketingPartner[] | null;
  view: PartnerView;
  stale: string[];
  now: string;
}) {
  return connectionWarning({
    accounts: accounts.state === "ready" ? accounts.data : null,
    now,
    syncNotice: syncs.state === "ready" && partners ? syncNoticeFor({ syncs: syncs.data, partners, view }) : "none",
    stale,
  });
}

function queueSummary({
  queue,
  partners,
  allPartners,
  view,
  syncs,
  brief,
  today,
  onPost,
}: {
  queue: Read<MarketingQueue>;
  partners: MarketingPartner[] | null;
  allPartners: boolean;
  view: PartnerView;
  syncs: Read<Sync[]>;
  brief: Read<Week>;
  today: string;
  onPost: (id: string) => void;
}) {
  if (queue.state !== "ready" || !partners) return null;
  if (allPartners) {
    return (
      <TeamSnapshot
        queue={queue.data}
        syncs={syncs.state === "ready" ? syncs.data : []}
        day7Accounts={brief.state === "ready" ? brief.data.day_7.accounts : []}
        today={today}
      />
    );
  }
  return <WeekSummary queue={queue.data} partners={partners} view={view} syncs={syncs} today={today} onPost={onPost} />;
}

/** Shown only over a view opened from Accounts. */
function BackToAccounts({ tab, back }: { tab: Tab; back: () => void }) {
  if (!isAccountTool(tab)) return null;
  return (
    <div className="marketing-toolbar">
      <button className="v2-btn v2-btn--quiet" type="button" onClick={back}>
        {glyph("m15 18-6-6 6-6")}
        Back to Accounts
      </button>
    </div>
  );
}

/** The queue's review shortcut, Filter menu and the chips that undo each filter. */
function QueueTools({
  waiting,
  filter,
  platform,
  setPlatform,
  queueFocus,
  setQueueFocus,
}: {
  waiting: number;
  filter: ReactNode;
  platform: Platform;
  setPlatform: (platform: Platform) => void;
  queueFocus: QueueFocus;
  setQueueFocus: (focus: QueueFocus) => void;
}) {
  const platformLabel = platforms.find(({ id }) => id === platform)?.label;
  const focusLabel = focuses.find(({ id }) => id === queueFocus)?.label;
  return (
    <>
      <button
        className="v2-btn v2-btn--secondary"
        type="button"
        aria-pressed={queueFocus === "review"}
        onClick={() => setQueueFocus(queueFocus === "review" ? "all" : "review")}
      >
        {waiting > 0 && <span className="v2-status-glyph" data-status="warn" aria-hidden="true" />}
        {waiting} {waiting === 1 ? "needs" : "need"} approval
      </button>
      {filter}
      {platform !== "all" && (
        <span className="v2-chip">
          {platformLabel}
          <button type="button" aria-label={`Remove ${platformLabel} filter`} onClick={() => setPlatform("all")}>
            {glyph("M18 6 6 18M6 6l12 12")}
          </button>
        </span>
      )}
      {queueFocus !== "all" && queueFocus !== "review" && (
        <span className="v2-chip">
          {focusLabel}
          <button type="button" aria-label={`Remove ${focusLabel} filter`} onClick={() => setQueueFocus("all")}>
            {glyph("M18 6 6 18M6 6l12 12")}
          </button>
        </span>
      )}
    </>
  );
}

function MarketingWarningButton({
  warning,
  onOpen,
}: {
  warning: { label: string; short: string };
  onOpen: () => void;
}) {
  return (
    <button className="v2-btn v2-btn--ghost marketing-warning" type="button" title={warning.label} onClick={onOpen}>
      <span className="v2-tag" data-status="warn">
        <span className="v2-status-glyph" aria-hidden="true" />
        <span className="marketing-band-label">{warning.label}</span>
        {warning.short !== warning.label && (
          <span className="marketing-band-short" aria-hidden="true">
            {warning.short}
          </span>
        )}
      </span>
    </button>
  );
}

function MarketingStrip({
  phone,
  partner,
  queue,
  warning,
}: {
  phone: boolean;
  partner: PartnerFilter;
  queue: Omit<Parameters<typeof QueueTools>[0], "filter"> | null;
  warning: ReactNode;
}) {
  const filterButton = useRef<HTMLButtonElement>(null);
  const filter = (queue || partner.options.length > 0) && (
    <button
      ref={filterButton}
      className="v2-btn v2-btn--quiet"
      type="button"
      aria-haspopup="menu"
      aria-expanded="false"
      onClick={(event) =>
        openFilter(
          event.currentTarget,
          partner,
          queue && {
            platform: queue.platform,
            focus: queue.queueFocus,
            setPlatform: queue.setPlatform,
            setFocus: queue.setQueueFocus,
          },
        )
      }
    >
      {glyph("M3 6h18M7 12h10M10 18h4")}
      Filter
    </button>
  );
  const owner = partner.options.find(({ id, checked }) => checked && id !== "all" && id !== null);
  const ownerChip = owner && (
    <span className="v2-chip">
      {owner.label}
      <button
        type="button"
        aria-label={`Remove ${owner.label} filter`}
        onClick={() => {
          partner.choose(null);
          filterButton.current?.focus();
        }}
      >
        {glyph("M18 6 6 18M6 6l12 12")}
      </button>
    </span>
  );
  const tools = phone ? (
    <>
      {filter}
      {warning}
    </>
  ) : (
    filter
  );
  return (
    <div className="marketing-strip">
      {!phone && <PartnerSwitcher {...partner} />}
      {!phone && ownerChip}
      {queue ? <QueueTools {...queue} filter={tools} /> : tools}
      {phone && ownerChip}
      {!phone && warning}
    </div>
  );
}

function Marketing({ hosts }: { hosts: Record<"header" | "tabs" | "band" | "status", HTMLElement | null> }) {
  const today = businessDay();
  // A phone's header holds only the title and New post, so the tabs move to the row below it.
  const phone = useMedia(TOUCH_LAYOUT);
  const [search, setSearch] = useState(() => location.search);
  const params = new URLSearchParams(search);
  const setParams = useCallback((changes: Params) => {
    const url = new URL(location.href);
    for (const [key, value] of Object.entries(changes))
      if (value === null) url.searchParams.delete(key);
      else url.searchParams.set(key, value);
    history.replaceState(history.state, "", url);
    setSearch(url.search);
  }, []);
  const tab = resolveTab(params.get("tab"));
  const [opened, setOpened] = useState<ReadonlySet<Tab>>(() => new Set([tab]));
  const [week, setWeek] = useState(() => mondayOf(today));
  const [queue, setQueue] = useState<Read<MarketingQueue>>({ state: "loading" });
  // The last loaded partner list keeps view choices available while another week loads.
  const [partners, setPartners] = useState<MarketingPartner[] | null>(null);
  const [platform, setPlatform] = useState<Platform>("all");
  const [queueFocus, setQueueFocus] = useState<QueueFocus>("all");
  const [brief, reloadWeek] = useRead(`/api/engine/marketing/week?week=${week}`, weekSchema);
  const [syncRead, reloadSyncs] = useRead("/api/engine/marketing/syncs", syncSchema);
  const [brain, reloadBrain] = useRead(
    opened.has("scorecard") || opened.has("brain") ? `/api/engine/marketing/brain?week=${week}` : null,
    brainSchema,
  );
  const [templates, reloadTemplates] = useRead(
    opened.has("templates") ? "/api/engine/marketing/templates" : null,
    templatesSchema,
  );
  // Accounts read on arrival: a broken connection shows in the band on every tab.
  const [accountsRead, reloadAccounts] = useRead("/api/engine/marketing/accounts", accountsSchema);
  const [ads, reloadAds] = useRead(opened.has("ads") ? adsPath : null, adsSchema);
  const [paid, reloadPaid] = useRead(
    opened.has("scorecard") ? `${adsPath}/scorecard?month=${today.slice(0, 7)}` : null,
    paidScorecardSchema,
  );
  // The sign-in callback's result is read once; the canonical rule then drops it from the address.
  const [accountsNotice, setAccountsNotice] = useState(() => signInNotice(params.get("sign_in")));
  const syncs: Read<Sync[]> = syncRead.state === "ready" ? { state: "ready", data: syncRead.data.syncs } : syncRead;

  // Only the newest queue read may settle, so a late answer for another week never replaces the selected one.
  const weekRef = useRef(week);
  weekRef.current = week;
  const queueRead = useMemo(() => createCurrentRead(), []);
  const reloadQueue = useCallback(
    (targetWeek = weekRef.current) =>
      queueRead.run(
        ({ signal, read }) => read(readJson(`/api/engine/marketing/queue?week=${targetWeek}`, queueSchema, signal)),
        {
          success: (data): MarketingQueue | undefined => {
            setQueue({ state: "ready", data });
            setPartners(data.partners);
            return data;
          },
          failure: () => {
            setQueue({ state: "failed" });
            return undefined;
          },
        },
      ),
    [queueRead],
  );
  useEffect(() => {
    setQueue({ state: "loading" });
    void reloadQueue(week);
  }, [reloadQueue, week]);
  useEffect(() => setOpened((current) => (current.has(tab) ? current : new Set(current).add(tab))), [tab]);

  const partnerParam = params.get("partner");
  const view = resolvePartnerView({ selection: partnerParam, partners: partners ?? [] });
  const partnerFilter: PartnerFilter = {
    options: partnerViewOptions(partners ?? [], view),
    choose: (selection) => setParams({ partner: selection }),
  };
  // An explicit non-Mine partner in the address stays non-Mine until a partner list resolves it.
  const mine = (!partnerParam || partnerParam === "mine" || partners !== null) && view.kind === "mine";
  const queueView = resolveQueueView({ selection: params.get("view") });
  const selectedQueue = selectPartnerQueue(queue, view);
  const now = new Date().toISOString();
  const accounts = visibleAccounts(accountsRead, view, mine);
  const postId = params.get("post");

  // Each value the screen cannot use is rewritten once to its canonical form; nothing adds a history entry.
  useEffect(() => {
    const canonical: Params = {
      tab: optional(tab, "queue"),
      view: queueView.canonical,
      format: optional(templateFormat(params.get("format")), "all"),
      approval: optional(templateApproval(params.get("approval")), "all"),
      sign_in: null,
    };
    if (partners) canonical.partner = view.canonical;
    if (postId && selectedQueue.state === "ready" && !selectedQueue.data.posts.some(({ id }) => id === postId))
      canonical.post = null;
    const changes = Object.fromEntries(Object.entries(canonical).filter(([key, value]) => params.get(key) !== value));
    if (Object.keys(changes).length) setParams(changes);
  });

  const choose = (next: Tab) => setParams({ tab: optional(next, "queue") });
  const allPartners = view.kind === "all";
  const api: Api = { save, remove, reloadQueue, reloadWeek, reloadBrain, today };
  const queuePosts = selectedQueue.state === "ready" ? selectedQueue.data.posts : [];
  const channelPosts = queuePosts.filter((post) => platform === "all" || post.platform === platform);
  const waiting = channelPosts.filter((post) => postFocus(post) === "review").length;
  const stale = staleSources(brief);
  const warning = bandWarning({ accounts, syncs, partners, view, stale, now });
  const reach =
    brief.state === "ready"
      ? brief.data.posts.reduce((total, post) => total + (post.day_7?.views?.value ?? 0), 0)
      : null;
  const scheduled = queuePosts.filter((post) => post.status === "scheduled" && !isHeld(post)).length;

  const primaryTab = primaryTabOf(tab);
  const tabList = (
    <div className="marketing-tabs" role="tablist" aria-label="Marketing views">
      {tabs.map(({ id, label }) => (
        <button
          key={id}
          id={`marketing-tab-${id}`}
          type="button"
          role="tab"
          aria-selected={primaryTab === id}
          aria-controls="marketing-panel"
          className="v2-tab"
          onClick={() => choose(id)}
        >
          {label}
        </button>
      ))}
    </div>
  );
  const newPost = (
    <a className="v2-btn v2-btn--secondary marketing-new" data-primary-add="" href="/doc-chats">
      {glyph("M5 12h14M12 5v14")}
      New post
    </a>
  );

  const band = (
    <>
      {tab !== "accounts" && tab !== "ads" && (
        <fieldset className="marketing-stepper" aria-label="Week">
          <button
            className="v2-btn v2-btn--quiet v2-btn--icon"
            type="button"
            aria-label="Previous week"
            onClick={() => setWeek(addDays(week, -7))}
          >
            {glyph("m15 18-6-6 6-6")}
          </button>
          <span className="marketing-week-label">{weekRange(week)}</span>
          <button
            className="v2-btn v2-btn--quiet v2-btn--icon"
            type="button"
            aria-label="Next week"
            onClick={() => setWeek(addDays(week, 7))}
          >
            {glyph("m9 18 6-6-6-6")}
          </button>
        </fieldset>
      )}
      {tab === "queue" && (
        <fieldset className="v2-segmented marketing-views" aria-label="Queue view">
          {views.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className="v2-segment"
              aria-pressed={queueView.mode === id}
              onClick={() => setParams({ view: optional(id, "calendar") })}
            >
              {label}
            </button>
          ))}
        </fieldset>
      )}
      <MarketingStrip
        phone={phone}
        partner={partnerFilter}
        queue={tab === "queue" ? { waiting, platform, setPlatform, queueFocus, setQueueFocus } : null}
        warning={warning && <MarketingWarningButton warning={warning} onOpen={() => choose("accounts")} />}
      />
    </>
  );

  const status = (
    <>
      {selectedQueue.state === "ready" && <span>{scheduled} scheduled</span>}
      {reach !== null && <span>Reach {reach.toLocaleString("en-US")} last week</span>}
    </>
  );

  const summary = queueSummary({
    queue: selectedQueue,
    partners,
    allPartners,
    view,
    syncs,
    brief,
    today,
    onPost: (id) => setParams({ post: id }),
  });

  function renderTab() {
    switch (tab) {
      case "queue":
        return (
          <Queue
            read={selectedQueue}
            api={api}
            allPartners={allPartners}
            mine={view.kind === "mine"}
            reload={() => void reloadQueue()}
            week={week}
            mode={queueView.mode}
            platform={platform}
            focus={queueFocus}
            postId={postId}
            setPostId={(id) => setParams({ post: id })}
            summary={summary}
          />
        );
      case "linkedin":
        return (
          <LinkedInDay7
            queue={selectedQueue}
            view={view}
            syncs={syncs}
            notice={
              syncs.state === "ready" && partners ? (
                <SyncNotice syncs={syncs.data} partners={partners} view={view} />
              ) : null
            }
            api={api}
            reload={() => {
              void reloadQueue();
              void reloadSyncs();
            }}
          />
        );
      case "templates":
        return (
          <Templates
            read={templates}
            queue={selectedQueue}
            format={templateFormat(params.get("format"))}
            approval={templateApproval(params.get("approval"))}
            setFilter={(key, value) => setParams({ [key]: optional(value, "all") })}
            reload={() => {
              void reloadTemplates();
              void reloadQueue();
            }}
          />
        );
      case "scorecard":
        return (
          <Scorecard
            brief={brief}
            selectedWeek={week}
            brain={brain}
            queue={selectedQueue}
            view={view}
            paid={paid}
            reloadPaid={reloadPaid}
            reload={() => {
              void reloadQueue();
              void reloadWeek();
              void reloadBrain();
            }}
          />
        );
      case "brain":
        return <Brain brain={brain} brief={brief} mine={mine} api={api} />;
      case "accounts":
        return (
          <Accounts
            read={accounts}
            syncs={syncs}
            stale={stale}
            partners={partners ?? []}
            view={view}
            mine={mine}
            now={now}
            notice={accountsNotice}
            setNotice={setAccountsNotice}
            api={api}
            reload={reloadAccounts}
            openTool={choose}
          />
        );
      case "ads":
        return (
          <PaidAdsTab
            read={ads}
            api={api}
            reload={async () => {
              void reloadPaid();
              await reloadAds();
            }}
          />
        );
    }
  }

  // The band keeps one 40px row on a computer, so its widest moment decides whether the labels fit.
  useLayoutEffect(() => {
    const host = hosts.band;
    if (!host || phone) return;
    fitBand(host);
    const observer = new ResizeObserver(() => fitBand(host));
    observer.observe(host);
    return () => {
      observer.disconnect();
      host.classList.remove(...bandSteps);
    };
  });

  return (
    <>
      {portal(
        hosts.header,
        <>
          {!phone && tabList}
          {newPost}
        </>,
      )}
      {phone && portal(hosts.tabs, tabList)}
      {portal(hosts.band, band)}
      {portal(hosts.status, status)}
      <div
        id="marketing-panel"
        role="tabpanel"
        aria-labelledby={`marketing-tab-${primaryTab}`}
        className="marketing-panel"
        data-tab={tab}
      >
        <BackToAccounts tab={tab} back={() => choose("accounts")} />
        {renderTab()}
      </div>
    </>
  );
}

const host = document.getElementById("marketing");
markPageEntryLoaded();
if (host) {
  if (resolveDealroomBoot(location).mode !== "live") {
    host.textContent = "Sign in to the live DoctorCRE app to use Marketing.";
  } else {
    const hosts = {
      header: document.getElementById("marketingHeader"),
      tabs: document.getElementById("marketingTabs"),
      band: document.getElementById("marketingBand"),
      status: document.getElementById("marketingStatus"),
    };
    createRoot(host).render(<Marketing hosts={hosts} />);
  }
  document.documentElement.removeAttribute("data-first-paint");
}
