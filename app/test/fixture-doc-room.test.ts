import assert from "node:assert/strict";
import test from "node:test";
import { createFixtureDocRoom } from "../src/ui/js/fixture-doc-room.ts";

type FixtureError = Error & { status?: number; payload?: Record<string, unknown> };

const DOC_PRIVATE = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c01";
const DOC_SHARED = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c02";
const DOC_REVOKED = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c03";
const DOC_SHARED_NO_GRANT = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c04";
const SESSION_WITH_DISPATCH = "55555555-5555-4555-8555-555555555555";

function makeDocRoom(
  opts: { selfActor?: string; partnerActor?: string; seedSelfActor?: string; outage?: string } = {},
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
    // Cached entries come from this exact withIdem call site for the same key.
    if (idem.has(key)) return structuredClone(idem.get(key)) as T;
    const result = fn();
    idem.set(key, structuredClone(result));
    return result;
  }

  function nowIso() {
    tick += 1;
    return `2026-09-25T12:00:${String(tick).padStart(2, "0")}.000Z`;
  }

  return createFixtureDocRoom({
    selfActor: opts.selfActor ?? "joe",
    partnerActor: opts.partnerActor ?? "dell",
    seedSelfActor: opts.seedSelfActor ?? "joe",
    refuse,
    refuseIfOutage,
    nowIso,
    withIdem,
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

test("enforces visibility, creator-only writes, grant/revoke lifecycle, and visible_conversation_count", async () => {
  const joe = makeDocRoom({ selfActor: "joe" });
  const listed = await joe.listDocConversations();
  assert.equal(listed.visible_conversation_count, 4);
  assert.deepEqual(
    listed.conversations.map((row) => row.id),
    [DOC_SHARED, DOC_SHARED_NO_GRANT, DOC_PRIVATE],
  );

  const withArchived = await joe.listDocConversations({ include_archived: true });
  assert.deepEqual(
    withArchived.conversations.map((row) => row.id),
    [DOC_SHARED, DOC_SHARED_NO_GRANT, DOC_REVOKED, DOC_PRIVATE],
  );

  const readPrivate = await joe.readDocConversation({ conversation_id: DOC_PRIVATE });
  assert.equal(readPrivate.identity.id, DOC_PRIVATE);
  assert.equal(readPrivate.latest_sequence, 6);
  assert.equal(readPrivate.more, false);
  assert.deepEqual(readPrivate.effective_grants, []);
  assert.equal(readPrivate.visible_conversation_count, 4);

  const pagedTurns = await joe.readDocConversation({ conversation_id: DOC_PRIVATE, after_sequence: 2, limit: 2 });
  assert.deepEqual(
    pagedTurns.turns.map((turn) => turn.sequence),
    [2, 3],
  );
  assert.equal(pagedTurns.more, true);

  await assert.rejects(
    joe.readDocConversation({ conversation_id: "not-a-uuid" }),
    hasErrorCode("doc_conversation_not_found"),
  );

  const dell = makeDocRoom({ selfActor: "dell" });
  const dellList = await dell.listDocConversations({ include_archived: true });
  assert.equal(dellList.visible_conversation_count, 1);
  assert.deepEqual(
    dellList.conversations.map((row) => row.id),
    [DOC_SHARED],
  );
  for (const hiddenId of [DOC_PRIVATE, DOC_REVOKED, DOC_SHARED_NO_GRANT]) {
    await assert.rejects(
      dell.readDocConversation({ conversation_id: hiddenId }),
      hasErrorCode("doc_conversation_not_found"),
    );
  }
  await assert.rejects(
    dell.shareDocConversation({
      idempotency_key: "11111111-1111-4111-8111-111111111101",
      conversation_id: DOC_SHARED,
      grantee_slug: "joe",
      granted: false,
    }),
    hasErrorCode("doc_conversation_creator_only"),
  );
  await assert.rejects(
    dell.renameDocConversation({
      idempotency_key: "11111111-1111-4111-8111-111111111102",
      conversation_id: DOC_SHARED,
      base_version: 2,
      title: "Partner attempted rename",
    }),
    hasErrorCode("doc_conversation_creator_only"),
  );
  assert.equal((await dell.readDocConversation({ conversation_id: DOC_SHARED })).identity.version, 2);

  const granted = await joe.shareDocConversation({
    idempotency_key: "22222222-2222-4222-8222-222222222201",
    conversation_id: DOC_PRIVATE,
    grantee_slug: "dell",
    granted: true,
  });
  assert.deepEqual(granted, {
    ok: true,
    conversation_id: DOC_PRIVATE,
    grantee_slug: "dell",
    already: false,
    granted: true,
    visibility: "shared",
  });
  assert.equal((await joe.readDocConversation({ conversation_id: DOC_PRIVATE })).effective_grants.length, 1);

  const grantedAgain = await joe.shareDocConversation({
    idempotency_key: "22222222-2222-4222-8222-222222222202",
    conversation_id: DOC_PRIVATE,
    grantee_slug: "dell",
    granted: true,
  });
  assert.equal(grantedAgain.already, true);
  assert.equal(grantedAgain.visibility, "shared");

  const revoked = await joe.shareDocConversation({
    idempotency_key: "22222222-2222-4222-8222-222222222203",
    conversation_id: DOC_PRIVATE,
    grantee_slug: "dell",
    granted: false,
  });
  assert.equal(revoked.already, false);
  assert.equal(revoked.granted, false);
  assert.equal(revoked.visibility, "private");
  assert.deepEqual((await joe.readDocConversation({ conversation_id: DOC_PRIVATE })).effective_grants, []);

  const revokedAgain = await joe.shareDocConversation({
    idempotency_key: "22222222-2222-4222-8222-222222222204",
    conversation_id: DOC_PRIVATE,
    grantee_slug: "dell",
    granted: false,
  });
  assert.equal(revokedAgain.already, true);
  assert.equal(revokedAgain.visibility, "private");

  await assert.rejects(
    joe.shareDocConversation({
      idempotency_key: "22222222-2222-4222-8222-222222222205",
      conversation_id: DOC_PRIVATE,
      grantee_slug: "joe",
      granted: true,
    }),
    hasErrorCode("doc_conversation_grantee_is_creator"),
  );
  await assert.rejects(
    joe.shareDocConversation({
      idempotency_key: "22222222-2222-4222-8222-222222222206",
      conversation_id: DOC_PRIVATE,
      grantee_slug: "unknown-actor",
      granted: true,
    }),
    hasErrorCode("doc_conversation_grantee_not_found"),
  );

  const createdId = "33333333-3333-4333-8333-333333333301";
  const created = await joe.createDocConversation({
    idempotency_key: createdId,
    title: "Demo — Shared at birth",
    visibility: "shared",
  });
  assert.deepEqual(created, {
    ok: true,
    conversation_id: createdId,
    title: "Demo — Shared at birth",
    visibility: "shared",
    version: 1,
  });
  const readCreated = await joe.readDocConversation({ conversation_id: createdId });
  assert.equal(readCreated.visible_conversation_count, 5);
  assert.deepEqual(readCreated.effective_grants, []);
  assert.equal(readCreated.latest_sequence, -1);
});

test("replays matching idempotency keys and refuses key_reuse on mismatched args across create, share, and rename", async () => {
  const room = makeDocRoom();

  await assert.rejects(room.createDocConversation({ title: "No key" }), hasErrorCode("missing_idempotency_key"));
  await assert.rejects(
    room.shareDocConversation({ conversation_id: DOC_PRIVATE, grantee_slug: "dell", granted: true }),
    hasErrorCode("missing_idempotency_key"),
  );
  await assert.rejects(
    room.renameDocConversation({ conversation_id: DOC_PRIVATE, base_version: 3, title: "No key" }),
    hasErrorCode("missing_idempotency_key"),
  );

  const createKey = "44444444-4444-4444-8444-444444444401";
  const firstCreate = await room.createDocConversation({ idempotency_key: createKey, title: "Demo — First" });
  const replayCreate = await room.createDocConversation({ idempotency_key: createKey, title: "Demo — First" });
  assert.deepEqual(replayCreate, firstCreate);
  await assert.rejects(
    room.createDocConversation({ idempotency_key: createKey, title: "Demo — Different" }),
    hasErrorCode("key_reuse"),
  );

  const shareKey = "44444444-4444-4444-8444-444444444402";
  const firstShare = await room.shareDocConversation({
    idempotency_key: shareKey,
    conversation_id: DOC_PRIVATE,
    grantee_slug: "dell",
    granted: true,
  });
  const replayShare = await room.shareDocConversation({
    idempotency_key: shareKey,
    conversation_id: DOC_PRIVATE,
    grantee_slug: "dell",
    granted: true,
  });
  assert.deepEqual(replayShare, firstShare);
  assert.equal(replayShare.already, false);
  await assert.rejects(
    room.shareDocConversation({
      idempotency_key: shareKey,
      conversation_id: DOC_PRIVATE,
      grantee_slug: "dell",
      granted: false,
    }),
    hasErrorCode("key_reuse"),
  );

  const renameKey = "44444444-4444-4444-8444-444444444403";
  const firstRename = await room.renameDocConversation({
    idempotency_key: renameKey,
    conversation_id: DOC_PRIVATE,
    base_version: 3,
    title: "Demo — Renamed",
  });
  const replayRename = await room.renameDocConversation({
    idempotency_key: renameKey,
    conversation_id: DOC_PRIVATE,
    base_version: 3,
    title: "Demo — Renamed",
  });
  assert.deepEqual(replayRename, firstRename);
  assert.equal(replayRename.version, 4);
  await assert.rejects(
    room.renameDocConversation({
      idempotency_key: renameKey,
      conversation_id: DOC_PRIVATE,
      base_version: 3,
      title: "Demo — Other title",
    }),
    hasErrorCode("key_reuse"),
  );
});

test("enforces version_conflict on rename, pin, and archive and refuses no_change_requested", async () => {
  const room = makeDocRoom();

  await assert.rejects(
    room.renameDocConversation({
      idempotency_key: "55555555-5555-4555-8555-555555555501",
      conversation_id: DOC_PRIVATE,
      base_version: 3,
    }),
    hasErrorCode("doc_conversation_no_change_requested"),
  );

  await assert.rejects(
    room.renameDocConversation({
      idempotency_key: "55555555-5555-4555-8555-555555555502",
      conversation_id: DOC_PRIVATE,
      base_version: 2,
      title: "Demo — Stale rename",
    }),
    (error: unknown) => {
      const payload = errorPayload(error);
      return (
        hasErrorCode("version_conflict")(error) && payload !== null && Reflect.get(payload, "current_version") === 3
      );
    },
  );

  const renamed = await room.renameDocConversation({
    idempotency_key: "55555555-5555-4555-8555-555555555503",
    conversation_id: DOC_PRIVATE,
    base_version: 3,
    title: "Demo — Updated LOI",
  });
  assert.equal(renamed.version, 4);
  assert.equal(renamed.title, "Demo — Updated LOI");

  await assert.rejects(
    room.renameDocConversation({
      idempotency_key: "55555555-5555-4555-8555-555555555504",
      conversation_id: DOC_PRIVATE,
      base_version: 3,
      pinned: true,
    }),
    (error: unknown) => {
      const payload = errorPayload(error);
      return (
        hasErrorCode("version_conflict")(error) && payload !== null && Reflect.get(payload, "current_version") === 4
      );
    },
  );

  const pinned = await room.renameDocConversation({
    idempotency_key: "55555555-5555-4555-8555-555555555505",
    conversation_id: DOC_PRIVATE,
    base_version: 4,
    pinned: true,
  });
  assert.equal(pinned.version, 5);
  assert.ok(pinned.pinned_at);

  const archived = await room.renameDocConversation({
    idempotency_key: "55555555-5555-4555-8555-555555555506",
    conversation_id: DOC_PRIVATE,
    base_version: 5,
    archived: true,
  });
  assert.equal(archived.version, 6);
  assert.ok(archived.archived_at);
  assert.equal(
    (await room.listDocConversations()).conversations.some((row) => row.id === DOC_PRIVATE),
    false,
  );

  await assert.rejects(
    room.renameDocConversation({
      idempotency_key: "55555555-5555-4555-8555-555555555507",
      conversation_id: DOC_PRIVATE,
      base_version: 5,
      archived: false,
    }),
    hasErrorCode("version_conflict"),
  );
});

test("paginates listDocConversations and docOutcomeCards with opaque cursors and refuses invalid cursors", async () => {
  const room = makeDocRoom();

  const page1 = await room.listDocConversations({ limit: 2 });
  assert.equal(page1.conversations.length, 2);
  assert.equal(page1.more, true);
  assert.ok(page1.next_cursor);

  const page2 = await room.listDocConversations({ cursor: page1.next_cursor, limit: 2 });
  assert.equal(page2.conversations.length, 1);
  assert.equal(page2.more, false);
  assert.equal(page2.next_cursor, null);
  assert.deepEqual(
    [...page1.conversations, ...page2.conversations].map((row) => row.id),
    [DOC_SHARED, DOC_SHARED_NO_GRANT, DOC_PRIVATE],
  );

  for (const badCursor of ["not-base64!!!", btoa("not-json"), btoa(JSON.stringify({ after: "missing-id" }))]) {
    await assert.rejects(
      room.listDocConversations({ cursor: badCursor }),
      hasErrorCode("doc_conversation_cursor_invalid"),
    );
  }

  const cards1 = await room.docOutcomeCards({ limit: 2 });
  assert.equal(cards1.schema_version, "doc-outcome-cards.v2");
  assert.equal(cards1.cards.length, 2);
  assert.equal(cards1.more, true);
  assert.ok(cards1.next_cursor);
  assert.deepEqual(
    cards1.cards.map((card) => card.card_id),
    ["card:doc-outcome:1", "card:doc-outcome:2"],
  );
  if (cards1.cards[0]) cards1.cards[0].requested_outcome = "mutated";
  assert.notEqual((await room.docOutcomeCards({ limit: 1 })).cards[0]?.requested_outcome, "mutated");

  const cards2 = await room.docOutcomeCards({ cursor: cards1.next_cursor, limit: 2 });
  assert.equal(cards2.cards.length, 2);
  assert.equal(cards2.more, false);
  assert.equal(cards2.next_cursor, null);
  assert.deepEqual(
    cards2.cards.map((card) => card.card_id),
    ["card:doc-outcome:3", "card:doc-outcome:4"],
  );
  for (const card of [...cards1.cards, ...cards2.cards]) {
    assert.equal(card.session_entry.auto_launch, false);
  }

  for (const badCursor of ["not-base64!!!", btoa(JSON.stringify({ after: "card:missing" }))]) {
    await assert.rejects(room.docOutcomeCards({ cursor: badCursor }), hasErrorCode("doc_outcome_cursor_invalid"));
  }
});

test("serves codexSessions, dispatchHistory known vs unknown, roomQueue populated vs empty, and roomTurns limit caps", async () => {
  const room = makeDocRoom();

  assert.deepEqual(await room.codexSessions(), { ok: true, sessions: [] });

  const knownDispatch = await room.dispatchHistory({ session_id: SESSION_WITH_DISPATCH });
  assert.equal(knownDispatch.ok, true);
  assert.equal(knownDispatch.total_seen, 4);
  assert.equal(knownDispatch.events.length, 4);
  assert.equal(knownDispatch.more, true);
  assert.equal(knownDispatch.next_cursor, "synthetic-cursor-2");
  knownDispatch.events.pop();
  assert.equal((await room.dispatchHistory({ session_id: SESSION_WITH_DISPATCH })).events.length, 4);

  const unknownDispatch = await room.dispatchHistory({ session_id: "unknown-session" });
  assert.equal(unknownDispatch.ok, true);
  assert.equal(unknownDispatch.session_id, "unknown-session");
  assert.equal(unknownDispatch.total_seen, 0);
  assert.equal(unknownDispatch.more, false);
  assert.equal(unknownDispatch.next_cursor, null);
  assert.deepEqual(unknownDispatch.events, []);

  const populatedQueue = await room.roomQueue();
  assert.equal(populatedQueue.room, "partner-line");
  assert.equal(populatedQueue.events.length, 4);
  assert.equal(populatedQueue.projected_at, "2026-09-01T04:08:19.914333+00:00");
  assert.equal(populatedQueue.live, false);

  const emptyQueue = await room.roomQueue({ room: "model-room" });
  assert.equal(emptyQueue.room, "model-room");
  assert.deepEqual(emptyQueue.events, []);
  assert.equal(emptyQueue.projected_at, null);
  assert.equal(emptyQueue.live, false);

  const cappedTurns = await room.roomTurns({ limit: 2 });
  assert.equal(cappedTurns.turns.length, 2);
  assert.equal(cappedTurns.latest_seq, "6461");
  assert.equal(cappedTurns.more, true);

  const allTurns = await room.roomTurns({ limit: 50 });
  assert.equal(allTurns.turns.length, 5);
  assert.equal(allTurns.latest_seq, "6475");
  assert.equal(allTurns.more, false);

  const outOfRangeTurns = await room.roomTurns({ limit: 0 });
  assert.equal(outOfRangeTurns.turns.length, 5);
  assert.equal(outOfRangeTurns.more, false);
});

test("refuses read methods with status 503 when their outage domain is active", async () => {
  const is503 = (error: unknown) => error instanceof Error && Reflect.get(error, "status") === 503;

  const sessionsOut = makeDocRoom({ outage: "sessions" });
  await assert.rejects(sessionsOut.codexSessions(), is503);
  await assert.rejects(sessionsOut.dispatchHistory({ session_id: SESSION_WITH_DISPATCH }), is503);
  assert.equal((await sessionsOut.roomQueue()).ok, true);

  const modelRoomOut = makeDocRoom({ outage: "model_room" });
  await assert.rejects(modelRoomOut.roomQueue(), is503);
  await assert.rejects(modelRoomOut.roomTurns(), is503);
  assert.equal((await modelRoomOut.codexSessions()).ok, true);

  const convOut = makeDocRoom({ outage: "conversations" });
  await assert.rejects(convOut.readDocConversation({ conversation_id: DOC_PRIVATE }), is503);
  await assert.rejects(convOut.listDocConversations(), is503);
  assert.equal((await convOut.docOutcomeCards()).ok, true);

  const cardsOut = makeDocRoom({ outage: "doc_outcome_cards" });
  await assert.rejects(cardsOut.docOutcomeCards(), is503);
  assert.equal((await cardsOut.listDocConversations()).ok, true);
});
