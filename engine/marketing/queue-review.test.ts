import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import { intake } from "../post-intake.ts";
import type { WriterEnv } from "../save.ts";
import type { SessionEnv } from "../session.ts";
import { copyTest } from "../test-copy.ts";
import { partnerApi } from "../worker.ts";
import { runDirectPublisher } from "./direct-publisher.ts";
import { runReviewClose } from "./review-close.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const partnerA = randomUUID();
const partnerB = randomUUID();
const personal = randomUUID();

before(async () => {
	await setup();
	await db.query(`
		set engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${partnerA}', 'person', 'partner_a'), ('${partnerB}', 'person', 'partner_b'),
			(gen_random_uuid(), 'company', 'Example Dental');
		insert into app_user (id, slug, is_account_partner) values ('${partnerA}', 'partner_a', true), ('${partnerB}', 'partner_b', true);
		insert into social_account (id, owner_party_id, platform, handle, engine_publishes_from) values
			('${personal}', '${partnerA}', 'linkedin', 'partner_a', now() - interval '1 day');
	`);
});
after(cleanup);

// A drafted photo post that waits for a partner's approval, a few hours out unless told otherwise.
async function draft({ minutes = 180, slides = 1 } = {}) {
	const id = randomUUID();
	const files = Array.from({ length: slides }, () => randomUUID());
	const format = slides > 1 ? "photo_set" : "photo";
	await db.query(
		`insert into document (id, name, content_type, r2_key)
		select file, 'example.jpg', 'image/jpeg', file::text from unnest($1::uuid[]) file`,
		[files],
	);
	await db.query(
		`insert into post (id, social_account_id, platform, format, status, approval_reasons,
			rotation_override_note, scheduled_at)
		values ($1, $2, 'linkedin', $3, 'drafted', array['rotation_override'],
			'Example fixture', now() + $4 * interval '1 minute')`,
		[id, personal, format, minutes],
	);
	await db.query(
		"insert into post_text (post_id, version, body) values ($1, 1, 'Check the lease.')",
		[id],
	);
	await db.query(
		`insert into post_media (post_id, format, position, document_id, content_type)
		select $1, $2, position, file, 'image/jpeg' from unnest($3::uuid[]) with ordinality as m(file, position)`,
		[id, format, files],
	);
	return { id, files };
}

const app = new Hono<WriterEnv & SessionEnv>();
app.use("*", async (c, next) => {
	const slug = c.req.header("Test-Partner") ?? "partner_a";
	c.set("partner", { slug, display: slug });
	await next();
});
app.route("/", partnerApi);
const stored = new Map<string, string>();
const bindings = {
	DATABASE: { connectionString },
	DATABASE_WRITER: { connectionString },
	POST_MEDIA: {
		get: async (key: string) => {
			const file = stored.get(key);
			return file === undefined ? null : { body: new Response(file).body };
		},
	},
};

type Revision = {
	id: string;
	position: number;
	document_id: string;
	status: string;
	note: string | null;
	annotations: unknown[];
	replaced_document_id: string | null;
	requested_at: string;
	resolved_at: string | null;
};
type Answer = {
	[field: string]: unknown;
	error?: string;
	status?: string;
	paused_at?: string | null;
	scheduled_at?: string;
	revision: Revision;
};
type QueueEntry = {
	id: string;
	status: string;
	paused_at: string | null;
	approved_latest: boolean;
	media: { document_id: string }[];
	visual_revisions: Revision[];
};

async function call(
	method: string,
	path: string,
	fields: Record<string, unknown> = {},
	partner = "partner_a",
) {
	const response = await app.request(
		`/api/engine/marketing/${path}`,
		{
			method,
			headers: { "Content-Type": "application/json", "Test-Partner": partner },
			body: JSON.stringify({ idempotency_key: randomUUID(), ...fields }),
		},
		bindings,
	);
	return { status: response.status, body: (await response.json()) as Answer };
}

const review = (
	id: string,
	action: string,
	fields?: Record<string, unknown>,
	partner?: string,
) => call("POST", `posts/${id}/${action}`, fields, partner);
const approve = (id: string, text_version = 1) =>
	review(id, "approval", { text_version });

async function queued(id: string) {
	const {
		rows: [{ week }],
	} = await db.query(
		`select date_trunc('week', scheduled_at at time zone 'America/Chicago')::date::text as week
		from post where id = $1`,
		[id],
	);
	const entry = await queueEntry(id, week);
	assert.ok(entry, `Missing ${id} from the week of ${week}`);
	return entry;
}

async function queueEntry(id: string, week: string) {
	const response = await app.request(
		`/api/engine/marketing/queue?week=${week}`,
		{},
		bindings,
	);
	assert.equal(response.status, 200);
	const queue = (await response.json()) as {
		posts: QueueEntry[];
	};
	return queue.posts.find((post) => post.id === id);
}

async function saved(id: string) {
	const { rows } = await db.query(
		`select status, paused_at is not null as paused,
			(select max(version) from post_text where post_id = p.id) as text_version
		from post p where id = $1`,
		[id],
	);
	return rows[0];
}

const pin = {
	id: "a",
	kind: "pin",
	x: 0.5,
	y: 0.25,
	comment: "Brighten this corner",
};

test("a redraw request reverts a scheduled post to drafted and holds approval until it is withdrawn", async () => {
	const { id, files } = await draft({ slides: 2 });
	assert.equal((await approve(id)).status, 200);
	assert.equal((await saved(id)).status, "scheduled");

	const asked = await review(id, "visual-revision", {
		position: 1,
		note: "  Use the waiting room photo  ",
		annotations: [pin],
	});
	assert.equal(asked.status, 200, JSON.stringify(asked.body));
	assert.equal(typeof asked.body.revision.requested_at, "string");
	assert.deepEqual(
		{ ...asked.body, revision: { ...asked.body.revision, requested_at: "" } },
		{
			id,
			post_id: id,
			status: "drafted",
			revision: {
				id: asked.body.revision.id,
				position: 1,
				document_id: files[0],
				status: "open",
				note: "Use the waiting room photo",
				annotations: [pin],
				replaced_document_id: null,
				requested_at: "",
				resolved_at: null,
			},
		},
	);
	assert.equal((await saved(id)).status, "drafted");

	const box = {
		id: "b",
		kind: "box",
		x: 0.1,
		y: 0.1,
		width: 0.3,
		height: 0.2,
		comment: "Crop tighter",
	};
	const again = await review(id, "visual-revision", {
		position: 1,
		annotations: [box],
	});
	assert.equal(again.status, 200);
	assert.equal(again.body.revision.id, asked.body.revision.id);
	assert.equal(again.body.revision.note, null);
	assert.deepEqual(again.body.revision.annotations, [box]);

	assert.deepEqual(await approve(id), {
		status: 409,
		body: { error: "visual_revision_open" },
	});
	assert.deepEqual(
		await review(id, "text", {
			base_version: 1,
			body: "Check the lease twice.",
			approve: true,
		}),
		{ status: 409, body: { error: "visual_revision_open" } },
	);
	assert.equal((await saved(id)).text_version, 1);

	const entry = await queued(id);
	assert.equal(entry.approved_latest, false);
	assert.equal(entry.paused_at, null);
	assert.deepEqual(
		entry.visual_revisions.map(({ id, status }) => [id, status]),
		[[asked.body.revision.id, "open"]],
	);

	const path = {
		id: "c",
		kind: "path",
		points: [
			{ x: 0, y: 0 },
			{ x: 1, y: 1 },
		],
		comment: "Follow this line",
	};
	for (const [fields, partner, answer] of [
		[{ position: 1, note: " " }, "partner_a", [422, "empty_revision"]],
		[{ position: 3, note: "Swap it" }, "partner_a", [422, "media_not_found"]],
		[
			{
				position: 2,
				annotations: [{ ...path, comment: "Ask Example Dental" }],
			},
			"partner_a",
			[422, "identifier_found"],
		],
		[
			{ position: 2, note: "Ask Example Dental" },
			"partner_a",
			[422, "identifier_found"],
		],
		[
			{ position: 2, annotations: [{ ...pin, x: 2 }] },
			"partner_a",
			[400, "invalid_review"],
		],
		[
			{ position: 2, annotations: [{ ...path, points: [{ x: 0, y: 0 }] }] },
			"partner_a",
			[400, "invalid_review"],
		],
		[
			{ position: 2, annotations: Array.from({ length: 31 }, () => pin) },
			"partner_a",
			[400, "invalid_review"],
		],
		[{ position: 2, note: "Swap it" }, "partner_b", [403, "not_your_account"]],
	] as const) {
		const { status, body } = await review(
			id,
			"visual-revision",
			fields,
			partner,
		);
		assert.deepEqual([status, body.error], answer, JSON.stringify(fields));
	}
	const second = await review(id, "visual-revision", {
		position: 2,
		annotations: [path],
	});
	assert.equal(second.status, 200);

	const dismiss = (position: number, partner?: string) =>
		call("DELETE", `posts/${id}/visual-revision/${position}`, {}, partner);
	assert.deepEqual(await dismiss(1, "partner_b"), {
		status: 403,
		body: { error: "not_your_account" },
	});
	assert.deepEqual(await dismiss(1), {
		status: 200,
		body: { id, position: 1, dismissed: true },
	});
	assert.deepEqual(await dismiss(1), {
		status: 404,
		body: { error: "not_found" },
	});
	assert.equal((await approve(id)).status, 409);
	assert.equal((await dismiss(2)).status, 200);
	assert.equal((await approve(id)).status, 200);
	assert.equal((await saved(id)).status, "scheduled");
	assert.equal((await queued(id)).approved_latest, true);
});

test("a new file resolves the redraw request, the queue shows both files, and approval schedules the post", async () => {
	const { id, files } = await draft();
	assert.equal((await approve(id)).status, 200);
	const asked = await review(id, "visual-revision", {
		position: 1,
		note: "Use a brighter photo",
	});
	assert.equal(asked.status, 200);

	const replacement = randomUUID();
	await db.query(
		`insert into document (id, name, content_type, r2_key) values ($1, 'example-2.jpg', 'image/jpeg', $2)`,
		[replacement, replacement],
	);
	await db.query(
		`insert into post_handoff (post_id, action, text_version, external_id)
		values ($1, 'prepare', 1, '{"ids":["old-media"]}')`,
		[id],
	);
	const replaced = await intake.request(
		`/posts/${id}/media`,
		{
			method: "POST",
			body: JSON.stringify({ position: 1, document_id: replacement }),
		},
		{ DATABASE_WRITER: { connectionString } },
	);
	assert.equal(replaced.status, 200, await replaced.clone().text());
	assert.equal((await saved(id)).status, "drafted");
	const { rows: prepared } = await db.query(
		"select from post_handoff where post_id = $1 and action = 'prepare'",
		[id],
	);
	assert.equal(prepared.length, 0);

	const entry = await queued(id);
	assert.equal(entry.approved_latest, false);
	assert.deepEqual(
		entry.media.map((m) => m.document_id),
		[replacement],
	);
	const [revision] = entry.visual_revisions;
	assert.equal(revision?.id, asked.body.revision.id);
	assert.equal(revision?.status, "resolved");
	assert.equal(revision?.document_id, files[0]);
	assert.equal(revision?.replaced_document_id, replacement);
	assert.equal(typeof revision?.resolved_at, "string");

	// The partner compares the slide they marked with its replacement.
	stored.set(String(files[0]), "first");
	stored.set(replacement, "second");
	for (const [document, body] of [
		[files[0], "first"],
		[replacement, "second"],
	]) {
		const response = await app.request(
			`/api/engine/marketing/media/${document}`,
			{},
			bindings,
		);
		assert.equal(response.status, 200);
		assert.equal(await response.text(), body);
	}

	assert.equal((await approve(id)).status, 200);
	assert.equal((await saved(id)).status, "scheduled");
	assert.equal((await queued(id)).approved_latest, true);
});

test("save and approve adds the next version, approves it and schedules the post in one save", async () => {
	const { id } = await draft();
	const body = "Check the lease twice.";
	assert.deepEqual(
		await review(id, "text", { base_version: 1, body, approve: true }),
		{
			status: 201,
			body: { id, status: "scheduled", text_version: 2, body, approved: true },
		},
	);
	assert.deepEqual(await saved(id), {
		status: "scheduled",
		paused: false,
		text_version: 2,
	});
	const { rows } = await db.query(
		"select outcome, text_version from post_review where post_id = $1 order by outcome",
		[id],
	);
	assert.deepEqual(rows, [
		{ outcome: "approved", text_version: 2 },
		{ outcome: "edited", text_version: 2 },
	]);
	assert.equal((await queued(id)).approved_latest, true);
	assert.deepEqual(
		await review(id, "text", { base_version: 2, body: "Check it." }),
		{
			status: 201,
			body: { id, status: "drafted", text_version: 3, body: "Check it." },
		},
	);
	assert.equal((await queued(id)).approved_latest, false);
});

test("a pause holds a post through review close and the publisher until it is resumed", async () => {
	const { id } = await draft();
	assert.equal((await approve(id)).status, 200);
	const paused = await review(id, "pause", { paused: true });
	assert.equal(paused.status, 200);
	assert.equal(paused.body.status, "drafted");
	assert.match(String(paused.body.paused_at), /^\d{4}-\d\d-\d\dT/);
	assert.deepEqual(await saved(id), {
		status: "drafted",
		paused: true,
		text_version: 1,
	});
	assert.deepEqual(await approve(id), {
		status: 409,
		body: { error: "post_paused" },
	});
	assert.deepEqual(
		await review(id, "text", {
			base_version: 1,
			body: "Check.",
			approve: true,
		}),
		{ status: 409, body: { error: "post_paused" } },
	);
	assert.equal((await queued(id)).paused_at, paused.body.paused_at);

	// Both held posts are now inside review's last hour and due to the publisher.
	const { id: held } = await draft();
	assert.equal(
		(await review(held, "visual-revision", { position: 1, note: "Swap it" }))
			.status,
		200,
	);
	const { id: unanswered } = await draft({ minutes: 30 });
	await db.query(
		"update post set scheduled_at = now() - interval '1 minute' where id = any($1)",
		[[id, held]],
	);
	const env = { DATABASE_WRITER: { connectionString } };
	await runReviewClose(env, new Date());
	await runDirectPublisher(env, new Date(), async () =>
		assert.fail("Called a platform for a held post"),
	);
	const { rows } = await db.query(
		`select id, status, reason, paused_at is not null as paused from post where id = any($1) order by id`,
		[[id, held, unanswered]],
	);
	assert.deepEqual(
		rows,
		[
			{ id, status: "drafted", reason: null, paused: true },
			{ id: held, status: "drafted", reason: null, paused: false },
			{ id: unanswered, status: "scheduled", reason: null, paused: false },
		].sort((a, b) => a.id.localeCompare(b.id)),
	);
	const { rows: handoffs } = await db.query(
		"select from post_handoff where post_id = any($1)",
		[[id, held]],
	);
	assert.equal(handoffs.length, 0);

	assert.deepEqual(await review(id, "pause", { paused: false }), {
		status: 200,
		body: { id, status: "drafted", paused_at: null },
	});
	assert.deepEqual(await saved(id), {
		status: "drafted",
		paused: false,
		text_version: 1,
	});
});

test("a partner can pause a scheduled post inside review's last hour, before it is publishing", async () => {
	const { id } = await draft();
	assert.equal((await approve(id)).status, 200);
	await db.query(
		"update post set scheduled_at = now() + interval '30 minutes' where id = $1",
		[id],
	);
	assert.deepEqual(await approve(id), {
		status: 409,
		body: { error: "review_closed" },
	});
	assert.equal((await review(id, "pause", { paused: true })).status, 200);
	assert.equal((await saved(id)).status, "drafted");
});

test("rescheduling moves a post into another week's queue and refuses a past time", async () => {
	const { id } = await draft();
	assert.equal((await approve(id)).status, 200);
	const {
		rows: [{ week }],
	} = await db.query(
		`select date_trunc('week', scheduled_at at time zone 'America/Chicago')::date::text as week
		from post where id = $1`,
		[id],
	);
	const later = new Date(Date.now() + 9 * 86_400_000).toISOString();
	const moved = await review(id, "schedule", { scheduled_at: later });
	assert.equal(moved.status, 200, JSON.stringify(moved.body));
	assert.deepEqual(
		{
			...moved.body,
			scheduled_at: Date.parse(String(moved.body.scheduled_at)),
		},
		{ id, status: "scheduled", scheduled_at: Date.parse(later) },
	);
	assert.equal(await queueEntry(id, week), undefined);
	assert.equal((await queued(id)).approved_latest, true);

	for (const [scheduled_at, answer] of [
		[new Date(Date.now() - 60_000).toISOString(), [422, "past_schedule"]],
		["tomorrow", [400, "invalid_review"]],
	] as const) {
		const { status, body } = await review(id, "schedule", { scheduled_at });
		assert.deepEqual([status, body.error], answer);
	}

	await db.query(
		"update post set scheduled_at = now() + interval '30 minutes' where id = $1",
		[id],
	);
	assert.deepEqual(await review(id, "schedule", { scheduled_at: later }), {
		status: 409,
		body: { error: "review_closed" },
	});
	assert.equal((await review(id, "pause", { paused: true })).status, 200);
	const rescued = await review(id, "schedule", { scheduled_at: later });
	assert.equal(rescued.status, 200);
	assert.equal(rescued.body.status, "drafted");
	const entry = await queued(id);
	assert.equal(typeof entry.paused_at, "string");
	assert.equal(entry.status, "drafted");
});

test("the database keeps a paused post or one with an open redraw request out of scheduled", async () => {
	const { id, files } = await draft();
	const attempt = async (statement: string, constraint: string) => {
		await db.query("begin");
		try {
			await assert.rejects(
				(async () => {
					await db.query(statement);
					await db.query("set constraints all immediate");
				})(),
				{ constraint },
			);
		} finally {
			await db.query("rollback");
		}
	};
	await attempt(
		`update post set paused_at = now(), status = 'scheduled' where id = '${id}'`,
		"post_paused_is_drafted",
	);
	await attempt(
		`update post set paused_at = now(), status = 'cancelled', reason = 'Example' where id = '${id}'`,
		"post_paused_is_drafted",
	);
	const revision = `insert into post_visual_revision (post_id, position, document_id, note, requested_by_user_id)
		values ('${id}', 1, '${files[0]}', 'Swap it', '${partnerA}')`;
	await attempt(
		`set local engine.user_id = '${partnerA}'; set local engine.job = '';
		insert into post_review (post_id, outcome, text_version) values ('${id}', 'approved', 1);
		set local engine.job = 'old_system';
		update post set status = 'scheduled' where id = '${id}'; ${revision}`,
		"post_visual_revision_holds_post",
	);
	await attempt(`${revision}; ${revision}`, "post_visual_revision_one_open");
	await attempt(
		`insert into post_visual_revision (post_id, position, document_id, requested_by_user_id)
		values ('${id}', 1, '${files[0]}', '${partnerA}')`,
		"post_visual_revision_says_what",
	);
	await attempt(
		`insert into post_visual_revision (post_id, position, document_id, note, requested_by_user_id)
		values ('${id}', 2, '${files[0]}', 'Swap it', '${partnerA}')`,
		"post_visual_revision_post_id_position_fkey",
	);
	await attempt(
		`${revision}; update post_visual_revision set replaced_document_id = '${files[0]}' where post_id = '${id}'`,
		"post_visual_revision_replacement_resolves",
	);
});
