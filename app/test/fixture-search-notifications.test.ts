import assert from "node:assert/strict";
import test from "node:test";
import {
  createFixtureSearchNotifications,
  type FixtureNotification,
  type FixtureNotificationPreferenceSeed,
} from "../src/ui/js/fixture-search-notifications.ts";

type FixtureError = Error & { status?: number; payload?: Record<string, unknown> };

const N1 = "11111111-1111-4111-8111-111111111101";
const N2 = "11111111-1111-4111-8111-111111111102";
const N3 = "11111111-1111-4111-8111-111111111103";

const SAMPLE_NOTIFICATIONS: FixtureNotification[] = [
  {
    id: N1,
    severity: "action_required",
    reason: "Demo lease abstract needs review",
    created_at: "2026-09-20T15:00:00Z",
    read_at: null,
    delivery: [
      { channel: "in_app", state: "pending" },
      { channel: "device", state: "suppressed_quiet_hours" },
    ],
  },
  {
    id: N2,
    severity: "failure",
    reason: "Demo export missed window",
    created_at: "2026-09-22T10:00:00Z",
    read_at: null,
    delivery: [{ channel: "in_app", state: "pending" }],
  },
  {
    id: N3,
    severity: "action_required",
    reason: "Demo already read item",
    created_at: "2026-09-21T08:30:00Z",
    read_at: "2026-09-21T09:00:00Z",
    delivery: [{ channel: "in_app", state: "delivered" }],
  },
];

function makeHarness(
  opts: {
    selfActor?: string;
    seedNotifications?: readonly FixtureNotification[];
    seedNotificationPreference?: FixtureNotificationPreferenceSeed;
    seedCalendar?: { state: string; [key: string]: unknown };
    outage?: string;
    deals?: {
      id: string;
      name: string;
      owner: string | null;
      next_step: string | null;
      next_date: string | null;
    }[];
    criticalDates?: Record<string, { id: string; kind: string; due_on: string }[]>;
    board?: { deals: unknown[]; accounts?: unknown[] };
    loops?: unknown[];
    now?: () => string;
  } = {},
) {
  const idem = new Map<string, unknown>();
  let tick = 0;
  const outage = opts.outage ?? null;

  function refuse(verb: string, code: string, extra: Record<string, unknown> = {}, status?: number): never {
    const error: FixtureError = new Error(`fixture ${verb} refused: ${code}`);
    if (status !== undefined) error.status = status;
    error.payload = { error: code, ...extra };
    throw error;
  }

  function refuseIfOutage(read: string, verb: string) {
    if (outage !== read) return;
    const error: FixtureError = new Error(`fixture outage: ${verb} is unreachable`);
    error.status = 503;
    throw error;
  }

  function withIdem<T>(key: string | null | undefined, fn: () => T): T {
    if (!key) throw new Error("idempotency_key required");
    // Cached entries were written by this exact withIdem call site for the same key.
    if (idem.has(key)) return structuredClone(idem.get(key)) as T;
    const result = fn();
    idem.set(key, structuredClone(result));
    return result;
  }

  function nowIso() {
    if (opts.now) return opts.now();
    tick += 1;
    return `2026-09-25T15:00:${String(tick).padStart(2, "0")}.000Z`;
  }

  const criticalMap = new Map(Object.entries(opts.criticalDates ?? {}));
  return createFixtureSearchNotifications({
    selfActor: opts.selfActor ?? "joe",
    seedNotifications: opts.seedNotifications ?? SAMPLE_NOTIFICATIONS,
    seedNotificationPreference: opts.seedNotificationPreference,
    seedCalendar: opts.seedCalendar,
    refuse,
    refuseIfOutage,
    nowIso,
    withIdem,
    getDeals: () => opts.deals ?? [],
    getCriticalDates: (dealId) => criticalMap.get(dealId) ?? [],
    getBoard: async () => opts.board ?? { deals: [], accounts: [] },
    loopBoard: async () => ({ loops: opts.loops ?? [] }),
  });
}

function errorPayload(error: unknown): object | null {
  if (!(error instanceof Error) || !("payload" in error)) return null;
  return typeof error.payload === "object" && error.payload !== null ? error.payload : null;
}

function hasErrorCode(code: string) {
  return (error: unknown) => {
    const payload = errorPayload(error);
    return payload !== null && Reflect.get(payload, "error") === code;
  };
}

function windowCoveringNowUtc() {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return {
    start: `${pad((now.getUTCHours() + 23) % 24)}:${pad(now.getUTCMinutes())}`,
    end: `${pad((now.getUTCHours() + 1) % 24)}:${pad(now.getUTCMinutes())}`,
  };
}

test("find matches by substring and trigram similarity, sorts live parties before merged, and refuses bad args", async () => {
  const sn = makeHarness();

  const pensacola = await sn.find({ query: "Pensacola" });
  assert.equal(pensacola.parties.length, 5);
  assert.equal(pensacola.parties.at(-1)?.merged, true);
  assert.equal(
    pensacola.parties.slice(0, 4).every((row) => row.merged === false),
    true,
  );
  const legacy = pensacola.organizations.find((row) => row.name === "Demo Pensacola Legacy Practices");
  assert.equal(legacy?.retired_refs.length, 10);
  assert.equal(legacy?.retired_refs_truncated, true);
  assert.equal(pensacola.connections.length, 2);
  assert.equal(pensacola.lead_client_links.length, 3);
  assert.equal(pensacola.deals_via_link.length, 1);
  assert.match(pensacola.note, /list of retired refs was truncated/);

  // Trigram stand-in matches a near-miss query that is not a literal substring.
  const fuzzy = await sn.find({ query: "Demo Pensacola Orthopedic Partnrs" });
  assert.equal(
    fuzzy.parties.some((row) => row.name === "Demo Pensacola Orthopedic Partners"),
    true,
  );
  assert.match(fuzzy.note, /No retired aliases/);

  const retiredOnlyOrg = await sn.find({ query: "Retired Holdings" });
  assert.equal(retiredOnlyOrg.organizations.length, 1);
  assert.equal(retiredOnlyOrg.organizations[0]?.all_retired, true);
  assert.match(retiredOnlyOrg.note, /Every organization matched here is retired/);

  const retiredPartyOnly = await sn.find({ query: "Smiles (retired alias)" });
  assert.equal(retiredPartyOnly.parties.length, 1);
  assert.equal(retiredPartyOnly.organizations.length, 0);
  assert.match(retiredPartyOnly.note, /listed apart from the live refs/);

  const empty = await sn.find({ query: "zzqqnotathing" });
  assert.deepEqual(empty.parties, []);
  assert.deepEqual(empty.organizations, []);
  assert.deepEqual(empty.deals, []);
  assert.deepEqual(empty.connections, []);
  assert.deepEqual(empty.lead_client_links, []);
  assert.deepEqual(empty.deals_via_link, []);
  assert.match(empty.note, /No retired aliases/);

  await assert.rejects(sn.find({ query: "Pensacola", kinds: ["lead"] }), (error: unknown) => {
    const payload = errorPayload(error);
    return (
      hasErrorCode("unregistered_operation_fields")(error) &&
      payload !== null &&
      Reflect.get(payload, "operation") === "find" &&
      JSON.stringify(Reflect.get(payload, "fields")) === '["kinds"]'
    );
  });

  for (const badArgs of [{}, { query: undefined }, { query: null }, { query: "" }]) {
    await assert.rejects(sn.find(badArgs), hasErrorCode("missing_required"));
  }
});

test("findAndCatchUp synthesizes candidates, disambiguates, completes exact refs, and validates inputs", async () => {
  const sn = makeHarness();

  await assert.rejects(
    sn.findAndCatchUp({ query: "Pensacola", extra: true }),
    hasErrorCode("unregistered_operation_fields"),
  );
  for (const limit of [0, 51, 1.5, "10"]) {
    await assert.rejects(sn.findAndCatchUp({ query: "Pensacola", limit }), hasErrorCode("invalid_limit"));
  }
  for (const query of ["", "   ", 123, "x".repeat(201)]) {
    await assert.rejects(sn.findAndCatchUp({ query }), hasErrorCode("invalid_query"));
  }

  const none = await sn.findAndCatchUp({ query: "zzqqnotathing" });
  assert.equal(none.state, "not_found");
  assert.equal(none.retired_matches, 0);
  assert.equal(none.hint, "No current match.");

  const retiredOnly = await sn.findAndCatchUp({ query: "Retired Holdings" });
  assert.equal(retiredOnly.state, "not_found");
  assert.equal(retiredOnly.retired_matches, 1);
  assert.equal(retiredOnly.hint, "Only previous names matched.");

  const single = await sn.findAndCatchUp({ query: "Demo Example Organization 093" });
  assert.equal(single.state, "completed");
  assert.deepEqual(single.match, {
    kind: "client",
    name: "Demo Example Organization 093",
    target: "Demo Example Organization 093",
  });
  assert.equal(single.catch_up?.subject.type, "client");

  const disambig = await sn.findAndCatchUp({ query: "Pensacola", limit: 3 });
  assert.equal(disambig.state, "needs_disambiguation");
  assert.equal(disambig.candidates?.length, 3);
  assert.equal(disambig.candidates_truncated, true);
  assert.equal((disambig.candidate_count ?? 0) > 3, true);

  const allCandidates = await sn.findAndCatchUp({ query: "Pensacola", limit: 50 });
  assert.equal(allCandidates.state, "needs_disambiguation");
  assert.equal(allCandidates.candidates_truncated, false);
  const targets = (allCandidates.candidates ?? []).map((row) => row.target);
  assert.equal(targets.includes("Demo Pensacola Smiles (retired alias)"), false);
  assert.equal(targets.includes("Demo Pensacola Imaging Partners"), false);
  assert.equal(targets.filter((target) => target === "Demo Pensacola medical office building").length, 2);
  assert.equal(targets.filter((target) => target === "Demo Pensacola Surgical Suites").length, 1);
  assert.deepEqual(
    targets,
    [...targets].sort((a, b) => a.localeCompare(b)),
  );

  const chosen = await sn.findAndCatchUp({
    query: "Pensacola",
    ref: "Demo Pensacola Family Dentistry",
  });
  assert.equal(chosen.state, "completed");
  assert.deepEqual(chosen.match, {
    kind: "lead",
    name: "Demo Pensacola Family Dentistry",
    target: "Demo Pensacola Family Dentistry",
  });
});

test("notificationFeed, updatesCount, and acknowledgeNotification handle pagination, cloning, and repeated acks", async () => {
  const sn = makeHarness();

  assert.deepEqual(await sn.updatesCount(), { unread_count: 2 });

  const full = await sn.notificationFeed();
  assert.equal(full.ok, true);
  assert.equal(full.unread_count, 2);
  assert.deepEqual(
    full.notifications.map((row) => row.id),
    [N2, N3, N1],
  );
  assert.equal(full.notifications.find((row) => row.id === N1)?.quiet_suppressed, true);
  assert.equal(full.notifications.find((row) => row.id === N2)?.quiet_suppressed, false);

  // Mutating returned delivery entries must not affect stored rows.
  full.notifications[0]?.delivery.push({ channel: "mutated", state: "suppressed_quiet_hours" });
  const reread = await sn.notificationFeed();
  assert.equal(reread.notifications[0]?.delivery.length, 1);

  const filtered = await sn.notificationFeed({ after: "2026-09-21T08:30:00Z", limit: 1 });
  assert.deepEqual(
    filtered.notifications.map((row) => row.id),
    [N2],
  );
  assert.equal(filtered.unread_count, 2);

  const clampedMin = await sn.notificationFeed({ limit: 0 });
  assert.equal(clampedMin.notifications.length, 1);

  for (const badId of ["not-a-uuid", "99999999-9999-4999-8999-999999999999", null]) {
    await assert.rejects(
      sn.acknowledgeNotification({ idempotency_key: `bad-${String(badId)}`, notification_id: badId }),
      hasErrorCode("notification_not_found"),
    );
  }

  const firstAck = await sn.acknowledgeNotification({ idempotency_key: "ack-1", notification_id: N1 });
  assert.equal(firstAck.ok, true);
  assert.equal(firstAck.notification_id, N1);
  assert.equal(firstAck.deduplicated, false);
  assert.equal(firstAck.read_at, "2026-09-25T15:00:01.000Z");

  const replayedAck = await sn.acknowledgeNotification({ idempotency_key: "ack-1", notification_id: N1 });
  assert.deepEqual(replayedAck, firstAck);

  const secondAck = await sn.acknowledgeNotification({ idempotency_key: "ack-2", notification_id: N1 });
  assert.deepEqual(secondAck, {
    ok: true,
    notification_id: N1,
    read_at: firstAck.read_at,
    deduplicated: true,
  });

  assert.deepEqual(await sn.updatesCount(), { unread_count: 1 });
});

test("notificationPreferences and setNotificationPreference enforce quiet-hours, timezone, CAS, and idempotency", async () => {
  const sn = makeHarness();

  const initial = await sn.notificationPreferences();
  assert.deepEqual(initial, {
    ok: true,
    exists: false,
    device_opt_in: false,
    quiet_hours_start: null,
    quiet_hours_end: null,
    timezone: "UTC",
    version: 1,
    quiet_now: false,
  });

  await assert.rejects(
    sn.setNotificationPreference({
      idempotency_key: "pref-conflict-req",
      base_version: 1,
      clear_quiet_hours: true,
      quiet_hours_start: "22:00",
    }),
    hasErrorCode("notification_preference_quiet_hours_conflicting_request"),
  );

  await assert.rejects(
    sn.setNotificationPreference({
      idempotency_key: "pref-bad-clock",
      base_version: 1,
      quiet_hours_start: "25:00",
      quiet_hours_end: "06:00",
    }),
    hasErrorCode("notification_preference_quiet_hours_incomplete"),
  );

  await assert.rejects(
    sn.setNotificationPreference({
      idempotency_key: "pref-half",
      base_version: 1,
      quiet_hours_start: "22:00",
    }),
    hasErrorCode("notification_preference_quiet_hours_incomplete"),
  );

  await assert.rejects(
    sn.setNotificationPreference({
      idempotency_key: "pref-bad-tz",
      base_version: 1,
      timezone: "Nowhere/Invented",
    }),
    hasErrorCode("notification_preference_timezone_unknown"),
  );

  await assert.rejects(
    sn.setNotificationPreference({
      idempotency_key: "pref-stale",
      base_version: 2,
      device_opt_in: true,
    }),
    (error: unknown) => {
      const payload = errorPayload(error);
      return (
        hasErrorCode("version_conflict")(error) && payload !== null && Reflect.get(payload, "current_version") === 1
      );
    },
  );

  const covering = windowCoveringNowUtc();
  const saved = await sn.setNotificationPreference({
    idempotency_key: "pref-save-1",
    base_version: 1,
    device_opt_in: true,
    quiet_hours_start: covering.start,
    quiet_hours_end: covering.end,
    timezone: "UTC",
  });
  assert.deepEqual(saved, {
    ok: true,
    exists: true,
    device_opt_in: true,
    quiet_hours_start: covering.start,
    quiet_hours_end: covering.end,
    timezone: "UTC",
    version: 2,
    deduplicated: false,
  });

  const replayed = await sn.setNotificationPreference({
    idempotency_key: "pref-save-1",
    base_version: 1,
    device_opt_in: true,
    quiet_hours_start: covering.start,
    quiet_hours_end: covering.end,
    timezone: "UTC",
  });
  assert.deepEqual(replayed, saved);

  const quietPrefs = await sn.notificationPreferences();
  assert.equal(quietPrefs.quiet_now, true);
  const quietFeed = await sn.notificationFeed();
  assert.equal(quietFeed.quiet_now, true);
  assert.equal(
    quietFeed.notifications.every((row) => row.quiet_suppressed === true),
    true,
  );

  // Half-pair update succeeds once the other side is already stored.
  const shifted = await sn.setNotificationPreference({
    idempotency_key: "pref-save-2",
    base_version: 2,
    quiet_hours_end: "06:30",
    timezone: "America/Chicago",
  });
  assert.equal(shifted.version, 3);
  assert.equal(shifted.quiet_hours_start, covering.start);
  assert.equal(shifted.quiet_hours_end, "06:30");
  assert.equal(shifted.timezone, "America/Chicago");

  const cleared = await sn.setNotificationPreference({
    idempotency_key: "pref-save-3",
    base_version: 3,
    clear_quiet_hours: true,
  });
  assert.equal(cleared.version, 4);
  assert.equal(cleared.quiet_hours_start, null);
  assert.equal(cleared.quiet_hours_end, null);
});

test("morningBrief composes board, loops, today items within 14-day horizon, calendar, and needs_joe actor gate", async () => {
  const joe = makeHarness({
    selfActor: "joe",
    now: () => "2026-09-25T15:00:00.000Z",
    seedCalendar: { state: "ready", items: [{ title: "Demo standup" }] },
    deals: [
      {
        id: "d01",
        name: "Demo Gulf Breeze",
        owner: "joe",
        next_step: "Send LOI",
        next_date: "2026-09-28T10:00:00Z",
      },
      {
        id: "d02",
        name: "Demo Crestview",
        owner: "ops",
        next_step: "Check title",
        next_date: "2026-09-26",
      },
      {
        id: "d03",
        name: "Demo Unscheduled",
        owner: "dell",
        next_step: "Wait",
        next_date: null,
      },
    ],
    criticalDates: {
      d01: [
        { id: "cd-1", kind: "inspection", due_on: "2026-10-09" },
        { id: "cd-2", kind: "far_future", due_on: "2026-10-10" },
      ],
    },
    board: {
      deals: [{ id: "d01" }],
      accounts: [{ account_client_id: "acct-1" }],
    },
    loops: [{ number: "201", title: "Demo loop" }],
  });

  const joeBrief = await joe.morningBrief();
  assert.equal(joeBrief.state, "ready");
  assert.equal(joeBrief.sponsor, "joe");
  assert.ok("needs_joe" in joeBrief.sections);
  assert.ok("calendar" in joeBrief.sections);
  assert.equal(joeBrief.sections.deals?.state, "ready");
  assert.equal(joeBrief.sections.loops?.state, "ready");
  assert.equal(joeBrief.sections.today?.state, "ready");
  assert.deepEqual(joeBrief.sections.today?.items, [
    {
      item_kind: "next_action",
      id: "a-d02",
      subject_type: "deal",
      subject_id: "d02",
      owner: "ops",
      owner_partner: null,
      what: "Check title",
      due_on: "2026-09-26",
      subject_name: "Demo Crestview",
      subject_ref: null,
      business_days_overdue: null,
    },
    {
      item_kind: "next_action",
      id: "a-d01",
      subject_type: "deal",
      subject_id: "d01",
      owner: "joe",
      owner_partner: "joe",
      what: "Send LOI",
      due_on: "2026-09-28",
      subject_name: "Demo Gulf Breeze",
      subject_ref: null,
      business_days_overdue: null,
    },
    {
      item_kind: "critical_date",
      id: "cd-1",
      subject_type: "deal",
      subject_id: "d01",
      owner: null,
      owner_partner: null,
      what: "inspection",
      due_on: "2026-10-09",
      subject_name: "Demo Gulf Breeze",
      subject_ref: null,
      business_days_overdue: null,
    },
  ]);

  assert.equal(joeBrief.coverage.schema, "morning-brief-coverage.v1");
  assert.equal(joeBrief.coverage.count_scope, "returned_rows_only");
  const dealsCoverage = joeBrief.coverage.required_sections.find((entry) => entry.key === "deals");
  assert.deepEqual(dealsCoverage, {
    key: "deals",
    path: "/sections/deals",
    state: "ready",
    counts: { items: 1, accounts: 1 },
    incomplete_sources: [],
  });

  const dell = makeHarness({ selfActor: "dell" });
  const dellBrief = await dell.morningBrief();
  assert.equal(dellBrief.sponsor, "dell");
  assert.equal("needs_joe" in dellBrief.sections, false);
  assert.equal("calendar" in dellBrief.sections, false);
  assert.equal(dellBrief.sections.deals?.state, "empty");
  assert.equal(dellBrief.sections.today?.state, "empty");
  assert.equal(dellBrief.sections.loops?.state, "empty");
});

test("refuses search and notification endpoints with status 503 when their outage domain is active", async () => {
  const is503 = (error: unknown) => error instanceof Error && Reflect.get(error, "status") === 503;

  const searchOut = makeHarness({ outage: "search" });
  await assert.rejects(searchOut.find({ query: "Pensacola" }), is503);
  await assert.rejects(searchOut.findAndCatchUp({ query: "Pensacola" }), is503);
  assert.equal((await searchOut.notificationFeed()).ok, true);
  assert.equal((await searchOut.notificationPreferences()).ok, true);

  const notifOut = makeHarness({ outage: "notifications" });
  await assert.rejects(notifOut.notificationFeed(), is503);
  await assert.rejects(notifOut.updatesCount(), is503);
  await assert.rejects(notifOut.notificationPreferences(), is503);
  await assert.rejects(
    notifOut.setNotificationPreference({ idempotency_key: "outage-pref", base_version: 1, device_opt_in: true }),
    is503,
  );
  assert.equal((await notifOut.find({ query: "Pensacola" })).parties.length, 5);
});
