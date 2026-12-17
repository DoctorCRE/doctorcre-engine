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
const KEY_1 = "88888888-8888-4888-8888-888888888801";
const FACT_ID = "99999999-9999-4999-8999-999999999901";
const DIGEST = "a".repeat(64);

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
        candidate_deal_ids: [DEAL_JOE],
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

test("readCall parses snapshot and strips another partner's private preparation", async () => {
  const seenUrls: string[] = [];
  const client = createWeeklyCallClient(async (url) => {
    seenUrls.push(url);
    return jsonResponse(samplePayload());
  });
  const snapshot = await client.readCall("2026-12-14");
  assert.ok(snapshot);
  assert.deepEqual(seenUrls, ["/api/engine/weekly-calls?week_of=2026-12-14"]);
  const joeCoverage = snapshot.coverage.find((row) => row.deal_id === DEAL_JOE);
  const dellCoverage = snapshot.coverage.find((row) => row.deal_id === DEAL_DELL);
  assert.ok(joeCoverage?.owner_preparation);
  assert.equal(joeCoverage.owner_preparation.copies[0]?.turn_id, TURN_JOE);
  assert.equal(dellCoverage?.owner_preparation, null);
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

test("readCall returns null on 404 and rejects invalid week_of or malformed body", async () => {
  const missingClient = createWeeklyCallClient(async () => new Response("", { status: 404 }));
  assert.equal(await missingClient.readCall("2026-12-14"), null);
  await assert.rejects(() => missingClient.readCall("not-a-date"), /Invalid week/);

  const badClient = createWeeklyCallClient(async () => jsonResponse({ viewer: "joe", call: {} }));
  await assert.rejects(() => badClient.readCall("2026-12-14"));
});

test("startCall sends live or retrospective payload with idempotency key", async () => {
  const bodies: unknown[] = [];
  const client = createWeeklyCallClient(async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body ?? "{}")));
    return jsonResponse(samplePayload());
  });
  await client.startCall({ week_of: "2026-12-14", mode: "live", idempotency_key: KEY_1 });
  await client.startCall({
    week_of: "2026-12-14",
    mode: "retrospective",
    ended_at: "2026-12-14T16:00:00Z",
    idempotency_key: KEY_1,
  });
  assert.deepEqual(bodies, [
    { week_of: "2026-12-14", mode: "live", idempotency_key: KEY_1 },
    { week_of: "2026-12-14", mode: "retrospective", ended_at: "2026-12-14T16:00:00Z", idempotency_key: KEY_1 },
  ]);
});

test("saveNote handles success, blank rejection, and 409 conflict with fresh snapshot", async () => {
  let status = 200;
  let calls = 0;
  const client = createWeeklyCallClient(async () => {
    calls += 1;
    const payload = samplePayload();
    if (status === 409) {
      return jsonResponse({ error: "conflict", current: { ...payload, call: { ...payload.call, revision: 3 } } }, 409);
    }
    return jsonResponse(payload, 200);
  });

  await assert.rejects(
    () =>
      client.saveNote(CALL_ID, {
        deal_id: DEAL_JOE,
        text: "   ",
        revision: 2,
        idempotency_key: KEY_1,
      }),
    /Note text is required/,
  );
  assert.equal(calls, 0);

  const ok = await client.saveNote(CALL_ID, {
    deal_id: DEAL_JOE,
    text: "Client approved counter terms.",
    revision: 2,
    idempotency_key: KEY_1,
  });
  assert.equal(ok.status, "saved");
  assert.equal(ok.snapshot.call.revision, 2);

  status = 409;
  const conflict = await client.saveNote(CALL_ID, {
    deal_id: DEAL_JOE,
    text: "Conflicting local note.",
    revision: 2,
    idempotency_key: KEY_1,
  });
  assert.equal(conflict.status, "conflict");
  assert.equal(conflict.current?.call.revision, 3);
  assert.equal(conflict.current?.coverage.find((row) => row.deal_id === DEAL_DELL)?.owner_preparation, null);
});

test("decideExcerpt validates discriminated command via shared schema and handles conflict", async () => {
  const requests: { url: string; body: unknown }[] = [];
  let mode: "ok" | "conflict" = "ok";
  const client = createWeeklyCallClient(async (url, init) => {
    requests.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
    if (mode === "conflict") return jsonResponse({ error: "conflict", current: samplePayload() }, 409);
    return jsonResponse(samplePayload());
  });

  const confirmed = await client.decideExcerpt(CALL_ID, EXCERPT_ID, {
    decision: "confirm",
    deal_id: DEAL_JOE,
    revision: 1,
    idempotency_key: KEY_1,
  });
  assert.equal(confirmed.status, "saved");
  assert.equal(requests[0]?.url, `/api/engine/weekly-calls/${CALL_ID}/excerpts/${EXCERPT_ID}/decision`);

  await assert.rejects(() =>
    client.decideExcerpt(CALL_ID, EXCERPT_ID, {
      decision: "split",
      at: 0,
      revision: 1,
      idempotency_key: KEY_1,
    }),
  );

  mode = "conflict";
  const conflict = await client.decideExcerpt(CALL_ID, EXCERPT_ID, {
    decision: "exclude",
    revision: 1,
    idempotency_key: KEY_1,
  });
  assert.equal(conflict.status, "conflict");
});

test("endCall and prepareUpdates send expected payloads and parse phase transitions", async () => {
  const base = samplePayload();
  const firstExcerpt = base.excerpts[0];
  assert.ok(firstExcerpt);
  const endedSnapshot = samplePayload({
    call: {
      id: CALL_ID,
      week_of: "2026-12-14",
      opened_by: "joe",
      started_at: "2026-12-14T15:00:00Z",
      ended_at: "2026-12-14T15:45:00Z",
      window_start: "2026-12-07T15:45:00Z",
      revision: 3,
      prepared_revision: null,
    },
    excerpts: [
      {
        ...firstExcerpt,
        status: "filed",
        deal_id: DEAL_JOE,
        decided_by: "joe",
        note_activity_id: NOTE_ID,
        revision: 2,
      },
    ],
  });
  const preparedSnapshot: WeeklyCallSnapshot = {
    ...endedSnapshot,
    call: { ...endedSnapshot.call, revision: 4, prepared_revision: 4 },
  };
  const client = createWeeklyCallClient(async (url) => {
    if (url.endsWith("/end")) return jsonResponse(endedSnapshot);
    if (url.endsWith("/prepare")) return jsonResponse(preparedSnapshot);
    return new Response("", { status: 404 });
  });

  assert.equal(callPhase(null), "available");
  assert.equal(callPhase(samplePayload()), "together");
  assert.equal(callPhase(endedSnapshot), "review");
  assert.equal(callPhase(preparedSnapshot), "prepared");

  const ended = await client.endCall(CALL_ID, { revision: 2, idempotency_key: KEY_1 });
  assert.equal(ended.status, "ended");
  assert.equal(callPhase(ended.snapshot), "review");

  const prepared = await client.prepareUpdates(CALL_ID, {
    revision: 3,
    idempotency_key: KEY_1,
    confirmed_facts: [{ deal_id: DEAL_JOE, fact_id: FACT_ID }],
  });
  assert.equal(prepared.status, "prepared");
  assert.equal(callPhase(prepared.snapshot), "prepared");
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
