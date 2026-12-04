import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { markPageEntryLoaded, resolveDealroomBoot } from "../../js/boot-mode.js";
import { businessDay } from "../../js/business-date.js";
import { fetchRead } from "../../js/live-client.js";
import { words } from "./knowledge-values.tsx";
import { LinkedInDay7 } from "./marketing-linkedin.tsx";
import { Queue } from "./marketing-queue.tsx";
import { Scorecard } from "./marketing-scorecard.tsx";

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
  findings: z.unknown(),
});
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
      sources: z.array(z.object({ item_id: nullableText, spike_key: nullableText })),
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
    ideas: z.array(average.extend({ idea_id: text })),
    templates: z.array(average.extend({ design_template_id: text })),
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
  }),
  stale_sources: z.array(text),
});

export type QueuePost = z.infer<typeof queuePost>;
export type LinkedInPost = z.infer<typeof linkedInPost>;
export type MarketingQueue = z.infer<typeof queueSchema>;
export type Sync = z.infer<typeof syncSchema>["syncs"][number];
export type Week = z.infer<typeof weekSchema>;
export type Read<T> = { state: "loading" } | { state: "failed" } | { state: "ready"; data: T };
export type Saved = { ok: true; data: unknown } | { ok: false; error: string };
export type Api = {
  save: (path: string, body: object) => Promise<Saved>;
  reloadQueue: () => Promise<MarketingQueue | undefined>;
  reloadWeek: () => void;
  today: string;
};

const central = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", ...options });
const dayFormat = central({ weekday: "short", month: "short", day: "numeric" });
const timeFormat = central({ hour: "numeric", minute: "2-digit" });
export const centralDay = (instant: string) => dayFormat.format(new Date(instant));
export const centralTime = (instant: string) => timeFormat.format(new Date(instant));
export const dateLabel = (day: string, today: string) => (day === today ? "Today" : centralDay(`${day}T12:00:00Z`));

export const platformLabels: Record<string, string> = {
  linkedin: "LinkedIn",
  instagram: "Instagram",
  facebook: "Facebook",
  x: "X",
};

function mondayOf(day: string) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}
function shiftWeek(week: string, weeks: number) {
  const date = new Date(`${week}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + weeks * 7);
  return date.toISOString().slice(0, 10);
}

async function readJson<T>(path: string, schema: z.ZodType<T>) {
  const response = await fetchRead(path, { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`${path} ${response.status}`);
  const parsed = schema.safeParse(await response.json(), { jitless: true });
  if (!parsed.success) throw new Error(`${path} shape`);
  return parsed.data;
}

// A request whose outcome is unknown keeps its idempotency key, so trying again cannot save twice.
const unsettledKeys = new Map<string, string>();
async function save(path: string, body: object): Promise<Saved> {
  const intent = JSON.stringify([path, body]);
  const idempotency_key = unsettledKeys.get(intent) ?? crypto.randomUUID();
  unsettledKeys.set(intent, idempotency_key);
  let response: Response;
  try {
    response = await fetchRead(path, {
      method: "POST",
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
  { id: "linkedin", label: "LinkedIn day 7" },
  { id: "scorecard", label: "Scorecard" },
] as const;
type Tab = (typeof tabs)[number]["id"];
const isTab = (value: string | null): value is Tab => tabs.some((tab) => tab.id === value);

type MarketingPartner = z.infer<typeof marketingPartner>;
type PartnerView = { kind: "mine" } | { kind: "all" } | { kind: "owner"; id: string };

function resolvePartnerView(selection: string | null, partners: MarketingPartner[]): PartnerView {
  if (partners.length > 1 && selection === "all") return { kind: "all" };
  if (selection && selection !== "mine") {
    const owner = partners.find(({ id, slug }) => selection === id || selection === slug);
    if (owner && !owner.is_self) return { kind: "owner", id: owner.id };
  }
  return { kind: "mine" };
}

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

function PartnerSwitcher({
  partners,
  view,
  choose,
}: {
  partners: MarketingPartner[];
  view: PartnerView;
  choose: (selection: string) => void;
}) {
  if (partners.length <= 1) return null;
  const options = [
    { id: "mine", value: "mine", label: "Mine", pressed: view.kind === "mine" },
    { id: "all", value: "all", label: "All partners", pressed: view.kind === "all" },
    ...partners
      .filter((partner) => !partner.is_self)
      .map(({ id, slug, name }) => ({
        id,
        value: slug ?? id,
        label: name,
        pressed: view.kind === "owner" && view.id === id,
      })),
  ];
  return (
    <fieldset className="marketing-filters marketing-partners" aria-label="Partner view">
      {options.map(({ id, value, label, pressed }) => (
        <button
          key={id}
          type="button"
          className="marketing-filter"
          aria-pressed={pressed}
          onClick={() => choose(value)}
        >
          {label}
        </button>
      ))}
    </fieldset>
  );
}

export function latestSync(syncs: Sync[], source: Sync["source"]) {
  return syncs.find((sync) => sync.source === source);
}

function SyncNotice({ syncs }: { syncs: Sync[] }) {
  const linkedin = latestSync(syncs, "linkedin_chrome");
  if (linkedin?.outcome === "needs_sign_in")
    return (
      <p className="marketing-notice" role="status">
        Sign in to LinkedIn in Chrome on the office Mac so day-7 numbers keep syncing.
      </p>
    );
  if (linkedin?.outcome === "failed")
    return (
      <p className="marketing-notice" role="status">
        LinkedIn's page changed, so the Chrome sync stopped ({words(linkedin.error).toLowerCase()}).
      </p>
    );
  return null;
}

function Marketing({ tabsHost }: { tabsHost: HTMLElement | null }) {
  const today = businessDay();
  const [tab, setTab] = useState<Tab>(() => {
    const requested = new URLSearchParams(location.search).get("tab");
    return isTab(requested) ? requested : "queue";
  });
  const [partner, setPartner] = useState(() => new URLSearchParams(location.search).get("partner"));
  const [week, setWeek] = useState(() => mondayOf(today));
  const [queue, setQueue] = useState<Read<MarketingQueue>>({ state: "loading" });
  const [brief, setBrief] = useState<Read<Week>>({ state: "loading" });
  const [syncs, setSyncs] = useState<Read<Sync[]>>({ state: "loading" });

  const reloadQueue = useCallback(async () => {
    try {
      const data = await readJson(`/api/engine/marketing/queue?week=${week}`, queueSchema);
      setQueue({ state: "ready", data });
      return data;
    } catch {
      setQueue({ state: "failed" });
    }
  }, [week]);
  const reloadWeek = useCallback(() => {
    readJson(`/api/engine/marketing/week?week=${week}`, weekSchema).then(
      (data) => setBrief({ state: "ready", data }),
      () => setBrief({ state: "failed" }),
    );
  }, [week]);
  const reloadSyncs = useCallback(() => {
    readJson("/api/engine/marketing/syncs", syncSchema).then(
      ({ syncs }) => setSyncs({ state: "ready", data: syncs }),
      () => setSyncs({ state: "failed" }),
    );
  }, []);

  useEffect(() => {
    setQueue({ state: "loading" });
    setBrief({ state: "loading" });
    void reloadQueue();
    reloadWeek();
  }, [reloadQueue, reloadWeek]);
  useEffect(reloadSyncs, [reloadSyncs]);

  const choose = (next: Tab) => {
    setTab(next);
    const url = new URL(location.href);
    url.searchParams.set("tab", next);
    history.replaceState(history.state, "", url);
  };
  const choosePartner = (next: string) => {
    setPartner(next);
    const url = new URL(location.href);
    if (next === "mine") url.searchParams.delete("partner");
    else url.searchParams.set("partner", next);
    history.replaceState(history.state, "", url);
  };
  const partners = queue.state === "ready" ? queue.data.partners : [];
  const view = resolvePartnerView(partner, partners);
  const selectedQueue = selectPartnerQueue(queue, view);
  const allPartners = view.kind === "all";
  const api: Api = { save, reloadQueue, reloadWeek, today };
  const weekLabel = week === mondayOf(today) ? "This week" : `Week of ${centralDay(`${week}T12:00:00Z`)}`;
  const weekControl = (
    <div className="marketing-week">
      <button className="btn btn-quiet" type="button" onClick={() => setWeek(shiftWeek(week, -1))}>
        Previous week
      </button>
      <span>{weekLabel}</span>
      <button className="btn btn-quiet" type="button" onClick={() => setWeek(shiftWeek(week, 1))}>
        Next week
      </button>
    </div>
  );

  const tabList = (
    <div className="marketing-tabs" role="tablist" aria-label="Marketing views">
      {tabs.map(({ id, label }) => (
        <button
          key={id}
          id={`marketing-tab-${id}`}
          type="button"
          role="tab"
          aria-selected={tab === id}
          aria-controls="marketing-panel"
          className="tab"
          onClick={() => choose(id)}
        >
          {label}
        </button>
      ))}
    </div>
  );

  return (
    <>
      {tabsHost ? createPortal(tabList, tabsHost) : tabList}
      {syncs.state === "ready" && <SyncNotice syncs={syncs.data} />}
      <div id="marketing-panel" role="tabpanel" aria-labelledby={`marketing-tab-${tab}`} className="marketing-panel">
        <div className="marketing-toolbar">
          <PartnerSwitcher partners={partners} view={view} choose={choosePartner} />
          {weekControl}
        </div>
        {tab === "queue" && (
          <Queue read={selectedQueue} api={api} allPartners={allPartners} reload={() => void reloadQueue()} />
        )}
        {tab === "linkedin" && (
          <LinkedInDay7
            queue={selectedQueue}
            allPartners={allPartners}
            syncs={syncs}
            api={api}
            reload={() => {
              void reloadQueue();
              reloadSyncs();
            }}
          />
        )}
        {tab === "scorecard" && (
          <Scorecard
            brief={brief}
            queue={selectedQueue}
            allPartners={allPartners}
            canDecide={view.kind === "mine"}
            api={api}
            reload={() => {
              void reloadQueue();
              reloadWeek();
            }}
          />
        )}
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
    createRoot(host).render(<Marketing tabsHost={document.getElementById("marketingTabs")} />);
  }
  document.documentElement.removeAttribute("data-first-paint");
}
