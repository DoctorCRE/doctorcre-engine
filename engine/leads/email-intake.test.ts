import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, save } = doorTest();
const [JOE, DELL, DEAL] = [randomUUID(), randomUUID(), randomUUID()];
const REPORTS = "reports@example.test";

before(async () => {
	await setup();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${JOE}', 'person', 'Example Partner A'), ('${DELL}', 'person', 'Example Partner B');
		insert into app_user (id, slug, is_account_partner) values ('${JOE}', 'joe', true), ('${DELL}', 'dell', true);
		insert into how_found values ('inbound', 'Inbound');
		insert into role (slug, label) values ('lead', 'Lead');
		insert into stage values ('lead', 'new', 'New');
		insert into deal (id, name, owner_user_id) values ('${DEAL}', 'Example Deal', '${JOE}');
		insert into lead_source_sender (address, name, fields)
			values ('${REPORTS}', 'Example Lead Report', '{"name":"Contact"}');
		commit;`);
});
after(cleanup);

const reportBody = (contact: string, practice: string, prose = "") =>
	`1 New Practice Example Lead Report · 1 Needs Space ${practice}NEEDS SPACENo office found. Dental · EXAMPLE TOWN, FL Contact: ${contact} No Google Listing Identified: 2026-11-02 ${prose}`;

async function asOldSystem(...statements: [text: string, values: unknown[]][]) {
	await db.query("begin; set local engine.job = 'old_system'");
	try {
		for (const [text, values] of statements) await db.query(text, values);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}

async function storeEmail(
	body: string,
	{
		mailbox = JOE,
		deal = null,
	}: { mailbox?: string; deal?: string | null } = {},
) {
	const id = randomUUID();
	await asOldSystem(
		[
			"insert into activity (id, kind, happened_at) values ($1, 'email', '2026-11-02T15:00:00Z')",
			[id],
		],
		[
			`insert into email (activity_id, sender, subject, body, imported)
			values ($1::uuid, $2, 'Example report ' || $1::uuid, $3, true)`,
			[id, REPORTS, body],
		],
		[
			"insert into email_mailbox (activity_id, user_id) values ($1, $2)",
			[id, mailbox],
		],
		[
			"insert into activity_about (activity_id, party_id, deal_id) values ($1, $2, $3)",
			[id, deal ? null : mailbox, deal],
		],
	);
	return id;
}

const storeReport = (contact: string, practice: string, prose?: string) =>
	storeEmail(reportBody(contact, practice, prose));

const take = (activity_id: string, extra: object = {}, for_user = "joe") =>
	save({ job: "mail_capture", for_user }, "leads/email-intake", {
		idempotency_key: randomUUID(),
		activity_id,
		...extra,
	});

async function addCandidate(name: string) {
	const id = randomUUID();
	await asOldSystem([
		`insert into candidate (id, source, source_key, source_row, name, qualification)
		values ($1, 'example-roster', $1::uuid::text, '{"city":"Next Town","state":"FL"}', $2, 'Example')`,
		[id, name],
	]);
	return id;
}

const candidateState = async (id: string) =>
	(
		await db.query(
			"select status, promoted_party_id from candidate where id = $1",
			[id],
		)
	).rows[0];

const leadsNamed = async (name: string) =>
	(
		await db.query(
			`select p.id, p.city, p.how_found, r.stage, r.owner_user_id, a.activity_id as attention
			from party p join party_role r on r.party_id = p.id and r.role = 'lead'
			left join lead_email_attention a on a.party_id = p.id where p.name = $1`,
			[name],
		)
	).rows;

test("a stored lead report becomes one new lead however often it is taken", async () => {
	const activity_id = await storeReport("SAMPLE CASEY M · —", "ONCE LLC");
	const key = { idempotency_key: randomUUID() };
	const [status, first] = await take(activity_id, key);
	assert.equal(status, 201);
	const { party_id } = first;
	assert.deepEqual(first, { party_id, activity_id, created_lead: true });
	assert.deepEqual(await take(activity_id, key), [
		201,
		{ ...first, replayed: true },
	]);
	assert.deepEqual(await take(activity_id), [
		200,
		{ party_id, activity_id, created_lead: false },
	]);
	assert.deepEqual(await leadsNamed("Casey M. Sample"), [
		{
			id: party_id,
			city: "Example Town",
			how_found: "inbound",
			stage: "new",
			owner_user_id: null,
			attention: activity_id,
		},
	]);
	const { rows } = await db.query(
		`select e.activity_id, e.message_id, s.party_id, s.mailbox_user_id, s.prospect->>'practice' as practice
		from email e left join lead_email_source s using (activity_id) where e.body like '%ONCE LLC%'`,
	);
	assert.deepEqual(rows, [
		{
			activity_id,
			message_id: null,
			party_id,
			mailbox_user_id: JOE,
			practice: "Once LLC",
		},
	]);
});

test("simultaneous requests for one stored report create one lead", async () => {
	const activity_id = await storeReport("SAMPLE RILEY T · —", "RACE LLC");
	const answers = await Promise.all([take(activity_id), take(activity_id)]);
	assert.deepEqual(answers.map(([status]) => status).sort(), [200, 201]);
	assert.equal(answers[0][1].party_id, answers[1][1].party_id);
	assert.equal((await leadsNamed("Riley T. Sample")).length, 1);
});

test("the other partner's copy of a report joins the same lead", async () => {
	const body = reportBody("SAMPLE MORGAN K · —", "SHARED LLC");
	const [, first] = await take(await storeEmail(body));
	const copy = await storeEmail(body, { mailbox: DELL });
	assert.deepEqual(await take(copy, {}, "dell"), [
		200,
		{ party_id: first.party_id, activity_id: copy, created_lead: false },
	]);
});

for (const [contact, prose, name] of [
	["ORDER ALEX · —", "", "Alex Order"],
	["ORDER BLAIR, M.D. · —", "", "Blair Order"],
	["DO KEVIN · —", "", "Kevin Do"],
	["CARMEN ORDER · —", "Dr. Carmen Order is opening.", "Carmen Order"],
	["DANA ORDER · 202-555-0121", "", "Dana Order"],
	["ORDER ELLIS · 202-555-0122", "Ellis Order is opening.", "Ellis Order"],
	["FINLEY ANN ORDER · —", "", "Finley Ann Order"],
	["Gale Order · —", "", "Gale Order"],
	["Harper S. Order · —", "", "Harper S. Order"],
	["Dr. Jamie Order · —", "", "Dr. Jamie Order"],
] as const)
	test(`a report contact printed as ${contact} is saved as ${name}`, async () => {
		const [status, { party_id }] = await take(
			await storeReport(contact, "NAMED LLC", prose),
		);
		assert.equal(status, 201);
		assert.deepEqual(
			(await leadsNamed(name)).map(({ id }) => id),
			[party_id],
		);
	});

test("a report waits when an unreviewed prospect has the same name, then links the chosen one", async () => {
	const candidate = await addCandidate("QUINN SAMPLE");
	const unrelated = await addCandidate("Quinn Samples");
	const activity_id = await storeReport("SAMPLE QUINN R · —", "HELD LLC");
	const key = { idempotency_key: randomUUID() };
	for (const choice of [key, { candidate_id: unrelated }]) {
		const [status, { error, candidates }] = await take(activity_id, choice);
		assert.equal(status, 409);
		assert.equal(error, "needs_disambiguation");
		assert.deepEqual(candidates, [
			{ id: candidate, name: "QUINN SAMPLE", city: "Next Town", state: "FL" },
		]);
		assert.deepEqual(await leadsNamed("Quinn R. Sample"), []);
	}

	const chosen = { ...key, candidate_id: candidate.toUpperCase() };
	const [status, { party_id }] = await take(activity_id, chosen);
	assert.equal(status, 201);
	const linked = { status: "promoted", promoted_party_id: party_id };
	assert.deepEqual(await candidateState(candidate), linked);
	assert.equal((await candidateState(unrelated)).status, "unreviewed");

	for (const again of [{}, { candidate_id: candidate }])
		assert.deepEqual(await take(activity_id, again), [
			200,
			{ party_id, activity_id, created_lead: false },
		]);
	assert.deepEqual(await candidateState(candidate), linked);

	const elsewhere = await storeReport("SAMPLE QUINN R · —", "OTHER LLC");
	const [taken, { candidates }] = await take(elsewhere, {
		candidate_id: candidate,
	});
	assert.deepEqual([taken, candidates], [409, []]);
	assert.equal((await leadsNamed("Quinn R. Sample")).length, 1);
});

test("a report whose phone reaches another person's lead never settles its prospect there", async () => {
	const phone = "202-555-0131";
	const [, { party_id }] = await take(
		await storeReport(`HOLLIS SAMPLE · ${phone}`, "FRONT DESK LLC"),
	);
	const candidate = await addCandidate("Indigo Sample");
	const activity_id = await storeReport(
		`INDIGO SAMPLE · ${phone}`,
		"FRONT DESK LLC",
	);
	const refusedWith = async (choice: object) => {
		const [status, { error, candidates }] = await take(activity_id, choice);
		assert.deepEqual([status, error], [409, "needs_disambiguation"]);
		assert.deepEqual(candidates, [
			{ id: candidate, name: "Indigo Sample", city: "Next Town", state: "FL" },
		]);
		assert.deepEqual(await candidateState(candidate), {
			status: "unreviewed",
			promoted_party_id: null,
		});
	};
	for (const choice of [{}, { candidate_id: candidate }]) {
		await refusedWith(choice);
		const { rows } = await db.query(
			`select party_id from lead_email_source where activity_id = $1
			union all select party_id from activity_about where activity_id = $1 and party_id = $2`,
			[activity_id, party_id],
		);
		assert.deepEqual(rows, []);
	}

	const joined = [200, { party_id, activity_id, created_lead: false }];
	assert.deepEqual(await take(activity_id, { candidate_id: null }), joined);
	assert.deepEqual(await take(activity_id), joined);
	await refusedWith({ candidate_id: candidate });
});

const linkedParties = async (sender: string) => {
	const [status, { about }] = await save(
		{ job: "mail_capture", for_user: "joe" },
		"activities",
		{
			idempotency_key: randomUUID(),
			kind: "email",
			happened_at: "2026-11-03T15:00:00Z",
			about: [{ party_id: JOE }],
			email: {
				message_id: `${randomUUID()}@example.test`,
				sender,
				recipients: [{ address: "partner@example.test", kind: "to" }],
				subject: "Example subject",
				body: "Example body",
			},
		},
	);
	assert.equal(status, 201);
	assert.ok(Array.isArray(about));
	return about
		.map(({ party_id }: { party_id: string }) => party_id)
		.filter((id: string) => id !== JOE);
};

test("a shared phone never gives one person's lead another person's email", async () => {
	const phone = "202-555-0133";
	const [, { party_id }] = await take(
		await storeReport(`KENDALL SAMPLE · ${phone}`, "SHARED DESK LLC"),
	);
	const candidate = await addCandidate("Lennox Sample");
	const report = (contact: string, email: string) =>
		storeReport(`${contact} · ${phone} · ${email}`, "SHARED DESK LLC");

	const theirs = await report("LENNOX SAMPLE", "lennox@example.test");
	assert.deepEqual(await take(theirs, { candidate_id: null }), [
		200,
		{ party_id, activity_id: theirs, created_lead: false },
	]);
	assert.equal((await candidateState(candidate)).status, "unreviewed");
	assert.deepEqual(await linkedParties("lennox@example.test"), []);

	const own = await report("KENDALL P. SAMPLE", "kendall@example.test");
	assert.deepEqual(await take(own), [
		200,
		{ party_id, activity_id: own, created_lead: false },
	]);
	assert.deepEqual(await linkedParties("kendall@example.test"), [party_id]);

	const { rows } = await db.query(
		"select address from party_email where party_id = $1",
		[party_id],
	);
	assert.deepEqual(rows, [{ address: "kendall@example.test" }]);
});

test("a lead who writes in under a nickname keeps the new address", async () => {
	const phone = "202-555-0134";
	const [, { party_id }] = await take(
		await storeReport(`ROBERTA SAMPLE · ${phone}`, "NICKNAME LLC"),
	);
	const sender = "bobbie@example.test";
	const evidence = `I need an office. Bobbie Sample ${phone}`;
	const [status, { party_id: joined }] = await save(
		{ job: "mail_capture", for_user: "joe" },
		"leads/email-intake",
		{
			idempotency_key: randomUUID(),
			happened_at: "2026-11-03T14:00:00Z",
			kind: "direct_inquiry",
			evidence,
			prospect: { kind: "person", name: "Bobbie Sample", email: sender, phone },
			email: {
				message_id: "nickname@example.test",
				sender,
				recipients: [{ address: "partner@example.test", kind: "to" }],
				subject: "Example subject",
				body: evidence,
			},
		},
	);
	assert.deepEqual([status, joined], [200, party_id]);
	assert.deepEqual(await linkedParties(sender), [party_id]);
});

test("a later report about the same lead settles the prospect once", async () => {
	const report = ["JULES SAMPLE · 202-555-0132", "RETURNING LLC"] as const;
	const [, { party_id }] = await take(await storeReport(...report));
	const candidate = await addCandidate("Jules P. Sample");
	const second = await storeReport(...report);
	assert.equal((await take(second))[0], 409);
	const joined = (activity_id: string) => [
		200,
		{ party_id, activity_id, created_lead: false },
	];
	const chosen = { candidate_id: candidate };
	assert.deepEqual(await take(second, chosen), joined(second));
	const linked = { status: "promoted", promoted_party_id: party_id };
	assert.deepEqual(await candidateState(candidate), linked);

	await db.query(`begin; set local engine.job = 'old_system';
		update party set name = 'Jules Example' where id = '${party_id}'; commit;`);
	assert.deepEqual(await take(second, chosen), joined(second));
	const third = await storeReport(...report);
	assert.deepEqual(await take(third), joined(third));
	assert.deepEqual(await candidateState(candidate), linked);
});

for (const [index, [slot, ending]] of (
	[
		["an em dash", " · — No Google Listing"],
		["a hyphen", " · - No Google Listing"],
		["a blank", " ·  No Google Listing"],
		["a blank that ends the line", " · \nNo Google Listing"],
		["a bare separator that ends the line", " ·\nNo Google Listing"],
		["a date", " · 2026-11-02 No Google Listing"],
		["nothing before the line ends", "\nNo Google Listing"],
		["nothing before the report ends", ""],
	] as const
).entries())
	test(`a report with ${slot} for a phone lists the surname first`, async () => {
		const candidate = await addCandidate("Avery R. Sample");
		const [head] = reportBody("SAMPLE AVERY", `PHONELESS ${index} LLC`).split(
			" No Google Listing",
		);
		const activity_id = await storeEmail(`${head}${ending}`);
		const [status, { error, candidates }] = await take(activity_id);
		assert.deepEqual([status, error], [409, "needs_disambiguation"]);
		assert.ok(JSON.stringify(candidates).includes(candidate));
		const [, { party_id }] = await take(activity_id, { candidate_id: null });
		assert.ok(
			(await leadsNamed("Avery Sample")).some(({ id }) => id === party_id),
		);
	});

test("a report becomes its own lead when the caller rules the prospect out", async () => {
	const candidate = await addCandidate("Rowan Sample");
	const [status] = await take(
		await storeReport("SAMPLE ROWAN · —", "SEPARATE LLC"),
		{ candidate_id: null },
	);
	assert.equal(status, 201);
	assert.equal((await candidateState(candidate)).status, "unreviewed");
});

test("taking a report settles its pending filing and leaves a dismissed one alone", async () => {
	for (const [dismissed, settled] of [
		[false, "superseded"],
		[true, "dismissed"],
	] as const) {
		const activity_id = await storeReport(
			"SAMPLE SKYLER J · —",
			`${settled} LLC`.toUpperCase(),
		);
		await asOldSystem([
			`insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job)
			values ('possible_new_deal', $1, 'email', 'Example report', 'old_system')`,
			[activity_id],
		]);
		if (dismissed)
			await db.query(`begin; set local engine.user_id = '${JOE}';
				update proposal set status = 'dismissed' where activity_id = '${activity_id}';
				commit;`);
		assert.equal((await take(activity_id))[0], 201);
		const { rows } = await db.query(
			"select status from proposal where activity_id = $1",
			[activity_id],
		);
		assert.deepEqual(rows, [{ status: settled }]);
	}
});

test("only a stored report from the acting partner's mailbox can be taken", async () => {
	const report = reportBody("SAMPLE TAYLOR B · —", "REFUSED LLC");
	const theirs = await storeEmail(report, { mailbox: DELL });
	const plain = await storeEmail("Contact: Taylor Sample · 202-555-0123");
	for (const id of [theirs, plain, randomUUID()]) {
		const [status, { error }] = await take(id);
		assert.deepEqual([status, error], [404, "not_found"]);
	}
	const filed = await storeEmail(report, { deal: DEAL });
	const [status, { error }] = await take(filed);
	assert.deepEqual([status, error], [422, "lead_email_not_eligible"]);
	assert.deepEqual(await leadsNamed("Taylor B. Sample"), []);
});
