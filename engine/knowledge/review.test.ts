import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { z } from "zod";
import { runNextSave } from "../next-save.ts";
import { doorTest } from "../test-door.ts";
import { knowledgeCategoryOf } from "./review.ts";

const door = doorTest();
const { db, setup, cleanup, writerUrl } = door;
const joe = "15191100-0000-4000-8000-000000000001";
const dell = "15191100-0000-4000-8000-000000000002";
const vendor = "15191100-0000-4000-8000-000000000003";

before(async () => {
	await setup();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example One'), ('${dell}', 'person', 'Example Two'),
			('${vendor}', 'company', 'Example Lender');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into role (slug, label, category_of) values
			('vendor', 'Vendor', null), ('lender', 'Lender', 'vendor');
		insert into party_role (party_id, role) values ('${vendor}', 'vendor'), ('${vendor}', 'lender');
		insert into vendor_loan_program (party_id, loan_program) values
			('${vendor}', 'Example Program'), ('${vendor}', 'Unresearched Program');
		insert into phase (slug, label) values ('closed', 'Closed');
		insert into deal (id, name, owner_user_id, created_at) values
			('15191100-0000-4000-8000-000000000010', 'Example Closed Deal', '${joe}', now() - interval '2 days'),
			('15191100-0000-4000-8000-000000000011', 'Example Open Deal', '${joe}', now() - interval '2 days');
		insert into deal_phase_change (deal_id, happened_at, phase)
		values ('15191100-0000-4000-8000-000000000010', now() - interval '1 day', 'closed');
		insert into deal_party (deal_id, party_id, role) values
			('15191100-0000-4000-8000-000000000010', '${vendor}', 'lender'),
			('15191100-0000-4000-8000-000000000010', '${vendor}', 'vendor'),
			('15191100-0000-4000-8000-000000000011', '${vendor}', 'lender');
		commit;
	`);
});

after(cleanup);

function request(path: string, user: "joe" | "dell" = "joe", body?: object) {
	return door.request(
		{ user },
		path,
		{
			method: body ? "POST" : "GET",
			...(body && { body: JSON.stringify(body) }),
		},
		{ DIRECTORY_READ_SCHEMA: "next", HOME_INBOX_READ_SCHEMA: "next" },
	);
}

const knowledge = "knowledge";

async function answer(response: Response, status = 200) {
	const body = await response.json();
	assert.equal(response.status, status, JSON.stringify(body));
	return body;
}

const source = z.looseObject({
	locator: z.string().nullable(),
	observed_on: z.string().nullable(),
});
const versioned = z.looseObject({
	item_id: z.string(),
	version: z.number(),
	sources: z.array(source),
});
const revision = versioned.extend({
	status: z.string(),
	last_checked_on: z.string().nullable(),
	due_on: z.string().nullable(),
	stale_reasons: z.array(z.string()),
});
const listing = z.object({ revisions: z.array(revision) });
const staleRead = listing.extend({
	town_confirmations: z.array(
		z.object({
			property_id: z.string(),
			last_checked_on: z.string(),
			due_on: z.string(),
			stale_reasons: z.array(z.string()),
		}),
	),
});
const detailRead = z.object({
	revision: revision.extend({ latest_version: z.number().int() }),
});
const replayRead = z.object({ replayed: z.literal(true) });
const vendorRead = z.object({
	record: z.object({
		loan_program_details: z.object({
			programs: z.array(
				z.object({ loan_program: z.string(), terms: z.array(versioned) }),
			),
			deals_chosen: z.number(),
			deals_closed: z.number(),
		}),
	}),
});

async function read<T>(shape: z.ZodType<T>, response: Response) {
	return shape.parse(await answer(response));
}

async function term({
	item = randomUUID(),
	version = 1,
	title,
	visibility,
	state = "proposed",
	checked = 100,
	expires = null,
}: {
	item?: string;
	version?: number;
	title: string;
	visibility?: "private";
	state?: "draft" | "proposed" | "approved";
	checked?: number;
	expires?: number | null;
}) {
	await db.query("begin");
	try {
		await db.query("select set_config('engine.user_id', $1, true)", [joe]);
		if (version === 1)
			await db.query(
				"insert into knowledge_item (id, kind, private_to_user_id) values ($1, 'lender_term', $2)",
				[item, visibility ? joe : null],
			);
		await db.query("set local role engine");
		await db.query(
			`insert into knowledge_revision
			(item_id, title, measure, unit, amount, vendor_party_id, loan_program, expires_on)
			values ($1, $2, 'loan_amount', 'usd', $3, $4, 'Example Program', knowledge_business_day() + $5::integer)`,
			[item, title, version * 100000, vendor, expires],
		);
		await db.query(
			`insert into knowledge_source (item_id, version, locator, observed_on)
			values ($1, $2, 'Example Lender Sheet', knowledge_business_day() - 200)`,
			[item, version],
		);
		await db.query(
			"insert into knowledge_scope (item_id, version, practice_type) values ($1, $2, 'dental')",
			[item, version],
		);
		await db.query(
			"insert into knowledge_revision_topic values ($1, $2, 'deal_follow_up')",
			[item, version],
		);
		if (state !== "draft")
			await db.query(
				"select decide_knowledge_revision($1, $2, 'draft', 'proposed')",
				[item, version],
			);
		if (state === "approved")
			await db.query(
				`select decide_knowledge_revision($1, $2, 'proposed', 'approved',
				knowledge_business_day() - 20, knowledge_business_day() - $3::integer)`,
				[item, version, checked],
			);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
	return { item };
}

async function businessDay() {
	const {
		rows: [day],
	} = await db.query<{ today: string }>(
		"select knowledge_business_day()::text as today",
	);
	assert.ok(day);
	return day.today;
}

test("a partner filters pending lender terms, opens their named program and source, and approves the exact version", async () => {
	const { item } = await term({
		title: "Example loan limit before",
		state: "approved",
	});
	await term({ item, version: 2, title: "Example loan limit after" });
	const { revisions } = await read(
		listing,
		await request(
			`${knowledge}?practice_type=dental&kind=lender_term&status=proposed`,
			"dell",
		),
	);
	assert.ok(revisions.some((row) => row.item_id === item && row.version === 2));
	const wrongType = await read(
		listing,
		await request(
			`${knowledge}?practice_type=healthcare&kind=lender_term&status=proposed`,
			"dell",
		),
	);
	assert.deepEqual(wrongType.revisions, []);
	const path = `${knowledge}/${item}/2`;
	const detail = await read(detailRead, await request(path, "dell"));
	assert.equal(detail.revision.loan_program, "Example Program");
	assert.equal(detail.revision.vendor_party_id, vendor);
	assert.deepEqual(
		detail.revision.sources.map((source) => source.locator),
		["Example Lender Sheet"],
	);

	const today = await businessDay();
	const approval = {
		idempotency_key: randomUUID(),
		decision: "approve",
		effective_on: today,
		last_checked_on: today,
	};
	await answer(await request(`${path}/decision`, "dell", approval));
	const approved = await read(detailRead, await request(path, "dell"));
	assert.equal(approved.revision.approved_by, "dell");
	assert.equal(approved.revision.changed_by, "dell");
	for (const field of [
		"approved_by_user_id",
		"changed_by_user_id",
		"private_to_user_id",
	])
		assert.equal(Object.hasOwn(approved.revision, field), false);
	assert.equal(approved.revision.current, true);
	const replay = await read(
		replayRead,
		await request(`${path}/decision`, "dell", approval),
	);
	assert.equal(replay.replayed, true);
	await answer(
		await request(`${path}/decision`, "joe", {
			idempotency_key: randomUUID(),
			decision: "decline",
		}),
		409,
	);
	await term({ item, version: 3, title: "Example declined loan limit" });
	await answer(
		await request(`${knowledge}/${item}/3/decision`, "joe", {
			idempotency_key: randomUUID(),
			decision: "decline",
		}),
	);
	const live = await read(detailRead, await request(path));
	assert.deepEqual(live.revision, { ...approved.revision, latest_version: 3 });
	const card = await read(
		vendorRead,
		await request(`vendors/${vendor}?contract=vendor-directory.v2`, "dell"),
	);
	const { programs, deals_chosen, deals_closed } =
		card.record.loan_program_details;
	assert.equal(deals_chosen, 2);
	assert.equal(deals_closed, 1);
	assert.deepEqual(programs[1], {
		loan_program: "Unresearched Program",
		terms: [],
	});
	const researched = programs[0];
	assert.ok(researched);
	const activeTerms = researched.terms.filter((row) => row.item_id === item);
	assert.equal(activeTerms.length, 1);
	assert.equal(activeTerms[0]?.version, 2);
	assert.deepEqual(activeTerms[0]?.sources, approved.revision.sources);
});

test("private drafts, sources, and decision receipts stay with the owner", async () => {
	const { item } = await term({
		title: "Example private draft",
		visibility: "private",
		state: "draft",
	});
	const path = `${knowledge}/${item}/1`;
	const own = await read(detailRead, await request(path));
	assert.equal(own.revision.status, "draft");
	const other = await read(
		listing,
		await request(`${knowledge}?status=draft`, "dell"),
	);
	assert.ok(other.revisions.every((row) => row.item_id !== item));
	await answer(await request(path, "dell"), 404);
	await answer(
		await request(`${path}/decision`, "dell", {
			idempotency_key: randomUUID(),
			decision: "submit",
		}),
		404,
	);
	const key = randomUUID();
	await answer(
		await request(`${path}/decision`, "joe", {
			idempotency_key: key,
			decision: "submit",
		}),
	);
	const replay = await read(
		replayRead,
		await request(`${path}/decision`, "joe", {
			idempotency_key: key,
			decision: "submit",
		}),
	);
	assert.equal(replay.replayed, true);
	const receipt = await db.query(
		"select knowledge_item_id, knowledge_user_id from save_receipt where idempotency_key = $1",
		[key],
	);
	assert.deepEqual(receipt.rows, [
		{ knowledge_item_id: item, knowledge_user_id: joe },
	]);
	await answer(
		await door.request(
			{ job: "workflow_suggestions", for_user: "joe" },
			`knowledge/${item}/1/decision`,
			{ method: "POST" },
		),
		404,
	);
	await db.query("begin");
	try {
		await db.query("set local role engine");
		await db.query("select set_config('engine.user_id', $1, true)", [dell]);
		assert.equal(
			(
				await db.query(
					"select * from save_receipt where idempotency_key = $1",
					[key],
				)
			).rowCount,
			0,
		);
	} finally {
		await db.query("rollback");
	}
});

test("stale review shows the Central due date, expiry, and source dates only for accessible current revisions", async () => {
	const old = await term({ title: "Example old loan term", state: "approved" });
	const expired = await term({
		title: "Example expired loan term",
		state: "approved",
		checked: 30,
		expires: 0,
	});
	const hidden = await term({
		title: "Example private old term",
		visibility: "private",
		state: "approved",
	});
	const {
		rows: [dates],
	} = await db.query<{ checked: string; due: string; observed: string }>(
		"select (knowledge_business_day() - 100)::text as checked, (knowledge_business_day() - 10)::text as due, (knowledge_business_day() - 200)::text as observed",
	);
	const { revisions } = await read(
		listing,
		await request(`${knowledge}/stale`, "dell"),
	);
	assert.ok(revisions.every((row) => row.item_id !== hidden.item));
	const timedOut = revisions.find((row) => row.item_id === old.item);
	assert.ok(timedOut && dates);
	assert.equal(timedOut.last_checked_on, dates.checked);
	assert.equal(timedOut.due_on, dates.due);
	assert.deepEqual(timedOut.stale_reasons, ["check_due"]);
	assert.equal(timedOut.sources[0]?.observed_on, dates.observed);
	const ended = revisions.find((row) => row.item_id === expired.item);
	assert.ok(ended);
	assert.equal(ended.due_on, await businessDay());
	assert.deepEqual(ended.stale_reasons, ["expired"]);
});

const homeReview = z.object({
	item_id: z.string(),
	title: z.string(),
	base_version: z.string(),
	review_path: z.string(),
	knowledge_review: z.object({
		last_checked_on: z.string(),
		due_on: z.string(),
		stale_reasons: z.array(z.string()),
	}),
});

async function homeReviews(
	user: "joe" | "dell",
	tile: "inbox" | "waiting" = "inbox",
) {
	const { [tile]: group } = await read(
		z.object({ [tile]: z.object({ items: z.array(z.unknown()) }) }),
		await request("home/inbox?view=dashboard&contract=home-inbox.v6", user),
	);
	assert.ok(group);
	return group.items.flatMap((item) => {
		const review = homeReview.safeParse(item);
		return review.success ? [review.data] : [];
	});
}

test("Home reviews each accessible stale revision until it is reapproved", async () => {
	const current = await term({
		title: "Example old Home term",
		state: "approved",
	});
	const draft = await term({
		title: "Example private Home draft",
		visibility: "private",
		state: "draft",
	});
	const privateTerm = await term({
		title: "Example private Home term",
		visibility: "private",
		state: "approved",
	});
	const path = `/api/engine/knowledge/${current.item}/1`;
	const rows = (await homeReviews("joe")).filter(
		(row) => row.review_path === path,
	);
	assert.equal(rows.length, 1);
	const [row] = rows;
	assert.ok(row);
	assert.equal(row.title, "Recheck Example old Home term");
	assert.equal(
		(await read(detailRead, await request(row.review_path, "dell"))).revision
			.item_id,
		current.item,
	);
	assert.deepEqual(row.knowledge_review.stale_reasons, ["check_due"]);
	for (const user of ["joe", "dell"] as const)
		assert.ok(
			!(await homeReviews(user)).some(({ review_path }) =>
				review_path.includes(draft.item),
			),
		);
	assert.ok(
		(await homeReviews("joe")).some(({ review_path }) =>
			review_path.includes(privateTerm.item),
		),
	);
	assert.ok(
		!(await homeReviews("dell")).some(({ review_path }) =>
			review_path.includes(privateTerm.item),
		),
	);
	assert.equal(
		(await homeReviews("dell")).filter((row) => row.review_path === path)
			.length,
		1,
	);

	const mark = (
		user: "joe" | "dell",
		base_version: string,
		action: string,
		fields: object = {},
	) =>
		request("home/marks", user, {
			idempotency_key: randomUUID(),
			item_id: row.item_id,
			base_version,
			action,
			...fields,
		});
	await answer(
		await mark("joe", row.base_version, "snooze", {
			until: new Date(Date.now() + 86_400_000).toISOString(),
		}),
	);
	assert.ok(
		!(await homeReviews("joe")).some(({ item_id }) => item_id === row.item_id),
	);
	const waiting = (await homeReviews("joe", "waiting")).find(
		({ item_id }) => item_id === row.item_id,
	);
	assert.ok(waiting);
	await answer(
		await mark("joe", waiting.base_version, "drop", {
			reason: "Example deferred review",
		}),
	);
	assert.ok(
		!(await homeReviews("joe", "waiting")).some(
			({ item_id }) => item_id === row.item_id,
		),
	);
	assert.ok(
		(await read(listing, await request("knowledge/stale"))).revisions.some(
			({ item_id }) => item_id === current.item,
		),
	);
	assert.equal(
		(await homeReviews("dell")).filter((row) => row.review_path === path)
			.length,
		1,
	);

	await term({
		item: current.item,
		version: 2,
		state: "approved",
		checked: 0,
		title: "Example rechecked Home term",
	});
	assert.ok(
		!(await homeReviews("dell")).some(({ review_path }) =>
			review_path.includes(current.item),
		),
	);
});

test("a corrected deal scope and town confirmation appear in stale review", async () => {
	const item = randomUUID();
	const workflowScoped = randomUUID();
	const todoScoped = randomUUID();
	const market = randomUUID();
	const property = randomUUID();
	const deal = randomUUID();
	const client = randomUUID();
	await db.query(`
		begin;
		select set_config('engine.user_id', '${joe}', true);
		insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase');
		insert into phase (slug, label)
		select phase, phase from unnest(array['pending', 'research', 'site_selection', 'negotiation',
			'legal', 'due_diligence', 'closing']) phase;
		select seed_knowledge_workflows();
		insert into todo (key, completion_mode) values ('example_follow_up', 'partner_checked');
		insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common)
		select id, 1, 'example_follow_up', 'research', 99, 'Example follow-up', false
		from workflow where (deal_kind, selector) = ('lease', 'standard');
		insert into practice_stage (slug, label) values ('starting', 'Starting');
		insert into knowledge_scope (item_id, version, todo_key, practice_stage)
		select id, 1, 'example_follow_up', 'starting'
		from workflow where (deal_kind, selector) = ('lease', 'standard');
		select decide_knowledge_revision(id, 1, 'draft', 'proposed') from workflow;
		select decide_knowledge_revision(id, 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day()) from workflow;
		insert into market (id, name) values ('${market}', 'Example Metro');
		insert into market_county (market_id, county_fips) values ('${market}', '01001');
		insert into market_city (market_id, city) values ('${market}', 'Example Town');
		insert into property (id, address, county_fips) values ('${property}', 'Example Building', '01001');
		insert into property_market_city (property_id, market_id, city, source_locator, observed_on,
			last_checked_on, confirmed_address, confirmed_county_fips)
		values ('${property}', '${market}', 'Example Town', 'Example Map', knowledge_business_day(),
			knowledge_business_day(), 'Example Building', '01001');
		insert into deal (id, name, kind, owner_user_id) values ('${deal}', 'Example Changed Deal', 'lease', '${joe}');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values ('${client}', 'company', 'Example Practice', 'referral');
		insert into role (slug, label) values ('client', 'Client');
		insert into party_role (party_id, role, practice_stage) values ('${client}', 'client', 'starting');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${client}', 'client');
		insert into knowledge_item (id, kind) values ('${item}', 'doctrine');
		insert into knowledge_revision (item_id, title, notes) values ('${item}', 'Example scoped rule', 'Example notes');
		insert into knowledge_scope (item_id, version, deal_id, deal_kind) values ('${item}', 1, '${deal}', 'lease');
		insert into knowledge_source (item_id, version, locator) values ('${item}', 1, 'Example Rule');
		insert into knowledge_revision_topic values ('${item}', 1, 'deal_follow_up');
		select decide_knowledge_revision('${item}', 1, 'draft', 'proposed');
		select decide_knowledge_revision('${item}', 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day());
		insert into knowledge_item (id, kind) values ('${workflowScoped}', 'doctrine'), ('${todoScoped}', 'doctrine');
		insert into knowledge_revision (item_id, title, notes)
		values ('${workflowScoped}', 'Example workflow-scoped rule', 'Example notes'),
			('${todoScoped}', 'Example to-do-scoped rule', 'Example notes');
		insert into knowledge_scope (item_id, version, deal_id, workflow_id, todo_key)
		select '${workflowScoped}'::uuid, 1, '${deal}'::uuid, id, 'representation'
		from workflow where (deal_kind, selector) = ('lease', 'standard')
		union all select '${todoScoped}'::uuid, 1, '${deal}'::uuid, null, 'example_follow_up';
		insert into knowledge_source (item_id, version, locator)
		values ('${workflowScoped}', 1, 'Example Rule'), ('${todoScoped}', 1, 'Example Rule');
		insert into knowledge_revision_topic values
			('${workflowScoped}', 1, 'deal_follow_up'), ('${todoScoped}', 1, 'deal_follow_up');
		select decide_knowledge_revision(id, 1, 'draft', 'proposed') from knowledge_item where id in ('${workflowScoped}', '${todoScoped}');
		select decide_knowledge_revision(id, 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day())
		from knowledge_item where id in ('${workflowScoped}', '${todoScoped}');
		commit;
	`);
	const path = `${knowledge}/stale`;
	const before = await read(staleRead, await request(path, "dell"));
	assert.equal(
		before.revisions.some((row) => row.item_id === item),
		false,
	);
	assert.equal(
		before.town_confirmations.some((town) => town.property_id === property),
		false,
	);

	await db.query(`
		select set_config('engine.user_id', '${joe}', true);
		update party_role set practice_stage = null where party_id = '${client}' and role = 'client';
	`);
	const afterStageEdit = await read(staleRead, await request(path, "dell"));
	assert.deepEqual(
		afterStageEdit.revisions.find(({ item_id }) => item_id === todoScoped)
			?.stale_reasons,
		["deal_scope_changed"],
	);
	assert.ok(
		!afterStageEdit.revisions.some(({ item_id }) => item_id === workflowScoped),
	);

	await db.query(`
		select set_config('engine.user_id', '${joe}', true);
		update deal set kind = 'purchase' where id = '${deal}';
		update property set address = 'Example Corrected Building' where id = '${property}';
	`);
	const after = await read(staleRead, await request(path, "dell"));
	const stale = after.revisions.find((row) => row.item_id === item);
	const town = after.town_confirmations.find(
		(town) => town.property_id === property,
	);
	assert.deepEqual(stale?.stale_reasons, ["deal_scope_changed"]);
	for (const scoped of [workflowScoped, todoScoped]) {
		assert.ok(!before.revisions.some(({ item_id }) => item_id === scoped));
		assert.deepEqual(
			after.revisions.find(({ item_id }) => item_id === scoped)?.stale_reasons,
			["deal_scope_changed"],
		);
	}
	assert.deepEqual(town?.stale_reasons, ["geography_changed"]);
	assert.equal(town?.last_checked_on, await businessDay());
	assert.equal(town?.due_on, stale?.due_on);
	const townRow = (await homeReviews("dell")).find(
		({ title }) => title === "Recheck the town for Example Corrected Building",
	);
	assert.ok(townRow);
	assert.deepEqual(townRow.knowledge_review.stale_reasons, [
		"geography_changed",
	]);
	const exactTown = await read(
		homeReview,
		await request(townRow.review_path, "dell"),
	);
	assert.equal(exactTown.item_id, townRow.item_id);
	assert.equal(
		townRow.review_path,
		`/api/engine/home/cards/${townRow.item_id}`,
	);
	const scopePath = `/api/engine/knowledge/${workflowScoped}/1`;
	assert.equal(
		(await homeReviews("dell")).filter(
			({ review_path }) => review_path === scopePath,
		).length,
		1,
	);
	await db.query("begin");
	try {
		await db.query("select set_config('engine.user_id', $1, true)", [joe]);
		await db.query(
			"update property_market_city set confirmed_address = 'Example Corrected Building' where property_id = $1 and market_id = $2",
			[property, market],
		);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
	assert.ok(
		!(await homeReviews("dell")).some(
			({ item_id }) => item_id === townRow.item_id,
		),
	);
});

test("an ordinary save still keeps a legacy receipt and replays the original answer", async () => {
	const key = randomUUID();
	const save = {
		stamp: { user: "joe" },
		verb: "example-save",
		args: { idempotency_key: key },
	};
	assert.deepEqual(
		await runNextSave(writerUrl, save, async () => ({ saved: true })),
		{ saved: true },
	);
	assert.deepEqual(
		await runNextSave(writerUrl, save, async () => ({ saved: false })),
		{ saved: true, replayed: true },
	);
	const receipt = await db.query(
		"select verb, answer, knowledge_item_id from save_receipt where idempotency_key = $1",
		[key],
	);
	assert.deepEqual(receipt.rows, [
		{ verb: "example-save", answer: { saved: true }, knowledge_item_id: null },
	]);
});

test("either partner edits a shared draft into a new revision and stale drafts cannot be submitted", async () => {
	const body = {
		revision: { title: "Example playbook", notes: "Example original text" },
		sources: [{ locator: "Example handbook" }],
		scopes: [],
		topics: ["email_reply"],
	};
	const args = { idempotency_key: randomUUID(), kind: "playbook", ...body };
	const created = z
		.object({ item_id: z.uuid(), version: z.literal(1) })
		.parse(await answer(await request("knowledge/drafts", "joe", args), 201));
	const path = `knowledge/${created.item_id}`;
	const saved = await answer(
		await request(`${path}/revisions`, "dell", {
			...body,
			idempotency_key: randomUUID(),
			version: 1,
			revision: { ...body.revision, notes: "Example edited text" },
		}),
		201,
	);
	assert.deepEqual(saved, { item_id: created.item_id, version: 2 });
	const first = await read(detailRead, await request(`${path}/1`, "dell"));
	const second = await read(detailRead, await request(`${path}/2`, "joe"));
	assert.equal(first.revision.latest_version, 2);
	assert.equal(second.revision.latest_version, 2);
	assert.equal(first.revision.notes, "Example original text");
	assert.equal(first.revision.changed_by, "joe");
	assert.equal(second.revision.notes, "Example edited text");
	assert.equal(second.revision.changed_by, "dell");
	assert.equal(second.revision.current, false);
	assert.partialDeepStrictEqual(
		await answer(
			await request(`${path}/revisions`, "joe", {
				...body,
				idempotency_key: randomUUID(),
				version: 1,
			}),
			409,
		),
		{ error: "version_conflict" },
	);
	assert.partialDeepStrictEqual(
		await answer(
			await request(`${path}/1/decision`, "joe", {
				decision: "submit",
				idempotency_key: randomUUID(),
			}),
			409,
		),
		{ error: "version_conflict" },
	);
	assert.equal(
		(
			await door.save(
				{ job: "workflow_suggestions", for_user: "joe" },
				"knowledge/drafts",
				args,
			)
		)[0],
		404,
	);
	assert.equal(
		(
			await door.save(
				{ job: "workflow_suggestions", for_user: "joe" },
				`${path}/revisions`,
				{
					...body,
					idempotency_key: randomUUID(),
					version: 2,
				},
			)
		)[0],
		404,
	);
});

test("a full replacement refuses hidden source rows and accepts the same revision when the editor can see them", async () => {
	const email = randomUUID();
	await db.query("begin");
	try {
		await db.query("set local engine.job = 'old_system'");
		await db.query(
			"insert into activity (id, kind, happened_at) values ($1, 'email', now())",
			[email],
		);
		await db.query(
			"insert into email (activity_id, message_id, sender, subject, body) values ($1, $2, 'sender@example.test', 'Example private source', 'Example body')",
			[email, `${email}@example.test`],
		);
		await db.query(
			"insert into activity_about (activity_id, deal_id) values ($1, '15191100-0000-4000-8000-000000000011')",
			[email],
		);
		await db.query(
			"insert into email_mailbox (activity_id, user_id) values ($1, $2)",
			[email, joe],
		);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
	const body = {
		revision: { title: "Example sourced playbook", notes: "Example notes" },
		sources: [{ activity_id: email }],
		scopes: [],
		topics: ["email_reply"],
	};
	const created = z.object({ item_id: z.uuid() }).parse(
		await answer(
			await request("knowledge/drafts", "joe", {
				...body,
				idempotency_key: randomUUID(),
				kind: "playbook",
			}),
			201,
		),
	);
	const path = `knowledge/${created.item_id}`;
	const other = await read(detailRead, await request(`${path}/1`, "dell"));
	assert.deepEqual(other.revision.sources, []);
	assert.partialDeepStrictEqual(
		await answer(
			await request(`${path}/revisions`, "dell", {
				...body,
				sources: [{ locator: "Example replacement" }],
				idempotency_key: randomUUID(),
				version: 1,
			}),
			409,
		),
		{ error: "hidden_rows" },
	);
	await answer(
		await request(`${path}/revisions`, "joe", {
			...body,
			idempotency_key: randomUUID(),
			version: 1,
		}),
		201,
	);
	await answer(
		await request(`${path}/2/decision`, "joe", {
			idempotency_key: randomUUID(),
			decision: "submit",
		}),
	);
	const today = await businessDay();
	await answer(
		await request(`${path}/2/decision`, "joe", {
			idempotency_key: randomUUID(),
			decision: "approve",
			effective_on: today,
			last_checked_on: today,
		}),
	);
	const earlier = await read(detailRead, await request(`${path}/1`, "dell"));
	assert.equal(earlier.revision.latest_version, 2);
	await answer(await request(`${path}/2`, "dell"), 404);
});

test("partner drafts and review endpoints round-trip gate_on, supersedes, and phase/concept scopes and flag deal phase staleness", async () => {
	const phaseDeal = randomUUID();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict (slug) do nothing;
		insert into phase (slug, label) values
			('negotiation', 'Negotiation'),
			('legal', 'Legal'),
			('dead', 'Dead')
		on conflict (slug) do nothing;
		insert into deal (id, name, kind, owner_user_id)
		values ('${phaseDeal}', 'Example Phase Parity Deal', 'lease', '${joe}');
		insert into deal_phase_change (deal_id, happened_at, phase)
		values ('${phaseDeal}', now() - interval '2 hours', 'negotiation');
		commit;
	`);

	// Create two base shared rules to supersede (out of UUID order to prove sorted output).
	const createRule = async (title: string) =>
		z.object({ item_id: z.uuid(), version: z.literal(1) }).parse(
			await answer(
				await request("knowledge/drafts", "joe", {
					idempotency_key: randomUUID(),
					kind: "company_rule",
					revision: { title, notes: "Example rule notes" },
					sources: [{ locator: "Example Policy Manual" }],
					scopes: [{ phase: "negotiation" }],
					topics: ["negotiation"],
				}),
				201,
			),
		);
	const priorOne = await createRule("Prior rule one");
	const priorTwo = await createRule("Prior rule two");
	const expectedSupersedes = [priorOne.item_id, priorTwo.item_id].sort();

	// Reject dead phase and duplicate supersedes_item_ids with 400, and non-company_rule gate_on with 422.
	assert.partialDeepStrictEqual(
		await answer(
			await request("knowledge/drafts", "joe", {
				idempotency_key: randomUUID(),
				kind: "company_rule",
				revision: { title: "Bad dead scope", notes: "Notes" },
				sources: [{ locator: "Example Policy Manual" }],
				scopes: [{ phase: "dead" }],
				topics: ["negotiation"],
			}),
			400,
		),
		{ error: "invalid_field_value", fields: ["scopes"] },
	);
	assert.partialDeepStrictEqual(
		await answer(
			await request("knowledge/drafts", "joe", {
				idempotency_key: randomUUID(),
				kind: "company_rule",
				revision: { title: "Duplicate supersedes", notes: "Notes" },
				sources: [{ locator: "Example Policy Manual" }],
				scopes: [{ phase: "negotiation" }],
				topics: ["negotiation"],
				supersedes_item_ids: [priorOne.item_id, priorOne.item_id],
			}),
			400,
		),
		{ error: "invalid_field_value", fields: ["supersedes_item_ids"] },
	);
	assert.partialDeepStrictEqual(
		await answer(
			await request("knowledge/drafts", "joe", {
				idempotency_key: randomUUID(),
				kind: "playbook",
				revision: {
					title: "Playbook with gate_on",
					notes: "Notes",
					gate_on: ["advisory"],
				},
				sources: [{ locator: "Example Policy Manual" }],
				scopes: [],
				topics: ["negotiation"],
			}),
			422,
		),
		{ error: "database_refused_the_statement" },
	);

	// Create company_rule with gate_on, phase + concept scopes, and supersedes_item_ids, then revise to v2.
	const created = z.object({ item_id: z.uuid(), version: z.literal(1) }).parse(
		await answer(
			await request("knowledge/drafts", "joe", {
				idempotency_key: randomUUID(),
				kind: "company_rule",
				revision: {
					title: "Competing leverage email gate",
					notes: "Verify leverage posture before sending stage email.",
					gate_on: ["email_draft"],
				},
				sources: [{ locator: "Example Brokerage Standard" }],
				scopes: [{ concept: "competing_leverage" }],
				topics: ["negotiation"],
				supersedes_item_ids: [priorTwo.item_id, priorOne.item_id],
			}),
			201,
		),
	);

	await answer(
		await request(`knowledge/${created.item_id}/revisions`, "dell", {
			idempotency_key: randomUUID(),
			version: 1,
			revision: {
				title: "Competing leverage email & save gate",
				notes: "Verify leverage posture before sending or saving.",
				gate_on: ["email_draft", "deal_save"],
			},
			sources: [{ locator: "Example Brokerage Standard v2" }],
			scopes: [
				{
					deal_id: phaseDeal,
					phase: "negotiation",
					concept: "competing_leverage",
				},
			],
			topics: ["negotiation"],
			supersedes_item_ids: [priorTwo.item_id, priorOne.item_id],
		}),
		201,
	);

	const today = await businessDay();
	await answer(
		await request(`knowledge/${created.item_id}/2/decision`, "joe", {
			idempotency_key: randomUUID(),
			decision: "submit",
		}),
	);
	await answer(
		await request(`knowledge/${created.item_id}/2/decision`, "joe", {
			idempotency_key: randomUUID(),
			decision: "approve",
			effective_on: today,
			last_checked_on: today,
		}),
	);

	const parityShape = z.object({
		revision: revision.extend({
			gate_on: z.array(z.string()),
			supersedes: z.array(z.string()),
			scopes: z.array(
				z.looseObject({
					deal_id: z.string().nullable(),
					phase: z.string().nullable(),
					concept: z.string().nullable(),
				}),
			),
		}),
	});
	const detail = await read(
		parityShape,
		await request(`knowledge/${created.item_id}/2`, "dell"),
	);
	assert.deepEqual(detail.revision.gate_on, ["email_draft", "deal_save"]);
	assert.deepEqual(detail.revision.supersedes, expectedSupersedes);
	assert.deepEqual(detail.revision.scopes, [
		{
			id: detail.revision.scopes[0]?.id,
			deal_kind: null,
			practice_type: null,
			practice_stage: null,
			market_id: null,
			market_city: null,
			client_party_id: null,
			deal_id: phaseDeal,
			workflow_id: null,
			todo_key: null,
			phase: "negotiation",
			concept: "competing_leverage",
		},
	]);
	assert.deepEqual(detail.revision.stale_reasons, []);

	// Moving the deal out of 'negotiation' marks the approved revision stale with deal_scope_changed.
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into deal_phase_change (deal_id, happened_at, phase)
		values ('${phaseDeal}', now() - interval '1 hour', 'legal');
		commit;
	`);
	const staleAfterPhaseMove = await read(
		staleRead,
		await request("knowledge/stale", "dell"),
	);
	assert.deepEqual(
		staleAfterPhaseMove.revisions.find(
			({ item_id }) => item_id === created.item_id,
		)?.stale_reasons,
		["deal_scope_changed"],
	);
});

const uncategorized = {
	kind: "doctrine",
	measure: null,
	vendor_party_id: null,
	loan_program: null,
	topics: [],
	scopes: [],
};
const topics = (...slugs: string[]) => slugs.map((topic) => ({ topic }));

test("knowledge sorts into vendor, healthcare, deal, and market groups in that priority", () => {
	const cases = [
		[
			{
				kind: "lender_term",
				loan_program: "Example Program",
				scopes: [{ practice_type: "dental" }],
			},
			"Vendor",
			"Example Program",
		],
		[{ kind: "lender_term" }, "Vendor", "Lender terms"],
		[
			{ vendor_party_id: vendor, topics: topics("negotiation") },
			"Vendor",
			null,
		],
		[
			{ topics: topics("case_study", "vendor_relationships") },
			"Vendor",
			"Vendor relationships",
		],
		[
			{
				kind: "workflow",
				scopes: [{ practice_type: "behavioral_health", deal_kind: "lease" }],
			},
			"Healthcare verticals",
			"Behavioral health",
		],
		[
			{ topics: topics("vertical_guide") },
			"Healthcare verticals",
			"Vertical guide",
		],
		[
			{
				kind: "workflow",
				scopes: [{ deal_kind: "purchase", market_id: randomUUID() }],
			},
			"Deal analysis",
			"Purchase",
		],
		[{ kind: "workflow" }, "Deal analysis", "Workflows"],
		[{ kind: "playbook" }, "Deal analysis", "Playbooks"],
		[
			{ kind: "playbook", topics: topics("marketing_voice") },
			"Marketing voice",
			null,
		],
		[
			{ kind: "playbook", topics: topics("marketing_playbook") },
			"Marketing playbook",
			null,
		],
		[
			{ topics: topics("case_study", "lease_terms") },
			"Deal analysis",
			"Lease terms",
		],
		[
			{
				kind: "market_observation",
				measure: "median_household_income",
				scopes: [{ market_id: randomUUID() }],
			},
			"Markets",
			"Median household income",
		],
		[
			{
				scopes: [{ market_id: randomUUID() }],
				topics: topics("prospecting"),
			},
			"Markets",
			"Prospecting",
		],
		[
			{ kind: "rule_of_thumb", measure: "asking_rent" },
			"Markets",
			"Asking rent",
		],
		[{ kind: "market_observation" }, "Markets", null],
		[{ topics: topics("financing") }, "Vendor", "Financing"],
		[
			{ topics: topics("marketing_voice", "prospecting") },
			"Marketing voice",
			null,
		],
		[{ kind: "company_rule" }, "Company rule", null],
	] as const;
	for (const [fields, category_group, subcategory] of cases)
		assert.deepEqual(
			knowledgeCategoryOf({ ...uncategorized, ...fields }),
			{ category_group, subcategory },
			JSON.stringify(fields),
		);
});

test("a revision shows the same category in the list, stale review, and detail", async () => {
	const { item } = await term({
		title: "Example category term",
		state: "approved",
		checked: 200,
	});
	const category = { category_group: "Vendor", subcategory: "Example Program" };
	const listed = await read(
		listing,
		await request(`${knowledge}?kind=lender_term&status=approved`),
	);
	const stale = await read(staleRead, await request(`${knowledge}/stale`));
	const detail = await read(
		detailRead,
		await request(`${knowledge}/${item}/1`),
	);
	for (const row of [
		listed.revisions.find((row) => row.item_id === item),
		stale.revisions.find((row) => row.item_id === item),
		detail.revision,
	])
		assert.deepEqual(
			{ category_group: row?.category_group, subcategory: row?.subcategory },
			category,
		);
});
