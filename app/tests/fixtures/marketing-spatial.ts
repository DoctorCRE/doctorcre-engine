/**
 * A made-up full Marketing week for the spatial regressions: three partners and a company, a crowded week with long
 * captions, carousels and documents, missing LinkedIn day-7 numbers, a Campaign Book and a busy brain.
 */
const id = (sequence: number) => `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`;

export const marketingWeek = "2026-11-30";
export const marketingPaths = {
  queue: "/api/engine/marketing/queue",
  syncs: "/api/engine/marketing/syncs",
  week: "/api/engine/marketing/week",
  brain: "/api/engine/marketing/brain",
  templates: "/api/engine/marketing/templates",
  scorecard: "/api/engine/marketing/ads/scorecard",
  media: /\/api\/engine\/marketing\/media\/[^/]+$/,
  preview: /\/api\/engine\/marketing\/templates\/[^/]+\/preview$/,
};

const owners = {
  a: { id: id(901), slug: "demo_partner_a", name: "Demo Partner Avery" },
  b: { id: id(902), slug: "demo_partner_b", name: "Demo Partner Blake" },
  c: { id: id(903), slug: "demo_partner_c", name: "Demo Partner Casey" },
  company: { id: id(904), slug: null, name: "Demo Realty Company" },
};
const accounts = [
  { id: id(910), platform: "linkedin", handle: "demo-avery-linkedin", owner: owners.a },
  { id: id(911), platform: "instagram", handle: "demo-avery-instagram", owner: owners.a },
  { id: id(912), platform: "linkedin", handle: "demo-blake-linkedin", owner: owners.b },
  { id: id(913), platform: "facebook", handle: "demo-blake-facebook", owner: owners.b },
  { id: id(914), platform: "linkedin", handle: "demo-casey-linkedin", owner: owners.c },
  { id: id(915), platform: "linkedin", handle: "demo-realty-company", owner: owners.company },
  { id: id(916), platform: "facebook", handle: "demo-realty-company-facebook", owner: owners.company },
];
const account = (index: number) => {
  const found = accounts[index];
  if (!found) throw new Error(`No demo account ${index}`);
  return found;
};

const topics = [
  "Rent review",
  "Patient access",
  "Build-out costs",
  "Tour checklist",
  "Lease terms",
  "Parking needs",
  "Second office",
  "Office tour",
  "Renewal dates",
  "Market report",
  "New signage",
  "Moving costs",
  "Floor plans",
  "Shared space",
  "Lease options",
  "Site selection",
  "Expansion",
  "Patient flow",
  "Fit-out timing",
  "Space needs",
  "Reel tour",
];
const sentence =
  "Demo practices in Example Metro are weighing a second office as patient demand climbs, and the numbers favor a careful lease review before signing anything. ";
const caption = (sequence: number, sentences: number) =>
  `${topics[(sequence - 1) % topics.length]}. ${sentence.repeat(sentences)}#DemoDental #ExampleMetro`.trim();

const check = (check_kind: string, result: string, score: number | null, findings: string[] = []) => ({
  check_kind,
  provider: "demo-provider",
  attempt: 1,
  result,
  score,
  threshold: check_kind === "ai_writing_detector" ? 0.5 : null,
  word_count: 180,
  findings,
});
const image = (sequence: number, slide: number) => ({
  position: slide,
  document_id: id(5000 + sequence * 20 + slide),
  media_type: "image/png",
  filename: `demo-slide-${sequence}-${slide}.png`,
});

type Parts = Record<string, unknown>;
const post = (sequence: number, owner: number, day: number, hour: number, parts: Parts = {}) => {
  const where = account(owner);
  return {
    id: id(sequence),
    social_account_id: where.id,
    account_handle: where.handle,
    owner: where.owner,
    platform: where.platform,
    format: "photo",
    scheduled_at: `2026-${day > 30 ? "12" : "11"}-${String(day > 30 ? day - 30 : day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00+00:00`,
    published_at: null,
    status: "scheduled",
    reason: null,
    approval_mode: "auto_window",
    approval_reasons: [],
    rotation_override_note: null,
    can_review: where.owner.id === owners.a.id || where.owner.slug === null,
    text: { version: 1, body: caption(sequence, 2) },
    media: [image(sequence, 1)],
    template: null,
    idea: null,
    quality_checks: [check("compliance_firewall", "passed", null), check("ai_writing_detector", "passed", 0.18)],
    ...parts,
  };
};

const carousel = (sequence: number, slides: number) =>
  Array.from({ length: slides }, (_, index) => image(sequence, index + 1));

const posts = [
  post(1, 0, 30, 14, { status: "published", published_at: "2026-11-30T14:00:00+00:00" }),
  post(2, 2, 30, 16, { status: "published", published_at: "2026-11-30T16:00:00+00:00" }),
  post(3, 5, 30, 19, { status: "failed", reason: "publisher_rejected" }),
  post(4, 1, 31, 15, { status: "published", published_at: "2026-12-01T15:00:00+00:00", format: "photo_set" }),
  post(5, 3, 31, 17, { status: "cancelled", reason: "approval_missing" }),
  post(6, 4, 32, 14, { status: "published", published_at: "2026-12-02T14:00:00+00:00" }),
  post(7, 0, 33, 15, {
    status: "drafted",
    approval_mode: "explicit_required",
    approval_reasons: ["new_template", "ai_detector_warning"],
    format: "photo_set",
    text: { version: 3, body: caption(7, 9) },
    media: carousel(7, 8),
    template: { id: id(701), name: "Demo quarterly market carousel", format: "photo_set", is_approved: false },
    idea: {
      id: id(801),
      angle: "Second offices in Example Metro need a lease review before expansion",
      hook: "What does a second office really cost in year one?",
      pillar: "Planning",
      is_exploration: false,
      builds_on_idea_id: id(800),
      what_changed: "Shorter hook and a clearer cost question",
      sources: [
        { item_id: id(820), spike_key: null, title: "Demo Example Metro growth playbook" },
        { item_id: id(821), spike_key: null, title: "Demo lease review checklist" },
        { item_id: null, spike_key: "demo-spike", title: null },
      ],
    },
    quality_checks: [
      check("compliance_firewall", "passed", null),
      check("writing_lint", "flagged", 0.62, ["Long sentence in paragraph two", "Repeated opener"]),
      check("ai_writing_detector", "flagged", 0.71, ["Uniform sentence length", "Generic closing line"]),
      check("visual_layout", "passed", 0.91),
      check("visual_critic", "passed", 0.84),
      check("ai_image_detector", "not_scored_short", null),
    ],
  }),
  post(8, 5, 33, 16, {
    status: "drafted",
    approval_mode: "explicit_required",
    approval_reasons: ["video"],
    format: "video",
    media: [{ position: 1, document_id: id(6001), media_type: "video/mp4", filename: "demo-tour.mp4" }],
  }),
  post(9, 2, 33, 17),
  post(10, 4, 33, 18, {
    format: "document",
    media: [{ position: 1, document_id: id(6002), media_type: "application/pdf", filename: "demo-market-report.pdf" }],
  }),
  post(11, 6, 33, 19),
  post(12, 0, 33, 21, { approval_reasons: ["rotation_override"], rotation_override_note: "Demo seasonal repeat" }),
  post(13, 1, 34, 15, { format: "photo_set", media: carousel(13, 4) }),
  post(14, 3, 34, 16),
  post(15, 5, 34, 18, {
    status: "drafted",
    approval_mode: "explicit_required",
    approval_reasons: ["quality_warning"],
  }),
  post(16, 0, 35, 15, { text: { version: 1, body: caption(16, 6) } }),
  post(17, 2, 35, 17),
  post(18, 4, 36, 16),
  post(19, 6, 36, 18),
  post(20, 0, 37, 16, { text: null, media: [] }),
  post(21, 1, 35, 18, {
    format: "video",
    media: [{ position: 1, document_id: id(6003), media_type: "video/mp4", filename: "demo-reel-9x16.mp4" }],
  }),
];
/** A 9:16 Instagram Reel the reader can review; the media stub answers with an image, so a test gives it its shape. */
export const marketingReel = id(21);

const metrics = ["views", "reactions", "comments", "shares", "clicks", "follows"];
const readings = (value: number | null, source: string | null) =>
  metrics.map((metric) => ({
    metric,
    value,
    not_measured_reason: null,
    source,
    taken_at: source ? "2026-11-27T15:00:00+00:00" : null,
  }));
const linkedInPost = (sequence: number, owner: number, parts: Parts = {}) => {
  const where = account(owner);
  return {
    post_id: id(1000 + sequence),
    account_handle: where.handle,
    owner: where.owner,
    published_at: `2026-11-${String(10 + sequence).padStart(2, "0")}T15:00:00+00:00`,
    text_preview: caption(1000 + sequence, 1),
    can_review: where.owner.id === owners.a.id || where.owner.slug === null,
    has_hand_entry: false,
    day_7_complete: true,
    readings: readings(120 + sequence, "linkedin_chrome"),
    ...parts,
  };
};
const missing = { day_7_complete: false, readings: readings(null, null) };
const linkedin = [
  linkedInPost(1, 0, missing),
  linkedInPost(2, 5, missing),
  linkedInPost(3, 2, missing),
  linkedInPost(4, 0),
  linkedInPost(5, 4),
  linkedInPost(6, 5),
  linkedInPost(7, 2),
];

export const marketingQueue = {
  week_start: marketingWeek,
  partners: Object.values(owners).map((owner) => ({ ...owner, is_self: owner.id === owners.a.id })),
  accounts,
  posts,
  linkedin_day_7: linkedin,
  detector_summary: { total_checked: 24, passed: 19, flagged: 3, not_scored_short: 2 },
};

const sync = (source: string, outcome: string, owner: (typeof owners)["a"] | null) => ({
  source,
  run_on: "2026-12-03",
  outcome,
  posts_read: 4,
  error: outcome === "failed" ? "page_changed" : null,
  started_at: "2026-12-03T12:30:00+00:00",
  finished_at: "2026-12-03T12:35:00+00:00",
  owner,
});
export const marketingSyncs = {
  syncs: [
    sync("linkedin_chrome", "needs_sign_in", owners.a),
    sync("linkedin_chrome", "ok", owners.b),
    sync("linkedin_chrome", "partial", owners.c),
    sync("meta_insights", "ok", null),
  ],
};

const compared = (sequence: number, share: number) => ({
  id: id(sequence),
  published_at: "2026-11-24T15:00:00+00:00",
  engagement_per_view: share,
});
export const marketingBrief = {
  posts: posts.slice(0, 6).map((row) => ({
    id: row.id,
    social_account_id: row.social_account_id,
    platform: row.platform,
    format: row.format,
    status: row.status,
    design_template_id: null,
    idea_id: null,
    day_7: Object.fromEntries(metrics.map((metric) => [metric, { value: 40, not_measured_reason: null }])),
  })),
  day_7: {
    accounts: accounts.slice(0, 5).map((row, index) => ({
      id: row.id,
      platform: row.platform,
      handle: row.handle,
      posts: 3,
      best: compared(1 + index, 0.061 - index * 0.004),
      worst: compared(2 + index, 0.012 + index * 0.002),
    })),
  },
  cold: {
    practice_types: ["orthodontics", "pediatric_dentistry"],
    practice_stages: ["startup"],
    markets: [{ id: id(950), name: "Demo Harbor City" }],
  },
  lessons: {
    revisions: [
      {
        item_id: id(960),
        version: 1,
        title: "Open with the practice owner's question",
        notes: "Demo edits moved the question to the first line on four posts.",
        status: "proposed",
        private_to_user_id: null,
      },
    ],
  },
  demand: {
    links: [{ code: "demo123", destination: "https://example.com/guide", human_clicks: 31 }],
    attributions: [{ party_id: id(970), post_id: id(1) }],
  },
  stale_sources: [],
};

const ruleNotes =
  "Demo guidance: say what the numbers show, name the market, and keep each claim tied to a closed deal or a public source. ";
const rule = (sequence: number, topic: string, title: string, is_private = false) => ({
  item_id: id(sequence),
  version: 2,
  title,
  notes: ruleNotes.repeat(2).trim(),
  is_private,
  topic,
  effective_on: "2026-11-02",
  kind: "playbook",
});
const pendingRule = (sequence: number, topic: string, title: string, status: "draft" | "proposed") => ({
  item_id: id(sequence),
  version: 1,
  title,
  notes: ruleNotes.trim(),
  is_private: topic === "marketing_voice",
  topic,
  status,
  kind: "playbook",
});
const average = (posts: number, share: number) => ({
  posts,
  engagement_per_view: share,
  platform_post_counts: { linkedin: posts - 1, instagram: 1 },
});
const rankedAccounts = {
  averyLinkedIn: { id: id(910), handle: "demo-avery-linkedin" },
  averyInstagram: { id: id(911), handle: "demo-avery-instagram" },
  blakeLinkedIn: { id: id(912), handle: "demo-blake-linkedin" },
};
const rankedPost = (sequence: number, where: { id: string; handle: string }) => ({
  post_id: id(1300 + sequence),
  published_at: "2026-11-20T15:00:00+00:00",
  impressions: 1800,
  rate: 0.06 - sequence * 0.005,
  rpi_vs_median: 1.9 - sequence * 0.2,
  wilson_lb_90: 0.045 - sequence * 0.004,
  social_account_id: where.id,
  account_handle: where.handle,
  text_preview: `Demo ranked caption ${sequence}: what a second Example Metro office costs a growing practice`,
});
export const marketingBrain = {
  week_start: marketingWeek,
  channel_rankings: [
    {
      platform: "linkedin",
      basis: "native",
      median_rate: 0.031,
      mature_posts: 7,
      impressions: 12600,
      sample_sufficient: true,
      posts: Array.from({ length: 7 }, (_, index) =>
        rankedPost(index, index % 2 ? rankedAccounts.blakeLinkedIn : rankedAccounts.averyLinkedIn),
      ),
    },
    {
      platform: "instagram",
      basis: "engagement",
      median_rate: 0.044,
      mature_posts: 2,
      impressions: 3600,
      sample_sufficient: false,
      posts: [rankedPost(8, rankedAccounts.averyInstagram), rankedPost(9, rankedAccounts.averyInstagram)],
    },
  ],
  averages: {
    ideas: Array.from({ length: 6 }, (_, index) => ({
      idea_id: id(980 + index),
      angle: `Demo idea ${index + 1}: Example Metro practices weigh a second office`,
      hook: null,
      pillar: "Planning",
      ...average(3 + index, 0.05 - index * 0.004),
    })),
    templates: Array.from({ length: 4 }, (_, index) => ({
      design_template_id: id(700 + index),
      name: `Demo template ${index + 1}`,
      format: "photo_set",
      ...average(2 + index, 0.044 - index * 0.003),
    })),
  },
  knowledge: [
    rule(1101, "marketing_claims", "Quote lease counts only from closed deals"),
    rule(1102, "marketing_claims", "Name the market before the practice"),
    rule(1103, "marketing_claims", "Never promise a rent figure"),
    rule(1104, "marketing_playbook", "Lead with the market, then the practice"),
    rule(1105, "marketing_playbook", "One idea per post"),
    rule(1106, "marketing_playbook", "End with a question for practice owners"),
    rule(1107, "marketing_visuals", "One headline per slide"),
    rule(1108, "marketing_visuals", "Photos of real offices only"),
    rule(1109, "marketing_voice", "Demo Partner Avery writes short sentences", true),
  ],
  pending: [
    pendingRule(1201, "marketing_claims", "Demo waiting claim about vacancy rates", "draft"),
    pendingRule(1202, "marketing_visuals", "Demo waiting visual rule for charts", "proposed"),
    pendingRule(1203, "marketing_playbook", "Demo waiting playbook step for tours", "proposed"),
    pendingRule(1204, "marketing_voice", "Demo private voice draft", "draft"),
  ],
};

const cooldown = (index: number) => {
  const where = account(index);
  return {
    social_account_id: where.id,
    platform: where.platform,
    handle: where.handle,
    owner: where.owner,
    last_used_at: "2026-11-26T15:00:00+00:00",
    free_after: "2026-12-17T15:00:00+00:00",
  };
};
const formats = ["document", "photo_set", "photo"];
export const marketingTemplates = {
  as_of: "2026-12-03",
  templates: Array.from({ length: 9 }, (_, index) => ({
    id: id(700 + index),
    name: `Demo Campaign Book design ${index + 1}`,
    format: formats[index % 3] ?? "photo",
    is_approved: index % 4 !== 1,
    introduced_on: "2026-11-20",
    retired_on: null,
    fresh: index < 5,
    preview: index % 3 !== 2,
    uses: { total: index, last_used_at: index ? "2026-11-26T15:00:00+00:00" : null },
    cooldowns: index < 2 ? [cooldown(0), cooldown(5)] : [],
    day_7: index < 4 ? { posts: 2 + index, engagement_per_view: 0.04 - index * 0.003 } : null,
  })),
};

export const marketingScorecard = {
  month: "2026-12",
  ceiling_cents: 100000,
  paid: {
    spend_cents: 4210,
    impressions: 9100,
    link_clicks: 120,
    human_clicks: 96,
    leads: 2,
    cost_per_lead_cents: 2105,
  },
  organic: { human_clicks: 210, leads: 3 },
  ads: [],
  heard_about: {
    answers: [
      { answer: "Podcast", inquiries: 4 },
      { answer: "Saw a Reel from a demo partner about second offices", inquiries: 2 },
      { answer: "A friend", inquiries: 1 },
    ],
    other: 3,
    unanswered: 2,
  },
};

export const marketingPreviewHtml =
  "<!doctype html><style>body{margin:0;background:#f6f2ea;font:96px sans-serif}</style><h1>Demo slide</h1>";
/** Every slide is a portrait 1080×1350 card, the size the Campaign Book draws. */
export const marketingSlideSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350"><rect width="1080" height="1350" fill="#3d5a73"/><text x="80" y="200" font-family="system-ui, -apple-system, sans-serif" font-size="96" fill="#fff">Demo slide</text></svg>';
