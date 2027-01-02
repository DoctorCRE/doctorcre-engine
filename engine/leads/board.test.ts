import assert from "node:assert/strict";
import { after, before, describe, type TestContext, test } from "node:test";
import type { LeadFinding } from "../../shared/leads.ts";
import { nextTransaction } from "../next-connection.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import {
	nextLeadBoardRows,
	nextLeadWorkspace,
	readNextLeadBoard,
} from "./board.ts";

const uuid = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const readBoard = (copy: ReturnType<typeof copyTest>) =>
	nextTransaction(copy.connectionString, "read", (tx) => readNextLeadBoard(tx));

async function readWorkspace(copy: ReturnType<typeof copyTest>) {
	const answer = await readBoard(copy);
	assert.ok(!("error" in answer));
	return answer;
}

describe("the new Leads read places a lead in a market", () => {
	const copy = copyTest();
	const read = () => readWorkspace(copy);
	const marketOf = async (party: number) =>
		(await read()).leads.find((l) => l.party_id === uuid(party))?.market;
	const bay = { id: uuid(901), name: "Example Bay" };
	const sandy = { id: uuid(905), name: "Example Bay / Sandy Point" };

	// Every market, city and lead name is made up.
	before(async () => {
		await copy.setup();
		await copy.db.query(await readSchema("seed-census-counties.sql"));
		await copy.db.query(`begin; select set_config('engine.job', 'old_system', true);
			insert into how_found (slug, label) values ('referral', 'Referral');
			insert into role (slug, label) values ('lead', 'Lead');
			insert into stage (role, slug, label) values ('lead', 'new', 'New');
			insert into market (id, name) values ('${uuid(901)}', 'Example Bay'),
				('${uuid(902)}', 'Twin Falls Example'), ('${uuid(903)}', 'TWIN FALLS EXAMPLE'),
				('${uuid(904)}', 'Empty Harbor Example'), ('${uuid(905)}', 'Example Bay / Sandy Point'),
				('${uuid(906)}', 'Example Shore');
			insert into market_city (market_id, city) values ('${uuid(905)}', 'Sandy Point'),
				('${uuid(905)}', 'Shell Harbor'), ('${uuid(905)}', 'Dune Example'), ('${uuid(906)}', 'Dune Example');
			insert into market_county (market_id, county_fips) values ('${uuid(905)}', '01001'),
				('${uuid(905)}', '01003'), ('${uuid(906)}', '01003');
			insert into party (id, kind, name, city, how_found) values
				('${uuid(911)}', 'person', 'Example City Match', 'Example Bay', 'referral'),
				('${uuid(912)}', 'person', 'Example Case Match', 'example bay', 'referral'),
				('${uuid(913)}', 'person', 'Example Ambiguous', 'Twin Falls Example', 'referral'),
				('${uuid(914)}', 'person', 'Example Outside', 'Nowhere Example', 'referral'),
				('${uuid(915)}', 'person', 'Example No City', null, 'referral'),
				('${uuid(916)}', 'person', 'Example Town Match', 'Sandy Point', 'referral'),
				('${uuid(917)}', 'person', 'Example Town Case', 'shell harbor', 'referral'),
				('${uuid(918)}', 'person', 'Example Shared Town', 'Dune Example', 'referral');
			update party set county_fips = '01001' where id in ('${uuid(911)}', '${uuid(913)}');
			insert into party (id, kind, name, city, county_fips, how_found) values
				('${uuid(919)}', 'person', 'Example County Match', 'Other Example Town', '01001', 'referral'),
				('${uuid(920)}', 'person', 'Example County Without City', null, '01001', 'referral'),
				('${uuid(921)}', 'person', 'Example Shared County', null, '01003', 'referral'),
				('${uuid(922)}', 'person', 'Example Outside County', null, '01005', 'referral');
			insert into party_role (party_id, role, stage)
				select id, 'lead', 'new' from party where name like 'Example %';
			commit;`);
	});
	after(copy.cleanup);

	test("a city naming one market wins over a different county market", async () => {
		assert.deepEqual(await marketOf(911), bay);
		assert.deepEqual(await marketOf(912), bay);
	});

	test("county places and counts leads when the city matches no market", async () => {
		assert.deepEqual(await marketOf(919), sandy);
		assert.deepEqual(await marketOf(920), sandy);
		assert.deepEqual(
			(await read()).market_counts.toSorted((a, b) => a.id.localeCompare(b.id)),
			[
				{ ...bay, count: 2 },
				{ id: uuid(902), name: "Twin Falls Example", count: 0 },
				{ id: uuid(903), name: "TWIN FALLS EXAMPLE", count: 0 },
				{ id: uuid(904), name: "Empty Harbor Example", count: 0 },
				{ ...sandy, count: 4 },
				{ id: uuid(906), name: "Example Shore", count: 0 },
			],
		);
	});

	test("a county shared by markets or outside every market places no lead", async () => {
		assert.equal(await marketOf(921), null);
		assert.equal(await marketOf(922), null);
	});

	test("a town listed in a market places the lead there", async () => {
		assert.deepEqual(await marketOf(916), sandy);
		assert.deepEqual(await marketOf(917), sandy);
	});

	test("a town listed in two markets places the lead nowhere", async () => {
		assert.equal(await marketOf(918), null);
	});

	test("a city naming more than one market stays ambiguous with a county", async () => {
		assert.equal(await marketOf(913), null);
	});

	test("a lead outside every market, or without a city, has no market", async () => {
		assert.equal(await marketOf(914), null);
		assert.equal(await marketOf(915), null);
	});
});

test("lead advice follows the contact hold, stage and next action date", async (t) => {
	const copy = copyTest();
	t.after(copy.cleanup);
	await copy.setup();
	await copy.db.query(`begin;
		set local engine.job = 'old_system';
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into role (slug, label) values ('lead', 'Lead');
		insert into stage (role, slug, label) values
			('lead', 'new', 'New'), ('lead', 'qualified', 'Qualified'),
			('lead', 'closed_won', 'Won'), ('lead', 'archived', 'Archived');
		insert into party (id, kind, name, how_found) values
			('${uuid(60)}', 'person', 'Example Partner', null),
			('${uuid(61)}', 'person', 'Example Held Lead', 'referral'),
			('${uuid(62)}', 'person', 'Example Archived Lead', 'referral'),
			('${uuid(63)}', 'person', 'Example Won Lead', 'referral'),
			('${uuid(64)}', 'person', 'Example New Lead', 'referral'),
			('${uuid(65)}', 'person', 'Example Qualified Lead', 'referral');
		insert into party_role (party_id, role, stage) values
			('${uuid(61)}', 'lead', 'new'), ('${uuid(62)}', 'lead', 'new'),
			('${uuid(63)}', 'lead', 'closed_won'), ('${uuid(64)}', 'lead', 'new'),
			('${uuid(65)}', 'lead', 'qualified');
		insert into app_user (id, slug, is_account_partner) values ('${uuid(60)}', 'example-partner', true);
		set local engine.job = '';
		set local engine.user_id = '${uuid(60)}';
		insert into lead_stage_move (party_id, from_stage, to_stage, strength, reason)
			values ('${uuid(62)}', 'new', 'archived', 'strong', 'Example archive');
		insert into do_not_contact (party_id, reason) values ('${uuid(61)}', 'Example request');
		update party_role set estimated_lease_on = '2026-09-01',
			lease_estimate_source = 'Example lease', lease_estimate_confidence = 'medium'
			where party_id = '${uuid(65)}' and role = 'lead';
		insert into next_step (party_id, what, due_on)
			values ('${uuid(65)}', 'Example follow-up', '2026-03-01');
		commit;`);

	const leads = new Map(
		(await readWorkspace(copy)).leads.map((l) => [l.id, l]),
	);
	const advice = (n: number) => {
		const lead = leads.get(uuid(n));
		assert.ok(lead);
		const { contact_eligible, handling_advice, strategy } = lead;
		const { hold, objective, confidence, next_step } = strategy;
		return {
			contact_eligible,
			handling_advice,
			hold,
			objective,
			confidence,
			next_step,
		};
	};
	const held = {
		handling_advice:
			"Hold outreach pending owner's restriction or stage review.",
		objective: "Resolve the hold before outreach.",
		confidence: "unrecorded",
		next_step: "Ask owner to review the hold.",
	};
	assert.deepEqual(advice(61), {
		...held,
		contact_eligible: false,
		hold: { reason: "contact_ineligible" },
	});
	assert.deepEqual(advice(62), {
		...held,
		contact_eligible: true,
		hold: { reason: "unsupported_stage" },
	});
	assert.deepEqual(advice(63), {
		contact_eligible: true,
		handling_advice: "Closed won. Coordinate follow-up with owner.",
		hold: null,
		objective: "Closed won. Coordinate follow-up with owner.",
		confidence: "unrecorded",
		next_step: "Agree next step and date. Confirm consent.",
	});
	assert.deepEqual(advice(64), {
		contact_eligible: true,
		handling_advice: "Research record before drafting outreach.",
		hold: null,
		objective: "Verify identity and identify real estate decisions.",
		confidence: "unrecorded",
		next_step: "Agree next step and date. Confirm consent.",
	});
	const qualified = leads.get(uuid(65));
	assert.equal(
		qualified?.handling_advice,
		"Research record before drafting outreach.",
	);
	assert.deepEqual(qualified?.strategy, {
		basis: "stage_based_guidance",
		hold: null,
		objective: "Confirm decision timing, decision makers and introduction.",
		discovery: [
			"What has the practice already tried?",
			"What constraints and timing are firm?",
			"Who approves the decision?",
			"What would make the practice stop?",
			"What would success look like in 90 days?",
		],
		decision_window: "2026-09-01",
		confidence: "medium",
		next_step: "Follow up on 2026-03-01.",
		channel: "Draft for partner using verified contact route.",
		risk: "Verify personal circumstances, intent and lease expiry.",
		sent: false,
	});
});

test("bad timing on any lead takes precedence over evidence limits on the board", async (t) => {
	const copy = copyTest();
	t.after(copy.cleanup);
	await copy.setup();
	const first = uuid(76);
	const second = uuid(77);
	await copy.db.query(`begin;
		set local engine.job = 'old_system';
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into role (slug, label) values ('lead', 'Lead');
		insert into stage (role, slug, label) values ('lead', 'new', 'New');
		insert into party (id, kind, name, how_found) values
			('${first}', 'person', 'Example First', 'referral'),
			('${second}', 'person', 'Example Second', 'referral');
		insert into party_role (party_id, role, stage, created_at) values
			('${first}', 'lead', 'new', now() - interval '1 day'),
			('${second}', 'lead', 'new', now() - interval '1 day');
		commit;`);
	const calls = (count: number) =>
		copy.db.query(`begin;
			set local engine.job = 'old_system';
			with added as (
				insert into activity (kind, happened_at, summary)
				select 'call', now() - interval '1 hour', 'Example call'
				from generate_series(1, ${count}) returning id
			) insert into activity_about (activity_id, party_id) select id, '${first}' from added;
			commit;`);

	await calls(500);
	assert.equal((await readWorkspace(copy)).leads.length, 2);
	await nextTransaction(copy.connectionString, "read", async (tx) => {
		const { rows } = await nextLeadBoardRows().execute(tx);
		const [firstLead, secondLead] = rows;
		assert.ok(firstLead && secondLead);
		assert.equal(firstLead.lead.party_id, first);
		assert.equal(secondLead.lead.party_id, second);
		assert.equal(firstLead.contact.activities.length, 500);
		// The next board query supplies no findings. Exercise their limit at the workspace boundary.
		const findings = (count: number): LeadFinding[] =>
			Array.from({ length: count }, (_, i) => ({
				flag_id: uuid(i + 1000),
				kind: "note",
				found: true,
				expired: false,
				proposes_correction: false,
				source: "Example review",
				observed_at: "2026-03-01T00:00:00Z",
				expires_on: null,
				value: {},
			}));
		firstLead.findings = findings(500);
		const atLimit = await nextLeadWorkspace(tx, rows);
		assert.ok(!("error" in atLimit));
		assert.equal(atLimit.leads.length, 2);
		secondLead.findings = findings(501);
		assert.deepEqual(await nextLeadWorkspace(tx, rows), {
			error: "research_evidence_limit_exceeded",
		});
	});
	await calls(1);
	assert.deepEqual(await readBoard(copy), {
		error: "contact_evidence_limit_exceeded",
	});
	for (const addedAt of ["-infinity", "10000-01-01T00:00:00Z"]) {
		await copy.db.query(
			`with job as (select set_config('engine.job', 'old_system', true))
			update party_role set created_at = $1 from job where party_id = $2 and role = 'lead'`,
			[addedAt, second],
		);
		assert.deepEqual(
			await readBoard(copy),
			{
				error: "invalid_lead_opportunity_timing",
			},
			addedAt,
		);
	}
});

const clientLeads = `begin;
	set local engine.job = 'old_system';
	insert into role (slug, label) values ('lead', 'Lead'), ('client', 'Client'), ('client_contact', 'Contact');
	insert into stage (role, slug, label) values ('lead', 'new', 'New'), ('lead', 'engaged', 'Engaged'),
		('lead', 'nurture', 'Nurture'), ('lead', 'archived', 'Archived');
	insert into how_found (slug, label) values ('referral', 'Referral');
	insert into phase (slug, label) values ('touring', 'Touring'), ('dead', 'Lost'), ('closed', 'Closed');
	insert into party (id, kind, name, how_found) values
		('${uuid(1)}', 'person', 'Example Partner', null), ('${uuid(2)}', 'company', 'Example Open', 'referral'),
		('${uuid(3)}', 'company', 'Example Won', 'referral'), ('${uuid(4)}', 'company', 'Example Lost', 'referral'),
		('${uuid(5)}', 'company', 'Example Parked', 'referral');
	insert into app_user (id, slug, is_account_partner) values ('${uuid(1)}', 'joe', true);
	insert into party_role (party_id, role) select id, 'client' from party where how_found = 'referral';
	insert into party_role (party_id, role, stage) values
		('${uuid(2)}', 'lead', 'new'), ('${uuid(3)}', 'lead', 'engaged'), ('${uuid(4)}', 'lead', 'nurture'),
		('${uuid(5)}', 'lead', 'engaged');
	set local engine.job = '';
	set local engine.user_id = '${uuid(1)}';
	insert into weekly_review (week_of, party_id) values ('2026-01-05', '${uuid(2)}');
	insert into candidate (source, source_key, source_row, name, qualification, status, promoted_party_id)
		values ('example', 'open', '{}', 'Example Open', 'Example match', 'promoted', '${uuid(2)}');
	insert into deal (id, name, owner_user_id) values ('${uuid(12)}', 'Example Open', '${uuid(1)}'),
		('${uuid(13)}', 'Example Won', '${uuid(1)}'), ('${uuid(14)}', 'Example Lost', '${uuid(1)}');
	insert into deal (id, name, owner_user_id, parking_reason) values ('${uuid(15)}', 'Example Parked', '${uuid(1)}', 'other');
	update deal set parking_reason = 'other' where id = '${uuid(13)}';
	insert into deal_phase_change (deal_id, phase, happened_at) values
		('${uuid(12)}', 'touring', '2026-01-01'), ('${uuid(13)}', 'closed', '2026-01-01');
	commit;
	begin;
	set local role engine;
	set local engine.job = 'agent';
	insert into deal_party (deal_id, party_id, role) values ('${uuid(12)}', '${uuid(2)}', 'client'),
		('${uuid(13)}', '${uuid(3)}', 'client'), ('${uuid(14)}', '${uuid(4)}', 'client'),
		('${uuid(12)}', '${uuid(4)}', 'client_contact'), ('${uuid(15)}', '${uuid(5)}', 'client');
	insert into deal_phase_change (deal_id, phase, happened_at, reason)
		values ('${uuid(14)}', 'dead', '2026-01-02', 'Example loss');
	commit;`;

const graduated = ["archived", "archived", "nurture", "engaged"];

async function clientLeadFixture(t: TestContext, beforeMigration = false) {
	const copy = copyTest();
	await copy.setup();
	t.after(copy.cleanup);
	const { db } = copy;
	if (beforeMigration)
		await db.query(
			"drop function graduate_client_lead() cascade; drop function active_lead_on_deal(uuid)",
		);
	await db.query(clientLeads);
	const stages = async () =>
		(
			await db.query<{ stage: string }>(
				"select stage from party_role where role = 'lead' order by party_id",
			)
		).rows.map((row) => row.stage);
	return { db, stages };
}

test("open and won clients keep their lead history, while a lost client stays in nurture until reopening", async (t) => {
	const { db, stages } = await clientLeadFixture(t);
	assert.deepEqual(await stages(), graduated);
	assert.deepEqual(
		(
			await db.query(`select r.role from party_role r
				join weekly_review w using (party_id) join candidate c on c.promoted_party_id = r.party_id
				where r.party_id = '${uuid(2)}' order by role`)
		).rows,
		[{ role: "client" }, { role: "lead" }],
	);
	await db.query(`begin; set local role engine; set local engine.user_id = '${uuid(1)}';
		insert into deal_phase_change (deal_id, phase, happened_at) values ('${uuid(14)}', 'touring', '2026-01-03');
		commit;`);
	assert.deepEqual(await stages(), [
		"archived",
		"archived",
		"archived",
		"engaged",
	]);
});

test("reassigning an open deal archives the new client's lead", async (t) => {
	const { db, stages } = await clientLeadFixture(t);
	await db.query(`begin; set local engine.user_id = '${uuid(1)}';
		update deal_party set party_id = '${uuid(4)}' where deal_id = '${uuid(12)}' and role = 'client';
		commit;`);
	assert.deepEqual(await stages(), [
		"archived",
		"archived",
		"archived",
		"engaged",
	]);
});

test("a client with an open deal cannot return to an active lead stage", async (t) => {
	const { db, stages } = await clientLeadFixture(t);
	await db.query(`begin; set local engine.user_id = '${uuid(1)}';
		update party_role set stage = 'engaged' where party_id = '${uuid(2)}' and role = 'lead';
		commit;`);
	assert.deepEqual(await stages(), graduated);
});

test("the client migration archives each qualifying lead once", async (t) => {
	const { db, stages } = await clientLeadFixture(t, true);
	assert.deepEqual(await stages(), ["new", "engaged", "nurture", "engaged"]);
	const migration = await readSchema("graduate-client-leads.sql");
	for (let pass = 0; pass < 2; pass++) {
		await db.query(migration);
		assert.deepEqual(await stages(), graduated);
		assert.equal(
			(
				await db.query(`select from change where table_name = 'party_role' and action = 'update'
					and new_value->>'stage' = 'archived' and changed_by_job = 'lead_stage'`)
			).rowCount,
			2,
		);
	}
});

test("unparking an open deal graduates its client", async (t) => {
	const { db, stages } = await clientLeadFixture(t);
	assert.deepEqual(await stages(), graduated);
	await db.query(`begin; set local role engine; set local engine.user_id = '${uuid(1)}';
		update deal set parking_reason = null where id = '${uuid(15)}';
		commit;`);
	assert.deepEqual(await stages(), [
		"archived",
		"archived",
		"nurture",
		"archived",
	]);
});

test("an imported loss takes precedence over the recorded open phase", async (t) => {
	const { db, stages } = await clientLeadFixture(t);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal_phase_change (deal_id, phase, happened_at) values ('${uuid(14)}', 'touring', '2026-01-03');
		insert into imported_deal_board (deal_id, phase, phase_at, outcome, closed_on)
			values ('${uuid(14)}', 'touring', '2026-01-03', 'lost', '2026-01-03');
		commit;`);
	assert.deepEqual(await stages(), graduated);
});

test("a job cannot archive a lead with a lost deal or a contact's deal as evidence", async (t) => {
	const { db, stages } = await clientLeadFixture(t);
	for (const deal of [uuid(14), uuid(12)]) {
		await db.query(
			"begin; set local role engine; set local engine.job = 'agent'",
		);
		await assert.rejects(
			db.query(
				`insert into lead_stage_move (party_id, from_stage, to_stage, strength, evidence_ref, reason)
			values ($1, 'nurture', 'archived', 'strong', $2, 'Example archive')`,
				[uuid(4), `deal:${deal}`],
			),
			{ constraint: "lead_stage_move_needs_user" },
		);
		await db.query("rollback");
	}
	assert.deepEqual(await stages(), graduated);
});
