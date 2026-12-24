import assert from "node:assert/strict";
import test from "node:test";
import {
  callPhase,
  canPrepareUpdates,
  createWeeklyCallClient,
  partnerLabel,
  sanitizeSnapshotForViewer,
  type WeeklyCallSnapshot,
} from "./client.ts";

const CALL_ID = "11111111-1111-4111-8111-111111111101";
const DEAL_JOE = "22222222-2222-4222-8222-222222222201";
const DEAL_DELL = "22222222-2222-4222-8222-222222222202";
const INPUT_ID = "33333333-3333-4333-8333-333333333301";
const EXCERPT_ID = "44444444-4444-4444-8444-444444444401";
const NOTE_ID = "55555555-5555-4555-8555-555555555501";
const UPDATE_JOE = "66666666-6666-4666-8666-666666666601";
const UPDATE_DELL = "66666666-6666-4666-8666-666666666602";
const TURN_JOE = "77777777-7777-4777-8777-777777777701";
const TURN_DELL = "77777777-7777-4777-8777-777777777702";
const CHAT = "77777777-7777-4777-8777-777777777799";
const KEY_1 = "88888888-8888-4888-8888-888888888801";
const FACT_ID = "99999999-9999-4999-8999-999999999901";
const DIGEST = "a".repeat(64);
// PostgreSQL accepts imported IDs without RFC 4122 version and variant nibbles.
const IMPORTED_CONTACT = "00000000-0000-9000-0000-000000000005";
const IMPORTED_ACTIVITY = "00000000-0000-9000-0000-000000000006";

function samplePayload(overrides: Partial<WeeklyCallSnapshot> = {}): WeeklyCallSnapshot {
  return {
    viewer: "joe",
    call: {
      id: CALL_ID,
      week_of: "2026-12-14",
      opened_by: "joe",
      started_at: "2026-12-14T15:00:00Z",
      ended_at: null,
      window_start: null,
      revision: 2,
      prepared_revision: null,
    },
    roster: [
      {
        id: DEAL_JOE,
        name: "Demo Northside Clinic",
        owner: "joe",
        phase: "negotiation",
        scope: "local",
        account_name: null,
        active: true,
        unavailable_reason: null,
        next_step: "Confirm counter terms",
        due_on: "2026-12-18",
        latest_note: { id: NOTE_ID, by: "joe", at: "2026-12-14T15:10:00Z", text: "Waiting on landlord redline." },
        notes: [{ id: NOTE_ID, by: "joe", at: "2026-12-14T15:10:00Z", text: "Waiting on landlord redline." }],
        evidence_revision: 1,
      },
      {
        id: DEAL_DELL,
        name: "Demo Oakridge Dental",
        owner: "dell",
        phase: "due_diligence",
        scope: "national_account",
        account_name: "Demo Heartland Group",
        active: true,
        unavailable_reason: null,
        next_step: "Review contractor schedule",
        due_on: "2026-12-19",
        latest_note: null,
        notes: [],
        evidence_revision: 1,
      },
    ],
    inputs: [
      {
        id: INPUT_ID,
        source_kind: "recording",
        status: "sealed",
        processing_state: "ready",
        consented_by: "joe",
        expires_at: "2026-12-21T15:00:00Z",
        label: "Monday call recording",
        failure_reason: null,
      },
    ],
    excerpts: [
      {
        id: EXCERPT_ID,
        input_id: INPUT_ID,
        start_offset: 0,
        end_offset: 48,
        start_ms: 12_000,
        end_ms: 24_000,
        paragraph: 1,
        speaker: "Joe",
        text: "Northside Clinic counter goes out before Friday.",
        status: "proposed",
        proposed_deal_id: DEAL_JOE,
        evidence: "Matches deal name Northside Clinic",
        deal_id: null,
        decided_by: null,
        note_activity_id: null,
        revision: 1,
      },
    ],
    coverage: [
      {
        deal_id: DEAL_JOE,
        owner: "joe",
        shared_evidence_count: 2,
        shared_sources: [
          {
            kind: "offer",
            label: "Counter round 2",
            at: "2026-12-13T18:00:00Z",
            status: "current",
          },
        ],
        discussed: true,
        gap: null,
        status: "ready",
        owner_preparation: {
          owner: "joe",
          candidate_facts: [
            {
              id: FACT_ID,
              summary: "Landlord counter received for Demo Northside Clinic",
              audience: "client",
              source_kind: "offer",
              source_id: DEAL_JOE,
              source_revision: "rev-2",
              confirmed: true,
            },
          ],
          copies: [
            {
              update_id: UPDATE_JOE,
              deal_id: DEAL_JOE,
              owner: "joe",
              audience: "client",
              role: "client",
              recipient_name: "Alex Rivera",
              address: "demo-client@example.test",
              turn_id: TURN_JOE,
              conversation_id: CHAT,
              work_id: null,
              draft_version: 1,
              state: "review",
              reason: null,
              basis_digest: DIGEST,
              revision: 1,
            },
          ],
        },
      },
      {
        deal_id: DEAL_DELL,
        owner: "dell",
        shared_evidence_count: 1,
        shared_sources: [],
        discussed: false,
        gap: "No verified change",
        status: "quiet",
        owner_preparation: {
          owner: "dell",
          candidate_facts: [
            {
              id: "99999999-9999-4999-8999-999999999902",
              summary: "Private Dell-only fact marker",
              audience: "vendor",
              source_kind: "email",
              source_id: DEAL_DELL,
              source_revision: "rev-1",
              confirmed: true,
            },
          ],
          copies: [
            {
              update_id: UPDATE_DELL,
              deal_id: DEAL_DELL,
              owner: "dell",
              audience: "vendor",
              role: "contractor",
              recipient_name: "Morgan Chen",
              address: "demo-contractor@example.test",
              turn_id: TURN_DELL,
              conversation_id: CHAT,
              work_id: null,
              draft_version: 1,
              state: "review",
              reason: null,
              basis_digest: DIGEST,
              revision: 1,
            },
          ],
        },
      },
    ],
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

// The Engine's shared read: Joe's own preparation only, Dell's row as coverage alone.
function wirePayload(overrides: Record<string, unknown> = {}) {
  return {
    viewer: "joe",
    call: {
      id: CALL_ID,
      week_of: "2026-12-14",
      opened_by: "joe",
      started_at: "2026-12-14T15:00:00.000Z",
      ended_at: null,
      window_start: null,
      revision: 2,
      prepared_revision: null,
    },
    roster: [
      {
        id: DEAL_JOE,
        name: "Demo Northside Clinic",
        owner: "joe",
        phase: "negotiation",
        scope: "local",
        account_name: null,
        active: true,
        next_step: "Confirm counter terms",
        due_on: "2026-12-18",
        notes: [{ id: NOTE_ID, by: "joe", at: "2026-12-14T15:10:00.000Z", text: "Waiting on landlord redline." }],
        evidence_revision: 2,
      },
      {
        id: DEAL_DELL,
        name: "Demo Oakridge Dental",
        owner: "dell",
        phase: "due_diligence",
        scope: "national_account",
        account_name: "Demo Heartland Group",
        active: false,
        next_step: null,
        due_on: null,
        notes: [],
        evidence_revision: 1,
      },
    ],
    inputs: [
      {
        id: INPUT_ID,
        source_kind: "text",
        status: "sealed",
        progress: "waiting_for_mac",
        consented_by: "dell",
        expires_at: "2026-12-21T15:00:00.000Z",
        failure: null,
      },
    ],
    excerpts: [
      {
        id: EXCERPT_ID,
        input_id: INPUT_ID,
        start_offset: 0,
        end_offset: 48,
        start_ms: null,
        end_ms: null,
        text: null,
        status: "proposed",
        proposed_deal_id: DEAL_JOE,
        deal_id: null,
        decided_by: null,
        revision: 1,
      },
    ],
    coverage: [
      {
        deal_id: DEAL_JOE,
        status: "ready",
        discussed: true,
        preparation: {
          candidate_facts: [
            {
              kind: "offer",
              source: { kind: "offer", id: DEAL_JOE, revision: "rev-2" },
              status: "countered",
            },
          ],
          copies: [
            {
              update_id: UPDATE_JOE,
              audience: "client",
              role: "client",
              recipient_name: "Alex Rivera",
              address: "demo-client@example.test",
              turn_id: TURN_JOE,
              conversation_id: CHAT,
              state: "review",
              revision: 1,
            },
          ],
        },
      },
      { deal_id: DEAL_DELL, status: "unavailable", discussed: false, preparation: null },
    ],
    ...overrides,
  };
}

type Sent = { url: string; method: string; body: unknown };

// Answers each save with a bare receipt and each read with the current wire snapshot.
function engine(answer: (sent: Sent) => Response | null = () => null) {
  const sent: Sent[] = [];
  let current = wirePayload();
  const client = createWeeklyCallClient(async (url, init) => {
    const entry = { url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null };
    sent.push(entry);
    return answer(entry) ?? (entry.method === "GET" ? jsonResponse(current) : jsonResponse({ ok: true }, 201));
  });
  return { client, sent, set: (next: ReturnType<typeof wirePayload>) => (current = next) };
}

test("readCall maps the Engine's shared read and keeps only the viewer's own preparation", async () => {
  const { client, sent } = engine();
  const snapshot = await client.readCall("2026-12-14");
  assert.ok(snapshot);
  assert.deepEqual(
    sent.map(({ url }) => url),
    ["/api/engine/weekly-calls?week_of=2026-12-14&allow_empty=1"],
  );
  const joe = snapshot.coverage.find((row) => row.deal_id === DEAL_JOE);
  const dell = snapshot.coverage.find((row) => row.deal_id === DEAL_DELL);
  assert.equal(joe?.owner_preparation?.copies[0]?.turn_id, TURN_JOE);
  assert.equal(joe?.owner, "joe");
  assert.equal(dell?.owner_preparation, null);
  assert.equal(dell?.status, "held");
  assert.equal(snapshot.roster[1]?.unavailable_reason, "No longer on the board");
  assert.equal(snapshot.roster[0]?.latest_note?.id, NOTE_ID);
  assert.equal(snapshot.inputs[0]?.processing_state, "waiting_for_mac");
  assert.equal(snapshot.inputs[0]?.label, "Pasted transcript · Dell");
  assert.match(snapshot.excerpts[0]?.text ?? "", /expired/);
});

test("sanitizeSnapshotForViewer isolates private owner preparation strictly to viewer", () => {
  const raw = samplePayload({ viewer: "dell" });
  const isolated = sanitizeSnapshotForViewer(raw, "dell");
  const joeRow = isolated.coverage.find((row) => row.deal_id === DEAL_JOE);
  const dellRow = isolated.coverage.find((row) => row.deal_id === DEAL_DELL);
  assert.equal(joeRow?.owner_preparation, null);
  assert.ok(dellRow?.owner_preparation);
  assert.equal(dellRow.owner_preparation.copies[0]?.recipient_name, "Morgan Chen");
});

test("readCall accepts a successful empty week and a legacy 404", async () => {
  const emptyClient = createWeeklyCallClient(async () => jsonResponse(null));
  assert.equal(await emptyClient.readCall("2026-12-14"), null);
});

test("readCall returns null on 404 and rejects invalid week_of or malformed body", async () => {
  const missingClient = createWeeklyCallClient(async () => new Response("", { status: 404 }));
  assert.equal(await missingClient.readCall("2026-12-14"), null);
  await assert.rejects(() => missingClient.readCall("not-a-date"), /Invalid week/);

  const badClient = createWeeklyCallClient(async () => jsonResponse({ viewer: "joe", call: {} }));
  await assert.rejects(() => badClient.readCall("2026-12-14"));
});

test("readCall keeps a request fact for an imported party and refuses a malformed one", async () => {
  const read = (party_id: string) => {
    const request = {
      kind: "request",
      source: { kind: "activity", id: IMPORTED_ACTIVITY, revision: "rev-1" },
      role: "client",
      party_id,
      due_on: null,
    };
    const payload = wirePayload();
    const [row] = payload.coverage;
    const body = { ...payload, coverage: [{ ...row, preparation: { candidate_facts: [request], copies: [] } }] };
    return createWeeklyCallClient(async () => jsonResponse(body)).readCall("2026-12-14");
  };
  const snapshot = await read(IMPORTED_CONTACT);
  assert.partialDeepStrictEqual(snapshot?.coverage[0]?.owner_preparation?.candidate_facts, [
    { summary: "request", source_id: IMPORTED_ACTIVITY },
  ]);
  await assert.rejects(read("not-a-uuid"));
});

test("startCall sends the Engine's start body and reads the call back", async () => {
  const { client, sent } = engine();
  await client.startCall({ week_of: "2026-12-14", mode: "live", idempotency_key: KEY_1 });
  await client.startCall({
    week_of: "2026-12-14",
    mode: "retrospective",
    ended_at: "2026-12-14T16:00:00Z",
    idempotency_key: KEY_1,
  });
  assert.deepEqual(
    sent.filter(({ method }) => method === "POST").map(({ body }) => body),
    [
      { week_of: "2026-12-14", idempotency_key: KEY_1 },
      { week_of: "2026-12-14", ended_at: "2026-12-14T16:00:00Z", idempotency_key: KEY_1 },
    ],
  );
  assert.equal(sent.at(-1)?.url, "/api/engine/weekly-calls?week_of=2026-12-14&allow_empty=1");
});

test("saveNote sends the deal's revision, rereads after a save and rereads on conflict", async () => {
  const { client, sent, set } = engine((entry) =>
    entry.method === "POST" && entry.body && Reflect.get(entry.body, "revision") === 1
      ? jsonResponse({ error: "version_conflict", rule: "weekly_call_deal_revision" }, 409)
      : null,
  );
  await client.readCall("2026-12-14");
  await assert.rejects(
    () => client.saveNote(CALL_ID, { deal_id: DEAL_JOE, text: "   ", revision: 2, idempotency_key: KEY_1 }),
    /Note text is required/,
  );
  set(wirePayload({ call: { ...wirePayload().call, revision: 3 } }));
  const ok = await client.saveNote(CALL_ID, {
    deal_id: DEAL_JOE,
    text: " Client approved counter terms. ",
    revision: 2,
    idempotency_key: KEY_1,
  });
  assert.equal(ok.status, "saved");
  assert.equal(ok.status === "saved" && ok.snapshot.call.revision, 3);
  assert.deepEqual(sent.at(-2)?.body, {
    deal_id: DEAL_JOE,
    text: "Client approved counter terms.",
    revision: 2,
    idempotency_key: KEY_1,
  });
  const conflict = await client.saveNote(CALL_ID, {
    deal_id: DEAL_JOE,
    text: "Conflicting local note.",
    revision: 1,
    idempotency_key: KEY_1,
  });
  assert.equal(conflict.status, "conflict");
  assert.equal(conflict.status === "conflict" && conflict.current?.call.revision, 3);
});

test("decideExcerpt validates the shared command and posts it to the excerpt", async () => {
  const { client, sent } = engine();
  await client.readCall("2026-12-14");
  const confirmed = await client.decideExcerpt(CALL_ID, EXCERPT_ID, {
    decision: "confirm",
    deal_id: DEAL_JOE,
    revision: 1,
    idempotency_key: KEY_1,
  });
  assert.equal(confirmed.status, "saved");
  assert.equal(sent[1]?.url, `/api/engine/weekly-calls/${CALL_ID}/excerpts/${EXCERPT_ID}/decision`);
  await assert.rejects(() =>
    client.decideExcerpt(CALL_ID, EXCERPT_ID, { decision: "split", at: 0, revision: 1, idempotency_key: KEY_1 }),
  );
});

test("prepareUpdates sends the confirmed typed facts, then asks Doc to draft each new copy with them, imported IDs included", async () => {
  const coverage = [
    { deal_id: DEAL_JOE, evidence_revision: 2, state: "changed", changes: 1, needs_owner: false },
    { deal_id: DEAL_DELL, evidence_revision: 1, state: "quiet", changes: 0, needs_owner: false },
  ];
  const evidence = [{ kind: "activity", id: IMPORTED_ACTIVITY, revision: "rev-2", state: "changed" }];
  const copy = (update_id: string, turn_id: string | null, state = "current") => ({
    update_id,
    contact_id: IMPORTED_CONTACT,
    revision: 2,
    turn_id,
    state,
  });
  const { client, sent } = engine(({ url }) => {
    if (url.endsWith("/prepare"))
      return jsonResponse({
        call_id: CALL_ID,
        revision: 4,
        coverage,
        preparation: [
          {
            deal_id: DEAL_JOE,
            complete: true,
            evidence,
            copies: [
              copy(UPDATE_JOE, null),
              copy(UPDATE_DELL, null),
              copy(FACT_ID, TURN_JOE),
              copy(NOTE_ID, TURN_DELL, "stale"),
            ],
          },
        ],
      });
    // One held reader refuses its draft; the other copies still go to Doc.
    if (url.endsWith("/email-compositions"))
      return jsonResponse({}, sent.filter(({ url }) => url.endsWith("/email-compositions")).length === 1 ? 409 : 202);
    return null;
  });
  const snapshot = await client.readCall("2026-12-14");
  const fact = snapshot?.coverage[0]?.owner_preparation?.candidate_facts[0];
  assert.ok(fact);
  const ended = await client.endCall(CALL_ID, { revision: 2, idempotency_key: KEY_1 });
  assert.equal(ended.status, "ended");
  const prepared = await client.prepareUpdates(CALL_ID, {
    revision: 3,
    idempotency_key: KEY_1,
    confirmed_facts: [
      { deal_id: DEAL_JOE, fact_id: fact.id },
      { deal_id: DEAL_JOE, fact_id: FACT_ID },
    ],
  });
  assert.deepEqual(prepared.status === "prepared" && prepared.unstarted, 1, "the refused copy is counted, not hidden");
  assert.deepEqual(prepared.status === "prepared" && prepared.coverage, coverage);
  assert.partialDeepStrictEqual(prepared.status === "prepared" && prepared.preparation, [
    { deal_id: DEAL_JOE, complete: true, evidence },
  ]);
  assert.deepEqual(sent.find(({ url }) => url.endsWith("/prepare"))?.body, {
    revision: 3,
    idempotency_key: KEY_1,
    facts: [
      {
        deal_id: DEAL_JOE,
        facts: [
          {
            kind: "offer",
            source: { kind: "offer", id: DEAL_JOE, revision: "rev-2" },
            status: "countered",
          },
        ],
      },
    ],
  });
  const composed = sent.flatMap(({ url, body }) =>
    url === "/api/engine/doc/email-compositions" && typeof body === "object" && body !== null ? [body] : [],
  );
  for (const body of composed) assert.match(String(Reflect.get(body, "idempotency_key")), /^[0-9a-f-]{36}$/u);
  assert.deepEqual(
    composed.map((body) => ({ ...body, idempotency_key: "key" })),
    [UPDATE_JOE, UPDATE_DELL].map((id) => ({
      idempotency_key: "key",
      target: {
        kind: "weekly_update",
        id,
        revision: 2,
        facts: [{ kind: "offer", source: { kind: "offer", id: DEAL_JOE, revision: "rev-2" }, status: "countered" }],
      },
      instruction: "Write this week's update.",
    })),
    "only current copies without a turn are drafted, and a refused one stops nothing",
  );
  assert.equal(sent.at(-1)?.method, "GET", "the screen shows the Engine's fresh read");
});

test("prepareUpdates refuses a malformed contact or evidence ID", async () => {
  const prepare = (contact_id: string, id: string) =>
    engine(({ url }) =>
      url.endsWith("/prepare")
        ? jsonResponse({
            call_id: CALL_ID,
            revision: 4,
            preparation: [
              {
                deal_id: DEAL_JOE,
                evidence: [{ kind: "activity", id, revision: "rev-2", state: "changed" }],
                copies: [{ update_id: UPDATE_JOE, contact_id, revision: 2, turn_id: null, state: "current" }],
              },
            ],
          })
        : null,
    ).client.prepareUpdates(CALL_ID, { revision: 3, idempotency_key: KEY_1, confirmed_facts: [] });
  await assert.rejects(prepare("not-a-uuid", IMPORTED_ACTIVITY));
  await assert.rejects(prepare(IMPORTED_CONTACT, "not-a-uuid"));
});

test("canPrepareUpdates blocks on open call, unfinished input, or unresolved excerpt and partnerLabel formats Joe and Dell", () => {
  assert.equal(partnerLabel("joe"), "Joe");
  assert.equal(partnerLabel("dell"), "Dell");
  assert.equal(partnerLabel(null), "Assign owner");

  const live = samplePayload();
  const firstInput = live.inputs[0];
  const firstExcerpt = live.excerpts[0];
  assert.ok(firstInput && firstExcerpt);
  assert.equal(canPrepareUpdates(live).allowed, false);

  const endedUnresolved = samplePayload({
    call: { ...live.call, ended_at: "2026-12-14T15:45:00Z", window_start: "2026-12-07T15:45:00Z" },
  });
  const blockedExcerpt = canPrepareUpdates(endedUnresolved);
  assert.equal(blockedExcerpt.allowed, false);
  assert.match(blockedExcerpt.reason ?? "", /excerpt/i);

  const endedUnfinishedInput = samplePayload({
    call: { ...live.call, ended_at: "2026-12-14T15:45:00Z", window_start: "2026-12-07T15:45:00Z" },
    inputs: [{ ...firstInput, status: "open", processing_state: "transcribing" }],
    excerpts: [],
  });
  const blockedInput = canPrepareUpdates(endedUnfinishedInput);
  assert.equal(blockedInput.allowed, false);
  assert.match(blockedInput.reason ?? "", /source|input|recording/i);

  const ready = samplePayload({
    call: { ...live.call, ended_at: "2026-12-14T15:45:00Z", window_start: "2026-12-07T15:45:00Z" },
    excerpts: [
      {
        ...firstExcerpt,
        status: "excluded",
        decided_by: "joe",
        revision: 2,
      },
    ],
  });
  assert.deepEqual(canPrepareUpdates(ready), { allowed: true, reason: null });
});

test("callPhase follows the call's end and its prepared revision", () => {
  const live = samplePayload();
  const ended = samplePayload({ call: { ...live.call, ended_at: "2026-12-14T16:00:00Z", revision: 3 } });
  assert.equal(callPhase(null), "available");
  assert.equal(callPhase(live), "together");
  assert.equal(callPhase(ended), "review");
  assert.equal(callPhase(samplePayload({ call: { ...ended.call, prepared_revision: 3 } })), "prepared");
  assert.equal(callPhase(samplePayload({ call: { ...ended.call, prepared_revision: 2 } })), "review");
});

test("excludeInput posts to /inputs/:input/exclude, rereads on success, and handles 409 conflict", async () => {
  const { client, sent, set } = engine((entry) => {
    if (entry.url.endsWith("/exclude") && entry.body && Reflect.get(entry.body, "idempotency_key") === KEY_1) {
      return jsonResponse({ ok: true, input_id: INPUT_ID, status: "excluded" }, 200);
    }
    if (entry.url.endsWith("/exclude")) {
      return jsonResponse({ error: "version_conflict", reason: "call_prepared" }, 409);
    }
    return null;
  });
  await client.readCall("2026-12-14");
  const excludedPayload = wirePayload({
    inputs: [
      {
        id: INPUT_ID,
        source_kind: "text",
        status: "excluded",
        progress: "excluded",
        consented_by: "dell",
        expires_at: "2026-12-21T15:00:00.000Z",
        failure: null,
      },
    ],
  });
  set(excludedPayload);

  const ok = await client.excludeInput(CALL_ID, INPUT_ID, KEY_1);
  assert.equal(ok.status, "excluded");
  assert.equal(ok.status === "excluded" && ok.snapshot.inputs[0]?.status, "excluded");
  const postEntry = sent.find(({ url }) => url.endsWith("/exclude"));
  assert.equal(postEntry?.url, `/api/engine/weekly-calls/${CALL_ID}/inputs/${INPUT_ID}/exclude`);
  assert.deepEqual(postEntry?.body, { idempotency_key: KEY_1 });

  const conflict = await client.excludeInput(CALL_ID, INPUT_ID, "88888888-8888-4888-8888-888888888802");
  assert.equal(conflict.status, "conflict");
  assert.equal(conflict.status === "conflict" && conflict.current?.inputs[0]?.status, "excluded");
});
