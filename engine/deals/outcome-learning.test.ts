import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { DealOutcomeLearning } from "../../shared/deal-outcome.ts";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, save } = doorTest();
const joe = randomUUID();
const dell = randomUUID();
const agent = randomUUID();
const landlord = randomUUID();
const lender = randomUUID();
const silentLender = randomUUID();
const metro = randomUUID();
const signedSuite = randomUUID();
const rejectedSuite = randomUUID();
const won = randomUUID();
const lost = randomUUID();
const unexplained = randomUUID();
const parked = randomUUID();
const revived = randomUUID();
const renoted = randomUUID();
const importedLoss = randomUUID();
const relost = randomUUID();
const active = randomUUID();
const accepted = randomUUID();
const rejected = randomUUID();
const lostBid = randomUUID();
const offerFile = randomUUID();
const lenderCall = randomUUID();
const lostLenderCall = randomUUID();
const town = "Example Oak";

const learn = async (deal: string, user = "joe") => {
	const [status, body] = await save(
		{ user },
		`deals/${deal}/outcome-learning`,
		{},
		"GET",
	);
	assert.equal(status, 200, JSON.stringify(body));
	return body as unknown as DealOutcomeLearning;
};

const writeLesson = (
	deal: string,
	visibility: "private" | "shared",
	user = "joe",
) =>
	save({ user }, `deals/${deal}/outcome-lessons`, {
		idempotency_key: randomUUID(),
		title: `Example ${visibility} lesson`,
		notes: "Example lesson notes",
		visibility,
	});

const today = () =>
	new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });

before(async () => {
	await setup();
	await db.query(`
		set engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Joe'), ('${dell}', 'person', 'Example Dell'),
			('${agent}', 'person', 'Example Agent'), ('${landlord}', 'company', 'Example Landlord'),
			('${lender}', 'company', 'Example Lender'), ('${silentLender}', 'company', 'Example Quiet Lender');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into role (slug, label, category_of) values
			('listing_agent', 'Listing agent', null), ('landlord', 'Landlord', null), ('lender', 'Lender', 'vendor');
		insert into phase (slug, label) values ('research', 'Research'), ('negotiation', 'Negotiation'),
			('closed', 'Closed'), ('dead', 'Lost');
		insert into market (id, name) values ('${metro}', 'Example Metro');
		insert into market_county (market_id, county_fips) values ('${metro}', '01001');
		insert into market_city (market_id, city) values ('${metro}', '${town}');
		insert into property (id, name, address, county_fips) values
			('${signedSuite}', 'Example Signed Suite', '1 Example Way', '01001'),
			('${rejectedSuite}', 'Example Rejected Suite', '2 Example Way', '01001');
		insert into deal (id, name, market_id, owner_user_id) values
			('${won}', 'Example Won', '${metro}', '${joe}'),
			('${lost}', 'Example Lost', '${metro}', '${joe}'),
			('${unexplained}', 'Example Unexplained', '${metro}', '${joe}'),
			('${parked}', 'Example Parked', '${metro}', '${joe}'),
			('${revived}', 'Example Revived', '${metro}', '${joe}'),
			('${renoted}', 'Example Renoted', '${metro}', '${joe}'),
			('${importedLoss}', 'Example Imported Loss', '${metro}', '${joe}'),
			('${relost}', 'Example Lost Again', '${metro}', '${joe}'),
			('${active}', 'Example Active', '${metro}', '${joe}');
		insert into deal_property (deal_id, property_id) values
			('${won}', '${signedSuite}'), ('${won}', '${rejectedSuite}'), ('${lost}', '${signedSuite}');
		insert into deal_party (deal_id, party_id, role) values
			('${won}', '${agent}', 'listing_agent'), ('${won}', '${landlord}', 'landlord'),
			('${won}', '${lender}', 'lender'), ('${won}', '${silentLender}', 'lender'),
			('${lost}', '${landlord}', 'landlord'), ('${lost}', '${lender}', 'lender');
		insert into deal_phase_change (deal_id, phase, reason, happened_at) values
			('${won}', 'closed', null, '2000-03-01T12:00:00Z'),
			('${lost}', 'dead', 'Example tenant chose a cheaper suite', '2000-03-01T12:00:00Z'),
			('${unexplained}', 'research', null, '2000-03-01T12:00:00Z'),
			('${revived}', 'negotiation', null, '2000-01-01T12:00:00Z'),
			('${renoted}', 'negotiation', null, '2000-01-01T12:00:00Z'),
			('${importedLoss}', 'dead', 'not recorded before this system', '2000-03-01T12:00:00Z'),
			('${relost}', 'dead', 'Example earlier loss cause', '2000-01-01T12:00:00Z'),
			('${relost}', 'research', 'Example client reopened the search', '2000-02-01T12:00:00Z'),
			('${active}', 'research', null, '2000-01-01T12:00:00Z');
		insert into imported_deal_board (deal_id, phase, outcome, phase_at) values
			('${unexplained}', 'dead', 'lost', '2000-03-01T12:00:00Z'),
			('${relost}', 'dead', 'lost', '2000-02-01T12:00:00Z');
		insert into offer (id, deal_id, property_id, round, from_party_id, from_role, offered_at, status,
			rent_per_sf_yr, term_months) values
			('${accepted}', '${won}', '${signedSuite}', 1, '${landlord}', 'landlord', '2000-02-01T12:00:00Z',
				'accepted', 31.5, 120),
			('${rejected}', '${won}', '${rejectedSuite}', 2, '${landlord}', 'landlord', '2000-02-02T12:00:00Z',
				'rejected', 25, 60),
			('${lostBid}', '${lost}', '${signedSuite}', 1, '${landlord}', 'landlord', '2000-02-03T12:00:00Z',
				'accepted', 20, 60);
		insert into document (id, name, r2_key) values ('${offerFile}', 'Example signed offer.pdf', 'example-signed-offer');
		insert into offer_document (offer_id, document_id) values ('${accepted}', '${offerFile}');
		insert into activity (id, kind, happened_at, from_party_id, summary) values
			('${lenderCall}', 'call', '2000-02-15T12:00:00Z', '${lender}', 'Example lender approval'),
			('${lostLenderCall}', 'call', '2000-02-16T12:00:00Z', '${lender}', 'Example lender decline');
		insert into activity_about (activity_id, deal_id) values
			('${lenderCall}', '${won}'), ('${lostLenderCall}', '${lost}');
		set engine.job = '';
		set engine.user_id = '${joe}';
		select confirm_deal_town('${won}', '${signedSuite}', '${metro}', '${town}', '01001',
			'2000-03-01', '2000-03-01T12:00:00Z', null, 'example-signed-offer', null,
			'[{"party_id":"${agent}","evidence_locators":["Example closing statement"]}]');
		update deal set parking_reason = 'other' where id in ('${parked}', '${revived}', '${renoted}');
		reset engine.user_id;
		set engine.job = 'old_system';
		update deal set parked_at = '2000-01-10T12:00:00Z' where id in ('${revived}', '${renoted}');
		insert into next_step (deal_id, what, due_on) values
			('${renoted}', 'Example call due before the note', '2000-02-01'),
			('${revived}', 'Example call while parked', '2000-02-01'),
			('${revived}', 'Example step after revival', '2999-01-01'),
			('${revived}', 'Example undated step', null),
			('${revived}', 'Example step due before parking', '2000-01-05');
		reset engine.job;
	`);
});

after(cleanup);

test("a won deal proposes its signed terms as comps and never a rejected or lost bid", async () => {
	const learning = await learn(won);
	assert.equal(learning.state, "won");
	assert.equal(learning.reason_prompt, null);
	assert.deepEqual(learning.comps, [
		{
			basis: "accepted_offer",
			terms_id: accepted,
			property: {
				id: signedSuite,
				name: "Example Signed Suite",
				address: "1 Example Way",
			},
			town,
			agents: [{ party_id: agent, name: "Example Agent" }],
			signed_on: "2000-02-01",
			rent_per_sf_yr: "31.50",
			nnn_per_sf_yr: null,
			ti_per_sf: null,
			free_rent_months: null,
			term_months: 120,
			escalation_pct: null,
			document_ids: [offerFile],
		},
	]);
	const lostLearning = await learn(lost);
	assert.deepEqual(lostLearning.comps, []);
	assert.ok(
		![rejected, lostBid].some((id) =>
			[...learning.comps, ...lostLearning.comps].some(
				(comp) => comp.terms_id === id,
			),
		),
	);
});

test("a won deal updates vendor history only from evidenced vendors", async () => {
	assert.deepEqual((await learn(won)).vendor_history, [
		{
			party_id: lender,
			name: "Example Lender",
			role: "lender",
			evidence: [{ activity_id: lenderCall, happened_on: "2000-02-15" }],
		},
	]);
	assert.deepEqual((await learn(lost)).vendor_history, []);
});

test("outcome reasons are asked only when unresolved", async () => {
	const explained = await learn(lost);
	assert.equal(explained.state, "lost");
	assert.equal(explained.reason_prompt, null);
	const missing = await learn(unexplained);
	assert.equal(missing.state, "lost");
	assert.deepEqual(missing.reason_prompt, { field: "loss_reason" });
	const parkedLearning = await learn(parked);
	assert.deepEqual(parkedLearning.reason_prompt, { field: "parking_note" });
	await db.query(
		`set engine.user_id = '${joe}'; update deal set parking_note = 'Example landlord sale pending' where id = '${parked}'; reset engine.user_id;`,
	);
	assert.equal((await learn(parked)).reason_prompt, null);
});

test("a loss reason comes from the current loss and an imported placeholder still asks", async () => {
	for (const deal of [importedLoss, relost]) {
		const learning = await learn(deal);
		assert.partialDeepStrictEqual(learning, {
			state: "lost",
			reason: null,
			reason_prompt: { field: "loss_reason" },
		});
	}
});

test("a parked deal suggests when to revisit it", async () => {
	const learning = await learn(parked);
	assert.equal(learning.state, "parked");
	const due = new Date(`${today()}T00:00:00Z`);
	due.setUTCDate(due.getUTCDate() + 60);
	assert.deepEqual(learning.revisit, {
		on: due.toISOString().slice(0, 10),
		ask: "Check whether the reason for parking still holds",
	});
});

const changeDeal = async (deal: string, fields: Record<string, unknown>) => {
	const {
		rows: [seen],
	} = await db.query<{ id: number }>(
		"select coalesce(max(id), 0)::int as id from change",
	);
	const [status, body] = await save({ user: "joe" }, `deals/${deal}/changes`, {
		idempotency_key: randomUUID(),
		seen_change_id: seen?.id,
		fields,
	});
	assert.equal(status, 200, JSON.stringify(body));
};

test("a revived parked deal keeps its phase and drops reminders that came due while parked", async () => {
	await changeDeal(revived, { parking_reason: null });
	const learning = await learn(revived);
	assert.equal(learning.state, "open");
	assert.equal(learning.phase, "negotiation");
	const { rows } = await db.query<{ what: string; status: string }>(
		"select what, status from next_step where deal_id = $1 order by what",
		[revived],
	);
	assert.deepEqual(rows, [
		{ what: "Example call while parked", status: "cancelled" },
		{ what: "Example step after revival", status: "open" },
		{ what: "Example step due before parking", status: "open" },
		{ what: "Example undated step", status: "open" },
	]);
});

test("a parking reason or note written later keeps reminders from the start of the parked period", async () => {
	await changeDeal(renoted, {
		parking_reason: "client_paused",
		parking_note: "Example landlord sale pending",
	});
	await changeDeal(renoted, { parking_reason: null, parking_note: null });
	await db.query(
		`set engine.job = 'old_system'; insert into next_step (deal_id, what, due_on) values ('${renoted}', 'Example call due between parkings', '2000-03-01'); reset engine.job;`,
	);
	await changeDeal(renoted, { parking_reason: "client_paused" });
	await changeDeal(renoted, { parking_reason: null });
	const { rows } = await db.query<{ what: string; status: string }>(
		"select what, status from next_step where deal_id = $1 order by what",
		[renoted],
	);
	assert.deepEqual(rows, [
		{ what: "Example call due before the note", status: "cancelled" },
		{ what: "Example call due between parkings", status: "open" },
	]);
});

test("a private loss lesson stays with its partner", async () => {
	const [refused] = await writeLesson(lost, "shared");
	assert.equal(refused, 422);
	const [status, receipt] = await writeLesson(lost, "private");
	assert.equal(status, 201, JSON.stringify(receipt));
	assert.partialDeepStrictEqual(receipt, {
		status: "draft",
		visibility: "private",
	});
	const lesson = `knowledge/${receipt.item_id}/${receipt.version}`;
	const [joeStatus] = await save({ user: "joe" }, lesson, {}, "GET");
	const [dellStatus] = await save({ user: "dell" }, lesson, {}, "GET");
	assert.deepEqual([joeStatus, dellStatus], [200, 404]);
	const [, dellList] = await save(
		{ user: "dell" },
		"knowledge?kind=lesson",
		{},
		"GET",
	);
	assert.ok(!JSON.stringify(dellList).includes(String(receipt.item_id)));
});

test("only a shared won deal lesson becomes a client story draft for partner approval", async () => {
	const examples = [
		[won, "shared", "playbook", true],
		[won, "private", "lesson", false],
		[lost, "private", "lesson", false],
		[parked, "private", "lesson", false],
		[parked, "shared", "lesson", false],
	] as const;
	const {
		rows: [{ day, week }],
	} = await db.query(
		"select knowledge_business_day()::text as day, date_trunc('week', knowledge_business_day())::date::text as week",
	);
	const plan = async (deferred: number) => {
		const [status, body] = await save(
			{ user: "joe" },
			`marketing/queue/plan?week=${week}`,
			{},
			"GET",
		);
		assert.equal(status, 200, JSON.stringify(body));
		assert.equal(body.deferred_client_stories, deferred);
		assert.ok(!JSON.stringify(body.drafts).includes("Example lesson notes"));
	};
	for (const [deal, visibility, kind, caseStudy] of examples) {
		const [status, receipt] = await writeLesson(deal, visibility);
		assert.equal(status, 201, JSON.stringify(receipt));
		assert.partialDeepStrictEqual(receipt, { status: "draft", visibility });
		const { rows } = await db.query(
			`select i.kind, r.status, r.approved_at, exists (
				select from knowledge_revision_topic t
				where (t.item_id, t.version) = (r.item_id, r.version) and t.topic = 'case_study'
			) as case_study
			from knowledge_item i join knowledge_revision r on r.item_id = i.id
			where (r.item_id, r.version) = ($1, $2)`,
			[receipt.item_id, receipt.version],
		);
		assert.deepEqual(rows, [
			{ kind, status: "draft", approved_at: null, case_study: caseStudy },
		]);
		if (!caseStudy) continue;

		await plan(0);
		const decision = `knowledge/${receipt.item_id}/${receipt.version}/decision`;
		const [submitted, proposal] = await save({ user: "joe" }, decision, {
			idempotency_key: randomUUID(),
			decision: "submit",
		});
		assert.equal(submitted, 200, JSON.stringify(proposal));
		await plan(0);
		const [approved, revision] = await save({ user: "dell" }, decision, {
			idempotency_key: randomUUID(),
			decision: "approve",
			effective_on: day,
			last_checked_on: day,
		});
		assert.equal(approved, 200, JSON.stringify(revision));
	}
	await plan(1);
	const [openStatus, openBody] = await writeLesson(active, "shared");
	assert.deepEqual([openStatus, openBody.error], [409, "deal_outcome_open"]);
});
