import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { Refusal } from "./answer.ts";
import { nextPartnerRead, nextTransaction } from "./next-connection.ts";
import { stampNextSave } from "./next-save.ts";
import {
	type AcknowledgeVisitResult,
	acknowledgeRecordVisit,
	type RecordKind,
	type RecordVisitSnapshot,
	readRecordSinceLastVisit,
} from "./record-visits.ts";
import { SaveRefusal } from "./save.ts";
import { readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, connectionString, readerUrl, writerUrl, request } =
	doorTest();

const alex = randomUUID();
const blair = randomUUID();
const helper = randomUUID();
const market = randomUUID();
const dealId = randomUUID();
const otherDealId = randomUUID();
const leadId = randomUUID();
const clientId = randomUUID();
const vendorId = randomUUID();
const dualPartyId = randomUUID();
const importedChangeId = randomUUID();
const automatedImportId = randomUUID();
const privateEmailId = randomUUID();
const sharedNoteId = randomUUID();
const homeUpdateId = randomUUID();

const joe = { slug: "joe", id: alex };
const dell = { slug: "dell", id: blair };

function httpRequest(
	partnerSlug: string,
	path: string,
	init: RequestInit = {},
) {
	return request({ user: partnerSlug }, path, init);
}

const asUser = (userId: string, statement: string) =>
	db.query(
		`select set_config('engine.user_id', '${userId}', true); ${statement}`,
	);

const asJob = (job: string, statement: string, forUser?: string) =>
	db.query(
		`select set_config('engine.job', '${job}', true)${
			forUser ? `, set_config('engine.user_id', '${forUser}', true)` : ""
		}; ${statement}`,
	);

async function readVisit(
	partnerSlug: string,
	kind: RecordKind,
	recordId: string,
	options?: { limit?: number },
): Promise<RecordVisitSnapshot> {
	const result = await nextPartnerRead(readerUrl, partnerSlug, (tx, userId) => {
		assert.ok(userId, "partner user exists");
		return readRecordSinceLastVisit(tx, userId, kind, recordId, options);
	});
	assert.ok(
		!(result instanceof Refusal),
		`expected visit snapshot, got refusal ${result instanceof Refusal ? result.error : ""}`,
	);
	return result;
}

async function ackVisit(
	partnerSlug: string,
	kind: RecordKind,
	recordId: string,
	input: { snapshot_receipt: string; snapshot_change_id?: string | number },
): Promise<AcknowledgeVisitResult> {
	return nextTransaction(writerUrl, "save", async (tx) => {
		await stampNextSave(tx, { user: partnerSlug });
		const userId = partnerSlug === "joe" ? alex : blair;
		return acknowledgeRecordVisit(tx, userId, kind, recordId, input);
	});
}

before(async () => {
	await setup();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into how_found (slug, label) values ('referral', 'Referral')
		on conflict (slug) do nothing;
		insert into party (id, kind, name, how_found) values
			('${alex}', 'person', 'Alex Example', null),
			('${blair}', 'person', 'Blair Example', null),
			('${helper}', 'person', 'Sam Helper', null),
			('${leadId}', 'person', 'Dr. Lead Example', 'referral'),
			('${clientId}', 'company', 'Example Dental Group', 'referral'),
			('${vendorId}', 'company', 'Example Lender Co', null),
			('${dualPartyId}', 'company', 'Dual Role Partners', 'referral');
		insert into app_user (id, slug) values
			('${alex}', 'joe'),
			('${blair}', 'dell'),
			('${helper}', 'claude');
		insert into role (slug, label) values
			('lead', 'Lead'),
			('client', 'Client'),
			('vendor', 'Vendor')
		on conflict (slug) do nothing;
		insert into stage (role, slug, label) values
			('lead', 'new', 'New'),
			('lead', 'qualified', 'Qualified'),
			('lead', 'engaged', 'Engaged'),
			('vendor', 'active', 'Active'),
			('vendor', 'building', 'Building')
		on conflict (role, slug) do nothing;
		insert into phase (slug, label) values
			('research', 'Research'),
			('negotiation', 'Negotiating'),
			('legal', 'Legal')
		on conflict (slug) do nothing;
		insert into census_county (county_fips, name, state) values ('48453', 'Example County', 'TX')
		on conflict (county_fips) do nothing;
		insert into market (id, name) values ('${market}', 'Example Metro');
		insert into market_county (market_id, county_fips) values ('${market}', '48453');
		insert into party_role (party_id, role, stage, owner_user_id) values
			('${leadId}', 'lead', 'new', '${alex}'),
			('${clientId}', 'client', null, null),
			('${vendorId}', 'vendor', 'active', null),
			('${dualPartyId}', 'client', null, null),
			('${dualPartyId}', 'vendor', 'active', null);
		insert into client (party_id, status, owner_user_id) values
			('${clientId}', 'roster', '${alex}'),
			('${dualPartyId}', 'roster', '${alex}');
		insert into deal (id, name, owner_user_id) values
			('${dealId}', 'Example Clinic Lease', '${alex}'),
			('${otherDealId}', 'Other Clinic Lease', '${blair}');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${dealId}', '2026-01-01T12:00:00Z', 'research');
		insert into home_update (id, user_id, deal_id, kind, what) values
			('${homeUpdateId}', '${alex}', '${dealId}', 'tour_feedback', 'Example tour feedback');
		commit;`);
	// Historical edits before any partner opens the records.
	await asUser(
		blair,
		`update deal set closed_value = 450000 where id = '${dealId}'`,
	);
	await asUser(
		blair,
		`update party_role set stage = 'qualified' where party_id = '${leadId}' and role = 'lead'`,
	);
	await asUser(
		blair,
		`update client set status = 'engaged' where party_id = '${clientId}'`,
	);
	await asUser(
		blair,
		`update party_role set relationship_level = 1 where party_id = '${vendorId}' and role = 'vendor'`,
	);
	// Imported historical change (known field, unknown prior/new values) plus excluded automatic cause.
	await db.query(`begin;
		set local role none;
		alter table imported_change disable trigger stamp_imported_change;
		insert into imported_change (id, table_name, record, old_value_absent, new_value_absent, field, source_event, changed_by_user_id, changed_at)
		values (
			'${importedChangeId}', 'deal', '{"id":"${dealId}"}', true, true, 'closed_value',
			jsonb_build_object('id', '${importedChangeId}'::uuid, 'verb', 'update-deal', 'cause', 'human_stated', 'actor_id', 'example'),
			'${blair}', '2026-01-02T12:00:00Z'
		);
		insert into imported_change (id, table_name, record, old_value_absent, new_value_absent, field, source_event, changed_by_user_id, changed_at)
		values (
			'${automatedImportId}', 'deal', '{"id":"${dealId}"}', false, false, 'owner_user_id',
			jsonb_build_object('id', '${automatedImportId}'::uuid, 'verb', 'update-deal', 'cause', 'automation_job', 'actor_id', 'example'),
			'${blair}', '2026-01-02T13:00:00Z'
		);
		alter table imported_change enable trigger stamp_imported_change;
		commit;`);
});

after(cleanup);

test("add-record-seen.sql is strictly idempotent and enforces monotonic and append-only DB rules", async () => {
	const migration = await readSchema("add-record-seen.sql");
	await db.query(migration);
	await db.query(migration);

	const testDeal = randomUUID();
	await asUser(
		alex,
		`insert into deal (id, name, owner_user_id) values ('${testDeal}', 'Constraint Deal', '${alex}')`,
	);
	await db.query(
		`insert into record_seen (user_id, record_kind, record_id, last_seen_change_id, last_seen_at, baseline_established_at)
		values ('${alex}', 'deal', '${testDeal}', 50, '2026-02-01T10:00:00Z', '2026-02-01T09:00:00Z')`,
	);
	await assert.rejects(
		db.query(
			`update record_seen set last_seen_change_id = 40 where user_id = '${alex}' and record_kind = 'deal' and record_id = '${testDeal}'`,
		),
		(error: unknown) =>
			error instanceof pg.DatabaseError &&
			error.constraint === "record_seen_monotonic",
	);
	await assert.rejects(
		db.query(
			`update record_seen set baseline_established_at = '2026-02-01T08:00:00Z' where user_id = '${alex}' and record_kind = 'deal' and record_id = '${testDeal}'`,
		),
		(error: unknown) =>
			error instanceof pg.DatabaseError &&
			error.constraint === "record_seen_baseline_immutable",
	);
	await assert.rejects(
		db.query(
			`insert into record_seen (user_id, record_kind, record_id, last_seen_change_id)
			values ('${helper}', 'deal', '${testDeal}', 1)`,
		),
		(error: unknown) =>
			error instanceof pg.DatabaseError &&
			error.constraint === "record_seen_partner_fk",
	);
	await assert.rejects(
		nextTransaction(writerUrl, "save", async (tx) => {
			await stampNextSave(tx, { user: "joe" });
			await tx
				.deleteFrom("record_seen")
				.where("record_id", "=", testDeal)
				.execute();
		}),
		(error: unknown) =>
			error instanceof pg.DatabaseError && error.code === "42501",
	);
});

test("first visible open establishes a zero-unseen baseline across all four record kinds", async () => {
	for (const [kind, id] of [
		["deal", dealId],
		["lead", leadId],
		["client", clientId],
		["vendor", vendorId],
	] as const) {
		const initial = await readVisit(joe.slug, kind, id);
		assert.equal(initial.record_kind, kind);
		assert.equal(initial.record_id, id);
		assert.equal(initial.baseline, true);
		assert.equal(initial.unseen_count, 0);
		assert.deepEqual(initial.changes, []);
		assert.deepEqual(initial.changed_fields, []);
		assert.equal(initial.last_seen_change_id, "0");
		assert.equal(initial.last_seen_at, null);
		assert.equal(initial.baseline_established_at, null);
		assert.ok(BigInt(initial.snapshot_change_id) > 0n);
		assert.ok(initial.snapshot_receipt.length > 0);

		const ack = await ackVisit(joe.slug, kind, id, {
			snapshot_receipt: initial.snapshot_receipt,
		});
		assert.equal(ack.ok, true);
		assert.equal(ack.baseline_established, true);
		assert.equal(ack.last_seen_change_id, initial.snapshot_change_id);

		const second = await readVisit(joe.slug, kind, id);
		assert.equal(second.baseline, false);
		assert.equal(second.unseen_count, 0);
		assert.deepEqual(second.changes, []);
		assert.equal(second.last_seen_change_id, initial.snapshot_change_id);
		assert.ok(second.baseline_established_at);
		assert.ok(second.last_seen_at);
	}

	// Dell establishes baseline on the deal independently.
	const dellInitial = await readVisit(dell.slug, "deal", dealId);
	assert.equal(dellInitial.baseline, true);
	assert.equal(dellInitial.unseen_count, 0);
	await ackVisit(dell.slug, "deal", dealId, {
		snapshot_receipt: dellInitial.snapshot_receipt,
	});
});

test("unseen changes track field details, prior/new values, actor attribution, and partner independence across all four kinds", async () => {
	// Deal edits by Dell and by a job.
	await asUser(
		blair,
		`update deal set closed_value = 900000, market_id = '${market}' where id = '${dealId}'`,
	);
	await asUser(
		blair,
		`update deal set closed_value = null where id = '${dealId}'`,
	);
	await asJob(
		"agent",
		`insert into deal_phase_change (deal_id, happened_at, phase) values ('${dealId}', '2026-03-01T12:00:00Z', 'negotiation')`,
		alex,
	);
	await asUser(
		blair,
		`insert into activity (id, kind, happened_at, summary) values ('${sharedNoteId}', 'note', '2026-03-01T13:00:00Z', 'Spoke with broker');
		insert into activity_about (activity_id, deal_id) values ('${sharedNoteId}', '${dealId}')`,
	);

	// Lead, client, vendor edits.
	await asUser(
		blair,
		`update party_role set stage = 'engaged' where party_id = '${leadId}' and role = 'lead'`,
	);
	await asUser(
		blair,
		`update client set status = 'paused' where party_id = '${clientId}'`,
	);
	await asUser(
		blair,
		`update party_role set is_target = true, offers = 'SBA 7a' where party_id = '${vendorId}' and role = 'vendor'`,
	);

	// Joe sees the unseen deal changes with exact prior/new values and attribution.
	const joeDeal = await readVisit(joe.slug, "deal", dealId);
	assert.equal(joeDeal.baseline, false);
	assert.equal(joeDeal.unseen_count, 4);
	assert.equal(joeDeal.changes.length, 4);
	assert.ok(joeDeal.changed_fields.includes("closed_value"));
	assert.ok(joeDeal.changed_fields.includes("market_id"));
	assert.ok(joeDeal.changed_fields.includes("phase"));
	assert.ok(joeDeal.changed_fields.includes("note"));

	const clearedValue = joeDeal.changes.find(
		(change) =>
			change.table_name === "deal" &&
			change.field === "closed_value" &&
			change.new_value === null,
	);
	assert.ok(clearedValue, "clearing closed_value shows known null new_value");
	assert.equal(clearedValue.prior_known, true);
	assert.equal(Number(clearedValue.prior_value), 900000);
	assert.equal(clearedValue.new_known, true);
	assert.equal(clearedValue.new_value, null);
	assert.equal(clearedValue.who, "Blair Example");
	assert.equal(clearedValue.job, null);

	const phaseMove = joeDeal.changes.find(
		(change) => change.table_name === "deal_phase_change",
	);
	assert.ok(
		phaseMove,
		"phase change appears with prior phase and job attribution",
	);
	assert.equal(phaseMove.field, "phase");
	assert.equal(phaseMove.prior_known, true);
	assert.equal(phaseMove.prior_value, "research");
	assert.equal(phaseMove.new_known, true);
	assert.equal(phaseMove.new_value, "negotiation");
	assert.equal(phaseMove.who, null);
	assert.equal(phaseMove.job, "agent");

	const noteChange = joeDeal.changes.find(
		(change) => change.table_name === "activity_about",
	);
	assert.ok(noteChange);
	assert.deepEqual(noteChange.source, { kind: "activity", id: sharedNoteId });

	// Joe acknowledges the deal; Dell still has all 4 unseen changes.
	const joeAck = await ackVisit(joe.slug, "deal", dealId, {
		snapshot_receipt: joeDeal.snapshot_receipt,
	});
	assert.equal(joeAck.baseline_established, false);
	assert.equal(joeAck.acknowledged_count, 4);
	assert.equal((await readVisit(joe.slug, "deal", dealId)).unseen_count, 0);

	const dellDeal = await readVisit(dell.slug, "deal", dealId);
	assert.equal(dellDeal.unseen_count, 4);
	await ackVisit(dell.slug, "deal", dealId, {
		snapshot_receipt: dellDeal.snapshot_receipt,
	});
	assert.equal((await readVisit(dell.slug, "deal", dealId)).unseen_count, 0);

	// Lead, client, vendor all surface unseen edits and clear independently.
	const joeLead = await readVisit(joe.slug, "lead", leadId);
	assert.equal(joeLead.unseen_count, 1);
	assert.equal(joeLead.changes[0]?.field, "stage");
	assert.equal(joeLead.changes[0]?.prior_value, "qualified");
	assert.equal(joeLead.changes[0]?.new_value, "engaged");
	await ackVisit(joe.slug, "lead", leadId, {
		snapshot_receipt: joeLead.snapshot_receipt,
	});
	assert.equal((await readVisit(joe.slug, "lead", leadId)).unseen_count, 0);

	const joeClient = await readVisit(joe.slug, "client", clientId);
	assert.equal(joeClient.unseen_count, 1);
	assert.equal(joeClient.changes[0]?.field, "status");
	assert.equal(joeClient.changes[0]?.prior_value, "engaged");
	assert.equal(joeClient.changes[0]?.new_value, "paused");
	await ackVisit(joe.slug, "client", clientId, {
		snapshot_receipt: joeClient.snapshot_receipt,
	});
	assert.equal((await readVisit(joe.slug, "client", clientId)).unseen_count, 0);

	const joeVendor = await readVisit(joe.slug, "vendor", vendorId);
	assert.equal(joeVendor.unseen_count, 1);
	assert.deepEqual(joeVendor.changes[0]?.fields.sort(), [
		"is_target",
		"offers",
	]);
	await ackVisit(joe.slug, "vendor", vendorId, {
		snapshot_receipt: joeVendor.snapshot_receipt,
	});
	assert.equal((await readVisit(joe.slug, "vendor", vendorId)).unseen_count, 0);

	// Updates read marks remain 100% untouched by record visit acknowledgments.
	const { rows: updateRows } = await db.query(
		`select read_at from home_update where id = '${homeUpdateId}'`,
	);
	assert.equal(updateRows[0]?.read_at, null);
});

test("dual-role party keeps client and vendor visit boundaries and role changes separate", async () => {
	const clientBase = await readVisit(joe.slug, "client", dualPartyId);
	const vendorBase = await readVisit(joe.slug, "vendor", dualPartyId);
	await ackVisit(joe.slug, "client", dualPartyId, {
		snapshot_receipt: clientBase.snapshot_receipt,
	});
	await ackVisit(joe.slug, "vendor", dualPartyId, {
		snapshot_receipt: vendorBase.snapshot_receipt,
	});

	await asUser(
		blair,
		`update party_role set is_target = true where party_id = '${dualPartyId}' and role = 'vendor'`,
	);

	assert.equal(
		(await readVisit(joe.slug, "client", dualPartyId)).unseen_count,
		0,
	);
	const vendorAfter = await readVisit(joe.slug, "vendor", dualPartyId);
	assert.equal(vendorAfter.unseen_count, 1);
});

test("late-committing lower change ID remains unseen after acknowledging a higher snapshot", async () => {
	const lateDeal = randomUUID();
	await asUser(
		alex,
		`insert into deal (id, name, owner_user_id) values ('${lateDeal}', 'Late Commit Deal', '${alex}')`,
	);
	const base = await readVisit(joe.slug, "deal", lateDeal);
	await ackVisit(joe.slug, "deal", lateDeal, {
		snapshot_receipt: base.snapshot_receipt,
	});

	// Open transaction A allocates a lower change.id and stays uncommitted.
	const txA = new pg.Client({
		connectionString,
		options: "-c search_path=next -c TimeZone=UTC",
	});
	await txA.connect();
	try {
		await txA.query("begin");
		await txA.query(
			`select set_config('engine.user_id', '${blair}', true);
			update deal set closed_value = 111000 where id = '${lateDeal}'`,
		);
		const lowerRes = await txA.query<{ id: string }>(
			`select max(id)::text as id from change where table_name = 'deal' and record ->> 'id' = '${lateDeal}'`,
		);
		const lowerId = lowerRes.rows[0]?.id;
		assert.ok(lowerId);

		// Concurrent transaction B allocates a higher change.id (on a next_step on the same deal) and commits first.
		await asUser(
			blair,
			`insert into next_step (what, deal_id) values ('Send LOI draft', '${lateDeal}')`,
		);

		// Joe reads while txA is still uncommitted: sees only the higher-ID next_step change.
		const snapshotWhileOpen = await readVisit(joe.slug, "deal", lateDeal);
		assert.equal(snapshotWhileOpen.unseen_count, 1);
		assert.equal(snapshotWhileOpen.changes[0]?.table_name, "next_step");
		const higherId = snapshotWhileOpen.snapshot_change_id;
		assert.ok(
			BigInt(higherId) > BigInt(lowerId),
			`expected higherId ${higherId} > lowerId ${lowerId}`,
		);

		// Now txA commits the lower-ID deal edit AFTER Joe read the snapshot.
		await txA.query("commit");

		// Omitting snapshot_receipt and sending only snapshot_change_id must be refused (Decision 222).
		const changeIdOnly = await httpRequest(
			joe.slug,
			`records/deal/${lateDeal}/visits`,
			{
				method: "POST",
				body: JSON.stringify({
					idempotency_key: randomUUID(),
					snapshot_change_id: higherId,
				}),
			},
		);
		assert.equal(changeIdOnly.status, 400);

		// Joe acknowledges the snapshot read before txA committed.
		await ackVisit(joe.slug, "deal", lateDeal, {
			snapshot_receipt: snapshotWhileOpen.snapshot_receipt,
		});

		// The lower-ID late commit MUST remain unseen!
		const afterAck = await readVisit(joe.slug, "deal", lateDeal);
		assert.equal(afterAck.unseen_count, 1);
		assert.equal(afterAck.changes[0]?.numeric_change_id, lowerId);
		assert.equal(afterAck.changes[0]?.field, "closed_value");
		assert.equal(Number(afterAck.changes[0]?.new_value), 111000);
		assert.equal(afterAck.last_seen_change_id, higherId);

		// Acknowledging the late commit clears it without moving last_seen_change_id backward.
		const lateAck = await ackVisit(joe.slug, "deal", lateDeal, {
			snapshot_receipt: afterAck.snapshot_receipt,
		});
		assert.equal(lateAck.last_seen_change_id, higherId);
		assert.equal((await readVisit(joe.slug, "deal", lateDeal)).unseen_count, 0);
	} finally {
		await txA.query("rollback").catch(() => {});
		await txA.end();
	}
});

test("out-of-order and replayed acknowledgments never move the watermark backward or drop newer marks", async () => {
	const orderDeal = randomUUID();
	await asUser(
		alex,
		`insert into deal (id, name, owner_user_id) values ('${orderDeal}', 'Order Deal', '${alex}')`,
	);
	const base = await readVisit(joe.slug, "deal", orderDeal);
	await ackVisit(joe.slug, "deal", orderDeal, {
		snapshot_receipt: base.snapshot_receipt,
	});

	await asUser(
		blair,
		`update deal set closed_value = 200000 where id = '${orderDeal}'`,
	);
	const snap1 = await readVisit(joe.slug, "deal", orderDeal);
	assert.equal(snap1.unseen_count, 1);

	await asUser(
		blair,
		`update deal set closed_value = 300000 where id = '${orderDeal}'`,
	);
	const snap2 = await readVisit(joe.slug, "deal", orderDeal);
	assert.equal(snap2.unseen_count, 2);
	assert.ok(
		BigInt(snap2.snapshot_change_id) > BigInt(snap1.snapshot_change_id),
	);

	// Acknowledge newer snap2 FIRST via HTTP with an idempotency key.
	const key2 = randomUUID();
	const res2 = await httpRequest("joe", `records/deal/${orderDeal}/visits`, {
		method: "POST",
		body: JSON.stringify({
			idempotency_key: key2,
			snapshot_receipt: snap2.snapshot_receipt,
		}),
	});
	assert.equal(res2.status, 200);
	const body2 = (await res2.json()) as AcknowledgeVisitResult;
	assert.equal(body2.last_seen_change_id, snap2.snapshot_change_id);
	assert.equal(body2.acknowledged_count, 2);

	// Acknowledge older snap1 SECOND (out of order): watermark must NOT regress, newer change stays seen.
	const key1 = randomUUID();
	const res1 = await httpRequest("joe", `records/deal/${orderDeal}/visits`, {
		method: "POST",
		body: JSON.stringify({
			idempotency_key: key1,
			snapshot_receipt: snap1.snapshot_receipt,
		}),
	});
	assert.equal(res1.status, 200);
	const body1 = (await res1.json()) as AcknowledgeVisitResult;
	assert.equal(body1.last_seen_change_id, snap2.snapshot_change_id);
	assert.equal(body1.acknowledged_count, 0);
	assert.equal((await readVisit(joe.slug, "deal", orderDeal)).unseen_count, 0);

	// Replay key2 returns exact same receipt with replayed: true.
	const replay = await httpRequest("joe", `records/deal/${orderDeal}/visits`, {
		method: "POST",
		body: JSON.stringify({
			idempotency_key: key2,
			snapshot_receipt: snap2.snapshot_receipt,
		}),
	});
	assert.equal(replay.status, 200);
	const replayBody = (await replay.json()) as Record<string, unknown>;
	assert.equal(replayBody.replayed, true);
	assert.equal(replayBody.last_seen_change_id, snap2.snapshot_change_id);

	// Reusing key2 with different arguments returns 409 key_reuse.
	const conflict = await httpRequest(
		"joe",
		`records/deal/${orderDeal}/visits`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: key2,
				snapshot_receipt: snap1.snapshot_receipt,
			}),
		},
	);
	assert.equal(conflict.status, 409);

	// Omitting snapshot_receipt (sending only snapshot_change_id) is refused per Decision 222.
	await asUser(
		blair,
		`update deal set closed_value = 350000 where id = '${orderDeal}'`,
	);
	const mid = await readVisit(joe.slug, "deal", orderDeal);
	await asUser(
		blair,
		`update deal set closed_value = 400000 where id = '${orderDeal}'`,
	);
	const missingReceiptRes = await httpRequest(
		joe.slug,
		`records/deal/${orderDeal}/visits`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				snapshot_change_id: mid.snapshot_change_id,
			}),
		},
	);
	assert.equal(missingReceiptRes.status, 400);
	const missingReceiptBody = (await missingReceiptRes.json()) as {
		error: string;
		fields?: string[];
	};
	assert.equal(missingReceiptBody.error, "missing_required");
	assert.deepEqual(missingReceiptBody.fields, ["snapshot_receipt"]);

	// Direct helper also refuses missing snapshot_receipt.
	await assert.rejects(
		ackVisit(joe.slug, "deal", orderDeal, {
			snapshot_change_id: mid.snapshot_change_id,
		} as unknown as {
			snapshot_receipt: string;
			snapshot_change_id?: string | number;
		}),
		(error: unknown) =>
			error instanceof SaveRefusal &&
			error.refusal.status === 400 &&
			error.refusal.error === "missing_required",
	);

	// Acknowledging with mid.snapshot_receipt (and matching snapshot_change_id) clears mid and preserves the later edit.
	const receiptAck = await ackVisit(joe.slug, "deal", orderDeal, {
		snapshot_receipt: mid.snapshot_receipt,
		snapshot_change_id: mid.snapshot_change_id,
	});
	assert.equal(receiptAck.last_seen_change_id, mid.snapshot_change_id);
	const remaining = await readVisit(joe.slug, "deal", orderDeal);
	assert.equal(remaining.unseen_count, 1);
	assert.equal(Number(remaining.changes[0]?.new_value), 400000);
});

test("restricted mailbox sources never leak to the other partner and surface only when authorized", async () => {
	// File an email in Dell's mailbox ONLY (not Joe's).
	await asJob(
		"mail_capture",
		`insert into activity (id, kind, happened_at, summary)
			values ('${privateEmailId}', 'email', '2026-03-02T12:00:00Z', 'Private thread');
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${privateEmailId}', 'msg-private@example.test', 'owner@example.test', 'Confidential terms', 'Private body');
		insert into email_mailbox (activity_id, user_id) values ('${privateEmailId}', '${blair}');
		insert into activity_about (activity_id, deal_id) values ('${privateEmailId}', '${dealId}')`,
		blair,
	);

	// Joe must see ZERO unseen changes and zero mention of Dell's private email.
	const joeView = await readVisit(joe.slug, "deal", dealId);
	assert.equal(joeView.unseen_count, 0);
	assert.deepEqual(joeView.changes, []);

	// Dell DOES see the filed email.
	const dellView = await readVisit(dell.slug, "deal", dealId);
	assert.equal(dellView.unseen_count, 1);
	assert.deepEqual(dellView.changes[0]?.source, {
		kind: "email",
		id: privateEmailId,
	});
	const privateChangeId = dellView.changes[0]?.numeric_change_id;
	assert.ok(privateChangeId);

	// Joe cannot acknowledge Dell's private email change_id or Dell's snapshot_receipt.
	await assert.rejects(
		ackVisit(joe.slug, "deal", dealId, {
			snapshot_receipt: joeView.snapshot_receipt,
			snapshot_change_id: privateChangeId,
		}),
		(error: unknown) =>
			error instanceof SaveRefusal && error.refusal.status === 400,
	);
	await assert.rejects(
		ackVisit(joe.slug, "deal", dealId, {
			snapshot_receipt: dellView.snapshot_receipt,
		}),
		(error: unknown) =>
			error instanceof SaveRefusal && error.refusal.status === 400,
	);

	// Once Joe receives the email in Joe's mailbox, it becomes visible to Joe.
	await asJob(
		"mail_capture",
		`insert into email_mailbox (activity_id, user_id) values ('${privateEmailId}', '${alex}')`,
		alex,
	);
	const joeAfterMailbox = await readVisit(joe.slug, "deal", dealId);
	assert.equal(joeAfterMailbox.unseen_count, 1);
	assert.deepEqual(joeAfterMailbox.changes[0]?.source, {
		kind: "email",
		id: privateEmailId,
	});
});

test("imported changes report explicit unknown values and exclude automatic causes", async () => {
	// Fresh deal with an imported change added AFTER Joe establishes baseline.
	const histDeal = randomUUID();
	const impAfter = randomUUID();
	const autoAfter = randomUUID();
	await asUser(
		alex,
		`insert into deal (id, name, owner_user_id) values ('${histDeal}', 'Imported Deal', '${alex}')`,
	);
	const base = await readVisit(joe.slug, "deal", histDeal);
	await ackVisit(joe.slug, "deal", histDeal, {
		snapshot_receipt: base.snapshot_receipt,
	});

	await db.query(`begin;
		set local role none;
		alter table imported_change disable trigger stamp_imported_change;
		insert into imported_change (id, table_name, record, old_value_absent, new_value_absent, field, source_event, changed_by_user_id, changed_at)
		values
			('${impAfter}', 'deal', '{"id":"${histDeal}"}', true, true, 'closed_value',
				jsonb_build_object('id', '${impAfter}'::uuid, 'verb', 'update-deal', 'cause', 'human_stated', 'actor_id', 'example'),
				'${blair}', '2026-03-05T12:00:00Z'),
			('${autoAfter}', 'deal', '{"id":"${histDeal}"}', false, false, 'owner_user_id',
				jsonb_build_object('id', '${autoAfter}'::uuid, 'verb', 'update-deal', 'cause', 'automation_job', 'actor_id', 'example'),
				'${blair}', '2026-03-05T13:00:00Z');
		alter table imported_change enable trigger stamp_imported_change;
		commit;`);

	const afterImport = await readVisit(joe.slug, "deal", histDeal);
	assert.equal(afterImport.unseen_count, 1);
	assert.equal(afterImport.changes[0]?.change_id, `imported:${impAfter}`);
	assert.equal(afterImport.changes[0]?.prior_known, false);
	assert.equal(afterImport.changes[0]?.prior_value, null);
	assert.equal(afterImport.changes[0]?.new_known, false);
	assert.equal(afterImport.changes[0]?.new_value, null);
	assert.equal(afterImport.changes[0]?.who, "Blair Example");

	await ackVisit(joe.slug, "deal", histDeal, {
		snapshot_receipt: afterImport.snapshot_receipt,
	});
	assert.equal((await readVisit(joe.slug, "deal", histDeal)).unseen_count, 0);
});

test("missing records, wrong kinds, non-partners, and invalid or fabricated snapshot IDs are refused", async () => {
	const missing = randomUUID();
	const validSnap = await readVisit(joe.slug, "deal", dealId);

	// Missing record UUID -> 404 on GET and POST.
	const getMissing = await httpRequest("joe", `records/deal/${missing}/visits`);
	assert.equal(getMissing.status, 404);
	const postMissing = await httpRequest(
		"joe",
		`records/deal/${missing}/visits`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				snapshot_receipt: validSnap.snapshot_receipt,
			}),
		},
	);
	assert.equal(postMissing.status, 404);

	// Wrong kind for existing party (clientId is not a vendor; dealId is not a lead) -> 404.
	assert.equal(
		(await httpRequest("joe", `records/vendor/${clientId}/visits`)).status,
		404,
	);
	assert.equal(
		(await httpRequest("joe", `records/lead/${dealId}/visits`)).status,
		404,
	);

	// Unknown record kind -> 400.
	assert.equal(
		(await httpRequest("joe", `records/invoice/${dealId}/visits`)).status,
		400,
	);

	// Non-partner user -> 403 on GET and POST.
	const nonPartnerRead = await httpRequest(
		"claude",
		`records/deal/${dealId}/visits`,
	);
	assert.equal(nonPartnerRead.status, 403);
	const nonPartnerAck = await httpRequest(
		"claude",
		`records/deal/${dealId}/visits`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				snapshot_receipt: validSnap.snapshot_receipt,
			}),
		},
	);
	assert.equal(nonPartnerAck.status, 403);

	// Negative, non-numeric, future fabricated, and cross-record snapshot_change_id (with or without receipt) -> 400.
	await asUser(
		blair,
		`update deal set closed_value = 777000 where id = '${otherDealId}'`,
	);
	const otherChangeRes = await db.query<{ id: string }>(
		`select max(id)::text as id from change where table_name = 'deal' and record ->> 'id' = '${otherDealId}'`,
	);
	const otherChangeId = otherChangeRes.rows[0]?.id;
	assert.ok(otherChangeId);

	for (const badId of ["-1", "abc", "999999999999", otherChangeId]) {
		const res = await httpRequest("joe", `records/deal/${dealId}/visits`, {
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				snapshot_receipt: validSnap.snapshot_receipt,
				snapshot_change_id: badId,
			}),
		});
		assert.equal(
			res.status,
			400,
			`expected 400 for bad snapshot_change_id ${badId}`,
		);
	}

	// Malformed or cross-record snapshot_receipt -> 400.
	const otherSnap = await readVisit(joe.slug, "deal", otherDealId);
	for (const badReceipt of [
		"not-valid-base64!!!",
		otherSnap.snapshot_receipt,
	]) {
		const res = await httpRequest("joe", `records/deal/${dealId}/visits`, {
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				snapshot_receipt: badReceipt,
			}),
		});
		assert.equal(res.status, 400);
	}

	// GET route succeeds with valid query and rejects unknown query parameters.
	const goodGet = await httpRequest(
		"joe",
		`records/deal/${dealId}/visits?limit=10`,
	);
	assert.equal(goodGet.status, 200);
	const badQuery = await httpRequest(
		"joe",
		`records/deal/${dealId}/visits?bogus=1`,
	);
	assert.equal(badQuery.status, 400);
});

test("paged visit snapshot acknowledges only loaded changes and preserves unloaded ones", async () => {
	const pagedDeal = randomUUID();
	await asUser(
		alex,
		`insert into deal (id, name, owner_user_id) values ('${pagedDeal}', 'Paged Deal', '${alex}')`,
	);
	const base = await readVisit(joe.slug, "deal", pagedDeal);
	await ackVisit(joe.slug, "deal", pagedDeal, {
		snapshot_receipt: base.snapshot_receipt,
	});

	await asUser(
		blair,
		`update deal set closed_value = 500000 where id = '${pagedDeal}'`,
	);
	await asUser(
		blair,
		`update deal set closed_value = 600000 where id = '${pagedDeal}'`,
	);

	const page1 = await readVisit(joe.slug, "deal", pagedDeal, { limit: 1 });
	assert.equal(page1.unseen_count, 2);
	assert.equal(page1.has_more, true);
	assert.equal(page1.changes.length, 1);
	assert.equal(Number(page1.changes[0]?.new_value), 600000);

	// Acknowledging page1 clears only the 1 represented change; the unloaded older edit stays unseen.
	const ack1 = await ackVisit(joe.slug, "deal", pagedDeal, {
		snapshot_receipt: page1.snapshot_receipt,
	});
	assert.equal(ack1.acknowledged_count, 1);

	const page2 = await readVisit(joe.slug, "deal", pagedDeal);
	assert.equal(page2.unseen_count, 1);
	assert.equal(page2.has_more, false);
	assert.equal(Number(page2.changes[0]?.new_value), 500000);
});

test("uppercase record UUIDs on GET and POST return identical unseen counts and acknowledge cleanly", async () => {
	const upperDeal = randomUUID();
	const upperId = upperDeal.toUpperCase();
	await asUser(
		alex,
		`insert into deal (id, name, owner_user_id) values ('${upperDeal}', 'Uppercase UUID Deal', '${alex}')`,
	);

	// Establish baseline with lowercase UUID.
	const base = await readVisit(joe.slug, "deal", upperDeal);
	await ackVisit(joe.slug, "deal", upperDeal, {
		snapshot_receipt: base.snapshot_receipt,
	});

	// Make one unseen edit.
	await asUser(
		blair,
		`update deal set closed_value = 425000 where id = '${upperDeal}'`,
	);

	// HTTP GET with lowercase and uppercase UUID must match identically.
	const lowerRes = await httpRequest("joe", `records/deal/${upperDeal}/visits`);
	assert.equal(lowerRes.status, 200);
	const lowerSnap = (await lowerRes.json()) as RecordVisitSnapshot;
	assert.equal(lowerSnap.unseen_count, 1);

	const upperRes = await httpRequest("joe", `records/deal/${upperId}/visits`);
	assert.equal(upperRes.status, 200);
	const upperSnap = (await upperRes.json()) as RecordVisitSnapshot;
	assert.equal(upperSnap.unseen_count, 1);
	assert.equal(upperSnap.record_id, upperDeal);
	assert.deepEqual(upperSnap.changes, lowerSnap.changes);

	// Direct helper with uppercase UUID must also find the unseen change.
	const directUpper = await readVisit(joe.slug, "deal", upperId);
	assert.equal(directUpper.unseen_count, 1);

	// HTTP POST with uppercase UUID and snapshot_receipt acknowledges cleanly, and same-key replay with lowercase matches.
	const ackKey = randomUUID();
	const upperPost = await httpRequest("joe", `records/deal/${upperId}/visits`, {
		method: "POST",
		body: JSON.stringify({
			idempotency_key: ackKey,
			snapshot_receipt: upperSnap.snapshot_receipt,
		}),
	});
	assert.equal(upperPost.status, 200);
	const upperPostBody = (await upperPost.json()) as {
		ok: boolean;
		record_id: string;
		acknowledged_count: number;
	};
	assert.equal(upperPostBody.ok, true);
	assert.equal(upperPostBody.record_id, upperDeal);
	assert.equal(upperPostBody.acknowledged_count, 1);

	const lowerReplay = await httpRequest(
		"joe",
		`records/deal/${upperDeal}/visits`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: ackKey,
				snapshot_receipt: upperSnap.snapshot_receipt,
			}),
		},
	);
	assert.equal(lowerReplay.status, 200);
	assert.equal(
		((await lowerReplay.json()) as { replayed?: boolean }).replayed,
		true,
	);

	const afterAck = await httpRequest("joe", `records/deal/${upperId}/visits`);
	assert.equal(afterAck.status, 200);
	assert.equal(
		((await afterAck.json()) as RecordVisitSnapshot).unseen_count,
		0,
	);
});
