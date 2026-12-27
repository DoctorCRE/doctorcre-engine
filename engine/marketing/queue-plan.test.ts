import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { marketingPlan } from "../../shared/marketing-plan.ts";
import { intake } from "../post-intake.ts";
import { doorTest } from "../test-door.ts";
import { countDriverCalls } from "../test-driver-calls.ts";

const { db, setup, cleanup, request, save, readerUrl, writerUrl } = doorTest();
const id = (n: number) =>
	`31980000-0000-4000-8000-${String(n).padStart(12, "0")}`;
let week: string;

const renewal = "Which dates matter in a lease renewal?";
const purchase = "What belongs in an own-versus-lease comparison?";
const siting = "How can a practice track a permit filing?";
const expired = "Expired asking rent";
const expiring = "Year-end example leasing terms";
const privateDeal = "Private deal concessions";
const story = "A real client's move";
const radar = "Public site plan filed for an example clinic";
const rumor = "Unconfirmed clinic opening";
const resting = "Example renewal notice deadline";
const permit = "https://example.portal.civicclerk.com/event/101/overview";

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
			('${id(12)}', 'person', 'Example Staff Member'),
			('${id(13)}', 'company', 'Example Test Client'),
			('${id(7)}', 'company', 'Example Lender');
		insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing;
		insert into party_role (party_id, role) values ('${id(7)}', 'vendor');
		insert into vendor_loan_program (party_id, loan_program) values ('${id(7)}', 'Example Loan');
		insert into app_user (id, slug, is_account_partner) values
			('${id(1)}', 'joe', true), ('${id(2)}', 'dell', true),
			('${id(12)}', 'sample_staff', false);
		insert into social_account (id, platform, owner_party_id, handle) values
			('${id(4)}', 'linkedin', '${id(1)}', 'example-joe'),
			('${id(5)}', 'linkedin', '${id(2)}', 'example-dell'),
			('${id(6)}', 'facebook', '${id(3)}', 'example-company'),
			('${id(14)}', 'x', '${id(1)}', 'sample_field_notes');
		insert into document (id, name, content_type, r2_key)
			values ('${id(8)}', 'Example private terms', 'application/pdf', 'example-terms.pdf');
		insert into territory_radar_run (id, run_key, collector_version, started_at, finished_at, request_hash, items_received)
			values ('${id(9)}', gen_random_uuid(), 'example', now(), now(), repeat('0', 64), 2);
		insert into territory_radar_item (id, fingerprint, story_key, source_id, first_run_id, last_run_id,
			external_id, corridor, jurisdiction, category, stage, signal_tier, confidence, relevance, title,
			summary, source_url, source_name, detected_at, updated_at)
		select entry.id, repeat(entry.key, 64), repeat(entry.key, 64), 'civicclerk-escambiacofl',
			'${id(9)}', '${id(9)}', entry.external_id, 'pensacola', 'Example County', entry.category, entry.stage, 1,
			entry.confidence, entry.relevance, entry.title, 'Example Clerk, County Plans Examiner', entry.url, 'Example County records', now(), now()
		from (values
			('${id(10)}'::uuid, 'a', '101:202#3', 'medical', 'filed', 'official', 90, '${radar}', 'https://example.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId=202,plainText=false)'),
			('${id(11)}'::uuid, 'b', 'b', 'medical', 'rumored', 'rumor', 90, '${rumor}', 'https://records.example.test/rumor'),
			('${id(40)}'::uuid, 'c', 'c', 'medical', 'filed', 'official', 99, 'Application for a Certificate of Need for Dumpster Service', 'https://records.example.test/waste'),
			('${id(41)}'::uuid, 'd', 'd', 'medical', 'filed', 'official', 98, 'Liquor license application filed at the Example Hospital Café', 'https://records.example.test/alcohol'),
			('${id(42)}'::uuid, 'e', 'e', 'land_sale', 'land_sold', 'official', 97, 'Land sale at 123 Example Road', 'https://records.example.test/land'),
			('${id(43)}'::uuid, 'f', 'f', 'medical', 'filed', 'official', 85, 'Example Dialysis Center expansion filed', 'https://records.example.test/dialysis')
		) as entry(id, key, external_id, category, stage, confidence, relevance, title, url);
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
		await addEvidence(19, expiring, "lease_terms", { expiry: 7 });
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

const read = (user = "joe", voice?: string, requestedWeek = week) =>
	request(
		{ user },
		`marketing/queue/plan?${new URLSearchParams({ week: requestedWeek, ...(voice && { voice }) })}`,
		{ method: "GET" },
	);

async function plan(user?: string, requestedWeek?: string) {
	const response = await read(user, undefined, requestedWeek);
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

test("weekly planning withholds evidence that expires before the week ends", async () => {
	assert.ok(JSON.stringify(await plan()).includes(expiring));
	assert.ok(!JSON.stringify(await plan("joe", planWeek(7))).includes(expiring));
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
	const before = await db.query("select count(*)::int as posts from post");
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
	assert.equal(brief.angle, radar);
	assert.equal(brief.claim, "An application has been filed.");
	assert.equal(brief.body, `${radar}\n\nAn application has been filed.`);
	assert.deepEqual(brief.sources, [{ title: radar, url: permit }]);
	assert.equal(brief.recipient_scope, "opted_in");
	assert.equal(drafts[0]?.offer.label, "Lease timeline audit");
	assert.equal(drafts[0]?.social_account_id, id(4));
	assert.equal(drafts[1]?.offer.label, "Own-versus-lease model");
	assert.equal(drafts[1]?.recipient_scope, "event_organizer");
	assert.deepEqual(brief.offer, { label: "", copy: "" });
	const after = await db.query("select count(*)::int as posts from post");
	assert.deepEqual(after.rows, before.rows);
});

test("weekly drafts share one identifier scan as the stored names grow", async (t) => {
	const baseline = await countDriverCalls(t, readerUrl, () => plan());
	assert.deepEqual(
		baseline.result.drafts.map(({ format }) => format),
		["post", "speaking_outreach", "reader_brief"],
	);
	await db.query("select set_config('engine.user_id', $1, false)", [id(1)]);
	const { rows: added } = await db.query<{ id: string }>(`
		insert into party (kind, name)
		select 'company', 'Example identifier ' || n from generate_series(1, 128) n
		union all select 'company', 'Example Clinic'
		returning id
	`);
	try {
		const scaled = await countDriverCalls(t, readerUrl, () => plan());
		assert.deepEqual(scaled.result, {
			...baseline.result,
			drafts: baseline.result.drafts.slice(0, 2),
		});
		assert.equal(scaled.calls, baseline.calls);
		assert.ok(
			scaled.calls <= 10,
			`Expected at most 10 driver calls, got ${scaled.calls}`,
		);
	} finally {
		await db.query("delete from party where id = any($1::uuid[])", [
			added.map(({ id }) => id),
		]);
		await db.query("reset engine.user_id");
	}
});

const planPath = "marketing/queue/plan";
const queueDraft = (payload: object, user = "joe") =>
	save({ user }, planPath, { idempotency_key: randomUUID(), ...payload });

function planWeek(offsetDays: number) {
	const date = new Date(`${week}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + offsetDays);
	return date.toISOString().slice(0, 10);
}

async function socialDraft(requestedWeek: string) {
	const response = await read("joe", undefined, requestedWeek);
	assert.equal(response.status, 200);
	const draft = marketingPlan
		.parse(await response.json())
		.drafts.find(({ format }) => format === "post");
	assert.ok(draft);
	const { audience, angle, format, social_account_id, body, sources } = draft;
	return { audience, angle, format, social_account_id, body, sources };
}

const approve = (postId: string) =>
	save({ user: "joe" }, `marketing/posts/${postId}/approval`, {
		idempotency_key: randomUUID(),
		text_version: 1,
	});

async function reviseEvidence(
	number: number,
	version: number,
	title: string,
	topic: string,
	decision: "approved" | "retired",
) {
	await db.query(`
		insert into knowledge_revision (item_id, title, notes)
			values ('${id(number)}', '${title}', 'Corrected public evidence for partners.');
		insert into knowledge_revision_topic (item_id, version, topic) values ('${id(number)}', ${version}, '${topic}');
		insert into knowledge_source (item_id, version, locator)
			values ('${id(number)}', ${version}, 'https://records.example.test/evidence/${number}');
		select decide_knowledge_revision('${id(number)}', ${version}, 'draft', 'proposed');
		select decide_knowledge_revision('${id(number)}', ${version}, 'proposed', '${decision}', knowledge_business_day(), knowledge_business_day())
	`);
}

test("queueing requires an approved company voice for a company account", async () => {
	const requestedWeek = planWeek(14);
	const draft = await socialDraft(requestedWeek);
	const response = await read("joe", "company", requestedWeek);
	assert.equal(response.status, 422);
	const [status, body] = await queueDraft({
		week: requestedWeek,
		draft: { ...draft, social_account_id: id(6) },
	});
	assert.equal(status, 422);
	assert.equal(body.error, "voice_not_approved");
});

test("queueing a weekly social draft preserves its lease citation and requires approval", async () => {
	const requestedWeek = planWeek(7);
	const draft = await socialDraft(requestedWeek);
	const payloads = [randomUUID(), randomUUID()].map((idempotency_key) => ({
		week: requestedWeek,
		draft,
		idempotency_key,
	}));
	const answers = await Promise.all(
		payloads.map((payload) => queueDraft(payload)),
	);
	assert.deepEqual(answers.map(([status]) => status).sort(), [201, 409]);
	const winner = answers.findIndex(([status]) => status === 201);
	const postId = answers[winner]?.[1].post_id;
	assert.equal(typeof postId, "string");
	assert.equal(
		answers.find(([status]) => status === 409)?.[1].error,
		"post_exists",
	);
	const [replayStatus, replay] = await queueDraft(
		payloads[winner] ?? assert.fail("Missing saved request"),
	);
	assert.equal(replayStatus, 200);
	assert.equal(replay.replayed, true);
	assert.equal(replay.post_id, postId);
	const queue = await request(
		{ user: "joe" },
		`marketing/queue?week=${requestedWeek}`,
		{ method: "GET" },
	);
	assert.equal(queue.status, 200);
	assert.partialDeepStrictEqual(await queue.json(), {
		posts: [
			{
				id: postId,
				format: "text",
				status: "drafted",
				approval_mode: "explicit_required",
				approved_latest: false,
				published_at: null,
				text: { body: draft.body, version: 1 },
				idea: {
					sources: [{ item_id: id(20), spike_key: null, title: renewal }],
				},
			},
		],
	});
	const count = await db.query(
		"select count(*)::int as posts from post where social_account_id = $1 and scheduled_at >= ($2::date)::timestamp at time zone 'America/Chicago'",
		[draft.social_account_id, requestedWeek],
	);
	assert.deepEqual(count.rows, [{ posts: 1 }]);
	const [approvalStatus, approved] = await approve(String(postId));
	assert.equal(approvalStatus, 409);
	assert.equal(approved.error, "quality_flagged");
	const [cancelStatus] = await save(
		{ user: "joe" },
		`marketing/posts/${postId}/cancellation`,
		{
			idempotency_key: randomUUID(),
			reason: "Example fixture completed",
		},
	);
	assert.equal(cancelStatus, 200);
});

test("review refuses a queued draft after its cited evidence retires", async () => {
	const title = "Example notice checklist before renewing";
	const voice = "Example approved company voice";
	await db.query("select set_config('engine.user_id', $1, false)", [id(1)]);
	await addEvidence(29, voice, "marketing_voice");
	try {
		await addEvidence(28, title, "lease_terms");
		const requestedWeek = planWeek(21);
		const response = await read("joe", "company", requestedWeek);
		assert.equal(response.status, 200);
		const { drafts } = marketingPlan.parse(await response.json());
		const draft = drafts.find(({ format }) => format === "post");
		assert.ok(draft);
		assert.ok(draft.sources.some((source) => source.title === title));
		const { audience, angle, format, social_account_id, body, sources } = draft;
		const [status, result] = await queueDraft({
			week: requestedWeek,
			draft: { audience, angle, format, social_account_id, body, sources },
		});
		assert.equal(status, 201);
		const postId = String(result.post_id);
		await reviseEvidence(28, 2, title, "lease_terms", "retired");
		const [reviewStatus, refusal] = await approve(postId);
		assert.equal(reviewStatus, 409);
		assert.equal(refusal.error, "guidance_changed");
	} finally {
		await reviseEvidence(29, 2, voice, "marketing_voice", "retired");
		await db.query("reset engine.user_id");
	}
});

test("review refuses a queued draft when a newer revision of its citation is approved", async () => {
	const title = "Example lease notice detail";
	const requestedWeek = planWeek(42);
	await db.query("select set_config('engine.user_id', $1, false)", [id(1)]);
	await addEvidence(34, title, "lease_terms");
	try {
		const planned = await socialDraft(requestedWeek);
		const sources = planned.sources.filter((source) => source.title === title);
		assert.equal(sources.length, 1);
		const draft = { ...planned, angle: title, sources };
		const [status, result] = await queueDraft({ week: requestedWeek, draft });
		assert.equal(status, 201);
		await reviseEvidence(34, 2, title, "lease_terms", "approved");
		const postId = String(result.post_id);
		const [reviewStatus, refusal] = await approve(postId);
		assert.equal(reviewStatus, 409);
		assert.equal(refusal.error, "guidance_changed");
		const saved = await db.query("select status from post where id = $1", [
			postId,
		]);
		assert.deepEqual(saved.rows, [{ status: "drafted" }]);
	} finally {
		await reviseEvidence(34, 3, title, "lease_terms", "retired");
		await db.query("reset engine.user_id");
	}
});

test("queueing checks the partner, account, format, dates and post text", async () => {
	const requestedWeek = planWeek(35);
	const draft = { ...(await socialDraft(week)), social_account_id: id(4) };
	const response = await request({ user: "joe" }, planPath, {
		method: "POST",
		headers: { Cookie: "" },
		body: JSON.stringify({
			week: requestedWeek,
			draft,
			idempotency_key: randomUUID(),
		}),
	});
	assert.equal(response.status, 401);
	for (const [status, error, payload, user] of [
		[403, "not_your_account", { draft }, "sample_staff"],
		[
			403,
			"not_your_account",
			{ draft: { ...draft, social_account_id: id(5) } },
			"joe",
		],
		[
			400,
			"invalid_plan_draft",
			{ draft: { ...draft, format: "reader_brief" } },
			"joe",
		],
		[
			400,
			"invalid_plan_draft",
			{ draft: { ...draft, social_account_id: null } },
			"joe",
		],
		[422, "no_plan_slot", { week: planWeek(-7), draft }, "joe"],
		[
			422,
			"identifier_found",
			{
				draft: { ...draft, body: "Call Example Test Client before renewing." },
			},
			"joe",
		],
		[
			422,
			"brand_firewall",
			{ draft: { ...draft, body: "See @sample_field_notes." } },
			"joe",
		],
		[
			422,
			"platform_rules",
			{ draft: { ...draft, body: "Long draft. ".repeat(300) } },
			"joe",
		],
	] as const) {
		const [actualStatus, result] = await queueDraft(
			{ week: requestedWeek, ...payload },
			user,
		);
		assert.equal(actualStatus, status, error);
		assert.equal(result.error, error);
	}
});

const checkedReceipts = ["writing_lint", "compliance_firewall"]
	.map((check_kind) => ({
		check_kind,
		provider: "example",
		attempt: 1,
		result: "passed",
	}))
	.concat({
		check_kind: "ai_writing_detector",
		provider: "example",
		attempt: 1,
		result: "not_scored_short",
		word_count: 5,
	} as never);

async function settle(postId: string, request: object) {
	const response = await intake.request(
		`/posts/${postId}/replace`,
		{
			method: "POST",
			body: JSON.stringify({ idempotency_key: randomUUID(), ...request }),
		},
		{ DATABASE_WRITER: { connectionString: writerUrl } },
	);
	return [response.status, await response.json()] as const;
}

const postState = async (postId: string) =>
	(
		await db.query(
			"select status, reason, approval_mode, approval_reasons, idea_id from post where id = $1",
			[postId],
		)
	).rows[0];

test("a queued plan draft waits for Studio checks until a checked rewrite replaces it or its findings cancel it", async () => {
	for (const [offset, passes] of [
		[49, true],
		[56, false],
	] as const) {
		const requestedWeek = planWeek(offset);
		const draft = await socialDraft(requestedWeek);
		const [status, queued] = await queueDraft({ week: requestedWeek, draft });
		assert.equal(status, 201);
		const postId = String(queued.post_id);
		const waiting = await postState(postId);
		assert.deepEqual(waiting?.approval_reasons, ["quality_warning"]);
		if (!passes) {
			const [settled] = await settle(postId, {
				findings: ["Combined text tokens 1–70"],
			});
			assert.equal(settled, 201);
			assert.deepEqual(await postState(postId), {
				...waiting,
				status: "cancelled",
				reason: "Quality checks failed: Combined text tokens 1–70",
			});
			continue;
		}
		const { rows } = await db.query<{ scheduled_at: string }>(
			"select to_json(scheduled_at) #>> '{}' as scheduled_at from post where id = $1",
			[postId],
		);
		const guidance = await intake.request(
			`/marketing-guidance?account=${draft.social_account_id}&owner=joe&platform=linkedin&format=text`,
			{},
			{ DATABASE_WRITER: { connectionString: writerUrl } },
		);
		const { hash } = (await guidance.json()) as { hash: string };
		const rewriteId = randomUUID();
		const [settled, answer] = await settle(postId, {
			post: {
				id: rewriteId,
				social_account_id: draft.social_account_id,
				guidance_hash: hash,
				format: "text",
				scheduled_at: rows[0]?.scheduled_at,
				text: "Check the renewal notice date in your lease this week.",
				media: [],
				quality_checks: checkedReceipts,
			},
		});
		assert.equal(settled, 201, JSON.stringify(answer));
		assert.partialDeepStrictEqual(await postState(postId), {
			status: "cancelled",
			reason: "Replaced after quality checks",
		});
		assert.deepEqual(await postState(rewriteId), {
			status: "scheduled",
			reason: null,
			approval_mode: "auto_window",
			approval_reasons: [],
			idea_id: waiting?.idea_id,
		});
	}
});
