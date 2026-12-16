import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import pg from "pg";
import { runMorningDigest } from "./morning-digest.ts";
import { nextTransaction } from "./next-connection.ts";
import { stampNextSave } from "./next-save.ts";
import {
	type AcknowledgeVisitInput,
	type AcknowledgeVisitResult,
	acknowledgeRecordVisit,
	type RecordKind,
	type RecordVisitSnapshot,
} from "./record-visits.ts";
import { SaveRefusal } from "./save.ts";
import { readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, connectionString, writerUrl, request, save } =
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

const partnerA = { slug: "partner_a", id: alex };
const partnerB = { slug: "partner_b", id: blair };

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
	const query = options?.limit === undefined ? "" : `?limit=${options.limit}`;
	const response = await httpRequest(
		partnerSlug,
		`records/${kind}/${recordId}/visits${query}`,
	);
	assert.equal(response.status, 200);
	return response.json<RecordVisitSnapshot>();
}

async function ackVisit(
	partnerSlug: string,
	kind: RecordKind,
	recordId: string,
	input: AcknowledgeVisitInput,
): Promise<AcknowledgeVisitResult> {
	return nextTransaction(writerUrl, "save", async (tx) => {
		await stampNextSave(tx, { user: partnerSlug });
		const userId = partnerSlug === "partner_a" ? alex : blair;
		return acknowledgeRecordVisit(tx, userId, kind, recordId, input);
	});
}

async function establishBaseline(slug: string, kind: RecordKind, id: string) {
	const snapshot = await readVisit(slug, kind, id);
	return ackVisit(slug, kind, id, {
		snapshot_receipt: snapshot.snapshot_receipt,
	});
}

async function newVisitDeal(name: string) {
	const id = randomUUID();
	await asUser(
		alex,
		`insert into deal (id, name, owner_user_id) values ('${id}', '${name}', '${alex}')`,
	);
	return id;
}

async function visitTables(id: string) {
	const { rows: visits } = await db.query(
		"select * from record_seen where record_id = $1 order by user_id, record_kind",
		[id],
	);
	const { rows: keys } = await db.query<{
		user_id: string;
		change_source: string;
		change_key: string;
	}>(
		`select * from record_seen_change where record_id = $1
		order by user_id, record_kind, change_source, change_key`,
		[id],
	);
	return { visits, keys };
}

async function storedSnapshot(token: string) {
	const {
		rows: [snapshot],
	} = await db.query<{
		user_id: string;
		record_kind: string;
		record_id: string;
		native_change_ids: string[];
		imported_keys: string[];
		snapshot_change_id: string;
		is_baseline: boolean;
		lifetime_seconds: number;
	}>(
		`select user_id, record_kind, record_id, native_change_ids::text[],
			imported_keys, snapshot_change_id::text, is_baseline,
			extract(epoch from expires_at - created_at)::int as lifetime_seconds
		from record_visit_snapshot where token = $1`,
		[token],
	);
	assert.ok(snapshot);
	return snapshot;
}

async function addImportedChanges(
	deal: string,
	keys: string[],
	changedAt = "2026-12-02T16:00:00Z",
	cause = "human_stated",
) {
	await db.query("begin");
	try {
		await db.query(
			"alter table imported_change disable trigger stamp_imported_change",
		);
		await db.query(
			`insert into imported_change (id, table_name, record, old_value_absent,
				new_value_absent, field, source_event, changed_by_user_id, changed_at)
			select id, 'deal', jsonb_build_object('id', $1::uuid), true, true, 'closed_value',
				jsonb_build_object('id', id, 'verb', 'update-deal', 'cause', $5::text, 'actor_id', 'example'),
				$2::uuid, $4::timestamptz
			from unnest($3::uuid[]) as source(id)`,
			[deal, blair, keys, changedAt, cause],
		);
		await db.query(
			"alter table imported_change enable trigger stamp_imported_change",
		);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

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
		insert into app_user (id, slug, is_account_partner) values
			('${alex}', 'partner_a', true),
			('${blair}', 'partner_b', true),
			('${helper}', 'claude', default);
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

beforeEach(async () => {
	await db.query(
		"truncate record_seen_change, record_seen, record_visit_snapshot",
	);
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
			await stampNextSave(tx, { user: "partner_a" });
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
		const initial = await readVisit(partnerA.slug, kind, id);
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

		const ack = await ackVisit(partnerA.slug, kind, id, {
			snapshot_receipt: initial.snapshot_receipt,
		});
		assert.equal(ack.ok, true);
		assert.equal(ack.baseline_established, true);
		assert.equal(ack.last_seen_change_id, initial.snapshot_change_id);

		const second = await readVisit(partnerA.slug, kind, id);
		assert.equal(second.baseline, false);
		assert.equal(second.unseen_count, 0);
		assert.deepEqual(second.changes, []);
		assert.equal(second.last_seen_change_id, initial.snapshot_change_id);
		assert.ok(second.baseline_established_at);
		assert.ok(second.last_seen_at);
	}

	// Partner B establishes baseline on the deal independently.
	const dellInitial = await readVisit(partnerB.slug, "deal", dealId);
	assert.equal(dellInitial.baseline, true);
	assert.equal(dellInitial.unseen_count, 0);
	await ackVisit(partnerB.slug, "deal", dealId, {
		snapshot_receipt: dellInitial.snapshot_receipt,
	});
});

test("first-open wire fixtures cover the exact baseline for each partner independently", async () => {
	for (const [actor, other, label] of [
		[partnerA, partnerB, "First partner baseline"],
		[partnerB, partnerA, "Second partner baseline"],
	] as const) {
		const id = await newVisitDeal(label);
		const imported = randomUUID();
		await addImportedChanges(id, [imported]);
		const {
			rows: [native],
		} = await db.query<{ id: string }>(
			"select id::text from change where table_name = 'deal' and record ->> 'id' = $1",
			[id],
		);
		assert.ok(native);
		const view = await readVisit(actor.slug, "deal", id);
		const otherView = await readVisit(other.slug, "deal", id);
		assert.match(view.snapshot_receipt, TOKEN_PATTERN);
		assert.equal(Buffer.from(view.snapshot_receipt, "base64url").length, 32);
		assert.notEqual(view.snapshot_receipt, otherView.snapshot_receipt);
		assert.deepEqual(view, {
			record_kind: "deal",
			record_id: id,
			baseline: true,
			last_seen_change_id: "0",
			last_seen_at: null,
			baseline_established_at: null,
			snapshot_change_id: native.id,
			snapshot_receipt: view.snapshot_receipt,
			unseen_count: 0,
			has_more: false,
			changed_fields: [],
			changes: [],
		} satisfies RecordVisitSnapshot);
		assert.deepEqual(await storedSnapshot(view.snapshot_receipt), {
			user_id: actor.id,
			record_kind: "deal",
			record_id: id,
			native_change_ids: [native.id],
			imported_keys: [imported],
			snapshot_change_id: native.id,
			is_baseline: true,
			lifetime_seconds: 86400,
		});
		assert.equal(
			(await storedSnapshot(otherView.snapshot_receipt)).user_id,
			other.id,
		);
		assert.deepEqual(await visitTables(id), { visits: [], keys: [] });

		const [status, ack] = await save(
			{ user: actor.slug },
			`records/deal/${id}/visits`,
			{
				idempotency_key: randomUUID(),
				snapshot_receipt: view.snapshot_receipt,
				snapshot_change_id: view.snapshot_change_id,
			},
		);
		assert.equal(status, 200);
		assert.equal(typeof ack.last_seen_at, "string");
		assert.match(
			String(ack.last_seen_at),
			/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/,
		);
		assert.deepEqual(ack, {
			ok: true,
			record_kind: "deal",
			record_id: id,
			baseline_established: true,
			last_seen_change_id: native.id,
			last_seen_at: ack.last_seen_at,
			baseline_established_at: ack.last_seen_at,
			acknowledged_count: 2,
		});
		const stored = await visitTables(id);
		assert.deepEqual(
			stored.visits.map((row) => row.user_id),
			[actor.id],
		);
		assert.deepEqual(
			stored.keys.map(({ user_id, change_source, change_key }) => [
				user_id,
				change_source,
				change_key,
			]),
			[
				[actor.id, "change", native.id],
				[actor.id, "imported", imported],
			],
		);
		assert.equal((await readVisit(other.slug, "deal", id)).baseline, true);
	}
});

test("unseen changes track field details, prior/new values, actor attribution, and partner independence across all four kinds", async () => {
	for (const [slug, kind, id] of [
		[partnerA.slug, "deal", dealId],
		[partnerB.slug, "deal", dealId],
		[partnerA.slug, "lead", leadId],
		[partnerA.slug, "client", clientId],
		[partnerA.slug, "vendor", vendorId],
	] as const) {
		await establishBaseline(slug, kind, id);
	}

	// Deal edits by Partner B and by a job.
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

	// Partner A sees the unseen deal changes with exact prior/new values and attribution.
	const joeDeal = await readVisit(partnerA.slug, "deal", dealId);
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

	// Partner A acknowledges the deal; Partner B still has all 4 unseen changes.
	const joeAck = await ackVisit(partnerA.slug, "deal", dealId, {
		snapshot_receipt: joeDeal.snapshot_receipt,
	});
	assert.equal(joeAck.baseline_established, false);
	assert.equal(joeAck.acknowledged_count, 4);
	assert.equal(
		(await readVisit(partnerA.slug, "deal", dealId)).unseen_count,
		0,
	);

	const dellDeal = await readVisit(partnerB.slug, "deal", dealId);
	assert.equal(dellDeal.unseen_count, 4);
	await ackVisit(partnerB.slug, "deal", dealId, {
		snapshot_receipt: dellDeal.snapshot_receipt,
	});
	assert.equal(
		(await readVisit(partnerB.slug, "deal", dealId)).unseen_count,
		0,
	);

	// Lead, client, vendor all surface unseen edits and clear independently.
	const joeLead = await readVisit(partnerA.slug, "lead", leadId);
	assert.equal(joeLead.unseen_count, 1);
	assert.equal(joeLead.changes[0]?.field, "stage");
	assert.equal(joeLead.changes[0]?.prior_value, "qualified");
	assert.equal(joeLead.changes[0]?.new_value, "engaged");
	await ackVisit(partnerA.slug, "lead", leadId, {
		snapshot_receipt: joeLead.snapshot_receipt,
	});
	assert.equal(
		(await readVisit(partnerA.slug, "lead", leadId)).unseen_count,
		0,
	);

	const joeClient = await readVisit(partnerA.slug, "client", clientId);
	assert.equal(joeClient.unseen_count, 1);
	assert.equal(joeClient.changes[0]?.field, "status");
	assert.equal(joeClient.changes[0]?.prior_value, "engaged");
	assert.equal(joeClient.changes[0]?.new_value, "paused");
	await ackVisit(partnerA.slug, "client", clientId, {
		snapshot_receipt: joeClient.snapshot_receipt,
	});
	assert.equal(
		(await readVisit(partnerA.slug, "client", clientId)).unseen_count,
		0,
	);

	const joeVendor = await readVisit(partnerA.slug, "vendor", vendorId);
	assert.equal(joeVendor.unseen_count, 1);
	assert.deepEqual(joeVendor.changes[0]?.fields.sort(), [
		"is_target",
		"offers",
	]);
	await ackVisit(partnerA.slug, "vendor", vendorId, {
		snapshot_receipt: joeVendor.snapshot_receipt,
	});
	assert.equal(
		(await readVisit(partnerA.slug, "vendor", vendorId)).unseen_count,
		0,
	);

	// Updates read marks remain 100% untouched by record visit acknowledgments.
	const { rows: updateRows } = await db.query(
		`select read_at from home_update where id = '${homeUpdateId}'`,
	);
	assert.equal(updateRows[0]?.read_at, null);
});

test("dual-role party keeps client and vendor visit boundaries and role changes separate", async () => {
	const clientBase = await readVisit(partnerA.slug, "client", dualPartyId);
	const vendorBase = await readVisit(partnerA.slug, "vendor", dualPartyId);
	await ackVisit(partnerA.slug, "client", dualPartyId, {
		snapshot_receipt: clientBase.snapshot_receipt,
	});
	await ackVisit(partnerA.slug, "vendor", dualPartyId, {
		snapshot_receipt: vendorBase.snapshot_receipt,
	});

	await asUser(
		blair,
		`update party_role set is_target = true where party_id = '${dualPartyId}' and role = 'vendor'`,
	);

	assert.equal(
		(await readVisit(partnerA.slug, "client", dualPartyId)).unseen_count,
		0,
	);
	const vendorAfter = await readVisit(partnerA.slug, "vendor", dualPartyId);
	assert.equal(vendorAfter.unseen_count, 1);
});

test("late-committing lower change ID remains unseen after acknowledging a higher snapshot", async () => {
	const lateDeal = randomUUID();
	await asUser(
		alex,
		`insert into deal (id, name, owner_user_id) values ('${lateDeal}', 'Late Commit Deal', '${alex}')`,
	);
	const base = await readVisit(partnerA.slug, "deal", lateDeal);
	await ackVisit(partnerA.slug, "deal", lateDeal, {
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

		// Partner A reads while txA is still uncommitted: sees only the higher-ID next_step change.
		const snapshotWhileOpen = await readVisit(partnerA.slug, "deal", lateDeal);
		assert.equal(snapshotWhileOpen.unseen_count, 1);
		assert.equal(snapshotWhileOpen.changes[0]?.table_name, "next_step");
		const higherId = snapshotWhileOpen.snapshot_change_id;
		assert.ok(
			BigInt(higherId) > BigInt(lowerId),
			`expected higherId ${higherId} > lowerId ${lowerId}`,
		);
		assert.deepEqual(
			(await storedSnapshot(snapshotWhileOpen.snapshot_receipt))
				.native_change_ids,
			[higherId],
		);

		// Omitting snapshot_receipt and sending only snapshot_change_id must be refused (Decision 222).
		const changeIdOnly = await httpRequest(
			partnerA.slug,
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

		const higherAck = await ackVisit(partnerA.slug, "deal", lateDeal, {
			snapshot_receipt: snapshotWhileOpen.snapshot_receipt,
		});
		assert.equal(higherAck.acknowledged_count, 1);
		assert.equal(higherAck.last_seen_change_id, higherId);
		assert.deepEqual(
			(await visitTables(lateDeal)).keys.map(({ user_id, change_key }) => [
				user_id,
				change_key,
			]),
			[base.snapshot_change_id, higherId].sort().map((key) => [alex, key]),
		);

		await txA.query("commit");

		// The lower-ID late commit MUST remain unseen!
		const afterAck = await readVisit(partnerA.slug, "deal", lateDeal);
		assert.equal(afterAck.unseen_count, 1);
		assert.equal(afterAck.changes[0]?.numeric_change_id, lowerId);
		assert.equal(afterAck.changes[0]?.field, "closed_value");
		assert.equal(Number(afterAck.changes[0]?.new_value), 111000);
		assert.equal(afterAck.last_seen_change_id, higherId);
		assert.deepEqual(
			(await storedSnapshot(afterAck.snapshot_receipt)).native_change_ids,
			[lowerId],
		);

		// Acknowledging the late commit clears it without moving last_seen_change_id backward.
		const lateAck = await ackVisit(partnerA.slug, "deal", lateDeal, {
			snapshot_receipt: afterAck.snapshot_receipt,
		});
		assert.equal(lateAck.last_seen_change_id, higherId);
		assert.equal(lateAck.acknowledged_count, 1);
		assert.equal(
			lateAck.baseline_established_at,
			higherAck.baseline_established_at,
		);
		const seen = await visitTables(lateDeal);
		const [status, olderAck] = await save(
			{ user: partnerA.slug },
			`records/deal/${lateDeal}/visits`,
			{
				idempotency_key: randomUUID(),
				snapshot_receipt: snapshotWhileOpen.snapshot_receipt,
			},
		);
		assert.equal(status, 200);
		assert.equal(olderAck.acknowledged_count, 0);
		assert.equal(olderAck.last_seen_change_id, higherId);
		assert.deepEqual((await visitTables(lateDeal)).keys, seen.keys);
		assert.equal(
			(await readVisit(partnerA.slug, "deal", lateDeal)).unseen_count,
			0,
		);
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
	const base = await readVisit(partnerA.slug, "deal", orderDeal);
	await ackVisit(partnerA.slug, "deal", orderDeal, {
		snapshot_receipt: base.snapshot_receipt,
	});

	await asUser(
		blair,
		`update deal set closed_value = 200000 where id = '${orderDeal}'`,
	);
	const snap1 = await readVisit(partnerA.slug, "deal", orderDeal);
	assert.equal(snap1.unseen_count, 1);

	await asUser(
		blair,
		`update deal set closed_value = 300000 where id = '${orderDeal}'`,
	);
	const snap2 = await readVisit(partnerA.slug, "deal", orderDeal);
	assert.equal(snap2.unseen_count, 2);
	assert.ok(
		BigInt(snap2.snapshot_change_id) > BigInt(snap1.snapshot_change_id),
	);

	// Acknowledge newer snap2 FIRST via HTTP with an idempotency key.
	const key2 = randomUUID();
	const res2 = await httpRequest(
		"partner_a",
		`records/deal/${orderDeal}/visits`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: key2,
				snapshot_receipt: snap2.snapshot_receipt,
			}),
		},
	);
	assert.equal(res2.status, 200);
	const body2 = (await res2.json()) as AcknowledgeVisitResult;
	assert.equal(body2.last_seen_change_id, snap2.snapshot_change_id);
	assert.equal(body2.acknowledged_count, 2);

	// Acknowledge older snap1 SECOND (out of order): watermark must NOT regress, newer change stays seen.
	const key1 = randomUUID();
	const res1 = await httpRequest(
		"partner_a",
		`records/deal/${orderDeal}/visits`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: key1,
				snapshot_receipt: snap1.snapshot_receipt,
			}),
		},
	);
	assert.equal(res1.status, 200);
	const body1 = (await res1.json()) as AcknowledgeVisitResult;
	assert.equal(body1.last_seen_change_id, snap2.snapshot_change_id);
	assert.equal(body1.acknowledged_count, 0);
	assert.equal(
		(await readVisit(partnerA.slug, "deal", orderDeal)).unseen_count,
		0,
	);

	// Replay key2 returns exact same receipt with replayed: true.
	const replay = await httpRequest(
		"partner_a",
		`records/deal/${orderDeal}/visits`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: key2,
				snapshot_receipt: snap2.snapshot_receipt,
			}),
		},
	);
	assert.equal(replay.status, 200);
	const replayBody = (await replay.json()) as Record<string, unknown>;
	assert.equal(replayBody.replayed, true);
	assert.equal(replayBody.last_seen_change_id, snap2.snapshot_change_id);

	// Reusing key2 with different arguments returns 409 key_reuse.
	const conflict = await httpRequest(
		"partner_a",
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
	assert.equal((await conflict.json<{ error: string }>()).error, "key_reuse");

	// Omitting snapshot_receipt (sending only snapshot_change_id) is refused per Decision 222.
	await asUser(
		blair,
		`update deal set closed_value = 350000 where id = '${orderDeal}'`,
	);
	const mid = await readVisit(partnerA.slug, "deal", orderDeal);
	await asUser(
		blair,
		`update deal set closed_value = 400000 where id = '${orderDeal}'`,
	);
	const missingReceiptRes = await httpRequest(
		partnerA.slug,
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
	const missingReceipt = {
		snapshot_receipt: mid.snapshot_receipt,
		snapshot_change_id: mid.snapshot_change_id,
	};
	Reflect.deleteProperty(missingReceipt, "snapshot_receipt");
	await assert.rejects(
		ackVisit(partnerA.slug, "deal", orderDeal, missingReceipt),
		(error: unknown) =>
			error instanceof SaveRefusal &&
			error.refusal.status === 400 &&
			error.refusal.error === "missing_required",
	);

	// Acknowledging with mid.snapshot_receipt (and matching snapshot_change_id) clears mid and preserves the later edit.
	const receiptAck = await ackVisit(partnerA.slug, "deal", orderDeal, {
		snapshot_receipt: mid.snapshot_receipt,
		snapshot_change_id: mid.snapshot_change_id,
	});
	assert.equal(receiptAck.last_seen_change_id, mid.snapshot_change_id);
	const remaining = await readVisit(partnerA.slug, "deal", orderDeal);
	assert.equal(remaining.unseen_count, 1);
	assert.equal(Number(remaining.changes[0]?.new_value), 400000);
});

test("restricted mailbox sources never leak to the other partner and surface only when authorized", async () => {
	await establishBaseline(partnerA.slug, "deal", dealId);
	await establishBaseline(partnerB.slug, "deal", dealId);

	// File an email in Partner B's mailbox ONLY (not Partner A's).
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

	// Partner A must see ZERO unseen changes and zero mention of Partner B's private email.
	const joeView = await readVisit(partnerA.slug, "deal", dealId);
	assert.equal(joeView.unseen_count, 0);
	assert.deepEqual(joeView.changes, []);

	// Partner B DOES see the filed email.
	const dellView = await readVisit(partnerB.slug, "deal", dealId);
	assert.equal(dellView.unseen_count, 1);
	assert.deepEqual(dellView.changes[0]?.source, {
		kind: "email",
		id: privateEmailId,
	});
	const privateChangeId = dellView.changes[0]?.numeric_change_id;
	assert.ok(privateChangeId);

	// Partner A cannot acknowledge Partner B's private email change_id or Partner B's snapshot_receipt.
	await assert.rejects(
		ackVisit(partnerA.slug, "deal", dealId, {
			snapshot_receipt: joeView.snapshot_receipt,
			snapshot_change_id: privateChangeId,
		}),
		(error: unknown) =>
			error instanceof SaveRefusal && error.refusal.status === 400,
	);
	await assert.rejects(
		ackVisit(partnerA.slug, "deal", dealId, {
			snapshot_receipt: dellView.snapshot_receipt,
		}),
		(error: unknown) =>
			error instanceof SaveRefusal && error.refusal.status === 400,
	);

	// Once Partner A receives the email in Partner A's mailbox, it becomes visible to Partner A.
	await asJob(
		"mail_capture",
		`insert into email_mailbox (activity_id, user_id) values ('${privateEmailId}', '${alex}')`,
		alex,
	);
	const joeAfterMailbox = await readVisit(partnerA.slug, "deal", dealId);
	assert.equal(joeAfterMailbox.unseen_count, 1);
	assert.deepEqual(joeAfterMailbox.changes[0]?.source, {
		kind: "email",
		id: privateEmailId,
	});
});

test("imported changes report explicit unknown values and exclude automatic causes", async () => {
	// Fresh deal with an imported change added AFTER Partner A establishes baseline.
	const histDeal = randomUUID();
	const impAfter = randomUUID();
	const autoAfter = randomUUID();
	await asUser(
		alex,
		`insert into deal (id, name, owner_user_id) values ('${histDeal}', 'Imported Deal', '${alex}')`,
	);
	const base = await readVisit(partnerA.slug, "deal", histDeal);
	await ackVisit(partnerA.slug, "deal", histDeal, {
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

	const afterImport = await readVisit(partnerA.slug, "deal", histDeal);
	assert.equal(afterImport.unseen_count, 1);
	assert.equal(afterImport.changes[0]?.change_id, `imported:${impAfter}`);
	assert.equal(afterImport.changes[0]?.prior_known, false);
	assert.equal(afterImport.changes[0]?.prior_value, null);
	assert.equal(afterImport.changes[0]?.new_known, false);
	assert.equal(afterImport.changes[0]?.new_value, null);
	assert.equal(afterImport.changes[0]?.who, "Blair Example");

	await ackVisit(partnerA.slug, "deal", histDeal, {
		snapshot_receipt: afterImport.snapshot_receipt,
	});
	assert.equal(
		(await readVisit(partnerA.slug, "deal", histDeal)).unseen_count,
		0,
	);
});

test("missing records, wrong kinds, non-partners, and invalid or fabricated snapshot IDs are refused", async () => {
	const missing = randomUUID();
	const validSnap = await readVisit(partnerA.slug, "deal", dealId);

	// Missing record UUID -> 404 on GET and POST.
	const getMissing = await httpRequest(
		"partner_a",
		`records/deal/${missing}/visits`,
	);
	assert.equal(getMissing.status, 404);
	const postMissing = await httpRequest(
		"partner_a",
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
		(await httpRequest("partner_a", `records/vendor/${clientId}/visits`))
			.status,
		404,
	);
	assert.equal(
		(await httpRequest("partner_a", `records/lead/${dealId}/visits`)).status,
		404,
	);

	// Unknown record kind -> 400.
	assert.equal(
		(await httpRequest("partner_a", `records/invoice/${dealId}/visits`)).status,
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
		const res = await httpRequest(
			"partner_a",
			`records/deal/${dealId}/visits`,
			{
				method: "POST",
				body: JSON.stringify({
					idempotency_key: randomUUID(),
					snapshot_receipt: validSnap.snapshot_receipt,
					snapshot_change_id: badId,
				}),
			},
		);
		assert.equal(
			res.status,
			400,
			`expected 400 for bad snapshot_change_id ${badId}`,
		);
	}

	// Malformed or cross-record snapshot_receipt -> 400.
	const otherSnap = await readVisit(partnerA.slug, "deal", otherDealId);
	for (const badReceipt of [
		"not-valid-base64!!!",
		otherSnap.snapshot_receipt,
	]) {
		const res = await httpRequest(
			"partner_a",
			`records/deal/${dealId}/visits`,
			{
				method: "POST",
				body: JSON.stringify({
					idempotency_key: randomUUID(),
					snapshot_receipt: badReceipt,
				}),
			},
		);
		assert.equal(res.status, 400);
	}

	// GET route succeeds with valid query and rejects unknown query parameters.
	const goodGet = await httpRequest(
		"partner_a",
		`records/deal/${dealId}/visits?limit=10`,
	);
	assert.equal(goodGet.status, 200);
	const badQuery = await httpRequest(
		"partner_a",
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
	const base = await readVisit(partnerA.slug, "deal", pagedDeal);
	await ackVisit(partnerA.slug, "deal", pagedDeal, {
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
	const earlier = "2026-12-02T16:00:00.000Z";
	const later = "2026-12-02T16:01:00.000Z";
	await db.query(
		`update change set changed_at = case (new_value ->> 'closed_value')::numeric
			when 500000 then $2::timestamptz else $3::timestamptz end
		where table_name = 'deal' and action = 'update' and record ->> 'id' = $1`,
		[pagedDeal, earlier, later],
	);

	const beforePage = await visitTables(pagedDeal);
	const page1 = await readVisit(partnerA.slug, "deal", pagedDeal, {
		limit: 1,
	});
	assert.equal(page1.unseen_count, 2);
	assert.equal(page1.has_more, true);
	assert.equal(page1.changes.length, 1);
	assert.equal(Number(page1.changes[0]?.new_value), 600000);
	assert.equal(page1.changes[0]?.changed_at, later);
	assert.deepEqual(await visitTables(pagedDeal), beforePage);
	assert.deepEqual(await storedSnapshot(page1.snapshot_receipt), {
		user_id: alex,
		record_kind: "deal",
		record_id: pagedDeal,
		native_change_ids: [page1.changes[0]?.numeric_change_id],
		imported_keys: [],
		snapshot_change_id: page1.snapshot_change_id,
		is_baseline: false,
		lifetime_seconds: 86400,
	});

	// Acknowledging page1 clears only the 1 represented change; the unloaded older edit stays unseen.
	const ack1 = await ackVisit(partnerA.slug, "deal", pagedDeal, {
		snapshot_receipt: page1.snapshot_receipt,
	});
	assert.equal(ack1.acknowledged_count, 1);

	const page2 = await readVisit(partnerA.slug, "deal", pagedDeal);
	assert.equal(page2.unseen_count, 1);
	assert.equal(page2.has_more, false);
	assert.equal(Number(page2.changes[0]?.new_value), 500000);
	assert.equal(page2.changes[0]?.changed_at, earlier);
	assert.deepEqual(
		(await visitTables(pagedDeal)).keys.filter(
			(row) => row.change_key !== page1.snapshot_change_id,
		),
		beforePage.keys,
	);
});

test("detail wire fixture orders equal display times by source then descending key", async () => {
	const id = await newVisitDeal("Tied visit changes");
	await establishBaseline(partnerA.slug, "deal", id);
	const time = "2026-12-02T16:00:00.000Z";
	const imported = [randomUUID(), randomUUID()].sort().reverse();
	await addImportedChanges(id, imported, time);
	await asUser(blair, `update deal set closed_value = 100 where id = '${id}'`);
	await asUser(blair, `update deal set closed_value = null where id = '${id}'`);
	const { rows: native } = await db.query<{ id: string }>(
		`with dated as (
			update change set changed_at = $2::timestamptz
			where table_name = 'deal' and action = 'update' and record ->> 'id' = $1
			returning id
		)
		select id::text from dated order by dated.id desc`,
		[id, time],
	);
	const view = await readVisit(partnerA.slug, "deal", id);
	assert.deepEqual(
		view.changes.map((change) => change.change_id),
		[
			...native.map((row) => `change:${row.id}`),
			...imported.map((key) => `imported:${key}`),
		],
	);
	assert.deepEqual(view.changes[0], {
		change_id: `change:${native[0]?.id}`,
		numeric_change_id: native[0]?.id,
		source_kind: "change",
		table_name: "deal",
		action: "update",
		field: "closed_value",
		fields: ["closed_value"],
		summary: "cleared the deal value",
		prior_known: true,
		prior_value: 100,
		new_known: true,
		new_value: null,
		changed_at: time,
		who: "Blair Example",
		job: null,
		source: null,
		open_url: `/deals?deal=${id}`,
	});
	const unknown = view.changes[2];
	assert.equal(unknown?.changed_at, time);
	assert.equal(unknown?.new_known, false);
	assert.equal(unknown?.new_value, null);

	const step = randomUUID();
	await asUser(
		blair,
		`
		insert into next_step (id, what, deal_id) values ('${step}', 'Example step', '${id}');
		update next_step set due_on = '2026-12-10' where id = '${step}'`,
	);
	const dated = (await readVisit(partnerA.slug, "deal", id)).changes.find(
		(change) => change.field === "due_on",
	);
	assert.ok(dated);
	assert.equal(dated.prior_known, true);
	assert.equal(dated.prior_value, null);
	assert.equal(dated.new_known, true);
	assert.equal(dated.new_value, "2026-12-10");
	assert.deepEqual(dated.source, { kind: "next_step", id: step });
	assert.ok(dated.open_url);
});

test("the save door refuses invalid receipt scopes and accepts a fresh rendered snapshot", async () => {
	const id = await newVisitDeal("Visit token refusal");
	const otherId = await newVisitDeal("Other visit token");
	const path = `records/deal/${id}/visits`;
	await establishBaseline(partnerA.slug, "deal", id);
	await asUser(blair, `update deal set closed_value = 123 where id = '${id}'`);
	const view = await readVisit(partnerA.slug, "deal", id);
	const otherActor = await readVisit(partnerB.slug, "deal", id);
	const otherRecord = await readVisit(partnerA.slug, "deal", otherId);
	const legacy = Buffer.from(
		JSON.stringify({
			v: 1,
			u: alex,
			k: "deal",
			r: id,
			b: false,
			s: view.snapshot_change_id,
			c: [view.snapshot_change_id],
			i: [],
		}),
	).toString("base64url");
	const unissued = Buffer.alloc(32).toString("base64url");
	assert.match(unissued, TOKEN_PATTERN);
	const tampered = `${view.snapshot_receipt[0] === "A" ? "B" : "A"}${view.snapshot_receipt.slice(1)}`;
	const original = await visitTables(id);
	const untouchedRecord = await visitTables(otherId);
	for (const [input, error, field] of [
		[{ snapshot_receipt: legacy }, "invalid_field_value", "snapshot_receipt"],
		[{ snapshot_receipt: unissued }, "invalid_field_value", "snapshot_receipt"],
		[{ snapshot_receipt: tampered }, "invalid_field_value", "snapshot_receipt"],
		[
			{ snapshot_receipt: otherActor.snapshot_receipt },
			"invalid_field_value",
			"snapshot_receipt",
		],
		[
			{ snapshot_receipt: otherRecord.snapshot_receipt },
			"invalid_field_value",
			"snapshot_receipt",
		],
		[
			{ snapshot_receipt: view.snapshot_receipt, snapshot_change_id: "0" },
			"invalid_field_value",
			"snapshot_change_id",
		],
		[
			{
				snapshot_receipt: view.snapshot_receipt,
				native_change_ids: [view.snapshot_change_id],
			},
			"invalid_field_value",
			"native_change_ids",
		],
		[{}, "missing_required", "snapshot_receipt"],
	] as const) {
		const [status, body] = await save({ user: partnerA.slug }, path, {
			idempotency_key: randomUUID(),
			...input,
		});
		assert.equal(status, 400);
		assert.equal(body.error, error);
		assert.deepEqual(body.fields, [field]);
		assert.deepEqual(await visitTables(id), original);
		assert.deepEqual(await visitTables(otherId), untouchedRecord);
	}

	const fresh = await readVisit(partnerA.slug, "deal", id);
	assert.notEqual(fresh.snapshot_receipt, view.snapshot_receipt);
	assert.deepEqual(fresh.changes, view.changes);
	const key = randomUUID();
	const [status, body] = await save({ user: partnerA.slug }, path, {
		idempotency_key: key,
		snapshot_receipt: fresh.snapshot_receipt,
	});
	assert.equal(status, 200);
	assert.equal(body.acknowledged_count, 1);
	assert.equal(body.baseline_established_at, fresh.baseline_established_at);
	const saved = await visitTables(id);
	assert.deepEqual(
		saved.keys.filter((row) => row.change_key !== fresh.snapshot_change_id),
		original.keys,
	);
	assert.deepEqual(
		saved.keys
			.filter((row) => row.change_key === fresh.snapshot_change_id)
			.map(({ user_id, change_source }) => [user_id, change_source]),
		[[alex, "change"]],
	);
	const [conflictStatus, conflict] = await save({ user: partnerA.slug }, path, {
		idempotency_key: key,
		snapshot_receipt: view.snapshot_receipt,
	});
	assert.equal(conflictStatus, 409);
	assert.equal(conflict.error, "key_reuse");
	assert.deepEqual(await visitTables(id), saved);
});

test("receipts can be reused within 24 hours and expired receipts are pruned by actor", async () => {
	const id = await newVisitDeal("Expiring visit tokens");
	const path = `records/deal/${id}/visits`;
	const view = await readVisit(partnerA.slug, "deal", id);
	const other = await readVisit(partnerB.slug, "deal", id);
	const input = {
		idempotency_key: randomUUID(),
		snapshot_receipt: view.snapshot_receipt,
	};
	const [status, first] = await save({ user: partnerA.slug }, path, input);
	assert.equal(status, 200);
	const landed = await visitTables(id);
	await db.query(
		`update record_visit_snapshot set created_at = now() - interval '23 hours 59 minutes',
			expires_at = now() + interval '1 minute' where token = $1`,
		[view.snapshot_receipt],
	);
	assert.deepEqual(await save({ user: partnerA.slug }, path, input), [
		200,
		{ replayed: true, ...first },
	]);
	assert.deepEqual(await visitTables(id), landed);
	const [repeatStatus, repeat] = await save({ user: partnerA.slug }, path, {
		...input,
		idempotency_key: randomUUID(),
	});
	assert.equal(repeatStatus, 200);
	assert.equal(repeat.acknowledged_count, 0);
	assert.equal(repeat.baseline_established_at, first.baseline_established_at);
	assert.deepEqual((await visitTables(id)).keys, landed.keys);

	const beforeExpiry = await visitTables(id);
	await db.query(
		`update record_visit_snapshot set created_at = now() - interval '24 hours', expires_at = now()
		where token = any($1::text[])`,
		[[view.snapshot_receipt, other.snapshot_receipt]],
	);
	for (const key of [input.idempotency_key, randomUUID()]) {
		const [expired, body] = await save({ user: partnerA.slug }, path, {
			...input,
			idempotency_key: key,
		});
		assert.equal(expired, 400);
		assert.equal(body.error, "invalid_field_value");
		assert.deepEqual(body.fields, ["snapshot_receipt"]);
		assert.deepEqual(await visitTables(id), beforeExpiry);
	}

	const fresh = await readVisit(partnerA.slug, "deal", id);
	const { rows } = await db.query<{ token: string }>(
		"select token from record_visit_snapshot where record_id = $1",
		[id],
	);
	assert.deepEqual(
		new Set(rows.map(({ token }) => token)),
		new Set([fresh.snapshot_receipt, other.snapshot_receipt]),
	);
	assert.deepEqual(await visitTables(id), beforeExpiry);
});

test("concurrent large baselines obey the live quota and a scheduler tick prunes idle actors", async () => {
	const id = await newVisitDeal("Large snapshot quota");
	const keys = Array.from({ length: 5_400 }, () => randomUUID());
	await addImportedChanges(id, keys);
	const first = await readVisit(partnerA.slug, "deal", id);
	const idle = await readVisit(partnerB.slug, "deal", id);
	await db.query(
		`insert into record_visit_snapshot (
		token, user_id, record_kind, record_id, native_change_ids, imported_keys, snapshot_change_id, is_baseline
	)
	select key, s.user_id, s.record_kind, s.record_id, s.native_change_ids, s.imported_keys, s.snapshot_change_id, s.is_baseline
	from record_visit_snapshot s cross join unnest($2::text[]) key where s.token = $1`,
		[
			first.snapshot_receipt,
			Array.from({ length: 45 }, () =>
				Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
					"base64url",
				),
			),
		],
	);
	const path = `records/deal/${id}/visits`;
	const responses = await Promise.all([
		httpRequest(partnerA.slug, path),
		httpRequest(partnerA.slug, path),
	]);
	assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 429]);
	const refused = responses.find(({ status }) => status === 429);
	assert.partialDeepStrictEqual(await refused?.json(), {
		error: "visit_snapshot_quota",
	});
	assert.equal(
		(await storedSnapshot(first.snapshot_receipt)).lifetime_seconds,
		86_400,
	);
	assert.equal(
		(
			await save({ user: partnerA.slug }, path, {
				idempotency_key: randomUUID(),
				snapshot_receipt: first.snapshot_receipt,
			})
		)[0],
		200,
	);
	await db.query(
		`update record_visit_snapshot set created_at = now() - interval '24 hours', expires_at = now()
		where token = $1`,
		[idle.snapshot_receipt],
	);
	await runMorningDigest({ DATABASE_WRITER: { connectionString: writerUrl } });
	assert.equal(
		(
			await db.query("select from record_visit_snapshot where token = $1", [
				idle.snapshot_receipt,
			])
		).rowCount,
		0,
	);
	assert.equal(
		(await storedSnapshot(first.snapshot_receipt)).lifetime_seconds,
		86_400,
	);
});

test("revoked mailbox access and an injected key insert failure leave both visit tables intact", async () => {
	const id = await newVisitDeal("Visit source permissions");
	const path = `records/deal/${id}/visits`;
	await establishBaseline(partnerA.slug, "deal", id);
	const email = randomUUID();
	const imported = randomUUID();
	await addImportedChanges(id, [imported]);
	await asUser(blair, `update deal set closed_value = 100 where id = '${id}'`);
	await asJob(
		"mail_capture",
		`insert into activity (id, kind, happened_at, summary)
			values ('${email}', 'email', '2026-03-02T12:00:00Z', 'Synthetic mail');
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${email}', 'visit-revoked@example.test', 'sender@example.test', 'Example subject', 'Example body');
		insert into email_mailbox (activity_id, user_id) values ('${email}', '${alex}');
		insert into activity_about (activity_id, deal_id) values ('${email}', '${id}')`,
		alex,
	);
	const full = await readVisit(partnerA.slug, "deal", id);
	assert.equal(full.unseen_count, 3);
	assert.ok(full.changes.some((change) => change.source?.id === email));
	const original = await visitTables(id);
	await asUser(
		alex,
		`delete from email_mailbox where activity_id = '${email}' and user_id = '${alex}'`,
	);
	const [revoked, refusal] = await save({ user: partnerA.slug }, path, {
		idempotency_key: randomUUID(),
		snapshot_receipt: full.snapshot_receipt,
	});
	assert.equal(revoked, 400);
	assert.equal(refusal.error, "invalid_field_value");
	assert.deepEqual(await visitTables(id), original);
	const fresh = await readVisit(partnerA.slug, "deal", id);
	assert.equal(fresh.unseen_count, 2);
	assert.deepEqual(
		fresh.changes,
		full.changes.filter((change) => change.source?.id !== email),
	);

	await db.query(`alter table record_seen_change add constraint visit_test_block_imported
		check (record_id <> '${id}' or change_source <> 'imported')`);
	const input = {
		idempotency_key: randomUUID(),
		snapshot_receipt: fresh.snapshot_receipt,
	};
	try {
		const [failed, body] = await save({ user: partnerA.slug }, path, input);
		assert.equal(failed, 422);
		assert.equal(body.rule, "visit_test_block_imported");
		assert.deepEqual(await visitTables(id), original);
	} finally {
		await db.query(
			"alter table record_seen_change drop constraint visit_test_block_imported",
		);
	}
	const [status, ack] = await save({ user: partnerA.slug }, path, input);
	assert.equal(status, 200);
	assert.equal(ack.acknowledged_count, 2);
	assert.equal((await readVisit(partnerA.slug, "deal", id)).unseen_count, 0);
});

test("a baseline larger than the former receipt limit acknowledges its exact captured set", async () => {
	const id = await newVisitDeal("Large imported baseline");
	const imported = Array.from({ length: 5400 }, () => randomUUID()).sort();
	assert.ok(
		Buffer.from(JSON.stringify(imported)).toString("base64url").length >
			262_144,
	);
	await addImportedChanges(id, imported);
	await addImportedChanges(id, [randomUUID()], undefined, "automation_job");
	const view = await readVisit(partnerA.slug, "deal", id, { limit: 1 });
	assert.equal(view.baseline, true);
	assert.equal(view.unseen_count, 0);
	assert.deepEqual(view.changes, []);
	assert.match(view.snapshot_receipt, TOKEN_PATTERN);
	const captured = await storedSnapshot(view.snapshot_receipt);
	assert.deepEqual(captured.native_change_ids, [view.snapshot_change_id]);
	assert.deepEqual(captured.imported_keys.sort(), imported);

	const arrivedLater = randomUUID();
	await addImportedChanges(id, [arrivedLater]);
	const [status, ack] = await save(
		{ user: partnerA.slug },
		`records/deal/${id}/visits`,
		{
			idempotency_key: randomUUID(),
			snapshot_receipt: view.snapshot_receipt,
		},
	);
	assert.equal(status, 200);
	assert.equal(ack.acknowledged_count, imported.length + 1);
	const { keys } = await visitTables(id);
	assert.deepEqual(
		keys.map(({ change_source, change_key }) => [change_source, change_key]),
		[
			["change", view.snapshot_change_id],
			...imported.map((key) => ["imported", key]),
		],
	);
	const detail = await readVisit(partnerA.slug, "deal", id);
	assert.equal(detail.unseen_count, 1);
	assert.equal(detail.changes[0]?.change_id, `imported:${arrivedLater}`);
	assert.deepEqual(
		(await storedSnapshot(detail.snapshot_receipt)).imported_keys,
		[arrivedLater],
	);
});

test("uppercase record UUIDs on GET and POST return identical unseen counts and acknowledge cleanly", async () => {
	const upperDeal = randomUUID();
	const upperId = upperDeal.toUpperCase();
	await asUser(
		alex,
		`insert into deal (id, name, owner_user_id) values ('${upperDeal}', 'Uppercase UUID Deal', '${alex}')`,
	);

	// Establish baseline with lowercase UUID.
	const base = await readVisit(partnerA.slug, "deal", upperDeal);
	await ackVisit(partnerA.slug, "deal", upperDeal, {
		snapshot_receipt: base.snapshot_receipt,
	});

	// Make one unseen edit.
	await asUser(
		blair,
		`update deal set closed_value = 425000 where id = '${upperDeal}'`,
	);

	// HTTP GET with lowercase and uppercase UUID must match identically.
	const lowerRes = await httpRequest(
		"partner_a",
		`records/deal/${upperDeal}/visits`,
	);
	assert.equal(lowerRes.status, 200);
	const lowerSnap = (await lowerRes.json()) as RecordVisitSnapshot;
	assert.equal(lowerSnap.unseen_count, 1);

	const upperRes = await httpRequest(
		"partner_a",
		`records/deal/${upperId}/visits`,
	);
	assert.equal(upperRes.status, 200);
	const upperSnap = (await upperRes.json()) as RecordVisitSnapshot;
	assert.equal(upperSnap.unseen_count, 1);
	assert.equal(upperSnap.record_id, upperDeal);
	assert.deepEqual(upperSnap.changes, lowerSnap.changes);

	// Direct helper with uppercase UUID must also find the unseen change.
	const directUpper = await readVisit(partnerA.slug, "deal", upperId);
	assert.equal(directUpper.unseen_count, 1);

	// HTTP POST with uppercase UUID and snapshot_receipt acknowledges cleanly, and same-key replay with lowercase matches.
	const ackKey = randomUUID();
	const upperPost = await httpRequest(
		"partner_a",
		`records/deal/${upperId}/visits`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: ackKey,
				snapshot_receipt: upperSnap.snapshot_receipt,
			}),
		},
	);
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
		"partner_a",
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

	const afterAck = await httpRequest(
		"partner_a",
		`records/deal/${upperId}/visits`,
	);
	assert.equal(afterAck.status, 200);
	assert.equal(
		((await afterAck.json()) as RecordVisitSnapshot).unseen_count,
		0,
	);
});
