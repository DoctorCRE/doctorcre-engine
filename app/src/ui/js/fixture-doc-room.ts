type DocGrant = {
  grantee_actor: string;
  granted_at: string;
  granted_by_actor: string;
  revoked_at: string | null;
};

type DocTurn = {
  sequence: number;
  role: string;
  body: string;
  msg_id: string;
  origin_channel: string;
  origin_actor: string;
  at: string;
  answer_blocks?: unknown[];
};

type DocConversationRow = {
  id: string;
  title: string;
  pinned_at: string | null;
  archived_at: string | null;
  version: number;
  created_by: string;
  visibility: "shared" | "private";
  turns: DocTurn[];
  grants: DocGrant[];
};

type FixtureDocRoomDeps = {
  selfActor: string;
  partnerActor: string;
  seedSelfActor: string;
  refuse: (verb: string, code: string, extra?: Record<string, unknown>, status?: number) => never;
  refuseIfOutage: (read: string, verb: string) => void;
  nowIso: () => string;
  withIdem: <T>(key: string | null | undefined, fn: () => T) => T;
};

const VERSION_CONFLICT = "version_conflict";
const DOC_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SESSION_WITH_DISPATCH = "55555555-5555-4555-8555-555555555555";
const DOC_PRIVATE = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c01";
const DOC_SHARED = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c02";
const DOC_REVOKED = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c03";
const DOC_SHARED_NO_GRANT = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c04";
const docPrivateTurn1Body = "Demo: the survey window and the demo tenant improvement allowance are both unresolved.";

function empty<T = unknown>(): T[] {
  return [];
}

function nullable<T>(value: T | null = null): T | null {
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseAfterCursor(cursor: string): { after?: string } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(atob(cursor));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  return typeof parsed.after === "string" ? { after: parsed.after } : {};
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  return Math.min(max, Math.max(min, typeof value === "number" && Number.isInteger(value) ? value : fallback));
}

function resolveCursorOffset<T>(
  items: readonly T[],
  cursor: string | null | undefined,
  getId: (item: T) => string,
  onInvalid: () => never,
): number {
  if (cursor === null || cursor === undefined || cursor === "") return 0;
  const decoded = parseAfterCursor(String(cursor));
  const at = decoded ? items.findIndex((row) => getId(row) === decoded.after) : -1;
  if (!decoded || at < 0) return onInvalid();
  return at + 1;
}

const DISPATCH_WITH_EVENTS = {
  ok: true,
  session_id: "55555555-5555-4555-8555-555555555555",
  parent_session_id: "11111111-1111-4111-8111-111111111111",
  permission_filtered: false,
  total_seen: 4,
  total_returned: 4,
  more: true,
  next_cursor: "synthetic-cursor-2",
  received: "2026-09-18T12:02:00+00:00",
  acknowledged: "2026-09-18T12:03:00+00:00",
  stage_unavailable_reason: null,
  events: [
    {
      event_id: "ev-2",
      at: "2026-09-18T12:05:00+00:00",
      stage: "acted",
      stage_evidence: "a room turn recorded the seat acting on the dispatch",
      rationale: "the builder seat took the slice",
      from_seat: "orchestrator",
      to_seat: "builder",
      sponsor: "joe",
      room_id: "model-room",
      session_id: "55555555-5555-4555-8555-555555555555",
      parent_session_id: "11111111-1111-4111-8111-111111111111",
      attempt_ref: "WR-000117#3",
      superseded_by: null,
      work_request_ref: "WR-000117",
      link_source: null,
      dispatch_ref: null,
      stage_unavailable_reason: null,
    },
    {
      event_id: "ack-2",
      at: "2026-09-18T12:03:00+00:00",
      stage: "acknowledged",
      stage_evidence: "public.room_dispatch_ack id 12 for dispatch_ref 99999999-9999-4999-8999-999999999999",
      rationale: "the builder accepted the bounded assignment",
      from_seat: "orchestrator",
      to_seat: "builder",
      sponsor: "joe",
      room_id: "model-room",
      session_id: "55555555-5555-4555-8555-555555555555",
      parent_session_id: "11111111-1111-4111-8111-111111111111",
      attempt_ref: "WR-000117#3",
      superseded_by: null,
      work_request_ref: "WR-000117",
      link_source: "proved",
      dispatch_ref: "99999999-9999-4999-8999-999999999999",
      stage_unavailable_reason: null,
    },
    {
      event_id: "ack-1",
      at: "2026-09-18T12:02:00+00:00",
      stage: "received",
      stage_evidence: "public.room_dispatch_ack id 11 for dispatch_ref 99999999-9999-4999-8999-999999999999",
      rationale: "the builder desk received the assignment",
      from_seat: "orchestrator",
      to_seat: "builder",
      sponsor: "joe",
      room_id: "model-room",
      session_id: "55555555-5555-4555-8555-555555555555",
      parent_session_id: "11111111-1111-4111-8111-111111111111",
      attempt_ref: "WR-000117#3",
      superseded_by: null,
      work_request_ref: "WR-000117",
      link_source: "proved",
      dispatch_ref: "99999999-9999-4999-8999-999999999999",
      stage_unavailable_reason: null,
    },
    {
      event_id: "ev-1",
      at: "2026-09-18T12:00:00+00:00",
      stage: "sent",
      stage_evidence: "a room turn recorded the dispatch leaving the orchestrator",
      rationale: null,
      from_seat: "orchestrator",
      to_seat: null,
      sponsor: null,
      room_id: null,
      session_id: "55555555-5555-4555-8555-555555555555",
      parent_session_id: null,
      attempt_ref: null,
      superseded_by: "ev-2",
      work_request_ref: "WR-000117",
      link_source: "proved",
      dispatch_ref: "99999999-9999-4999-8999-999999999999",
      stage_unavailable_reason: null,
    },
  ],
};

// Production cannot distinguish an unknown id from a session with no visible dispatch events.
const dispatchNoSpine = (sessionId: string) => ({
  ok: true,
  session_id: sessionId,
  parent_session_id: null,
  permission_filtered: false,
  total_seen: 0,
  total_returned: 0,
  more: false,
  next_cursor: null,
  received: null,
  acknowledged: null,
  stage_unavailable_reason: null,
  events: empty<(typeof DISPATCH_WITH_EVENTS.events)[number]>(),
});

const OUTCOME_CARD_ROWS = [
  {
    card_id: "card:doc-outcome:1",
    requested_outcome: "Confirm the LOI redline is ready for Joe's review",
    intent_kind: "recommendation",
    work_request_ref: "WR-000140",
    owner: "joe",
    controlled_phase: "in_progress",
    source_freshness: {
      state: "fresh",
      observed_at: "2026-09-23T15:00:00+00:00",
      source_ref: "work-request:WR-000140",
    },
    routing_state: "active",
    state_evidence: { observed_at: "2026-09-23T15:00:00+00:00", routing_source: "canonical_work_request" },
    job_id: { value: "job:1001", unavailable_reason: null },
    attempt_id: { value: "job-attempt:1001-1", unavailable_reason: null },
    canonical_session_id: { value: "66666666-6666-4666-8666-666666666666", unavailable_reason: null },
    native_task_id: { value: null, unavailable_reason: "no_authoritative_native_task_join" },
    next_check: { available: true, value: "2026-09-25T17:00:00+00:00", unavailable_reason: null },
    result: { available: false, value: null, unavailable_reason: "no_accepted_outcome" },
    session_entry: {
      available: false,
      target: null,
      capability: null,
      unavailable_reason: "host_available_but_native_task_unbound",
      fallback: { kind: "copy_session_id", value: "66666666-6666-4666-8666-666666666666" },
      auto_launch: false,
    },
  },
  {
    card_id: "card:doc-outcome:2",
    requested_outcome: "Submit the survey window follow-up",
    intent_kind: "submission",
    work_request_ref: "WR-000141",
    owner: "dell",
    controlled_phase: "claimed",
    source_freshness: {
      state: "fresh",
      observed_at: "2026-09-23T14:40:00+00:00",
      source_ref: "work-request:WR-000141",
    },
    routing_state: "queued",
    state_evidence: { observed_at: "2026-09-23T14:40:00+00:00", routing_source: "canonical_work_request" },
    job_id: { value: "job:1002", unavailable_reason: null },
    attempt_id: { value: null, unavailable_reason: "no_authoritative_attempt_join" },
    canonical_session_id: { value: null, unavailable_reason: null },
    native_task_id: { value: null, unavailable_reason: "no_authoritative_native_task_join" },
    next_check: { available: false, value: null, unavailable_reason: "no_proved_next_check" },
    result: { available: false, value: null, unavailable_reason: "no_accepted_outcome" },
    session_entry: {
      available: false,
      target: null,
      capability: null,
      unavailable_reason: "session_relation_unavailable",
      fallback: null,
      auto_launch: false,
    },
  },
  {
    card_id: "card:doc-outcome:3",
    requested_outcome: "Review the demo update",
    intent_kind: "submission",
    work_request_ref: "WR-000142",
    owner: "joe",
    controlled_phase: "confirmed_closed",
    source_freshness: {
      state: "stale",
      observed_at: "2026-09-20T09:00:00+00:00",
      source_ref: "work-request:WR-000142",
    },
    routing_state: "verified",
    state_evidence: { observed_at: "2026-09-20T09:00:00+00:00", routing_source: "canonical_work_request" },
    job_id: { value: "job:1003", unavailable_reason: null },
    attempt_id: { value: "job-attempt:1003-2", unavailable_reason: null },
    canonical_session_id: { value: "77777777-7777-4777-8777-777777777777", unavailable_reason: null },
    native_task_id: { value: null, unavailable_reason: "no_authoritative_native_task_join" },
    next_check: { available: false, value: null, unavailable_reason: "no_proved_next_check" },
    result: { available: true, value: "Receipt reconciled; migration record closed", unavailable_reason: null },
    session_entry: {
      available: false,
      target: null,
      capability: null,
      unavailable_reason: "host_unavailable",
      fallback: { kind: "copy_session_id", value: "77777777-7777-4777-8777-777777777777" },
      auto_launch: false,
    },
  },
  {
    card_id: "card:doc-outcome:4",
    requested_outcome: "Draft the vendor merge proposal",
    intent_kind: "recommendation",
    work_request_ref: "WR-000143",
    owner: null,
    controlled_phase: "blocked",
    source_freshness: {
      state: "stale",
      observed_at: "2026-09-18T09:00:00+00:00",
      source_ref: "work-request:WR-000143",
    },
    routing_state: "failed",
    state_evidence: { observed_at: "2026-09-18T09:00:00+00:00", routing_source: "canonical_work_request" },
    job_id: { value: "job:1004", unavailable_reason: null },
    attempt_id: { value: "job-attempt:1004-1", unavailable_reason: null },
    canonical_session_id: { value: null, unavailable_reason: null },
    native_task_id: { value: null, unavailable_reason: "no_authoritative_native_task_join" },
    next_check: { available: false, value: null, unavailable_reason: "no_proved_next_check" },
    result: { available: false, value: null, unavailable_reason: "no_accepted_outcome" },
    session_entry: {
      available: false,
      target: null,
      capability: null,
      unavailable_reason: "session_relation_unavailable",
      fallback: null,
      auto_launch: false,
    },
  },
];

// C12 mirrors four queue events and five room turns, including null source_seq and JSON STATUS bodies.
const QUEUE_EVENTS = [
  {
    v: 1,
    board: "carr-build",
    event_id: 1302,
    event: "created",
    task_id: "t_185f2c38",
    card: {
      title: "Fresh independent review of PR 832 exact corrected head",
      target: "deepseek",
      effective_model: "DeepSeek",
      status: "ready",
      priority: "P1",
      cap: "read",
      updated_at: "2026-09-01T04:08:15Z",
      source_seq: 9166,
    },
    summary: "Fresh independent review of PR 832 exact corrected head created.",
    projected_at: "2026-09-01T04:08:15Z",
  },
  {
    v: 1,
    board: "carr-build",
    event_id: 1301,
    event: "blocked",
    task_id: "t_4f0bead4",
    card: {
      title: "Repair cross-surface context handoff enforcement",
      target: "claude",
      effective_model: "claude",
      status: "blocked",
      priority: "P1",
      cap: "repo-write",
      updated_at: "2026-09-01T02:09:54Z",
      source_seq: 9001,
    },
    summary: "Repair cross-surface context handoff enforcement is blocked.",
    projected_at: "2026-09-01T02:09:54Z",
  },
  {
    v: 1,
    board: "carr-build",
    event_id: 1297,
    event: "review_requested",
    task_id: "t_a80efc8b",
    card: {
      title: "Fresh independent Opus 5 High review",
      target: "claude-desktop",
      effective_model: { id: "claude-opus-5-high", host: "desktop" },
      status: "review",
      priority: "P2",
      cap: "read",
      updated_at: "2026-08-31T22:41:10Z",
      source_seq: 8529,
    },
    summary: "Fresh independent Opus 5 High review is awaiting review.",
    projected_at: "2026-08-31T22:41:10Z",
  },
  {
    v: 1,
    board: "carr-build",
    event_id: 1290,
    event: "blocked",
    task_id: "t_3ca30a9e",
    card: {
      title: "Reconcile the production source of truth",
      target: "claude-desktop",
      effective_model: "Claude Opus 5 High (background to Desktop)",
      status: "blocked",
      priority: "P1",
      cap: "read",
      updated_at: "2026-08-30T18:02:00Z",
      source_seq: null,
    },
    summary: "Reconcile the production source of truth is blocked.",
    projected_at: "2026-08-30T18:02:00Z",
  },
];

const ROOM_TURNS = [
  {
    seq: "6446",
    room_id: "model-room",
    at: "2026-08-28T13:48:34.449372+00:00",
    sponsor: "joe",
    seat: "sol",
    kind: "system",
    msg_id: "m-6446",
    origin_channel: "mcp",
    origin_actor: "codex",
    body: '{"event":"STATUS","task_id":"A01","exact_revision":"local-main:eb00add0"}',
  },
  {
    seq: "6461",
    room_id: "model-room",
    at: "2026-08-29T09:12:01.000000+00:00",
    sponsor: "joe",
    seat: "sol",
    kind: "system",
    msg_id: "m-6461",
    origin_channel: "mcp",
    origin_actor: "joe-local",
    body: "The reconciliation packet is registered and waiting on review.",
  },
  {
    seq: "6467",
    room_id: "model-room",
    at: "2026-08-30T11:40:22.000000+00:00",
    sponsor: "joe",
    seat: "hermes",
    kind: "turn",
    msg_id: "m-6467",
    origin_channel: "mcp",
    origin_actor: "joe-local",
    body: "Routing the review to the seat that already holds the branch.",
  },
  {
    seq: "6468",
    room_id: "model-room",
    at: "2026-08-30T11:55:09.000000+00:00",
    sponsor: "joe",
    seat: "sol",
    kind: "system",
    msg_id: "m-6468",
    origin_channel: "mcp",
    origin_actor: "joe-local",
    body: "Acknowledged in prose only; no acknowledgement column exists behind this.",
  },
  {
    seq: "6475",
    room_id: "model-room",
    at: "2026-09-01T04:08:19.914333+00:00",
    sponsor: "joe",
    seat: "sol",
    kind: "system",
    msg_id: "m-6475",
    origin_channel: "mcp",
    origin_actor: "joe-local",
    body: "The queue projection was last written here.",
  },
];

const docTurn = (sequence: number, role: string, body: string, at: string): DocTurn => ({
  sequence,
  role,
  body,
  msg_id: `demo-msg-${String(sequence).padStart(2, "0")}`,
  origin_channel: "app",
  origin_actor: role === "assistant" ? "doc" : "joe",
  at,
});

const docConversation = (row: {
  id: string;
  title: string;
  pinned_at?: string | null;
  archived_at?: string | null;
  version: number;
  created_by: string;
  visibility?: string;
  turns: DocTurn[];
  grants?: DocGrant[];
}): DocConversationRow => ({
  id: row.id,
  title: row.title,
  pinned_at: row.pinned_at || null,
  archived_at: row.archived_at || null,
  version: row.version,
  created_by: row.created_by,
  // Visibility is stored independently of grants. Shared creation has zero grants (0523:75-78).
  visibility: row.visibility === "shared" ? "shared" : "private",
  turns: row.turns,
  grants: row.grants || [],
});

const docLiveGrants = (row: DocConversationRow) => row.grants.filter((grant) => !grant.revoked_at);

// 0523:196-201: a revoke recomputes the column from what is left unrevoked.
const docRecomputeVisibility = (row: DocConversationRow) => {
  row.visibility = docLiveGrants(row).length ? "shared" : "private";
  return row.visibility;
};

const docVisibleTo = (row: DocConversationRow | null | undefined, actor: string) =>
  Boolean(row) &&
  (row?.created_by === actor || (row ? docLiveGrants(row).some((grant) => grant.grantee_actor === actor) : false));

function sortConversations(rows: readonly DocConversationRow[]): DocConversationRow[] {
  const updatedAt = (row: DocConversationRow) => row.turns.at(-1)?.at ?? "";
  return [...rows].sort((a, b) => {
    if (Boolean(a.pinned_at) !== Boolean(b.pinned_at)) return a.pinned_at ? -1 : 1;
    const byClock = String(updatedAt(b)).localeCompare(String(updatedAt(a)));
    return byClock !== 0 ? byClock : String(a.id).localeCompare(String(b.id));
  });
}

function seedDocConversations(partnerActor: string): Map<string, DocConversationRow> {
  return new Map<string, DocConversationRow>([
    [
      DOC_PRIVATE,
      docConversation({
        id: DOC_PRIVATE,
        title: "Demo — Gulf Breeze LOI and the survey window",
        version: 3,
        created_by: "joe",
        visibility: "private",
        turns: [
          docTurn(
            0,
            "human",
            "Demo: what is still open on the Gulf Breeze letter of intent?",
            "2026-09-10T13:05:00.000Z",
          ),
          {
            ...docTurn(1, "assistant", docPrivateTurn1Body, "2026-09-10T13:05:30.000Z"),
            answer_blocks: [
              {
                type: "table.v1",
                id: "comps",
                columns: [
                  { key: "deal", label: "Deal", type: "text" },
                  { key: "rent", label: "Proposed rent ($/SF/year)", type: "number" },
                ],
                rows: [
                  {
                    deal: { value: "Demo Gulf Breeze" },
                    rent: { value: 24, source: { record_id: "11111111-1111-4111-8111-111111111111" } },
                  },
                  {
                    deal: { value: "Demo Crestview" },
                    rent: { value: 0, source: { fact_id: "22222222-2222-4222-8222-222222222222", version: 1 } },
                  },
                ],
              },
            ],
          },
          docTurn(2, "human", "Demo: when does the survey window close?", "2026-09-10T13:07:00.000Z"),
          docTurn(
            3,
            "assistant",
            "Demo: the demo window closes thirty days after the demo effective date.",
            "2026-09-10T13:07:20.000Z",
          ),
          docTurn(
            4,
            "human",
            "Demo: the counterparty pasted <script>alert(1)</script> into the demo portal.",
            "2026-09-10T13:09:00.000Z",
          ),
          docTurn(
            5,
            "assistant",
            'Demo: recorded verbatim, including "><img onerror=alert(2) src=x>, and never executed.',
            "2026-09-10T13:09:40.000Z",
          ),
          docTurn(6, "human", "Demo: keep this one private for now.", "2026-09-10T13:12:00.000Z"),
        ],
        grants: [],
      }),
    ],
    [
      DOC_SHARED,
      docConversation({
        id: DOC_SHARED,
        title: "Demo — Crestview derm site search",
        version: 2,
        created_by: "joe",
        visibility: "shared",
        pinned_at: "2026-09-11T09:00:00.000Z",
        turns: [
          docTurn(
            0,
            "human",
            "Demo: which Crestview demo suites are still on the short list?",
            "2026-09-11T08:40:00.000Z",
          ),
          docTurn(
            1,
            "assistant",
            "Demo: three demo suites remain, and one demo landlord has not answered.",
            "2026-09-11T08:40:25.000Z",
          ),
          docTurn(2, "human", "Demo: share this one so the demo partner can read it.", "2026-09-11T08:45:00.000Z"),
          docTurn(
            3,
            "assistant",
            "Demo: sharing is a record-layer grant, and it is revocable.",
            "2026-09-11T08:45:30.000Z",
          ),
        ],
        grants: [
          {
            grantee_actor: partnerActor,
            granted_at: "2026-09-11T08:46:00.000Z",
            granted_by_actor: "joe",
            revoked_at: null,
          },
        ],
      }),
    ],
    [
      DOC_REVOKED,
      docConversation({
        id: DOC_REVOKED,
        title: "Demo — Coastal survey follow-up",
        version: 4,
        created_by: "joe",
        visibility: "private",
        archived_at: "2026-09-12T17:00:00.000Z",
        turns: [
          docTurn(0, "human", "Demo: has the demo surveyor answered yet?", "2026-09-12T15:10:00.000Z"),
          docTurn(1, "assistant", "Demo: no demo answer since Monday.", "2026-09-12T15:10:30.000Z"),
          docTurn(2, "human", "Demo: put it away, and take the demo partner back off it.", "2026-09-12T16:55:00.000Z"),
        ],
        grants: [
          {
            grantee_actor: partnerActor,
            granted_at: "2026-09-12T15:20:00.000Z",
            granted_by_actor: "joe",
            revoked_at: "2026-09-12T16:58:00.000Z",
          },
        ],
      }),
    ],
    // Shared creation inserts no grants; creator-or-unrevoked-grant still gates reads (0520:186-189).
    [
      DOC_SHARED_NO_GRANT,
      docConversation({
        id: DOC_SHARED_NO_GRANT,
        title: "Demo — Navarre imaging suite, shared at birth",
        version: 1,
        created_by: "joe",
        visibility: "shared",
        turns: [
          docTurn(
            0,
            "human",
            "Demo: start this one shared so I do not forget to share it.",
            "2026-09-13T10:00:00.000Z",
          ),
          docTurn(
            1,
            "assistant",
            "Demo: the header says shared; nobody holds a grant until you issue one.",
            "2026-09-13T10:00:20.000Z",
          ),
        ],
        grants: [],
      }),
    ],
  ]);
}

export function createFixtureDocRoom(deps: FixtureDocRoomDeps) {
  const { selfActor, partnerActor, seedSelfActor, refuseIfOutage, nowIso, withIdem } = deps;
  function refuse(verb: string, code: string, extra?: Record<string, unknown>, status?: number): never {
    return deps.refuse(verb, code, extra, status);
  }
  const DOC_ACTORS = [seedSelfActor, partnerActor];
  const docConversations = seedDocConversations(partnerActor);
  // Mirrors ops.doc_conversation_title_revision, written on rename and projected by no verb.
  const docTitleRevisions: { conversation_id: string; title: string; version: number; recorded_at: string }[] = [];
  const docIdemArgs = new Map<string, string>();
  const docVisibleCount = (actor: string) =>
    [...docConversations.values()].filter((row) => docVisibleTo(row, actor)).length;

  // Envelope key check fires before the verb; reusing a spent key with different arguments refuses key_reuse.
  function docGuardKey(verb: string, key: string | null | undefined, args: Record<string, unknown>) {
    if (!key) refuse(verb, "missing_idempotency_key");
    const signature = JSON.stringify({ verb, args, actor: selfActor });
    const seen = docIdemArgs.get(key);
    if (seen && seen !== signature) refuse(verb, "key_reuse", { idempotency_key: key });
    docIdemArgs.set(key, signature);
  }

  function requireDocTitle(verb: string, title: string | undefined): string {
    const name = String(title ?? "").trim();
    if (name.length < 1 || name.length > 200) refuse(verb, "doc_conversation_title_invalid", { title });
    return name;
  }

  function requireOwnedRow(verb: string, id: string): DocConversationRow {
    const row = docConversations.get(id);
    if (!row || !docVisibleTo(row, selfActor)) refuse(verb, "doc_conversation_not_found");
    // Check creator before version or grant checks so non-creator writes leave the row untouched.
    if (row.created_by !== selfActor) refuse(verb, "doc_conversation_creator_only", { conversation_id: id });
    return row;
  }

  return {
    async codexSessions() {
      refuseIfOutage("sessions", "list-my-codex-sessions");
      // Captured session-identity rows are not first-hand native checkpoints.
      return { ok: true, sessions: empty() };
    },

    async dispatchHistory({
      session_id,
      cursor = null,
      limit = null,
    }: {
      session_id?: string;
      cursor?: string | null;
      limit?: number | null;
    } = {}) {
      refuseIfOutage("sessions", "read-dispatch-history");
      void cursor;
      void limit;
      if (session_id === SESSION_WITH_DISPATCH) {
        return structuredClone(DISPATCH_WITH_EVENTS);
      }
      return dispatchNoSpine(String(session_id));
    },

    // Preserve stale projected_at and live:false. model-room has no projection, matching the producer.
    async roomQueue({ room = "partner-line" }: { room?: string } = {}) {
      refuseIfOutage("model_room", "read-room-queue");
      if (room !== "partner-line") {
        return {
          ok: true,
          room: String(room),
          events: empty<(typeof QUEUE_EVENTS)[number]>(),
          projected_at: nullable<string>(),
          live: false,
        };
      }
      return {
        ok: true,
        room: "partner-line",
        events: structuredClone(QUEUE_EVENTS),
        projected_at: nullable<string>("2026-09-01T04:08:19.914333+00:00"),
        live: false,
      };
    },

    async roomTurns({
      room = "model-room",
      after_seq = null,
      limit = null,
    }: {
      room?: string;
      after_seq?: string | number | null;
      limit?: number | null;
    } = {}) {
      refuseIfOutage("model_room", "read-room");
      void after_seq;
      const capped = typeof limit === "number" && Number.isInteger(limit) && limit >= 1 && limit <= 200 ? limit : 50;
      const turns = ROOM_TURNS.slice(0, capped).map((turn) => ({ ...turn }));
      const lastTurn = turns.at(-1);
      return {
        ok: true,
        room: String(room),
        turns,
        // The producer serializes bigint sequences as strings.
        latest_seq: lastTurn ? String(lastTurn.seq) : "0",
        more: turns.length === capped,
      };
    },

    // Read misses share one refusal. Rename checks creator before version. Create uses the idempotency key as ID.
    async readDocConversation(
      {
        conversation_id,
        after_sequence = null,
        limit = 50,
      }: { conversation_id?: string | null; after_sequence?: number | null; limit?: number | null } = {},
      _options?: { signal?: AbortSignal },
    ) {
      refuseIfOutage("conversations", "read-doc-conversation");
      const id = String(conversation_id || "");
      const row = DOC_UUID.test(id) ? docConversations.get(id) : null;
      if (!row || !docVisibleTo(row, selfActor)) refuse("read-doc-conversation", "doc_conversation_not_found");
      // Match 0520:181-198 clamps and inclusive sequence >= after_sequence paging.
      const capped = clampInt(limit, 1, 200, 200);
      const after = Math.max(
        0,
        typeof after_sequence === "number" && Number.isInteger(after_sequence) ? after_sequence : 0,
      );
      const eligible = row.turns.filter((turn) => turn.sequence >= after);
      const page = eligible.slice(0, capped);
      const lastTurn = row.turns.at(-1);
      return {
        ok: true,
        identity: {
          id: row.id,
          title: row.title,
          visibility: row.visibility,
          pinned_at: row.pinned_at,
          archived_at: row.archived_at,
          version: row.version,
          created_by: row.created_by,
        },
        turns: page.map((turn) => ({ ...turn })),
        latest_sequence: lastTurn ? lastTurn.sequence : -1,
        // 0520:202-204 verbatim: exists sequence >= v_after + count(returned).
        more: row.turns.some((turn) => turn.sequence >= after + page.length),
        effective_grants: docLiveGrants(row).map((grant) => ({
          grantee_actor: grant.grantee_actor,
          granted_at: grant.granted_at,
          granted_by_actor: grant.granted_by_actor,
        })),
        visible_conversation_count: docVisibleCount(selfActor),
      };
    },

    async listDocConversations(
      {
        cursor = null,
        limit = null,
        include_archived = null,
      }: { cursor?: string | null; limit?: number | null; include_archived?: boolean | null } = {},
      _options?: { signal?: AbortSignal },
    ) {
      refuseIfOutage("conversations", "list-doc-conversations");
      const capped = clampInt(limit, 1, 100, 25);
      const visible = [...docConversations.values()].filter((row) => docVisibleTo(row, selfActor));
      const eligible = include_archived === true ? visible : visible.filter((row) => !row.archived_at);
      const ordered = sortConversations(eligible);
      const offset = resolveCursorOffset(
        ordered,
        cursor,
        (row) => row.id,
        () => refuse("list-doc-conversations", "doc_conversation_cursor_invalid", { cursor }),
      );
      const page = ordered.slice(offset, offset + capped);
      const more = offset + page.length < ordered.length;
      const lastPage = page.at(-1);
      return {
        ok: true,
        conversations: page.map((row) => {
          const last = row.turns.at(-1);
          return {
            id: row.id,
            title: row.title,
            visibility: row.visibility,
            pinned_at: row.pinned_at,
            archived_at: row.archived_at,
            version: row.version,
            created_by: row.created_by,
            latest_sequence: last ? last.sequence : -1,
            latest_turn_at: last ? last.at : null,
          };
        }),
        more,
        next_cursor: more && lastPage ? btoa(JSON.stringify({ after: lastPage.id })) : null,
        visible_conversation_count: docVisibleCount(selfActor),
      };
    },

    // Read-only, server-scoped cards. session_entry.auto_launch always remains false.
    async docOutcomeCards({ cursor = null, limit = null }: { cursor?: string | null; limit?: number | null } = {}) {
      refuseIfOutage("doc_outcome_cards", "read-doc-outcome-cards");
      const capped = clampInt(limit, 1, 50, 25);
      const offset = resolveCursorOffset(
        OUTCOME_CARD_ROWS,
        cursor,
        (row) => row.card_id,
        () => refuse("read-doc-outcome-cards", "doc_outcome_cursor_invalid", { cursor }),
      );
      const page = OUTCOME_CARD_ROWS.slice(offset, offset + capped);
      const more = offset + page.length < OUTCOME_CARD_ROWS.length;
      const lastCard = page.at(-1);
      return {
        ok: true,
        schema_version: "doc-outcome-cards.v2",
        as_of: nowIso(),
        correlation_version: "sha256:fixture-doc-outcome-cards",
        more,
        next_cursor: more && lastCard ? btoa(JSON.stringify({ after: lastCard.card_id })) : null,
        cards: page.map((row) => structuredClone(row)),
      };
    },

    async createDocConversation({
      idempotency_key,
      title,
      visibility = "private",
    }: {
      idempotency_key?: string;
      title?: string;
      visibility?: string;
    } = {}) {
      docGuardKey("create-doc-conversation", idempotency_key, { title, visibility });
      return withIdem(idempotency_key, () => {
        const key = String(idempotency_key || "");
        if (!DOC_UUID.test(key)) {
          refuse("create-doc-conversation", "doc_conversation_idempotency_key_invalid", { idempotency_key });
        }
        const name = requireDocTitle("create-doc-conversation", title);
        if (visibility !== undefined && visibility !== "private" && visibility !== "shared") {
          refuse("create-doc-conversation", "doc_conversation_visibility_invalid", { visibility });
        }
        const shared = visibility === "shared";
        // Shared creation inserts only a header (0523:75-78), never a grant.
        // Reads still require creator-or-unrevoked-grant (0520:186-189). The idempotency key is the row ID.
        docConversations.set(
          key,
          docConversation({
            id: key,
            title: name,
            version: 1,
            created_by: selfActor,
            turns: [],
            visibility: shared ? "shared" : "private",
            grants: [],
          }),
        );
        return { ok: true, conversation_id: key, title: name, visibility: shared ? "shared" : "private", version: 1 };
      });
    },

    async shareDocConversation({
      idempotency_key,
      conversation_id,
      grantee_slug,
      granted,
    }: {
      idempotency_key?: string;
      conversation_id?: string;
      grantee_slug?: string;
      granted?: boolean;
    } = {}) {
      docGuardKey("share-doc-conversation", idempotency_key, { conversation_id, grantee_slug, granted });
      return withIdem(idempotency_key, () => {
        const verb = "share-doc-conversation";
        const id = String(conversation_id || "");
        if (!DOC_UUID.test(id)) refuse(verb, "doc_conversation_id_invalid", { conversation_id });
        const slug = String(grantee_slug ?? "").trim();
        if (!slug) refuse(verb, "doc_conversation_grantee_slug_invalid", { grantee_slug });
        const row = requireOwnedRow(verb, id);
        if (!DOC_ACTORS.includes(slug)) refuse(verb, "doc_conversation_grantee_not_found", { grantee_slug: slug });
        if (slug === row.created_by) refuse(verb, "doc_conversation_grantee_is_creator", { grantee_slug: slug });
        const live = docLiveGrants(row).find((grant) => grant.grantee_actor === slug);
        // Granting twice and revoking twice answer already:true without mutating.
        if (granted === true) {
          if (live) {
            return {
              ok: true,
              conversation_id: id,
              grantee_slug: slug,
              already: true,
              granted: true,
              visibility: row.visibility,
            };
          }
          row.grants.push({ grantee_actor: slug, granted_at: nowIso(), granted_by_actor: selfActor, revoked_at: null });
          // 0523:181-183: a grant overwrites visibility to shared without bumping version.
          row.visibility = "shared";
          return {
            ok: true,
            conversation_id: id,
            grantee_slug: slug,
            already: false,
            granted: true,
            visibility: row.visibility,
          };
        }
        if (!live) {
          return {
            ok: true,
            conversation_id: id,
            grantee_slug: slug,
            already: true,
            granted: false,
            visibility: row.visibility,
          };
        }
        // Revoked rows stay in place and record when access ended.
        live.revoked_at = nowIso();
        docRecomputeVisibility(row);
        return {
          ok: true,
          conversation_id: id,
          grantee_slug: slug,
          already: false,
          granted: false,
          visibility: row.visibility,
        };
      });
    },

    async renameDocConversation({
      idempotency_key,
      conversation_id,
      base_version,
      title,
      pinned,
      archived,
    }: {
      idempotency_key?: string;
      conversation_id?: string;
      base_version?: unknown;
      title?: string;
      pinned?: boolean;
      archived?: boolean;
    } = {}) {
      docGuardKey("rename-doc-conversation", idempotency_key, {
        conversation_id,
        base_version,
        title,
        pinned,
        archived,
      });
      return withIdem(idempotency_key, () => {
        const verb = "rename-doc-conversation";
        const id = String(conversation_id || "");
        if (!DOC_UUID.test(id)) refuse(verb, "doc_conversation_id_invalid", { conversation_id });
        const name = title !== undefined ? requireDocTitle(verb, title) : undefined;
        const row = requireOwnedRow(verb, id);
        if (name === undefined && pinned === undefined && archived === undefined) {
          refuse(verb, "doc_conversation_no_change_requested", { conversation_id: id });
        }
        if (!Number.isInteger(base_version) || base_version !== row.version) {
          refuse(verb, VERSION_CONFLICT, { conversation_id: id, current_version: row.version });
        }
        if (name !== undefined) {
          // Append prior title to the unprojected revision log.
          docTitleRevisions.push({
            conversation_id: id,
            title: row.title,
            version: row.version,
            recorded_at: nowIso(),
          });
          row.title = name;
        }
        if (pinned !== undefined) row.pinned_at = pinned === true ? nowIso() : null;
        if (archived !== undefined) row.archived_at = archived === true ? nowIso() : null;
        row.version += 1;
        return {
          ok: true,
          conversation_id: id,
          version: row.version,
          title: row.title,
          pinned_at: row.pinned_at,
          archived_at: row.archived_at,
        };
      });
    },
  };
}
