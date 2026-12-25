import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { partyMapHref, partyRoles, recordViews, type Subject } from "../../../../shared/relationships-core-wire.ts";
import { relationshipMapHref, relationshipsHref } from "../js/routes.ts";
import type AttributeOrigins from "./attribute-origins.tsx";
import { createRelationshipsClient, RelationshipsError } from "./client.ts";
import type Coverage from "./coverage.tsx";
import type Handoff from "./handoff.tsx";
import type Review from "./review.tsx";
import { coverageBookQuery, introBookQuery, refBookQuery } from "./wire.ts";

const DEAL = "00000000-0000-4000-8000-000000000001";
const CLIENT = "00000000-0000-4000-8000-000000000002";
const PROVIDER = "00000000-0000-4000-8000-000000000003";
const FIRM = "00000000-0000-4000-8000-000000000004";
const version = "a".repeat(64);
const { signal } = new AbortController();
const seat = { kind: "deal", id: DEAL, service: "lender" } as const;
const client: Subject = { kind: "party", id: CLIENT, context: "client" };
const none = { people: [], firms: [] };

const decision = {
  view: "team",
  subject: seat,
  headline: "Ask about a lender",
  reason: "Financing starts Dec 30",
  limit: null,
  facts: [],
  actions: [],
  version,
};
const teamDecision = { ...decision, body: { seat: null, seats: [], roster: [], offers: [], candidates: null } };
const recordDecision = {
  ...decision,
  subject: client,
  body: { context: "lead", holder: null, route: null, contact: null },
};
const book = { view: "team", mode: "seats", groups: [], total: 0, next_cursor: null };
const evidence = {
  id: `seat:${DEAL}:lender`,
  sentence: "The client wants names.",
  on: "2026-12-24",
  precision: "day",
  trust: "recorded",
  partner: "joe",
  provenance: "Saved by Joe",
  disagreement: null,
  corrections: [],
} as const;

const lead = { kind: "party", id: CLIENT, context: "lead" } as const;
const claimId = "00000000-0000-4000-8000-000000000005";
const askId = "00000000-0000-4000-8000-000000000006";
const permissionId = "00000000-0000-4000-8000-000000000007";
const stepId = "00000000-0000-4000-8000-000000000008";
const target = { id: CLIENT, name: "Example Practice" };
const avery = { id: PROVIDER, name: "Avery Example" };
const openAsk = {
  id: askId,
  connector: avery,
  target,
  basis: "offer",
  requested_by: "joe",
  assigned_to: "dell",
  asked_on: "2026-12-24",
  next_step_id: stepId,
  can_answer: false,
  version,
};
const permission = {
  id: permissionId,
  connector: avery,
  target,
  granted_to: "dell",
  channel: "call",
  granted_on: "2026-12-24",
  expires_on: "2027-02-22",
  can_end: false,
  version,
};
const connector = {
  connector: avery,
  firms: [{ id: FIRM, name: "Example Firm" }],
  facts: [],
  limit: null,
  handoff: {
    assigned_to: { user_id: DEAL, partner: "dell" },
    basis: "offer",
    party_link_id: null,
    label: "Ask Dell",
    blocked: null,
    version,
  },
  open_ask: openAsk,
  last_answer: { ask_id: askId, response: "step_closed", on: "2026-12-01", partner: "dell" },
};
const firms = { people: 1, known_firms: 1, uncertain: 0 };
const introDecision = {
  ...decision,
  view: "intro",
  subject: lead,
  actions: [{ command: "ask", label: "Ask Dell", blocked: null }],
  body: {
    target: { ...target, firms: [], owner: "joe" },
    firms,
    shown: [
      { kind: "direct", partner: "joe", facts: [], limit: null, first_sentence: "Call them." },
      { ...connector, kind: "connector", offered_to: "dell", permission, first_sentence: "Does the offer stand?" },
    ],
    rest: [],
    someone_to_ask: [connector],
    open_asks: [openAsk],
    permissions: [permission],
  },
};
const targets = {
  view: "intro",
  mode: "targets",
  groups: [
    {
      state: "way_in",
      count: 1,
      rows: [
        { target, kind: "lead", owner: null, state: "way_in", sentence: "Avery offered to introduce Dell.", firms },
      ],
    },
  ],
  total: 1,
  next_cursor: null,
};
const review = {
  mode: "claims",
  item: {
    id: claimId,
    activity_id: DEAL,
    vendor: avery,
    introduced_party: target,
    made_by: "vendor",
    deal: null,
    quote: "Introducing you to Example Practice.",
    on: null,
    mailbox_partner: "dell",
    facts: [],
    version,
  },
  remaining: 2,
  next_cursor: "1",
};

const vendor = { kind: "party", id: PROVIDER, context: "vendor" } as const;
const counts = { offered: 1, chosen: 1, referred: 1, to_confirm: 0 };
const deal = { id: DEAL, name: "Example Deal" };
const thanks = { kind: "thanked", deal_id: DEAL, milestone: "opened" } as const;
const sources = {
  view: "ref",
  mode: "sources",
  groups: [
    {
      kind: "vendor",
      count: 1,
      rows: [
        {
          party: avery,
          kind: "vendor",
          owner: "joe",
          level: 3,
          off_system: false,
          counts,
          last_referral_on: null,
          last_contact_on: "2026-12-01",
          sentence: "Last contact Dec 1",
        },
      ],
    },
  ],
  total: 1,
  next_cursor: null,
};
const refDecision = {
  ...decision,
  view: "ref",
  subject: vendor,
  actions: [{ command: "off-system", label: "Off the system", blocked: null }],
  body: {
    source: { ...avery, firms: [], owner: "joe", level: 3, off_system: false, counts },
    strip: Array.from({ length: 24 }, (_, month) => ({
      month: `${month < 12 ? 2025 : 2026}-${String((month % 12) + 1).padStart(2, "0")}`,
      marks: month === 23 ? ["referral"] : [],
      summary: "Nothing recorded",
    })),
    lineage: {
      root: {
        party: avery,
        repeated: false,
        deals: [{ ...deal, client: target }],
        children: [
          {
            party: target,
            repeated: false,
            deals: [],
            children: [{ party: avery, repeated: true, deals: [], children: [] }],
          },
        ],
      },
      credited_deals: 1,
    },
    contact: null,
    brief: {
      lines: [
        {
          kind: "thank",
          text: "Thank Avery for Example Deal.",
          fact: {
            id: `origin:${DEAL}`,
            text: "Avery introduced this client",
            on: null,
            precision: "unknown",
            trust: "recorded",
            partner: "joe",
          },
          chips: [{ label: "Thanked", outcome: thanks }],
        },
      ],
      off_system: false,
    },
    outcomes: [{ id: askId, happened_on: "2026-12-01", partner: "dell", kind: "interested", about: target }],
    outcome_version: version,
    off_system_version: version,
  },
};
const coverage = {
  view: "team",
  mode: "coverage",
  firms: [{ firm: { id: FIRM, name: "Example Firm" }, seats_dependent: 1, seats_lost_if_excluded: 1 }],
  impact: {
    lost: 1,
    already_empty: 0,
    deals: [{ deal, service: "lender", client: null, market: null, due_on: null, status: "lost" }],
  },
  total: 1,
  next_cursor: null,
};
const origins = {
  mode: "origins",
  item: {
    deal,
    client: null,
    origin: {
      deal,
      client: null,
      kind: "unanswered",
      source: null,
      introduction_id: null,
      suggestions: [],
      has_earlier_deal: false,
      version,
    },
    facts: [],
  },
  remaining: 1,
  answered: 1,
  resolved: 0,
  total: 2,
  next_cursor: "1",
};

function answering(body: unknown, status = 200) {
  const sent: { path: string; init: RequestInit }[] = [];
  const api = createRelationshipsClient(async (path, init) => {
    sent.push({ path, init });
    return Response.json(body, { status });
  });
  return { api, sent };
}
const pathsOf = ({ sent }: ReturnType<typeof answering>) => sent.map(({ path }) => decodeURIComponent(path));

test("a full map link names its record, view, role and seat", () => {
  for (const [href, expected] of [
    [relationshipsHref(client, "intro"), `node=party:${CLIENT}&view=intro&context=client`],
    [
      relationshipsHref(client, "team", { deal_id: DEAL, service: "title" }),
      `node=party:${CLIENT}&view=team&context=client&deal=${DEAL}&service=title`,
    ],
    [
      relationshipsHref({ kind: "party", id: PROVIDER, context: "vendor" }, "ref"),
      `node=party:${PROVIDER}&view=ref&context=vendor`,
    ],
    [relationshipsHref({ kind: "deal", id: DEAL }, "team"), `node=deal:${DEAL}&view=team&context=deal`],
    [relationshipsHref(seat, "team"), `node=deal:${DEAL}&view=team&context=deal&deal=${DEAL}&service=lender`],
  ] as const)
    assert.equal(href, `/relationships?${expected}`);
  assert.equal(relationshipMapHref(CLIENT), `/relationships?node=party:${CLIENT}`);
  for (const context of [...partyRoles, "contact"] as const)
    assert.equal(
      partyMapHref(CLIENT, context),
      relationshipsHref({ kind: "party", id: CLIENT, context }, recordViews[context]),
      "the Engine and the App write one address",
    );
});

test("reads ask for the seats, decision, record and evidence they name", async () => {
  const seats = answering(book);
  assert.deepEqual(
    await seats.api.book({ q: "Example", kind: "lender", owner: "dell", cursor: undefined }, signal),
    book,
  );
  assert.deepEqual(pathsOf(seats), [
    "/api/engine/relationships/book?view=team&mode=seats&q=Example&kind=lender&owner=dell",
  ]);

  const team = answering(teamDecision);
  assert.deepEqual(
    await team.api.teamDecision(seat, { people: [PROVIDER, CLIENT], firms: [FIRM] }, signal),
    teamDecision,
  );
  await team.api.teamDecision(client, none, signal);
  assert.deepEqual(pathsOf(team), [
    `/api/engine/relationships/decision?node=deal:${DEAL}&context=deal&service=lender&view=team&exclude_people=${PROVIDER}&exclude_people=${CLIENT}&exclude_firms=${FIRM}`,
    `/api/engine/relationships/decision?node=party:${CLIENT}&context=client&view=team`,
  ]);

  const record = answering(recordDecision);
  assert.deepEqual(await record.api.recordDecision(client, signal), recordDecision);
  await record.api.recordDecision({ kind: "party", id: PROVIDER, context: "vendor" }, signal);
  await record.api.recordDecision({ kind: "party", id: PROVIDER, context: "lead" }, signal);
  await record.api.recordDecision({ kind: "deal", id: DEAL }, signal);
  assert.deepEqual(pathsOf(record), [
    `/api/engine/relationships/decision?node=party:${CLIENT}&context=client&view=team&form=record`,
    `/api/engine/relationships/decision?node=party:${PROVIDER}&context=vendor&view=ref&form=record`,
    `/api/engine/relationships/decision?node=party:${PROVIDER}&context=lead&view=intro&form=record`,
    `/api/engine/relationships/decision?node=deal:${DEAL}&context=deal&view=team&form=record`,
  ]);

  const proof = answering(evidence);
  assert.deepEqual(await proof.api.evidence(evidence.id, signal), evidence);
  assert.deepEqual(pathsOf(proof), [`/api/engine/relationships/evidence/seat:${DEAL}:lender`]);
});

test("Introductions reads ask for the targets, one decision and the next claim", async () => {
  const book = answering(targets);
  assert.deepEqual(await book.api.introBook({ q: "Example", kind: "lead", owner: "dell" }, signal), targets);
  assert.deepEqual(pathsOf(book), [
    "/api/engine/relationships/book?view=intro&mode=targets&q=Example&kind=lead&owner=dell",
  ]);

  const chosen = answering(introDecision);
  assert.deepEqual(await chosen.api.introDecision(lead, { people: [PROVIDER], firms: [FIRM] }, signal), introDecision);
  assert.deepEqual(pathsOf(chosen), [
    `/api/engine/relationships/decision?node=party:${CLIENT}&context=lead&view=intro&exclude_people=${PROVIDER}&exclude_firms=${FIRM}`,
  ]);

  const claims = answering(review);
  assert.deepEqual(await claims.api.claimReview(null, signal), review);
  await claims.api.claimReview("1", signal);
  assert.deepEqual(pathsOf(claims), [
    "/api/engine/relationships/review?mode=claims",
    "/api/engine/relationships/review?mode=claims&cursor=1",
  ]);
});

test("Referrals and Coverage reads ask for the sources, one source, the firms and the next origin", async () => {
  const book = answering(sources);
  assert.deepEqual(await book.api.refBook({ q: "Example", kind: "vendor", owner: "dell" }, signal), sources);
  const chosen = answering(refDecision);
  assert.deepEqual(await chosen.api.refDecision(vendor, signal), refDecision);
  const firms = answering(coverage);
  assert.deepEqual(
    await firms.api.coverageBook({ kind: "lender" }, { people: [CLIENT], firms: [FIRM, PROVIDER] }, signal),
    coverage,
  );
  const review = answering(origins);
  assert.deepEqual(await review.api.originReview(null, signal), origins);
  await review.api.originReview("1", signal);
  assert.deepEqual([book, chosen, firms, review].flatMap(pathsOf), [
    "/api/engine/relationships/book?view=ref&mode=sources&q=Example&kind=vendor&owner=dell&include_contacts=1",
    `/api/engine/relationships/decision?node=party:${PROVIDER}&context=vendor&view=ref`,
    `/api/engine/relationships/book?view=team&mode=coverage&kind=lender&exclude_people=${CLIENT}&exclude_firms=${FIRM}&exclude_firms=${PROVIDER}`,
    "/api/engine/relationships/review?mode=origins",
    "/api/engine/relationships/review?mode=origins&cursor=1",
  ]);
});

test("targets and sources filter by role, Coverage by service", () => {
  assert.deepEqual(
    [introBookQuery, refBookQuery, coverageBookQuery].map(({ shape: { kind } }) =>
      ["lead", "client", "vendor", "contact", "deal", "lender"].filter((value) => kind.safeParse(value).success),
    ),
    [["lead", "client", "vendor"], ["lead", "client", "vendor", "contact"], ["lender"]],
  );
});

test("the page can open Coverage and the origin review", async () => {
  const { api } = answering(coverage);
  const { impact } = await api.coverageBook({}, none, signal);
  const page: Parameters<typeof Coverage>[0] = {
    api,
    filters: { kind: "lender" },
    excluded: none,
    onExclude: () => undefined,
    hrefOf: ({ deal, service }) => relationshipsHref({ kind: "deal", id: deal.id, service }, "team"),
    onSeat: () => undefined,
    all: null,
    onClear: () => undefined,
  };
  assert.deepEqual(impact.deals.map(page.hrefOf), [relationshipsHref(seat, "team")]);
  const sheet: Parameters<typeof AttributeOrigins>[0] = {
    api: answering(origins).api,
    off: null,
    refresh: async () => undefined,
    onClose: () => undefined,
  };
  assert.deepEqual(await sheet.api.originReview(null, signal), origins);
});

test("everything still open on a target can open its sheet", async () => {
  const { api } = answering(introDecision);
  const { body } = await api.introDecision(lead, none, signal);
  const sheet = { api, off: null, refresh: async () => undefined, onClose: () => undefined };
  const handoffs: Parameters<typeof Handoff>[0][] = [
    ...body.someone_to_ask.map((connector) => ({
      ...sheet,
      about: { kind: "ask" as const, target: body.target, connector },
    })),
    ...body.open_asks.map((ask) => ({ ...sheet, about: { kind: "answer" as const, ask } })),
    ...body.permissions.map((permission) => ({ ...sheet, about: { kind: "permission" as const, permission } })),
  ];
  assert.deepEqual(
    handoffs.map(({ about }) => about.kind),
    ["ask", "answer", "permission"],
  );
  const toConfirm: Parameters<typeof Review>[0] = { ...sheet, api: answering(review).api };
  assert.deepEqual(await toConfirm.api.claimReview(null, signal), review);
});

test("a lead record from an Engine without Introductions has no route", async () => {
  const { route: _route, ...body } = recordDecision.body;
  const { api } = answering({ ...recordDecision, body });
  assert.deepEqual(await api.recordDecision(lead, signal), recordDecision);
});

test("asks, answers, permissions and reviews post to the row they change", async () => {
  const base = { idempotency_key: "00000000-0000-4000-8000-000000000009", version } as const;
  const ask = {
    ...base,
    connector_party_id: PROVIDER,
    target_party_id: CLIENT,
    assigned_to_user_id: DEAL,
    basis: "offer",
  } as const;
  const answer = { ...base, response: "use_my_name", channel: "call" } as const;
  const end = { ...base, as: "used" } as const;
  const dismiss = { ...base, decision: "dismiss" } as const;
  const receipts = {
    asked: { version, ask_id: askId, next_step_id: stepId },
    answered: { version, permission_id: permissionId },
    ended: { version },
    reviewed: { version, replayed: true },
  };
  const saves = {
    asked: answering(receipts.asked),
    answered: answering(receipts.answered),
    ended: answering(receipts.ended),
    reviewed: answering(receipts.reviewed),
  };
  assert.deepEqual(
    {
      asked: await saves.asked.api.ask(ask),
      answered: await saves.answered.api.askResponse(askId, answer),
      ended: await saves.ended.api.endNamePermission(permissionId, end),
      reviewed: await saves.reviewed.api.reviewClaim(claimId, dismiss),
    },
    receipts,
  );
  assert.deepEqual(
    Object.values(saves).flatMap(({ sent }) =>
      sent.map(({ path, init }) => [init.method, path, JSON.parse(String(init.body))]),
    ),
    [
      ["POST", "/api/engine/relationships/ask", ask],
      ["POST", `/api/engine/relationships/ask/${askId}/response`, answer],
      ["POST", `/api/engine/relationships/name-permission/${permissionId}/end`, end],
      ["POST", `/api/engine/relationships/review/${claimId}`, dismiss],
    ],
  );
});

test("an outcome and an off-system answer post to their own commands", async () => {
  const base = { idempotency_key: "00000000-0000-4000-8000-000000000009", version, party_id: PROVIDER } as const;
  const outcome = { ...base, happened_on: "2026-12-24", ...thanks };
  const off = { ...base, off_system: true };
  const saved = answering({ version });
  assert.deepEqual(await saved.api.saveOutcome(outcome), { version });
  assert.deepEqual(await saved.api.saveOffSystem(off), { version });
  assert.deepEqual(
    saved.sent.map(({ path, init }) => [init.method, path, JSON.parse(String(init.body))]),
    [
      ["POST", "/api/engine/relationships/outcome", outcome],
      ["POST", "/api/engine/relationships/off-system", off],
    ],
  );
});

test("a save posts its command once and returns the next version", async () => {
  const saved = answering({ version, replayed: true });
  const body = {
    idempotency_key: "00000000-0000-4000-8000-000000000009",
    version,
    deal_id: DEAL,
    service: "lender",
    provider_party_id: PROVIDER,
  } as const;
  assert.deepEqual(await saved.api.save("seat-choice", body), { version, replayed: true });
  const [post, ...rest] = saved.sent;
  assert.ok(post);
  assert.equal(rest.length, 0);
  assert.equal(post.path, "/api/engine/relationships/seat-choice");
  assert.equal(post.init.method, "POST");
  assert.equal(new Headers(post.init.headers).get("content-type"), "application/json");
  assert.deepEqual(JSON.parse(String(post.init.body)), body);
});

test("a refusal keeps its facts and says what the partner can do", async () => {
  const refusals = [
    [403, { error: "read_only_session" }, /read-only view/],
    [404, { error: "view_unavailable" }, /not available yet/],
    [409, { error: "version_conflict", current_version: version }, /changed since you opened it/],
    [409, { error: "names_already_offered" }, /already offered/],
    [422, { error: "provider_ineligible", party_id: PROVIDER }, /cannot be offered/],
    [422, { error: "returning_needs_earlier_deal" }, /no earlier deal/],
    [409, { error: "ask_already_open", ask_id: askId }, /already has an open ask/],
    [409, { error: "open_step_exists", next_step_id: stepId }, /already an open next step/],
    [409, { error: "permission_ended" }, /Ask again before using the name/],
  ] as const;
  await Promise.all(
    refusals.map(([status, body, message]) =>
      assert.rejects(answering(body, status).api.teamDecision(seat, none, signal), (error) => {
        assert.ok(error instanceof RelationshipsError);
        assert.deepEqual(error.refusal, body);
        assert.match(error.message, message);
        return true;
      }),
    ),
  );
});

test("an unreadable answer or a lost connection reads as unavailable", async () => {
  const requests = [
    async () => Response.json({ error: "example_later" }, { status: 422 }),
    async () => Response.json({ view: "team" }),
    async () => new Response("<html>", { status: 502 }),
    () => Promise.reject(new TypeError("fetch failed")),
  ];
  await Promise.all(
    requests.map((request) =>
      assert.rejects(createRelationshipsClient(request).book({}, signal), (error) => {
        assert.ok(error instanceof RelationshipsError);
        assert.equal(error.refusal, null);
        assert.match(error.message, /unavailable right now/);
        return true;
      }),
    ),
  );
});

test("a read the screen left behind is not reported as a failure", async () => {
  const left = new AbortController();
  const api = createRelationshipsClient(async () => {
    left.abort();
    throw new TypeError("fetch failed");
  });
  await assert.rejects(api.book({}, left.signal), { name: "AbortError" });
});

test("answers are parsed without the eval the page's Content Security Policy blocks", () => {
  assert.equal(z.config().jitless, true);
});

test("team book accepts seats with omitted, null, or named imported_place", async () => {
  const seatBase = {
    deal: { id: DEAL, name: "Example Lease" },
    service: "lender",
    owner: "joe",
    client: target,
    market: null,
    state: "open",
    due_on: null,
    steps: 1,
    provider: null,
  };
  const payload = {
    ...book,
    total: 3,
    groups: [
      {
        state: "open",
        count: 3,
        rows: [seatBase, { ...seatBase, imported_place: null }, { ...seatBase, imported_place: "Springfield" }],
      },
    ],
  };
  const parsed = await answering(payload).api.book({}, signal);
  assert.deepEqual(
    parsed.groups[0]?.rows.map((row) => row.imported_place),
    [undefined, null, "Springfield"],
  );
});
