import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import { marketingGuidance } from "../../shared/marketing-guidance.ts";
import { intake } from "../post-intake.ts";
import type { WriterEnv } from "../save.ts";
import type { SessionEnv } from "../session.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import { partnerApi } from "../worker.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const partnerA = randomUUID();
const partnerB = randomUUID();
const company = randomUUID();
const personal = randomUUID();
const shared = randomUUID();
const template = randomUUID();

before(async () => {
	await setup();
	await db.query(`
		set engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${partnerA}', 'person', 'partner_a'), ('${partnerB}', 'person', 'partner_b'),
			('${company}', 'company', 'Example Brokerage'), (gen_random_uuid(), 'company', 'Example Dental');
		insert into app_user (id, slug, is_account_partner) values ('${partnerA}', 'partner_a', true), ('${partnerB}', 'partner_b', true);
		insert into social_account (id, owner_party_id, platform, handle) values
			('${personal}', '${partnerA}', 'linkedin', 'partner_a'),
			('${shared}', '${company}', 'facebook', 'example-brokerage');
		insert into design_template (id, name, format) values ('${template}', 'Example caption', 'text');
	`);
});
after(cleanup);

async function draft({ account = personal, closed = false } = {}) {
	const id = randomUUID();
	await db.query(`
		insert into post (id, social_account_id, platform, format, status, design_template_id,
			external_publisher, approval_reasons, scheduled_at)
		select '${id}', id, platform, 'text', 'drafted', ${closed ? "null" : `'${template}'`}, 'blotato',
			array['${closed ? "quality_warning" : "new_template"}'], now() + interval '${closed ? 30 : 120} minutes'
		from social_account where id = '${account}';
		insert into post_text (post_id, version, body) values
			('${id}', 1, 'There are a number of steps worth taking. Check the lease.');
	`);
	return id;
}

const app = new Hono<WriterEnv & SessionEnv>();
app.use("*", async (c, next) => {
	const second = c.req.header("Test-Partner") === "partner_b";
	c.set(
		"partner",
		second
			? { slug: "partner_b", display: "partner_b" }
			: { slug: "partner_a", display: "partner_a" },
	);
	await next();
});
app.route("/", partnerApi);
const bindings = { DATABASE_WRITER: { connectionString } };

function request(
	path: string,
	fields: Record<string, string | number | boolean>,
	partner = "partner_a",
) {
	return app.request(
		`/api/engine/${path}`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json", "Test-Partner": partner },
			body: JSON.stringify({ idempotency_key: randomUUID(), ...fields }),
		},
		bindings,
	);
}

function review(
	id: string,
	action: string,
	fields: Record<string, string | number | boolean>,
	partner?: string,
) {
	return request(`marketing/posts/${id}/${action}`, fields, partner);
}

test("review routes return the specified refusals and replay a refusal after state changes", async () => {
	const id = await draft();
	const fields = { base_version: 1, body: "Check the lease." };
	const key = randomUUID();
	const cases = [
		[review(id, "text", fields, "partner_b"), 403, "not_your_account"],
		[review(randomUUID(), "text", fields), 404, "not_found"],
		[
			review(id, "text", { ...fields, base_version: 2, idempotency_key: key }),
			409,
			"version_conflict",
		],
		[review(id, "approval", { text_version: 2 }), 409, "version_conflict"],
		[
			review(await draft({ closed: true }), "cancellation", {
				reason: "Replace the caption",
			}),
			409,
			"review_closed",
		],
		[review(id, "text", { ...fields, body: " \n " }), 422, "blank_text"],
		[
			review(id, "text", {
				...fields,
				body: "Ask Example Dental about the lease.",
			}),
			422,
			"identifier_found",
		],
		[review(id, "cancellation", { reason: "   " }), 400, "reason_required"],
	] as const;
	for (const [pending, status, error] of cases) {
		const response = await pending;
		assert.equal(response.status, status);
		const body = await response.json();
		assert.deepEqual(
			body,
			error === "identifier_found"
				? { error, matches: [{ kind: "name" }] }
				: { error },
		);
	}
	assert.equal(
		(await review(id, "cancellation", { reason: "Replace the caption" }))
			.status,
		200,
	);
	const final = await review(id, "text", fields);
	assert.equal(final.status, 409);
	assert.deepEqual(await final.json(), { error: "already_final" });
	const replay = await review(id, "text", {
		...fields,
		base_version: 2,
		idempotency_key: key,
	});
	assert.equal(replay.status, 409);
	assert.deepEqual(await replay.json(), { error: "version_conflict" });
	const { rows } = await db.query(
		"select reason, status from post where id = $1",
		[id],
	);
	assert.deepEqual(rows, [
		{ reason: "Replace the caption", status: "cancelled" },
	]);
});

test("an edit reopens explicit approval and appends only to the editing partner's proposal", async () => {
	const id = await draft({ account: shared });
	const approved = await review(
		id,
		"approval",
		{ text_version: 1 },
		"partner_b",
	);
	assert.equal(approved.status, 200, await approved.clone().text());
	assert.equal(
		(
			await db.query("select is_approved from design_template where id = $1", [
				template,
			])
		).rows[0].is_approved,
		true,
	);

	const payload = {
		base_version: 1,
		body: "Take two steps. Check the lease.",
		idempotency_key: randomUUID(),
	};
	const edited = await review(id, "text", payload, "partner_b");
	assert.equal(edited.status, 201, await edited.clone().text());
	const bytes = await edited.text();
	const result = JSON.parse(bytes);
	const replay = await review(id, "text", payload, "partner_b");
	assert.equal(replay.status, 201);
	assert.equal(await replay.text(), bytes);
	assert.deepEqual(result, {
		id,
		status: "drafted",
		text_version: 2,
		body: payload.body,
	});

	const stale = await review(id, "approval", { text_version: 1 }, "partner_a");
	assert.equal(stale.status, 409);
	const editedAgain = await review(
		id,
		"text",
		{ base_version: 2, body: "Check the lease." },
		"partner_b",
	);
	assert.equal(editedAgain.status, 201, await editedAgain.clone().text());
	assert.equal(
		(await review(id, "approval", { text_version: 3 }, "partner_a")).status,
		200,
	);
	const { rows } = await db.query(
		`
		select r.item_id, r.version, i.private_to_user_id, t.topic, r.status, r.notes,
			array_agg(s.locator order by s.locator) as sources
		from knowledge_revision r join knowledge_item i on i.id = r.item_id
		join knowledge_source s using (item_id, version) join knowledge_revision_topic t using (item_id, version)
		where i.private_to_user_id = $1 group by r.item_id, r.version, i.private_to_user_id, t.topic`,
		[partnerB],
	);
	assert.equal(rows.length, 1);
	const [lesson] = rows;
	assert.equal(lesson.topic, "marketing_voice");
	assert.equal(lesson.status, "proposed");
	assert.deepEqual(lesson.sources, [`post:${id}/v2`, `post:${id}/v3`]);
	assert.match(
		lesson.notes,
		/Before: There are a number of steps worth taking\./,
	);
	assert.match(lesson.notes, /After: Take two steps\./);
	assert.match(lesson.notes, /Rule: Use fewer words/);
	const {
		rows: [day],
	} = await db.query("select knowledge_business_day()::text as date");
	const decision = await request(
		`knowledge/${lesson.item_id}/${lesson.version}/decision`,
		{
			decision: "approve",
			last_checked_on: day.date,
			effective_on: day.date,
		},
		"partner_b",
	);
	assert.equal(decision.status, 200, await decision.clone().text());
	assert.equal(
		(
			await db.query(
				"select status from knowledge_revision where item_id = $1",
				[lesson.item_id],
			)
		).rows[0].status,
		"approved",
	);
	const { rows: stamps } = await db.query(
		`
		select outcome, text_version, changed_by_user_id from post_review where post_id = $1
		order by text_version, outcome`,
		[id],
	);
	assert.deepEqual(stamps, [
		{ outcome: "approved", text_version: 1, changed_by_user_id: partnerB },
		{ outcome: "edited", text_version: 2, changed_by_user_id: partnerB },
		{ outcome: "approved", text_version: 3, changed_by_user_id: partnerA },
		{ outcome: "edited", text_version: 3, changed_by_user_id: partnerB },
	]);
});

test("approval checks the guidance behind the exact account's draft before recording a review", async () => {
	const id = await draft();
	const read = () =>
		intake.request(`/marketing-guidance?post_id=${id}`, {}, bindings);
	const initial = await read();
	assert.equal(initial.status, 200);
	const { hash } = marketingGuidance.parse(await initial.json());
	await db.query("update post set guidance_hash = $2 where id = $1", [
		id,
		hash,
	]);
	for (const owner of [partnerB, partnerA]) {
		const item = randomUUID();
		await db.query(`
			begin;
			set local engine.job = '';
			set local engine.user_id = '${owner}';
			insert into knowledge_item (id, kind, private_to_user_id) values ('${item}', 'playbook', '${owner}');
			insert into knowledge_revision (item_id, title, notes) values ('${item}', 'Example voice', 'Use a short opening.');
			insert into knowledge_revision_topic (item_id, version, topic) values ('${item}', 1, 'marketing_voice');
			insert into knowledge_source (item_id, version, locator) values ('${item}', 1, 'https://example.invalid/guide');
			select decide_knowledge_revision('${item}', 1, 'draft', 'proposed');
			select decide_knowledge_revision('${item}', 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day());
			commit;
		`);
		assert.equal((await read()).status, owner === partnerB ? 200 : 409);
	}
	const edit = await review(id, "text", {
		base_version: 1,
		approve: true,
		body: "Check the lease.",
	});
	assert.equal(edit.status, 409);
	const answer = await review(id, "approval", { text_version: 1 });
	assert.equal(answer.status, 409);
	assert.deepEqual(await answer.json(), { error: "guidance_changed" });
	const state = await db.query("select status from post where id = $1", [id]);
	assert.equal(state.rows[0].status, "drafted");
	assert.equal(
		(await review(id, "cancellation", { reason: "Prepare a fresh draft" }))
			.status,
		200,
	);
});

test("approving a quality-flagged or AI-flagged draft is refused with 409 quality_flagged", async () => {
	for (const flag of ["quality_warning", "ai_detector_warning"] as const) {
		const id = randomUUID();
		await db.query(`
			insert into post (id, social_account_id, platform, format, status, external_publisher, approval_reasons, rotation_override_note, scheduled_at)
			select '${id}', id, platform, 'text', 'drafted', 'blotato', array['${flag}', 'rotation_override'], 'Example fixture', now() + interval '120 minutes'
			from social_account where id = '${personal}';
			insert into post_text (post_id, version, body) values ('${id}', 1, 'Check the lease.');
		`);
		const approved = await review(id, "approval", { text_version: 1 });
		assert.equal(approved.status, 409);
		assert.deepEqual(await approved.json(), { error: "quality_flagged" });

		const savedAndApproved = await review(id, "text", {
			base_version: 1,
			body: "Check the lease twice.",
			approve: true,
		});
		assert.equal(savedAndApproved.status, 409);
		assert.deepEqual(await savedAndApproved.json(), {
			error: "quality_flagged",
		});

		const { rows: posts } = await db.query(
			"select status from post where id = $1",
			[id],
		);
		assert.deepEqual(posts, [{ status: "drafted" }]);
		const { rows: reviews } = await db.query(
			"select outcome from post_review where post_id = $1",
			[id],
		);
		assert.deepEqual(reviews, []);
	}
});

test("flagged drafts can be saved and corrected, but only clean current captions can be approved or scheduled", async () => {
	const id = randomUUID();
	await db.query(
		`insert into post (id, social_account_id, platform, format, status, external_publisher, approval_reasons,
			rotation_override_note, scheduled_at)
		values ($1, $2, 'linkedin', 'text', 'drafted', 'blotato', array['rotation_override'],
			'Example fixture', now() + interval '120 minutes')`,
		[id, personal],
	);
	await db.query(
		"insert into post_text (post_id, version, body) values ($1, 1, 'Check the lease.')",
		[id],
	);
	const body = "Unlock new opportunities.";
	const save = (base_version: number, body: string, approve = false) =>
		review(id, "text", { base_version, body, approve });

	assert.equal((await save(1, body)).status, 201);
	assert.deepEqual(await (await save(1, body, true)).json(), {
		error: "version_conflict",
	});
	const refused = await review(id, "approval", { text_version: 2 });
	assert.equal(refused.status, 422);
	assert.partialDeepStrictEqual(await refused.json(), {
		error: "writing_flagged",
		findings: [{ field: "Caption", excerpt: "Unlock new opportunities" }],
	});
	assert.equal((await save(2, body, true)).status, 422);
	assert.equal((await save(2, "Check the lease.", true)).status, 201);
	assert.equal((await save(3, body)).status, 422);
	assert.equal((await save(3, "Check the notice date.")).status, 201);
	const { rows } = await db.query(
		"select version, body from post_text where post_id = $1 order by version",
		[id],
	);
	assert.deepEqual(rows.slice(1), [
		{ version: 2, body },
		{ version: 3, body: "Check the lease." },
		{ version: 4, body: "Check the notice date." },
	]);
});

test("both account guidance hashes follow only the current shared Plain prose revision", async () => {
	await db.query(await readSchema("add-marketing-guidance.sql"));
	const migration = await readSchema(
		"add-marketing-house-writing-guidance.sql",
	);
	await db.query(migration);
	await db.query(migration);
	const read = async (account: string) => {
		const platform = account === personal ? "linkedin" : "facebook";
		const response = await intake.request(
			`/marketing-guidance?account=${account}&owner=partner_a&platform=${platform}&format=text`,
			{},
			bindings,
		);
		assert.equal(response.status, 200, await response.clone().text());
		return marketingGuidance.parse(await response.json());
	};
	const item = "d0c00001-0000-4000-8000-000000000017";
	const publish = async (
		id: string,
		version: number,
		notes: string,
		age: number,
		retired = false,
	) => {
		await db.query("begin");
		try {
			await db.query(
				"select set_config('engine.job', '', true), set_config('engine.user_id', $1, true)",
				[partnerA],
			);
			await db.query(
				"insert into knowledge_revision (item_id, title, notes) values ($1, 'Plain prose', $2)",
				[id, notes],
			);
			await db.query(
				"insert into knowledge_revision_topic (item_id, version, topic) values ($1, $2, 'doc_behavior')",
				[id, version],
			);
			await db.query(
				"insert into knowledge_source (item_id, version, locator) values ($1, $2, 'Example handbook')",
				[id, version],
			);
			await db.query(
				"select decide_knowledge_revision($1, $2, 'draft', 'proposed')",
				[id, version],
			);
			await db.query(
				`select decide_knowledge_revision($1, $2, 'proposed', $3,
				knowledge_business_day() - $4::int, knowledge_business_day() - $4::int)`,
				[id, version, retired ? "retired" : "approved", age],
			);
			await db.query("commit");
		} catch (error) {
			await db.query("rollback");
			throw error;
		}
	};
	const accounts = [personal, shared];
	const initial = await Promise.all(accounts.map(read));
	const privateItem = randomUUID();
	await db.query(
		"insert into knowledge_topic (slug, label) values ('doc_behavior', 'Doc behavior') on conflict do nothing",
	);
	await db.query(
		"insert into knowledge_item (id, kind, private_to_user_id) values ($1, 'procedure', $2), ($3, 'procedure', null)",
		[privateItem, partnerA, item],
	);
	await publish(privateItem, 1, "Private example", 0);
	await publish(item, 1, "Stale example", 400);
	assert.deepEqual(await Promise.all(accounts.map(read)), initial);
	await publish(item, 2, "State the deadline directly.", 0);
	const current = await Promise.all(accounts.map(read));
	for (const [index, guidance] of current.entries()) {
		assert.notEqual(guidance.hash, initial[index]?.hash);
		assert.partialDeepStrictEqual(
			guidance.entries.find(({ item_id }) => item_id === item),
			{
				version: 2,
				notes: "State the deadline directly.",
			},
		);
	}
	await publish(item, 3, "Name the exact decision.", 0);
	const revised = await Promise.all(accounts.map(read));
	assert.notDeepEqual(
		revised.map(({ hash }) => hash),
		current.map(({ hash }) => hash),
	);
	await publish(item, 4, "Retired", 0, true);
	assert.deepEqual(await Promise.all(accounts.map(read)), initial);
});
