import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { nextTransaction } from "../next-connection.ts";
import { stampNextSave } from "../next-save.ts";
import { isArguments } from "../save-door.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { SCALAR_DEAL_FIELDS } from "./field-history.ts";
import {
	type RestoreDealFieldsInput,
	restoreDealFields,
	type UndoDealFieldRestoreInput,
	undoDealFieldRestore,
} from "./field-restore.ts";

const { db, writerUrl, setup, cleanup, save, request } = doorTest();

const ALEX = randomUUID();
const BLAIR = randomUUID();
const MARKET_A = randomUUID();
const MARKET_B = randomUUID();
const CLIENT = randomUUID();
const PROPERTY = randomUUID();
const LEASE = randomUUID();

async function callRestore(
	partner: string,
	path: string,
	init: RequestInit = {},
): Promise<[number, Record<string, unknown>]> {
	const response = await request({ user: partner }, path, {
		...init,
		headers: {
			...(init.body ? { "content-type": "application/json" } : {}),
			...init.headers,
		},
	});
	const body: unknown = await response.json();
	assert.ok(isArguments(body));
	return [response.status, body];
}

async function seedDeal(
	name: string,
	options: {
		kind?: string | null;
		reason?: string | null;
		owner?: string;
		marketId?: string | null;
		closedValue?: number | null;
		parkingReason?: string | null;
		parkingNote?: string | null;
		needsAttention?: boolean;
		renewsLeaseId?: string | null;
		skipInsertChange?: boolean;
	} = {},
) {
	const dealId = randomUUID();
	await db.query("begin");
	try {
		await db.query("select set_config('engine.job', 'old_system', true)");
		if (options.skipInsertChange)
			await db.query("alter table deal disable trigger record_change");
		await db.query(
			`insert into deal (id, name, kind, reason, owner_user_id, market_id, closed_value, parking_reason, parking_note, needs_attention, renews_lease_id)
			values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
			[
				dealId,
				name,
				options.kind ?? "lease",
				options.reason ?? null,
				options.owner ?? ALEX,
				options.marketId ?? MARKET_A,
				options.closedValue ?? null,
				options.parkingReason ?? null,
				options.parkingNote ?? null,
				options.needsAttention ?? false,
				options.renewsLeaseId ?? null,
			],
		);
		if (options.skipInsertChange)
			await db.query("alter table deal enable trigger record_change");
		await db.query(
			`insert into deal_phase_change (deal_id, happened_at, phase)
			values ($1, '2026-01-01T18:00:00Z', 'touring')`,
			[dealId],
		);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
	return dealId;
}

async function editDeal(
	userId: string,
	dealId: string,
	sets: Record<string, unknown>,
) {
	const entries = Object.entries(sets);
	const assignments = entries
		.map(([col], i) => `${col} = $${i + 2}`)
		.join(", ");
	const values = entries.map(([, val]) => val);
	await db.query("begin");
	try {
		await db.query("select set_config('engine.user_id', $1, true)", [userId]);
		await db.query(`update deal set ${assignments} where id = $1`, [
			dealId,
			...values,
		]);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
	const { rows } = await db.query<{ id: string }>(
		`select max(id)::text as id from change
		where table_name = 'deal' and record = jsonb_build_object('id', $1::uuid)`,
		[dealId],
	);
	return Number(rows[0]?.id ?? 0);
}

async function readFieldMap(partner: string, dealId: string) {
	const [status, body] = await callRestore(
		partner,
		`deals/${dealId}/field-history`,
	);
	assert.equal(status, 200, JSON.stringify(body));
	assert.ok(Array.isArray(body.fields));
	const map = new Map<string, Record<string, unknown>>();
	for (const entry of body.fields) {
		assert.ok(isArguments(entry) && typeof entry.field === "string");
		map.set(entry.field, entry);
	}
	return { body, map };
}

before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into job (slug, label) values ('call_capture', 'Call capture');
		insert into how_found values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values
			('${ALEX}', 'person', 'Alex Example', null),
			('${BLAIR}', 'person', 'Blair Example', null),
			('${CLIENT}', 'company', 'Example Practice', 'referral');
		insert into app_user (id, slug) values ('${ALEX}', 'alex'), ('${BLAIR}', 'blair');
		insert into role (slug, label) values ('client', 'Client');
		insert into party_role (party_id, role) values ('${CLIENT}', 'client');
		insert into phase values ('touring', 'Touring'), ('negotiation', 'Negotiating'), ('closed', 'Closed'), ('dead', 'Lost');
		insert into deal_kind values ('lease', 'Lease'), ('purchase', 'Purchase');
		insert into deal_reason values ('expansion', 'Expansion'), ('relocation', 'Relocation'), ('renewal', 'Renewal');
		insert into market (id, name) values ('${MARKET_A}', 'Example North'), ('${MARKET_B}', 'Example South');
		insert into market_county (market_id, county_fips) values ('${MARKET_A}', '01001'), ('${MARKET_B}', '01003');
		insert into property (id, address) values ('${PROPERTY}', '100 Example Ave');
		insert into lease (id, party_id, property_id) values ('${LEASE}', '${CLIENT}', '${PROPERTY}');
		commit;`);
});
after(cleanup);

test("multi-field scalar history read covers all eligible fields, distinguishes known vs unknown, preserves 0 vs null, and rejects excluded fields", async () => {
	const dealId = await seedDeal("Example History Clinic", {
		closedValue: 1500,
		skipInsertChange: true,
	});
	const missingOldId = randomUUID();
	const zeroValId = randomUUID();
	const nullValId = randomUUID();
	const mergePartyId = randomUUID();
	const mergeSurvivorId = randomUUID();

	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${mergeSurvivorId}', 'company', 'Example Survivor');
		insert into merged_party (id, survivor_id) values ('${mergePartyId}', '${mergeSurvivorId}');
		alter table imported_change disable trigger stamp_imported_change;
		insert into imported_change (id, table_name, record, old_value_absent, new_value_absent, field, source_event, changed_by_user_id, changed_at) values
			('${missingOldId}', 'deal', jsonb_build_object('id', '${dealId}'::uuid), true, false, 'closed_value',
				jsonb_build_object('id', '${missingOldId}', 'verb', 'update-deal', 'cause', 'human_edit', 'actor_id', '${ALEX}', 'field', 'won_value', 'old_value', null, 'new_value', jsonb_build_object('won_value', 500)),
				'${ALEX}', '2026-01-02T10:00:00Z'),
			('${zeroValId}', 'deal', jsonb_build_object('id', '${dealId}'::uuid), false, false, 'closed_value',
				jsonb_build_object('id', '${zeroValId}', 'verb', 'update-deal', 'cause', 'human_edit', 'actor_id', '${ALEX}', 'field', 'won_value', 'old_value', jsonb_build_object('won_value', 0), 'new_value', jsonb_build_object('won_value', 1000)),
				'${ALEX}', '2026-01-03T10:00:00Z'),
			('${nullValId}', 'deal', jsonb_build_object('id', '${dealId}'::uuid), false, false, 'closed_value',
				jsonb_build_object('id', '${nullValId}', 'verb', 'update-deal', 'cause', 'human_edit', 'actor_id', '${BLAIR}', 'field', 'won_value', 'old_value', jsonb_build_object('won_value', null), 'new_value', jsonb_build_object('won_value', 1500)),
				'${BLAIR}', '2026-01-04T10:00:00Z');
		alter table imported_change enable trigger stamp_imported_change;
		commit;`);
	const editId = await editDeal(BLAIR, dealId, {
		name: "Example Updated Clinic",
		closed_value: 3000,
	});
	// Record a merge-attributed deal change to verify restorable=false and restore refusal.
	await db.query(`begin; select set_config('engine.user_id', '${ALEX}', true);
		update merged_party set created_at = now() where id = '${mergePartyId}';
		select set_config('engine.merge', '${mergePartyId}', true);
		update deal set kind = 'purchase' where id = '${dealId}';
		commit;`);

	const { body, map } = await readFieldMap("alex", dealId);
	assert.equal(body.deal_id, dealId);
	assert.deepEqual([...map.keys()], [...SCALAR_DEAL_FIELDS]);

	// Unedited field has current_version 0 (never null).
	assert.equal(map.get("reason")?.current_version, 0);
	assert.equal(map.get("reason")?.current_value, null);

	// Edited field shows known before/after and version.
	const nameEntry = map.get("name");
	assert.equal(nameEntry?.current_value, "Example Updated Clinic");
	assert.equal(nameEntry?.current_version, editId);
	assert.ok(Array.isArray(nameEntry?.history));
	assert.equal(nameEntry.history.length, 1);
	assert.deepEqual(nameEntry.history[0]?.before, {
		known: true,
		value: "Example History Clinic",
	});
	assert.deepEqual(nameEntry.history[0]?.after, {
		known: true,
		value: "Example Updated Clinic",
	});

	// Closed value history preserves 0 vs null vs unknown.
	const closedEntry = map.get("closed_value");
	assert.equal(closedEntry?.current_value, 3000);
	assert.ok(Array.isArray(closedEntry?.history));
	const byId = new Map(
		closedEntry.history.map((h: Record<string, unknown>) => [h.change_id, h]),
	);
	assert.deepEqual(byId.get(String(editId))?.before, {
		known: true,
		value: 1500,
	});
	assert.deepEqual(byId.get(nullValId)?.before, { known: true, value: null });
	assert.deepEqual(byId.get(zeroValId)?.before, { known: true, value: 0 });
	assert.deepEqual(byId.get(missingOldId)?.before, {
		known: false,
		value: null,
	});

	// Merge-attributed change is marked non-restorable.
	const kindEntry = map.get("kind");
	assert.ok(Array.isArray(kindEntry?.history));
	assert.equal(kindEntry.history[0]?.restorable, false);

	// Excluded fields rejected on query filter.
	for (const excluded of ["phase", "offer", "offer_claim", "merge"]) {
		const [badStatus, badBody] = await callRestore(
			"alex",
			`deals/${dealId}/field-history?field=${excluded}`,
		);
		assert.equal(badStatus, 400, JSON.stringify(badBody));
		assert.equal(badBody.error, "invalid_field_value");
	}
});

test("atomic multi-field restore persists all selected fields with source & actor, returns 7-day receipt, and replays idempotently", async () => {
	const dealId = await seedDeal("Example Original Deal", {
		kind: "lease",
		closedValue: 1200,
		marketId: MARKET_A,
		needsAttention: false,
	});
	const change1 = await editDeal(BLAIR, dealId, {
		name: "Example Edited Deal",
		closed_value: 4500.5,
		market_id: MARKET_B,
		needs_attention: true,
	});
	// Unrelated edit to parking_reason should NOT block restoring name/closed_value/needs_attention.
	await editDeal(ALEX, dealId, { parking_reason: "client_paused" });

	const { map } = await readFieldMap("alex", dealId);
	const nameVer = Number(map.get("name")?.current_version);
	const closedVer = Number(map.get("closed_value")?.current_version);
	const attnVer = Number(map.get("needs_attention")?.current_version);
	assert.equal(nameVer, change1);
	assert.equal(closedVer, change1);
	assert.equal(attnVer, change1);

	const key = randomUUID();
	const payload = {
		idempotency_key: key,
		source: { kind: "change", id: String(change1), side: "before" },
		fields: [
			{ field: "name", expected_version: nameVer },
			{ field: "closed_value", expected_version: closedVer },
			{ field: "needs_attention", expected_version: attnVer },
		],
	};

	const [status, receipt] = await callRestore(
		"alex",
		`deals/${dealId}/field-restore`,
		{ method: "POST", body: JSON.stringify(payload) },
	);
	assert.equal(status, 200, JSON.stringify(receipt));
	assert.equal(receipt.deal_id, dealId);
	assert.equal(receipt.kind, "restore");
	assert.equal(receipt.source, "restore");
	assert.equal(receipt.actor, "alex");
	assert.equal(receipt.who, "Alex Example");
	assert.equal(typeof receipt.receipt_id, "string");
	assert.equal(typeof receipt.restored_at, "string");
	assert.equal(typeof receipt.undo_expires_at, "string");

	// Undo window is 7 days from restored_at.
	const restoredMs = Date.parse(String(receipt.restored_at));
	const expiresMs = Date.parse(String(receipt.undo_expires_at));
	assert.equal(expiresMs - restoredMs, 7 * 24 * 60 * 60 * 1000);

	// Verify DB row updated atomically and unrelated fields stayed intact.
	const { rows } = await db.query(
		`select name, closed_value, needs_attention, market_id, parking_reason, changed_by_user_id
		from deal where id = $1`,
		[dealId],
	);
	assert.deepEqual(rows[0], {
		name: "Example Original Deal",
		closed_value: "1200.00",
		needs_attention: false,
		market_id: MARKET_B,
		parking_reason: "client_paused",
		changed_by_user_id: ALEX,
	});

	// History read shows source.kind = "restore" with receipt_id and active recent_restores entry.
	const afterRead = await readFieldMap("blair", dealId);
	const afterNameHistory = afterRead.map.get("name")?.history;
	assert.ok(
		Array.isArray(afterNameHistory) && isArguments(afterNameHistory[0]),
	);
	assert.deepEqual(afterNameHistory[0].source, {
		kind: "restore",
		receipt_id: receipt.receipt_id,
		source_kind: "change",
		source_ref: `${change1}:before`,
	});
	const afterReadRestores = afterRead.body.recent_restores;
	assert.ok(
		Array.isArray(afterReadRestores) && isArguments(afterReadRestores[0]),
	);
	assert.equal(afterReadRestores[0].receipt_id, receipt.receipt_id);
	assert.equal(afterReadRestores[0].undoable, true);

	// Replay with same idempotency_key returns same receipt with zero extra writes.
	const { rows: countBefore } = await db.query<{ count: string }>(
		`select count(*)::text as count from change where table_name = 'deal' and record = jsonb_build_object('id', $1::uuid)`,
		[dealId],
	);
	const [replayStatus, replay] = await callRestore(
		"alex",
		`deals/${dealId}/field-restore`,
		{ method: "POST", body: JSON.stringify(payload) },
	);
	assert.equal(replayStatus, 200, JSON.stringify(replay));
	assert.equal(replay.replayed, true);
	assert.equal(replay.receipt_id, receipt.receipt_id);
	assert.equal(replay.change_id, receipt.change_id);
	const { rows: countAfter } = await db.query<{ count: string }>(
		`select count(*)::text as count from change where table_name = 'deal' and record = jsonb_build_object('id', $1::uuid)`,
		[dealId],
	);
	assert.equal(countAfter[0]?.count, countBefore[0]?.count);

	// Key reuse with different args returns 409 key_reuse.
	const [reuseStatus, reuseBody] = await callRestore(
		"alex",
		`deals/${dealId}/field-restore`,
		{
			method: "POST",
			body: JSON.stringify({
				...payload,
				fields: [{ field: "name", expected_version: nameVer }],
			}),
		},
	);
	assert.equal(reuseStatus, 409);
	assert.equal(reuseBody.error, "key_reuse");
});

test("stale-version 409 conflict prevents any partial restore across multiple selected fields", async () => {
	const dealId = await seedDeal("Example Stale Before", {
		closedValue: 800,
		marketId: MARKET_A,
	});
	const change1 = await editDeal(ALEX, dealId, {
		name: "Example Stale V1",
		closed_value: 2000,
	});
	// Partner Blair edits only closed_value while Alex still holds version change1 for both.
	const change2 = await editDeal(BLAIR, dealId, { closed_value: 3500 });

	const [status, body] = await callRestore(
		"alex",
		`deals/${dealId}/field-restore`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				source: { kind: "change", id: String(change1), side: "before" },
				fields: [
					{ field: "name", expected_version: change1 },
					{ field: "closed_value", expected_version: change1 },
				],
			}),
		},
	);
	assert.equal(status, 409, JSON.stringify(body));
	assert.equal(body.error, "version_conflict");
	assert.deepEqual(body.stale_fields, ["closed_value"]);
	assert.deepEqual(body.current_versions, {
		name: change1,
		closed_value: change2,
	});

	// Zero partial writes: name MUST still be "Example Stale V1".
	const { rows } = await db.query(
		"select name, closed_value from deal where id = $1",
		[dealId],
	);
	assert.deepEqual(rows[0], {
		name: "Example Stale V1",
		closed_value: "3500.00",
	});
});

test("restore refuses unknown historical values, excluded fields, merge changes, and invalid deal states with zero writes", async () => {
	const dealId = await seedDeal("Example Guard Deal", {
		closedValue: 1800,
		parkingReason: null,
		parkingNote: null,
	});
	const missingOldId = randomUUID();
	const zeroValId = randomUUID();
	const nullValId = randomUUID();
	const dupParty = randomUUID();
	const survParty = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${survParty}', 'company', 'Example Merge Surv');
		insert into merged_party (id, survivor_id) values ('${dupParty}', '${survParty}');
		alter table imported_change disable trigger stamp_imported_change;
		insert into imported_change (id, table_name, record, old_value_absent, new_value_absent, field, source_event, changed_by_user_id, changed_at) values
			('${missingOldId}', 'deal', jsonb_build_object('id', '${dealId}'::uuid), true, false, 'closed_value',
				jsonb_build_object('id', '${missingOldId}', 'verb', 'update-deal', 'cause', 'human_edit', 'actor_id', '${ALEX}', 'field', 'won_value', 'old_value', null, 'new_value', jsonb_build_object('won_value', 1800)),
				'${ALEX}', '2026-01-02T10:00:00Z'),
			('${zeroValId}', 'deal', jsonb_build_object('id', '${dealId}'::uuid), false, false, 'closed_value',
				jsonb_build_object('id', '${zeroValId}', 'verb', 'update-deal', 'cause', 'human_edit', 'actor_id', '${ALEX}', 'field', 'won_value', 'old_value', jsonb_build_object('won_value', 0), 'new_value', jsonb_build_object('won_value', 1800)),
				'${ALEX}', '2026-01-03T10:00:00Z'),
			('${nullValId}', 'deal', jsonb_build_object('id', '${dealId}'::uuid), false, false, 'closed_value',
				jsonb_build_object('id', '${nullValId}', 'verb', 'update-deal', 'cause', 'human_edit', 'actor_id', '${ALEX}', 'field', 'won_value', 'old_value', jsonb_build_object('won_value', null), 'new_value', jsonb_build_object('won_value', 1800)),
				'${ALEX}', '2026-01-04T10:00:00Z');
		alter table imported_change enable trigger stamp_imported_change;
		commit;`);
	// Merge change
	await db.query(`begin; select set_config('engine.user_id', '${ALEX}', true);
		update merged_party set created_at = now() where id = '${dupParty}';
		select set_config('engine.merge', '${dupParty}', true);
		update deal set kind = 'purchase' where id = '${dealId}';
		commit;`);
	const { rows: mergeRows } = await db.query<{ id: string }>(
		`select id::text as id from change where table_name = 'deal' and record = jsonb_build_object('id', $1::uuid) and merge_of is not null`,
		[dealId],
	);
	const mergeChangeId = mergeRows[0]?.id;
	assert.ok(mergeChangeId);

	const { map } = await readFieldMap("alex", dealId);
	const closedVer = Number(map.get("closed_value")?.current_version);
	const kindVer = Number(map.get("kind")?.current_version);

	// 1. Unknown historical value (old_value_absent = true) refused.
	const [unknownStatus, unknownBody] = await callRestore(
		"alex",
		`deals/${dealId}/field-restore`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				source: { kind: "imported_change", id: missingOldId, side: "before" },
				fields: [{ field: "closed_value", expected_version: closedVer }],
			}),
		},
	);
	assert.equal(unknownStatus, 400, JSON.stringify(unknownBody));

	// 2. Excluded field refused.
	for (const badField of [
		"phase",
		"offer",
		"offer_claim",
		"merge",
		"parked_at",
	]) {
		const [exStatus] = await callRestore(
			"alex",
			`deals/${dealId}/field-restore`,
			{
				method: "POST",
				body: JSON.stringify({
					idempotency_key: randomUUID(),
					source: { kind: "imported_change", id: nullValId, side: "before" },
					fields: [{ field: badField, expected_version: 0 }],
				}),
			},
		);
		assert.equal(exStatus, 400);
	}

	// 3. Merge change refused.
	const [mergeStatus] = await callRestore(
		"alex",
		`deals/${dealId}/field-restore`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				source: { kind: "change", id: mergeChangeId, side: "before" },
				fields: [{ field: "kind", expected_version: kindVer }],
			}),
		},
	);
	assert.equal(mergeStatus, 400);

	// 4. Historical 0 closed_value is known, but DB constraint (closed_value > 0) refuses it cleanly (422) with zero writes!
	const [zeroStatus, zeroBody] = await callRestore(
		"alex",
		`deals/${dealId}/field-restore`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				source: { kind: "imported_change", id: zeroValId, side: "before" },
				fields: [{ field: "closed_value", expected_version: closedVer }],
			}),
		},
	);
	assert.equal(zeroStatus, 422, JSON.stringify(zeroBody));
	assert.equal(zeroBody.rule, "deal_closed_value_check");

	// 5. Known null closed_value from imported_change succeeds and clears closed_value!
	const [nullStatus, nullReceipt] = await callRestore(
		"alex",
		`deals/${dealId}/field-restore`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				source: { kind: "imported_change", id: nullValId, side: "before" },
				fields: [{ field: "closed_value", expected_version: closedVer }],
			}),
		},
	);
	assert.equal(nullStatus, 200, JSON.stringify(nullReceipt));
	const { rows } = await db.query(
		"select closed_value, kind from deal where id = $1",
		[dealId],
	);
	assert.deepEqual(rows[0], { closed_value: null, kind: "purchase" });
});

test("7-day receipt Undo restores prior values, allows unrelated edits, and converges cleanly on replay", async () => {
	const dealId = await seedDeal("Example Undo Start", {
		closedValue: 2200,
		needsAttention: false,
	});
	const edit1 = await editDeal(ALEX, dealId, {
		name: "Example Undo After Edit",
		closed_value: 6600,
	});

	// Restore both fields back to initial values.
	const [restoreStatus, restoreReceipt] = await callRestore(
		"alex",
		`deals/${dealId}/field-restore`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				source: { kind: "change", id: String(edit1), side: "before" },
				fields: [
					{ field: "name", expected_version: edit1 },
					{ field: "closed_value", expected_version: edit1 },
				],
			}),
		},
	);
	assert.equal(restoreStatus, 200, JSON.stringify(restoreReceipt));
	const receiptId = String(restoreReceipt.receipt_id);

	// Unrelated edit after restore MUST leave Undo eligible!
	await editDeal(BLAIR, dealId, { needs_attention: true });

	const undoKey1 = randomUUID();
	const [undoStatus, undoReceipt] = await callRestore(
		"blair",
		`deals/${dealId}/field-restore/${receiptId}/undo`,
		{
			method: "POST",
			body: JSON.stringify({ idempotency_key: undoKey1 }),
		},
	);
	assert.equal(undoStatus, 200, JSON.stringify(undoReceipt));
	assert.equal(undoReceipt.kind, "undo");
	assert.equal(undoReceipt.source, "restore_undo");
	assert.equal(undoReceipt.undoes_restore_id, receiptId);
	assert.equal(undoReceipt.actor, "blair");
	assert.equal(undoReceipt.who, "Blair Example");

	// Deal values restored to pre-restore state, while unrelated edit stays!
	const { rows } = await db.query(
		"select name, closed_value, needs_attention from deal where id = $1",
		[dealId],
	);
	assert.deepEqual(rows[0], {
		name: "Example Undo After Edit",
		closed_value: "6600.00",
		needs_attention: true,
	});

	// History shows restore_undo source and recent_restores marks undoable=false.
	const afterUndo = await readFieldMap("alex", dealId);
	const afterUndoHistory = afterUndo.map.get("name")?.history;
	assert.ok(
		Array.isArray(afterUndoHistory) && isArguments(afterUndoHistory[0]),
	);
	assert.deepEqual(afterUndoHistory[0].source, {
		kind: "restore_undo",
		receipt_id: undoReceipt.receipt_id,
		undoes_restore_id: receiptId,
	});
	const afterUndoRestores = afterUndo.body.recent_restores;
	assert.ok(
		Array.isArray(afterUndoRestores) && isArguments(afterUndoRestores[0]),
	);
	assert.equal(afterUndoRestores[0].undoable, false);
	assert.equal(afterUndoRestores[0].undo_receipt_id, undoReceipt.receipt_id);

	// Count deal changes before replays.
	const { rows: changesBefore } = await db.query<{ count: string }>(
		`select count(*)::text as count from change where table_name = 'deal' and record = jsonb_build_object('id', $1::uuid)`,
		[dealId],
	);

	// Replay 1: same idempotency_key returns same undo receipt with replayed=true.
	const [replay1Status, replay1] = await callRestore(
		"blair",
		`deals/${dealId}/field-restore/${receiptId}/undo`,
		{
			method: "POST",
			body: JSON.stringify({ idempotency_key: undoKey1 }),
		},
	);
	assert.equal(replay1Status, 200);
	assert.equal(replay1.replayed, true);
	assert.equal(replay1.receipt_id, undoReceipt.receipt_id);

	// Replay 2: different idempotency_key on already-undone receipt converges cleanly without double-writing.
	const [replay2Status, replay2] = await callRestore(
		"alex",
		`deals/${dealId}/field-restore/${receiptId}/undo`,
		{
			method: "POST",
			body: JSON.stringify({ idempotency_key: randomUUID() }),
		},
	);
	assert.equal(replay2Status, 200, JSON.stringify(replay2));
	assert.equal(replay2.receipt_id, undoReceipt.receipt_id);
	assert.equal(replay2.undoes_restore_id, receiptId);
	assert.equal(replay2.already_undone, true);

	const { rows: changesAfter } = await db.query<{ count: string }>(
		`select count(*)::text as count from change where table_name = 'deal' and record = jsonb_build_object('id', $1::uuid)`,
		[dealId],
	);
	assert.equal(changesAfter[0]?.count, changesBefore[0]?.count);

	// Cross-deal receipt lookup returns 404.
	const otherDeal = await seedDeal("Example Other Deal");
	const [crossStatus, crossBody] = await callRestore(
		"alex",
		`deals/${otherDeal}/field-restore/${receiptId}/undo`,
		{
			method: "POST",
			body: JSON.stringify({ idempotency_key: randomUUID() }),
		},
	);
	assert.equal(crossStatus, 404);
	assert.equal(crossBody.error, "not_found");
});

test("same-field edit after restore blocks Undo even when edited away and back to the restored value", async () => {
	const dealId = await seedDeal("Example Conflict Start", {
		closedValue: 1000,
	});
	const edit1 = await editDeal(ALEX, dealId, {
		name: "Example Conflict V1",
		closed_value: 2500,
	});
	const [restoreStatus, receipt] = await callRestore(
		"alex",
		`deals/${dealId}/field-restore`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				source: { kind: "change", id: String(edit1), side: "before" },
				fields: [
					{ field: "name", expected_version: edit1 },
					{ field: "closed_value", expected_version: edit1 },
				],
			}),
		},
	);
	assert.equal(restoreStatus, 200);
	const receiptId = String(receipt.receipt_id);

	// Blair edits name away AND THEN back to "Example Conflict Start"!
	await editDeal(BLAIR, dealId, { name: "Example Intervening Name" });
	const backChange = await editDeal(BLAIR, dealId, {
		name: "Example Conflict Start",
	});

	const [undoStatus, undoBody] = await callRestore(
		"alex",
		`deals/${dealId}/field-restore/${receiptId}/undo`,
		{
			method: "POST",
			body: JSON.stringify({ idempotency_key: randomUUID() }),
		},
	);
	assert.equal(undoStatus, 409, JSON.stringify(undoBody));
	assert.equal(undoBody.error, "version_conflict");
	assert.deepEqual(undoBody.changed_fields, ["name"]);
	assert.equal(
		(undoBody.current_versions as Record<string, number>).name,
		backChange,
	);

	// Zero writes on refusal: closed_value remains 1000 (not partially undone to 2500).
	const { rows } = await db.query(
		"select name, closed_value from deal where id = $1",
		[dealId],
	);
	assert.deepEqual(rows[0], {
		name: "Example Conflict Start",
		closed_value: "1000.00",
	});
});

test("expired (> 7 days) restore receipt refuses Undo cleanly with zero writes", async () => {
	const dealId = await seedDeal("Example Expiry Start", { closedValue: 900 });
	const edit1 = await editDeal(ALEX, dealId, { closed_value: 1900 });
	const [restoreStatus, receipt] = await callRestore(
		"alex",
		`deals/${dealId}/field-restore`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				source: { kind: "change", id: String(edit1), side: "before" },
				fields: [{ field: "closed_value", expected_version: edit1 }],
			}),
		},
	);
	assert.equal(restoreStatus, 200);
	const receiptId = String(receipt.receipt_id);

	// Age the receipt past the 7-day window.
	await db.query(
		`update deal_field_restore
		set created_at = now() - interval '8 days',
			undo_expires_at = now() - interval '1 day'
		where id = $1`,
		[receiptId],
	);

	const { body } = await readFieldMap("alex", dealId);
	const agedRestores = body.recent_restores;
	assert.ok(Array.isArray(agedRestores) && isArguments(agedRestores[0]));
	assert.equal(agedRestores[0].undoable, false);

	const [undoStatus, undoBody] = await callRestore(
		"alex",
		`deals/${dealId}/field-restore/${receiptId}/undo`,
		{
			method: "POST",
			body: JSON.stringify({ idempotency_key: randomUUID() }),
		},
	);
	assert.equal(undoStatus, 409, JSON.stringify(undoBody));
	assert.equal(undoBody.error, "version_conflict");
	assert.equal(undoBody.expired, true);
	assert.match(String(undoBody.hint), /7 days/i);

	const { rows } = await db.query(
		"select closed_value from deal where id = $1",
		[dealId],
	);
	assert.equal(rows[0]?.closed_value, "900.00");
});

test("phase history and automatic phase Undo stay completely separate from scalar restore and Undo", async () => {
	const dealId = await seedDeal("Example Phase Separate", { closedValue: 500 });
	const [logged, call] = await save(
		{ job: "call_capture", for_user: "alex" },
		"activities",
		{
			idempotency_key: randomUUID(),
			kind: "call",
			happened_at: "2026-01-03T18:00:00Z",
			about: [{ deal_id: dealId }],
		},
	);
	assert.equal(logged, 201);
	const { rows: verRows } = await db.query<{ id: string }>(
		`select coalesce(max(id), 0)::text as id from change where table_name = 'deal' and record = jsonb_build_object('id', $1::uuid)`,
		[dealId],
	);
	const moveKey = randomUUID();
	const [moved] = await save(
		{ job: "call_capture", for_user: "alex" },
		`deals/${dealId}/changes`,
		{
			idempotency_key: moveKey,
			seen_change_id: Number(verRows[0]?.id ?? 0),
			phase: {
				from: "touring",
				to: "negotiation",
				on: "2026-01-03",
				activity_id: call.activity_id,
			},
		},
	);
	assert.equal(moved, 200);

	// Perform a scalar edit and restore on the same deal.
	const edit1 = await editDeal(ALEX, dealId, { closed_value: 999 });
	const [restoreStatus] = await callRestore(
		"alex",
		`deals/${dealId}/field-restore`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				source: { kind: "change", id: String(edit1), side: "before" },
				fields: [{ field: "closed_value", expected_version: edit1 }],
			}),
		},
	);
	assert.equal(restoreStatus, 200);

	// Phase history read still works identically.
	const phaseResp = await request(
		{ user: "alex" },
		`deals/${dealId}/field-history/phase`,
		{ method: "GET" },
	);
	assert.equal(phaseResp.status, 200);
	const phaseBody: unknown = await phaseResp.json();
	assert.ok(isArguments(phaseBody) && Array.isArray(phaseBody.changes));
	assert.equal(phaseBody.field, "phase");
	assert.equal(phaseBody.changes.length, 1);

	// Automatic phase Undo still works with the deal's latest change version.
	const { rows: latestRows } = await db.query<{ id: string }>(
		`select max(id)::text as id from change where table_name = 'deal' and record = jsonb_build_object('id', $1::uuid)`,
		[dealId],
	);
	const [phaseUndoStatus, phaseUndoBody] = await save(
		{ user: "alex" },
		`deals/${dealId}/phase/undo`,
		{
			idempotency_key: randomUUID(),
			event_id: moveKey,
			base_version: Number(latestRows[0]?.id ?? 0),
		},
	);
	assert.equal(phaseUndoStatus, 200, JSON.stringify(phaseUndoBody));
	assert.equal(phaseUndoBody.phase, "touring");
});

test("multi-source per-field restore and direct transaction helpers handle interdependent fields atomically", async () => {
	const dealId = await seedDeal("Example Multi Source", {
		reason: "renewal",
		renewsLeaseId: LEASE,
	});
	await editDeal(ALEX, dealId, {
		parking_reason: "client_paused",
		parking_note: "Example waiting for buildout",
	});
	const edit1 = await editDeal(ALEX, dealId, {
		name: "Example Multi Renamed",
		reason: "expansion",
		renews_lease_id: null,
	});
	const edit2 = await editDeal(BLAIR, dealId, {
		parking_reason: null,
		parking_note: null,
	});

	const restoreInput: RestoreDealFieldsInput = {
		idempotency_key: randomUUID(),
		fields: [
			{
				field: "reason",
				expected_version: edit1,
				source: { kind: "change", id: String(edit1), side: "before" },
				expected_value: "renewal",
			},
			{
				field: "renews_lease_id",
				expected_version: edit1,
				source: { kind: "change", id: String(edit1), side: "before" },
				expected_value: LEASE,
			},
			{
				field: "parking_reason",
				expected_version: edit2,
				source: { kind: "change", id: String(edit2), side: "before" },
			},
			{
				field: "parking_note",
				expected_version: edit2,
				source: { kind: "change", id: String(edit2), side: "before" },
			},
		],
	};

	const receipt = await nextTransaction(writerUrl, "save", async (tx) => {
		await stampNextSave(tx, { user: "alex" });
		return restoreDealFields(tx, dealId, restoreInput);
	});
	assert.equal(receipt.historical_source.kind, "multi");
	assert.equal(receipt.fields.length, 4);

	const undoInput: UndoDealFieldRestoreInput = {
		idempotency_key: randomUUID(),
	};
	const undone = await nextTransaction(writerUrl, "save", async (tx) => {
		await stampNextSave(tx, { user: "blair" });
		return undoDealFieldRestore(tx, dealId, receipt.receipt_id, undoInput);
	});
	assert.equal(undone.undoes_restore_id, receipt.receipt_id);
	const { rows } = await db.query(
		"select reason, renews_lease_id, parking_reason, parking_note from deal where id = $1",
		[dealId],
	);
	assert.deepEqual(rows[0], {
		reason: "expansion",
		renews_lease_id: null,
		parking_reason: null,
		parking_note: null,
	});
});

test("sub-cent imported won_value matching current closed_value refuses cleanly instead of colliding on deal_change_id", async () => {
	const dealId = await seedDeal("Example Subcent Deal", { closedValue: 1200 });
	const edit1 = await editDeal(ALEX, dealId, { closed_value: 900 });

	// Restore back to 1200.00 so the latest deal change_id already has a deal_field_restore receipt.
	const [priorRestoreStatus, priorRestoreBody] = await callRestore(
		"alex",
		`deals/${dealId}/field-restore`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				source: { kind: "change", id: String(edit1), side: "before" },
				fields: [{ field: "closed_value", expected_version: edit1 }],
			}),
		},
	);
	assert.equal(priorRestoreStatus, 200);
	const currentVersion = Number(priorRestoreBody.change_id);

	// Insert imported_change rows with sub-cent won_value 1200.004 (rounds to 1200.00) and 1200.006 (rounds to 1200.01).
	const importedSameCentId = randomUUID();
	const importedNextCentId = randomUUID();
	await db.query(`begin;
		set local role none;
		alter table imported_change disable trigger stamp_imported_change;
		insert into imported_change (id, table_name, record, old_value_absent, new_value_absent, field, source_event, changed_by_user_id, changed_at)
		values
			('${importedSameCentId}', 'deal', jsonb_build_object('id', '${dealId}'::uuid), false, false, 'closed_value',
				jsonb_build_object('id', '${importedSameCentId}'::uuid, 'verb', 'update-deal', 'cause', 'human_stated', 'actor_id', 'example',
					'old_value', jsonb_build_object('won_value', 1000),
					'new_value', jsonb_build_object('won_value', 1200.004)),
				'${ALEX}', '2026-01-01T10:00:00Z'),
			('${importedNextCentId}', 'deal', jsonb_build_object('id', '${dealId}'::uuid), false, false, 'closed_value',
				jsonb_build_object('id', '${importedNextCentId}'::uuid, 'verb', 'update-deal', 'cause', 'human_stated', 'actor_id', 'example',
					'old_value', jsonb_build_object('won_value', 1000),
					'new_value', jsonb_build_object('won_value', 1200.006)),
				'${ALEX}', '2026-01-01T11:00:00Z');
		alter table imported_change enable trigger stamp_imported_change;
		commit;`);

	// History preview normalizes sub-cent imported values to numeric(12, 2) cents.
	const { body: historyBody } = await readFieldMap("alex", dealId);
	const closedField = (
		historyBody.fields as {
			field: string;
			history: {
				change_id: string;
				after: { known: boolean; value: unknown };
			}[];
		}[]
	).find((entry) => entry.field === "closed_value");
	assert.equal(
		closedField?.history.find((item) => item.change_id === importedSameCentId)
			?.after.value,
		1200,
	);
	assert.equal(
		closedField?.history.find((item) => item.change_id === importedNextCentId)
			?.after.value,
		1200.01,
	);

	// Restoring 1200.004 onto a deal already at 1200.00 must refuse cleanly with 400 (never 422 constraint collision).
	const { rows: beforeRestores } = await db.query<{ count: string }>(
		"select count(*)::text as count from deal_field_restore where deal_id = $1",
		[dealId],
	);
	const [subcentStatus, subcentBody] = await callRestore(
		"alex",
		`deals/${dealId}/field-restore`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				source: {
					kind: "imported_change",
					id: importedSameCentId,
					side: "after",
				},
				fields: [{ field: "closed_value", expected_version: currentVersion }],
			}),
		},
	);
	assert.equal(subcentStatus, 400, JSON.stringify(subcentBody));
	assert.equal(subcentBody.error, "invalid_field_value");
	const { rows: afterRestores } = await db.query<{ count: string }>(
		"select count(*)::text as count from deal_field_restore where deal_id = $1",
		[dealId],
	);
	assert.equal(afterRestores[0]?.count, beforeRestores[0]?.count);

	// Restoring 1200.006 onto 1200.00 changes the stored cent value to 1200.01 and succeeds.
	const [roundedChangeStatus, roundedChangeBody] = await callRestore(
		"alex",
		`deals/${dealId}/field-restore`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				source: {
					kind: "imported_change",
					id: importedNextCentId,
					side: "after",
				},
				fields: [{ field: "closed_value", expected_version: currentVersion }],
			}),
		},
	);
	assert.equal(roundedChangeStatus, 200, JSON.stringify(roundedChangeBody));
	const { rows: finalDeal } = await db.query<{ closed_value: string }>(
		"select closed_value from deal where id = $1",
		[dealId],
	);
	assert.equal(finalDeal[0]?.closed_value, "1200.01");
});

test("add-deal-field-restore.sql migration is idempotent on rerun", async () => {
	const migration = await readSchema("add-deal-field-restore.sql");
	await db.query(migration);
	await db.query(migration);
});
