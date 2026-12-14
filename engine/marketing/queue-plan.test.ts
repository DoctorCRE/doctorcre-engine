import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { marketingPlan } from "../../shared/marketing-plan.ts";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, request } = doorTest();
const id = (n: number) =>
	`31980000-0000-4000-8000-${String(n).padStart(12, "0")}`;
let week: string;

const renewal = "Which dates matter in a lease renewal?";
const purchase = "What belongs in an own-versus-lease comparison?";
const siting = "How can a practice track a permit filing?";
const expired = "Expired asking rent";
const privateDeal = "Private deal concessions";
const story = "A real client's move";
const radar = "Public site plan filed for an example clinic";
const rumor = "Unconfirmed clinic opening";
const resting = "Example renewal notice deadline";

async function addEvidence(
	number: number,
	title: string,
	topic: string,
	options: { expiry?: number; document?: boolean; pending?: boolean } = {},
) {
	await db.query("insert into knowledge_item (id, kind) values ($1, $2)", [
		id(number),
		options.expiry ? "lender_term" : "playbook",
	]);
	await db.query(
		`insert into knowledge_revision (item_id, title, notes, expires_on, measure, unit, amount, vendor_party_id, loan_program)
		values ($1, $2, $3, knowledge_business_day() + $4::integer,
			case when $4 is not null then 'loan_amount' end,
			case when $4 is not null then 'usd' end,
			case when $4 is not null then 1000 end,
			case when $4 is not null then $5::uuid end,
			case when $4 is not null then 'Example Loan' end)`,
		[
			id(number),
			title,
			`Example evidence for ${title}`,
			options.expiry ?? null,
			id(7),
		],
	);
	await db.query(
		"insert into knowledge_revision_topic (item_id, version, topic) values ($1, 1, $2)",
		[id(number), topic],
	);
	await db.query(
		"insert into knowledge_source (item_id, version, locator, document_id) values ($1, 1, $2, $3)",
		[
			id(number),
			options.document
				? null
				: `https://records.example.test/evidence/${number}`,
			options.document ? id(8) : null,
		],
	);
	if (options.document)
		await db.query(
			"insert into knowledge_source (item_id, version, locator) values ($1, 1, 'https://records.example.test/related')",
			[id(number)],
		);
	await db.query(
		"select decide_knowledge_revision($1, 1, 'draft', 'proposed')",
		[id(number)],
	);
	if (!options.pending)
		await db.query(
			`select decide_knowledge_revision($1, 1, 'proposed', 'approved',
				knowledge_business_day() - 30, knowledge_business_day() - 30)`,
			[id(number)],
		);
}

before(async () => {
	await setup();
	try {
		const dates = await db.query<{ monday: string }>(
			"select date_trunc('week', now() at time zone 'America/Chicago')::date::text as monday",
		);
		week = dates.rows[0]?.monday ?? assert.fail("No Monday");
		await db.query(`
		begin;
		set local engine.job = 'intake';
		insert into party (id, kind, name) values
			('${id(1)}', 'person', 'Example Partner A'),
			('${id(2)}', 'person', 'Example Partner B'),
			('${id(3)}', 'company', 'Example Company'),
			('${id(7)}', 'company', 'Example Lender');
		insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing;
		insert into party_role (party_id, role) values ('${id(7)}', 'vendor');
		insert into vendor_loan_program (party_id, loan_program) values ('${id(7)}', 'Example Loan');
		insert into app_user (id, slug, is_account_partner) values
			('${id(1)}', 'joe', true), ('${id(2)}', 'dell', true);
		insert into social_account (id, platform, owner_party_id, handle) values
			('${id(4)}', 'linkedin', '${id(1)}', 'example-joe'),
			('${id(5)}', 'linkedin', '${id(2)}', 'example-dell'),
			('${id(6)}', 'facebook', '${id(3)}', 'example-company');
		insert into document (id, name, content_type, r2_key)
			values ('${id(8)}', 'Example private terms', 'application/pdf', 'example-terms.pdf');
		insert into territory_radar_run (id, run_key, collector_version, started_at, finished_at, request_hash, items_received)
			values ('${id(9)}', gen_random_uuid(), 'example', now(), now(), repeat('0', 64), 2);
		insert into territory_radar_item (id, fingerprint, story_key, source_id, first_run_id, last_run_id,
			external_id, corridor, jurisdiction, category, stage, signal_tier, confidence, relevance, title,
			summary, source_url, source_name, detected_at, updated_at)
		select entry.id, repeat(entry.key, 64), repeat(entry.key, 64), 'civicclerk-escambiacofl',
			'${id(9)}', '${id(9)}', entry.key, 'pensacola', 'Example County', 'medical', entry.stage, 1,
			entry.confidence, 90, entry.title, entry.title, entry.url, 'Example County records', now(), now()
		from (values
			('${id(10)}'::uuid, 'a', 'filed', 'official', '${radar}', 'https://records.example.test/permit'),
			('${id(11)}'::uuid, 'b', 'rumored', 'rumor', '${rumor}', 'https://records.example.test/rumor')
		) as entry(id, key, stage, confidence, title, url);
		set local engine.job = '';
		set local engine.user_id = '${id(1)}';
	`);
		await addEvidence(20, renewal, "lease_terms");
		await addEvidence(21, purchase, "purchase_and_ground_up");
		await addEvidence(22, siting, "site_selection");
		await addEvidence(23, expired, "marketing_claims", { expiry: -1 });
		await addEvidence(24, privateDeal, "marketing_claims", { document: true });
		await addEvidence(25, story, "case_study");
		await addEvidence(26, "Pending company voice", "marketing_voice", {
			pending: true,
		});
		await addEvidence(27, resting, "lease_terms");
		await db.query(`
		insert into idea (id, angle, hook, pillar, is_exploration)
		values ('${id(30)}', 'A prior framing for the same evidence', 'Example old hook', 'Lease terms', true);
		insert into idea_source (idea_id, item_id) values ('${id(30)}', '${id(27)}');
		insert into post (id, social_account_id, platform, format, scheduled_at, status, approval_reasons, idea_id)
		values
			('${id(31)}', '${id(4)}', 'linkedin', 'text', ('${week}'::date - 7)::timestamp at time zone 'America/Chicago',
			 'drafted', array['quality_warning'], '${id(30)}'),
			('${id(32)}', '${id(5)}', 'linkedin', 'text', ('${week}'::date + 1)::timestamp at time zone 'America/Chicago',
			 'drafted', array['quality_warning'], null),
			('${id(33)}', '${id(5)}', 'linkedin', 'text', ('${week}'::date + 2)::timestamp at time zone 'America/Chicago',
			 'drafted', array['quality_warning'], null);
		commit;
	`);
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
});

after(cleanup);

const read = (user = "joe", voice?: string) =>
	request(
		{ user },
		`marketing/queue/plan?${new URLSearchParams({ week, ...(voice && { voice }) })}`,
		{ method: "GET" },
	);

async function plan(user?: string) {
	const response = await read(user);
	assert.equal(response.status, 200);
	return marketingPlan.parse(await response.json());
}

test("weekly planning withholds rumors, expired pricing and private deal details", async () => {
	const response = await plan();
	const output = JSON.stringify(response);
	for (const title of [rumor, expired, privateDeal])
		assert.ok(!output.includes(title), title);
	assert.ok(output.includes(radar));
});

test("an unapproved company voice cannot draft a weekly plan", async () => {
	const response = await read("joe", "company");
	assert.equal(response.status, 422);
	assert.deepEqual(await response.json(), { error: "voice_not_approved" });
});

test("plans defer client stories without including their contents", async () => {
	const response = await plan();
	assert.equal(response.deferred_client_stories, 1);
	assert.ok(!JSON.stringify(response).includes(story));
});

test("plans leave recently used evidence out and avoid a full social format", async () => {
	const joe = await plan();
	assert.ok(!JSON.stringify(joe).includes(resting));
	assert.ok(joe.drafts.some((draft) => draft.format === "post"));
	const dell = await plan("dell");
	assert.ok(!dell.drafts.some((draft) => draft.format === "post"));
});

test("the week has review drafts by audience with claims, offers and source evidence", async () => {
	const { drafts } = await plan();
	assert.deepEqual(
		drafts.map(({ format }) => format),
		["post", "speaking_outreach", "reader_brief"],
	);
	for (const draft of drafts) {
		assert.equal(draft.voice, "Joe");
		assert.equal(draft.approval_mode, "explicit_required");
		assert.ok(draft.body.includes(draft.claim));
		assert.ok(draft.body.includes(draft.offer.copy));
	}
	const brief = drafts[2] ?? assert.fail("Missing reader brief");
	assert.equal(brief.audience, "Practice owners following local development");
	assert.deepEqual(
		new Set(brief.sources.map(({ title }) => title)),
		new Set([siting, radar]),
	);
	assert.equal(brief.recipient_scope, "opted_in");
	assert.equal(drafts[0]?.offer.label, "Lease timeline audit");
	assert.equal(drafts[0]?.social_account_id, id(4));
	assert.equal(drafts[1]?.offer.label, "Own-versus-lease model");
	assert.equal(drafts[1]?.recipient_scope, "event_organizer");
	assert.equal(drafts[2]?.offer.label, "Read the source");
	const { rows } = await db.query("select count(*)::int as posts from post");
	assert.equal(rows[0]?.posts, 3);
});
