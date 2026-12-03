import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { nextPartnerRead } from "../next-connection.ts";
import { isArguments } from "../save-door.ts";
import { doorTest } from "../test-door.ts";
import { readDealScalarFieldHistory } from "./field-history.ts";

const { db, readerUrl, setup, cleanup, save, request } = doorTest();
const [alex, blair, deal, emptyDeal, payment, invoice] = Array.from(
	{ length: 6 },
	() => randomUUID(),
);
const lostDeal = randomUUID();
const placeholderLossDeal = randomUUID();
const priorPhaseEvent = randomUUID();
const lossEvent = randomUUID();
const copiedMoveDeal = randomUUID();
const copiedEvent = randomUUID();
const backdatedDeal = randomUUID();
const alexSession = { user: "alex" };
const callJob = { job: "call_capture", for_user: "alex" };
const path = `deals/${deal}/field-history/phase`;

before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into job (slug, label) values ('call_capture', 'Call capture');
		insert into party (id, kind, name) values
			('${alex}', 'person', 'Alex Example'), ('${blair}', 'person', 'Blair Example');
		insert into app_user (id, slug) values ('${alex}', 'alex'), ('${blair}', 'blair');
		insert into commission_tier (user_id, from_deal, partner_user_id, closing_share)
			values ('${alex}', 1, '${blair}', 0.8);
		insert into phase values ('research', 'Research'), ('negotiation', 'Negotiating'),
			('closed', 'Closed'), ('dead', 'Lost');
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example Deal', '${alex}'), ('${emptyDeal}', 'Example Empty Deal', '${blair}'),
			('${lostDeal}', 'Example Recorded Loss', '${alex}'), ('${placeholderLossDeal}', 'Example Placeholder Loss', '${alex}'),
			('${copiedMoveDeal}', 'Example Copied Move', '${alex}'),
			('${backdatedDeal}', 'Example Backdated Deal', '${alex}');
		alter table deal_phase_change disable trigger stamp_change;
		insert into deal_phase_change (deal_id, happened_at, phase, changed_by_user_id, changed_at) values
			('${deal}', '2026-01-01T18:00:00Z', 'research', '${alex}', '2026-01-02T12:34:56Z');
		insert into deal_phase_change (deal_id, happened_at, phase, reason, changed_by_job, changed_at, source_event_id) values
			('${lostDeal}', '2026-01-01T18:00:00Z', 'negotiation', null, 'old_system', '2026-01-02T18:00:00Z', '${priorPhaseEvent}'),
			('${lostDeal}', '2026-01-03T18:00:00Z', 'dead', 'not recorded before this system', 'old_system', '2026-01-03T18:00:00Z', '${lossEvent}'),
			('${placeholderLossDeal}', '2026-01-01T18:00:00Z', 'negotiation', null, 'old_system', '2026-01-02T18:00:00Z', '${randomUUID()}'),
			('${placeholderLossDeal}', '2026-01-03T18:00:00Z', 'dead', 'not recorded before this system', 'old_system', '2026-01-03T18:00:00Z', null),
			('${copiedMoveDeal}', '2026-01-02T18:00:00Z', 'negotiation', null, 'old_system', '2026-01-03T18:00:00Z', '${copiedEvent}'),
			('${backdatedDeal}', '2026-01-02T18:00:00Z', 'negotiation', null, 'old_system', '2026-01-03T18:00:00Z', '${randomUUID()}'),
			('${backdatedDeal}', '2026-01-01T18:00:00Z', 'research', null, 'old_system', '2026-01-05T18:00:00Z', '${randomUUID()}');
		alter table deal_phase_change enable trigger stamp_change;
		insert into imported_automatic_phase_move (source_event_id, deal_id, happened_at, prior_phase, reason)
			values ('${copiedEvent}', '${copiedMoveDeal}', '2026-01-02T18:00:00Z', 'research', 'Example terms discussed');
		insert into commission (deal_id, gross) values ('${deal}', 1000);
		insert into commission_payment (id, deal_id, amount) values ('${payment}', '${deal}', 1000);
		insert into invoice_email (id, evidence_ref, sender, deal_name, occurred_at, email_date)
			values ('${invoice}', 'local-mail:example', 'billing@example.test', 'Example Deal', '2026-01-04T18:00:00Z', '2026-01-04');
		commit;`);
});
after(cleanup);

test("either partner can read who changed a deal's phase and its recorded source", async () => {
	const [logged, call] = await save(callJob, "activities", {
		idempotency_key: randomUUID(),
		kind: "call",
		happened_at: "2026-01-03T18:00:00Z",
		about: [{ deal_id: deal }],
	});
	assert.equal(logged, 201);
	const {
		rows: [version],
	} = await db.query<{ id: string }>(
		`select max(id) as id from change where table_name = 'deal' and record = jsonb_build_object('id', $1::uuid)`,
		[deal],
	);
	assert.ok(version);
	const [moved, move] = await save(callJob, `deals/${deal}/changes`, {
		idempotency_key: randomUUID(),
		seen_change_id: Number(version.id),
		phase: {
			from: "research",
			to: "negotiation",
			on: "2026-01-03",
			activity_id: call.activity_id,
		},
	});
	assert.equal(moved, 200, JSON.stringify(move));
	await db.query(`begin; select set_config('engine.user_id', '${alex}', true);
		update invoice_email set status = 'applied', deal_id = '${deal}', payment_id = '${payment}' where id = '${invoice}';
		commit;`);

	const response = await request(alexSession, path, { method: "GET" });
	assert.equal(response.status, 200);
	const body: unknown = await response.json();
	assert.ok(isArguments(body) && Array.isArray(body.changes));
	assert.deepEqual([body.deal_id, body.field], [deal, "phase"]);
	assert.equal(body.changes.length, 3);
	const [close, negotiation, research] = body.changes;
	assert.ok(
		isArguments(close) && isArguments(negotiation) && isArguments(research),
	);
	assert.deepEqual(
		[close.prior_phase, close.phase, close.who, close.job, close.source],
		[
			"negotiation",
			"closed",
			"Alex Example",
			null,
			{ kind: "invoice_email", id: invoice },
		],
	);
	assert.deepEqual(
		[
			negotiation.prior_phase,
			negotiation.phase,
			negotiation.who,
			negotiation.job,
			negotiation.source,
		],
		[
			"research",
			"negotiation",
			null,
			"call_capture",
			{ kind: "call", id: call.activity_id },
		],
	);
	assert.ok(String(negotiation.changed_at) > "2026-01-03T23:59:59.999Z");
	assert.deepEqual(
		[
			research.prior_phase,
			research.phase,
			research.changed_at,
			research.who,
			research.job,
			research.source,
		],
		[null, "research", "2026-01-02T12:34:56.000Z", "Alex Example", null, null],
	);
	const otherPartner = await request({ user: "blair" }, path, {
		method: "GET",
	});
	assert.equal(otherPartner.status, 200);
	assert.deepEqual(await otherPartner.json(), body);
});

test("phase history distinguishes a deal with no history from an unknown deal or field", async () => {
	const get = (path: string) => request(alexSession, path, { method: "GET" });
	const empty = await get(`deals/${emptyDeal}/field-history/phase`);
	assert.equal(empty.status, 200);
	assert.deepEqual(await empty.json(), {
		deal_id: emptyDeal,
		field: "phase",
		changes: [],
	});
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${emptyDeal}', now(), 'research');
		commit;`);
	const copied = await get(`deals/${emptyDeal}/field-history/phase`);
	assert.equal(copied.status, 200);
	assert.deepEqual(await copied.json(), {
		deal_id: emptyDeal,
		field: "phase",
		changes: [],
	});
	assert.equal(
		(await get(`deals/${randomUUID()}/field-history/phase`)).status,
		404,
	);
	assert.equal((await get(`deals/bad-id/field-history/phase`)).status, 404);
	assert.equal((await get(`deals/${deal}/field-history/owner`)).status, 404);
	assert.equal((await get(`${path}?deal_id=${emptyDeal}`)).status, 400);
});

async function phaseHistoryOf(id: string) {
	const response = await request(
		alexSession,
		`deals/${id}/field-history/phase`,
		{
			method: "GET",
		},
	);
	assert.equal(response.status, 200);
	const body: unknown = await response.json();
	assert.ok(isArguments(body) && Array.isArray(body.changes));
	assert.ok(body.changes.every(isArguments));
	return body.changes;
}

test("phase history includes a copied loss with a recorded source event", async () => {
	const changes = await phaseHistoryOf(lostDeal);
	assert.deepEqual(
		changes.map(({ prior_phase, phase, changed_at }) => [
			prior_phase,
			phase,
			changed_at,
		]),
		[
			["negotiation", "dead", "2026-01-03T18:00:00.000Z"],
			[null, "negotiation", "2026-01-02T18:00:00.000Z"],
		],
	);
	assert.deepEqual(changes[0]?.source, { kind: "copied", id: lossEvent });
});

test("phase history omits a copied loss with no source event", async () => {
	const changes = await phaseHistoryOf(placeholderLossDeal);
	assert.deepEqual(
		changes.map(({ phase }) => phase),
		["negotiation"],
	);
});

test("phase history keeps a copied automatic move's recorded prior phase and source event", async () => {
	const changes = await phaseHistoryOf(copiedMoveDeal);
	assert.equal(changes.length, 1);
	assert.partialDeepStrictEqual(changes[0], {
		phase: "negotiation",
		prior_phase: "research",
		source: { kind: "copied", id: copiedEvent },
	});
});

test("phase history orders backdated moves by their recorded save times", async () => {
	const changes = await phaseHistoryOf(backdatedDeal);
	assert.deepEqual(
		changes.map(({ phase, changed_at }) => [phase, changed_at]),
		[
			["research", "2026-01-05T18:00:00.000Z"],
			["negotiation", "2026-01-03T18:00:00.000Z"],
		],
	);
});

test("scalar field history returns current versions, preserves 0 vs null, and distinguishes known from unknown history", async () => {
	const scalarDeal = randomUUID();
	const missingOldEvent = randomUUID();
	const zeroValEvent = randomUUID();
	const nullValEvent = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		alter table deal disable trigger record_change;
		insert into deal (id, name, owner_user_id, closed_value, needs_attention)
		values ('${scalarDeal}', 'Example Scalar Initial', '${alex}', null, false);
		alter table deal enable trigger record_change;
		alter table imported_change disable trigger stamp_imported_change;
		insert into imported_change (id, table_name, record, old_value_absent, new_value_absent, field, source_event, changed_by_user_id, changed_at) values
			('${missingOldEvent}', 'deal', jsonb_build_object('id', '${scalarDeal}'::uuid), true, false, 'closed_value',
				jsonb_build_object('id', '${missingOldEvent}', 'verb', 'update-deal', 'cause', 'human_edit', 'actor_id', '${alex}', 'field', 'won_value', 'old_value', jsonb_build_object('won_value', 999), 'new_value', jsonb_build_object('won_value', 500)),
				'${alex}', '2026-01-02T12:00:00Z'),
			('${zeroValEvent}', 'deal', jsonb_build_object('id', '${scalarDeal}'::uuid), false, false, 'closed_value',
				jsonb_build_object('id', '${zeroValEvent}', 'verb', 'update-deal', 'cause', 'human_edit', 'actor_id', '${alex}', 'field', 'won_value', 'old_value', jsonb_build_object('won_value', 0), 'new_value', jsonb_build_object('won_value', 1000)),
				'${alex}', '2026-01-03T12:00:00Z'),
			('${nullValEvent}', 'deal', jsonb_build_object('id', '${scalarDeal}'::uuid), false, false, 'closed_value',
				jsonb_build_object('id', '${nullValEvent}', 'verb', 'update-deal', 'cause', 'human_edit', 'actor_id', '${alex}', 'field', 'won_value', 'old_value', jsonb_build_object('won_value', null), 'new_value', jsonb_build_object('won_value', 2500)),
				'${alex}', '2026-01-04T12:00:00Z');
		alter table imported_change enable trigger stamp_imported_change;
		commit;`);
	await db.query(`begin; select set_config('engine.user_id', '${blair}', true);
		update deal set name = 'Example Scalar Renamed', needs_attention = true where id = '${scalarDeal}';
		commit;`);

	const result = await nextPartnerRead(readerUrl, "alex", (tx) =>
		readDealScalarFieldHistory(tx, scalarDeal),
	);
	assert.ok(result);
	assert.equal(result.deal_id, scalarDeal);
	const byField = new Map(result.fields.map((entry) => [entry.field, entry]));

	const kindField = byField.get("kind");
	assert.ok(kindField);
	assert.equal(kindField.current_value, null);
	assert.equal(kindField.current_version, 0);
	assert.deepEqual(kindField.history, []);

	const nameField = byField.get("name");
	assert.ok(nameField);
	assert.equal(nameField.current_value, "Example Scalar Renamed");
	assert.ok(nameField.current_version > 0);
	assert.equal(nameField.history.length, 1);
	assert.deepEqual(nameField.history[0]?.before, {
		known: true,
		value: "Example Scalar Initial",
	});
	assert.deepEqual(nameField.history[0]?.after, {
		known: true,
		value: "Example Scalar Renamed",
	});
	assert.equal(nameField.history[0]?.who, "Blair Example");

	const closedField = byField.get("closed_value");
	assert.ok(closedField);
	assert.equal(closedField.current_value, null);
	assert.equal(closedField.current_version, 0);
	assert.equal(closedField.history.length, 3);
	const [nullEntry, zeroEntry, missingEntry] = closedField.history;
	assert.deepEqual(nullEntry?.before, { known: true, value: null });
	assert.deepEqual(nullEntry?.after, { known: true, value: 2500 });
	assert.deepEqual(zeroEntry?.before, { known: true, value: 0 });
	assert.deepEqual(zeroEntry?.after, { known: true, value: 1000 });
	assert.deepEqual(missingEntry?.before, { known: false, value: null });
	assert.deepEqual(missingEntry?.after, { known: true, value: 500 });
});
