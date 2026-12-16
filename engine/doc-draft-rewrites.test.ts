import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, test } from "node:test";
import type { WritingClaim } from "../shared/doc-writing.ts";
import { dispatchStandingJobs } from "./doc.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { docLinkPromptBoundary } from "./doc-prompt.ts";
import { claimDocWork } from "./doc-queue.ts";
import {
	askDoc,
	client,
	complete,
	connectionString,
	db,
	docClientRequest,
	issue,
	mac,
	other,
	owner,
	poll,
	queueMailJudgment,
	replyEmail,
	storeJobDraft,
} from "./test-doc.ts";

const path = "/draft-rewrites";
const request = docClientRequest();
const edited = { subject: "Short plan", body: "Thursday works." };
const outcome = { kind: "answered", result: edited };
const kind = "draft_rewrite";

async function input() {
	const draft_id = await storeJobDraft(await replyEmail(randomUUID()));
	return {
		idempotency_key: randomUUID(),
		target: { kind: "reply", draft_id, version: 1 },
		instruction: "  Shorten this  ",
		subject: " Re: Plan ",
		body: " Unsaved words.\n\n ",
	};
}

function claim(
	credential: string,
	readiness = "ready",
	work = "judgment, draft_rewrite",
) {
	return mac.request(
		"/claim",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Doc-Link-Work": work,
				"Doc-Link-Backend": "claude",
				"Doc-Link-Prompt-Boundary": docLinkPromptBoundary,
			},
			body: JSON.stringify({
				providers: [
					{
						provider: "claude",
						readiness,
						mail_readiness: "ready",
						resets_at: null,
						models: [],
					},
				],
			}),
		},
		{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
	);
}
async function queued() {
	const body = await input();
	const credential = await issue(owner);
	const id = body.idempotency_key;
	assert.equal((await request(path, body)).status, 202);
	return { body, credential, id, read: () => request(`${path}/${id}`) };
}
async function working() {
	const job = await queued();
	const response = await claim(job.credential);
	assert.equal(response.status, 200);
	const { claim_id } = await response.json<{ claim_id: string }>();
	return {
		...job,
		claim_id,
		finish: () => complete(job.credential, { kind, claim_id, outcome }),
	};
}

afterEach(() =>
	db.query(
		"delete from doc_draft_rewrite; delete from doc_preference; delete from doc_model_choice",
	),
);

test("rewrite replay projects one private receipt and one Mac wake even after losing the first response", async () => {
	const body = await input();
	const id = body.idempotency_key;
	const wakes: unknown[] = [];
	const post = docClientRequest("joe", connectionString, {
		LIVE_CHANNEL: {
			getByName: () => ({
				async fetch(req: Request) {
					wakes.push(await req.json());
					return new Response(null, { status: 204 });
				},
			}),
		},
	});
	for (const attempt of [1, 2]) {
		const response = await post(path, body);
		assert.equal(response.status, 202, String(attempt));
		assert.deepEqual(await response.json(), { id });
	}
	assert.deepEqual(wakes, [
		{
			notices: [
				{
					topic: "doc_work",
					id,
					version: null,
					audience: { kind: "user_mac", userId: owner },
				},
			],
		},
	]);
	assert.deepEqual(
		(
			await db.query(
				"select answer from save_receipt where idempotency_key=$1",
				[id],
			)
		).rows,
		[{ answer: { id } }],
	);
	assert.deepEqual(
		(await db.query("select input from doc_draft_rewrite")).rows,
		[
			{
				input: {
					subject: body.subject,
					body: body.body,
					instruction: body.instruction,
				},
			},
		],
	);
	const changed = await post(path, { ...body, instruction: "Longer" });
	assert.equal(changed.status, 409);
	assert.equal((await changed.json<{ error: string }>()).error, "key_reuse");
	const foreign = docClientRequest("dell");
	assert.equal((await foreign(path, body)).status, 404);
	assert.equal(
		(await foreign(path, { ...body, idempotency_key: randomUUID() })).status,
		404,
	);
	assert.equal((await foreign(`${path}/${id}`)).status, 404);
	await db.query(
		"update doc_draft_rewrite set created_at=now()-interval '1 day'",
	);
	assert.equal((await request(`${path}/${id}`)).status, 404);
	assert.equal((await post(path, body)).status, 404);
	await dispatchStandingJobs(connectionString, Date.now());
	assert.equal((await post(path, body)).status, 404);
	assert.equal((await db.query("select from doc_draft_rewrite")).rowCount, 0);
	assert.equal(wakes.length, 1);
});

test("rewrite accepts only the current reply and bounded plain text", async () => {
	const body = await input();
	for (const change of [
		{ cc: [] },
		{ attachments: [] },
		{ instruction: " " },
		{ instruction: "x".repeat(501) },
		{ body: " " },
		{ body: "x".repeat(20001) },
		{ subject: "a\nb" },
		{ subject: "x".repeat(999) },
		{ subject: "\0" },
		{ target: { ...body.target, to: "other" } },
		{ target: { ...body.target, kind: "local" } },
	]) {
		assert.equal((await request(path, { ...body, ...change })).status, 400);
	}
	assert.equal((await request(`${path}/bad`)).status, 400);
	assert.equal(
		(await request(path, { ...body, target: { ...body.target, version: 2 } }))
			.status,
		409,
	);
	assert.equal((await db.query("select from doc_draft_rewrite")).rowCount, 0);
});

test("the database rejects partial leases, incomplete answers and structured recipients", async () => {
	await queued();
	for (const update of [
		"state='working',claim_id=gen_random_uuid()",
		"claim_until=now()",
		"state='answered'",
		`state='answered',result='{"subject":"Plan"}'`,
		`state='answered',result='{"subject":"Plan","body":"Hello","cc":[]}'`,
		`result='{"subject":"Plan","body":"Hello"}'`,
		`target='{"kind":"reply","version":1}'`,
		`target=jsonb_build_object('kind','daily','enrollment_id',gen_random_uuid(),'preview_fingerprint','   ')`,
		`target=jsonb_build_object('kind','local','editor_id',gen_random_uuid(),'version',1)`,
		`target=jsonb_build_object('kind','doc_email','draft_id',gen_random_uuid(),'version',0)`,
	]) {
		await assert.rejects(db.query(`update doc_draft_rewrite set ${update}`), {
			code: "23514",
		});
	}
	await db.query(`update doc_draft_rewrite
		set target = jsonb_build_object('kind','doc_email','draft_id',gen_random_uuid(),'version',1)`);
});

test("a local editor rewrites submitted text privately without changing business drafts", async () => {
	const { target, ...text } = await input();
	const body = {
		...text,
		target: { kind: "local", editor_id: target.draft_id },
	};
	const credential = await issue(owner);
	assert.equal((await request(path, body)).status, 202);
	assert.equal((await request(path, body)).status, 202);
	const read = `${path}/${body.idempotency_key}`;
	assert.equal((await docClientRequest("dell")(read)).status, 404);
	const work = await claim(credential);
	assert.equal(work.status, 200);
	const claimed = await work.json<{ claim_id: string }>();
	assert.partialDeepStrictEqual(claimed, {
		kind,
		subject: body.subject,
		body: body.body,
		instruction: body.instruction,
	});
	assert.equal(
		(await complete(credential, { kind, claim_id: claimed.claim_id, outcome }))
			.status,
		204,
	);
	assert.deepEqual(await (await request(read)).json(), {
		state: "answered",
		...edited,
	});
	assert.deepEqual(
		(
			await db.query("select revision, status from reply_draft where id = $1", [
				target.draft_id,
			])
		).rows,
		[{ revision: 1, status: "pending" }],
	);
});

test("only one ready, capable Mac gets current text, and the answer never edits or releases the draft", async () => {
	const { credential, body, read } = await queued();
	await db.query(
		`insert into doc_preference (key,scope,owner_user_id,value,changed_by_user_id)
  values ('draft_length','personal',$1,'short',$1)`,
		[owner],
	);
	assert.equal((await poll(credential)).status, 204);
	assert.equal((await claim(credential, "signed_out")).status, 204);
	const backup = () =>
		docLinkOwnerTransaction(connectionString, owner, (tx) =>
			claimDocWork(tx, owner, "backup"),
		);
	assert.equal(await backup(), null);
	const pending = await read();
	assert.equal(pending.headers.get("cache-control"), "no-store");
	assert.deepEqual(await pending.json(), { state: "queued" });
	const responses = await Promise.all([claim(credential), claim(credential)]);
	assert.deepEqual(responses.map((r) => r.status).sort(), [200, 204]);
	const work = await responses
		.find((r) => r.ok && r.status === 200)
		?.json<{ claim_id: string; claim_until: string }>();
	assert.ok(work?.claim_id && work.claim_until);
	assert.deepEqual(work, {
		kind,
		claim_id: work.claim_id,
		claim_until: work.claim_until,
		run_with: { provider: "claude", model: null, effort: null },
		draft_length: "short",
		subject: body.subject,
		body: body.body,
		instruction: body.instruction,
	});
	assert.deepEqual(await (await read()).json(), { state: "working" });
	await askDoc();
	assert.equal((await poll(credential)).status, 204);
	assert.equal(await backup(), null);
	const result = { kind, claim_id: work.claim_id, outcome };
	assert.equal((await complete(await issue(other), result)).status, 404);
	assert.equal((await complete(credential, result)).status, 204);
	assert.equal((await complete(credential, result)).status, 404);
	assert.deepEqual(await (await read()).json(), {
		state: "answered",
		...edited,
	});
	assert.deepEqual(
		(
			await db.query(
				"select revision,body,(select count(*)::int from reply_draft_release) releases from reply_draft where id=$1",
				[body.target.draft_id],
			)
		).rows,
		[{ revision: 1, body: "The job's reply.", releases: 0 }],
	);
	assert.equal((await poll(credential)).status, 200);
	await client()(`/reply-drafts/${body.target.draft_id}/edit`, 200, {
		idempotency_key: randomUUID(),
		version: 1,
		...edited,
	});
	assert.equal((await read()).status, 409);
	assert.equal((await request(path, body)).status, 409);
});

test("a rewrite waits for the selected provider even when chat can fall back", async () => {
	const { credential, read } = await queued();
	await db.query(
		"insert into doc_model_choice (owner_user_id, first_provider, second_provider) values ($1, 'codex', 'claude')",
		[owner],
	);
	assert.equal((await claim(credential)).status, 204);
	assert.deepEqual(await (await read()).json(), { state: "queued" });
});

test("chat wins over a rewrite, which wins over older background mail", async () => {
	await queueMailJudgment();
	const { credential } = await queued();
	await askDoc();
	const turn = await (await claim(credential)).json<{
		kind: string;
		claim_id: string;
	}>();
	assert.equal(turn.kind, "turn");
	assert.equal(
		(
			await complete(credential, {
				kind: "failed",
				provider: "claude",
				claim_id: turn.claim_id,
			})
		).status,
		204,
	);
	const rewrite = await (await claim(credential)).json<{
		kind: string;
		claim_id: string;
	}>();
	assert.equal(rewrite.kind, kind);
	await complete(credential, { kind, claim_id: rewrite.claim_id, outcome });
	assert.match(
		(await (await claim(credential)).json<{ kind: string }>()).kind,
		/^email_/,
	);
});

test("expired work cannot be claimed or completed", async () => {
	const first = await queued();
	await db.query(
		"update doc_draft_rewrite set created_at=now()-interval '61 seconds'",
	);
	assert.equal((await claim(first.credential)).status, 204);
	assert.deepEqual(await (await first.read()).json(), { state: "failed" });
	const second = await working();
	await db.query(
		"update doc_draft_rewrite set claim_until=now() where state='working'",
	);
	assert.equal((await second.finish()).status, 404);
	assert.deepEqual(await (await second.read()).json(), { state: "failed" });
	const third = await working();
	await db.query(
		"update doc_draft_rewrite set created_at=now()-interval '1 day' where state='working'",
	);
	assert.equal((await third.finish()).status, 404);
	assert.equal((await third.read()).status, 404);
});

for (const transition of ["edit", "approve", "remove source"]) {
	test(
		"an intervening " +
			transition +
			" invalidates completion, polling and replay",
		async () => {
			const { body, finish, read } = await working();
			const id = body.target.draft_id;
			if (transition === "edit")
				await client()(`/reply-drafts/${id}/edit`, 200, {
					idempotency_key: randomUUID(),
					version: 1,
					...edited,
				});
			else if (transition === "approve")
				await db.query(
					`with stamp as (select set_config('engine.user_id',$1,true)) update reply_draft set status='approved',to_address='sender@example.test',cc_address='copy@example.test' from stamp where id=$2`,
					[owner, id],
				);
			else
				await db.query(
					`with stamp as (select set_config('engine.job','old_system',true)) delete from email_mailbox using stamp where activity_id=(select email_activity_id from reply_draft where id=$1)`,
					[id],
				);
			assert.equal((await finish()).status, 404);
			const status = transition === "remove source" ? 404 : 409;
			assert.equal((await read()).status, status);
			assert.equal((await request(path, body)).status, status);
			assert.deepEqual(
				(await db.query("select state,result,claim_id from doc_draft_rewrite"))
					.rows,
				[{ state: "failed", result: null, claim_id: null }],
			);
		},
	);
}

test("revocation and invalid output never reveal replacement text", async () => {
	const { claim_id, credential, read } = await working();
	await issue(owner);
	assert.equal(
		(await complete(credential, { kind, claim_id, outcome })).status,
		401,
	);
	assert.deepEqual(await (await read()).json(), { state: "working" });
	await db.query("update doc_draft_rewrite set claim_until=now()");
	for (const result of [
		{ ...edited, cc: [] },
		{ ...edited, body: " " },
		{ ...edited, subject: "x\ry" },
	]) {
		const job = await working();
		assert.equal(
			(
				await complete(job.credential, {
					kind,
					claim_id: job.claim_id,
					outcome: { kind: "answered", result },
				})
			).status,
			204,
		);
		assert.deepEqual(await (await job.read()).json(), { state: "failed" });
	}
});

test("saving a retained answer ties it to the new revision through cleanup", async () => {
	const send = client();
	const original =
		"one two three four five six seven eight nine ten eleven twelve";
	const preview = "one two three four five";
	for (const [instruction, expected] of [
		["Please make it shorter!", "shorter_drafts_for"],
		["shorter, never make it shorter", "rewrite_kept"],
		["shorter; keep the details", "rewrite_kept"],
		["friendly", "rewrite_kept"],
		["expired", null],
		["foreign", null],
		["stale", null],
		["wrong draft", null],
		["replaced", null],
	] as const) {
		const {
			target: { draft_id },
		} = await input();
		const url = `/reply-drafts/${draft_id}/edit`;
		const edit = {
			subject: "Plan",
			body: original,
			idempotency_key: randomUUID(),
			version: 1,
		};
		await send(url, 200, edit);
		const id = randomUUID();
		const target = {
			kind: "reply",
			draft_id: instruction === "wrong draft" ? randomUUID() : draft_id,
			version: instruction === "stale" ? 1 : 2,
		};
		await db.query(
			`insert into doc_draft_rewrite(id,owner_user_id,state,target,input,result,created_at)
 values($1,$2,'answered',$3,$4,$5,now()-$6::interval)`,
			[
				id,
				instruction === "foreign" ? other : owner,
				target,
				{ subject: "Plan", body: original, instruction },
				{ subject: "Plan", body: preview },
				instruction === "expired" ? "1 day" : "0 seconds",
			],
		);
		const save = {
			...edit,
			version: 2,
			body: instruction === "replaced" ? "different words" : `${preview} six`,
			rewrite_id: id,
			idempotency_key: randomUUID(),
		};
		await send(url, 200, save);
		await send(url, 200, save);
		await send(url, 409, { ...save, rewrite_id: null });
		await db.query(
			"update doc_draft_rewrite set created_at=now()-interval '1 day'",
		);
		await dispatchStandingJobs(connectionString, Date.now());
		assert.equal(
			(await db.query("select from doc_draft_rewrite where id=$1", [id]))
				.rowCount,
			0,
		);
		assert.deepEqual(
			(
				await db.query(
					"select signal,source_action_id from doc_preference_signal where source_action_id like $1",
					[`reply/${draft_id}/%`],
				)
			).rows,
			expected
				? [
						{
							signal: expected,
							source_action_id: `reply/${draft_id}/3/${id}`,
						},
					]
				: [],
			instruction,
		);
	}
});

test("manual length changes need five tokens and one fifth of the saved body", async () => {
	const send = client();
	const words = (count: number) => "word ".repeat(count).trim();
	for (const [before, after, expected] of [
		[words(25), words(20), "shorter_drafts_for"],
		[words(26), words(21), null],
		[words(10), words(6), null],
		[words(25), words(30), "shorter_drafts_against"],
		[words(26), words(31), null],
		[words(20), words(20), null],
		[
			words(10),
			"ＷＯＲＤ, word. WORD WORD! word word word word word word",
			null,
		],
		[words(10), "?!", null],
		[words(4001), "short", null],
	] as const) {
		const {
			target: { draft_id },
		} = await input();
		const url = `/reply-drafts/${draft_id}/edit`;
		await send(url, 200, {
			subject: "Plan",
			body: before,
			version: 1,
			idempotency_key: randomUUID(),
		});
		await send(url, 200, {
			subject: "Plan",
			body: after,
			version: 2,
			idempotency_key: randomUUID(),
			rewrite_id: null,
		});
		await send(url, 200, {
			subject: "Plan",
			body: "short",
			version: 3,
			idempotency_key: randomUUID(),
			rewrite_id: randomUUID(),
		});
		assert.deepEqual(
			(
				await db.query(
					"select signal from doc_preference_signal where source_action_id like $1",
					[`reply/${draft_id}/%`],
				)
			).rows,
			expected ? [{ signal: expected }] : [],
		);
	}
});

test("email rewrites require both capabilities, a ready Mac and a separate receipt contract", async () => {
	const route = "/email-rewrites";
	const credential = await issue(owner);
	const body = {
		...(await input()),
		instruction: "A  B\n" + "😀".repeat(3995),
		target: { kind: "local", editor_id: randomUUID() },
	};
	const id = body.idempotency_key;
	for (const instruction of [body.instruction + "a", " ", "\ud800", "\0"])
		assert.equal((await request(route, { ...body, instruction })).status, 400);
	const saved = { kind: "doc_email", draft_id: randomUUID(), version: 1 };
	assert.equal((await request(route, { ...body, target: saved })).status, 404);
	for (const target of [
		{ ...saved, recipients: [] },
		{
			kind: "daily",
			enrollment_id: randomUUID(),
			preview_fingerprint: "a".repeat(64),
		},
		{ kind: "proposal", editor_id: randomUUID() },
	])
		assert.equal((await request(route, { ...body, target })).status, 400);
	assert.equal((await request(path, body)).status, 400);
	const post = await request(route, body);
	assert.equal(post.status, 202);
	assert.deepEqual(await post.json(), { id });
	assert.equal((await request(route, body)).status, 202);
	assert.equal(
		(await request(route, { ...body, instruction: "Shorter" })).status,
		409,
	);
	assert.equal((await request(path + "/" + id)).status, 404);
	assert.equal((await request(route + "/" + id + "?cover=dell")).status, 403);
	const work = "draft_rewrite, email_writing";
	assert.equal((await claim(credential)).status, 204);
	assert.equal((await claim(credential, "ready", "email_writing")).status, 204);
	assert.equal((await claim(credential, "signed_out", work)).status, 204);
	assert.equal(
		await docLinkOwnerTransaction(connectionString, owner, (tx) =>
			claimDocWork(tx, owner, "backup"),
		),
		null,
	);
	const legacy = {
		...body,
		instruction: "Shorter",
		idempotency_key: randomUUID(),
	};
	assert.equal((await request(path, legacy)).status, 202);
	assert.equal(
		(await request(route + "/" + legacy.idempotency_key)).status,
		404,
	);
	assert.ok(!(await request(route, legacy)).ok);
	const old = await (await claim(credential)).json<{ claim_id: string }>();
	await complete(credential, { kind, claim_id: old.claim_id, outcome });
	const response = await claim(credential, "ready", work);
	assert.equal(response.status, 200);
	const { claim_id, writing } = await response.json<WritingClaim>();
	assert.equal(writing.instruction, body.instruction);
	assert.deepEqual(writing.facts.thread, []);
	assert.deepEqual(writing.style, { profile: null, examples: [] });
	await db.query(
		"update doc_draft_rewrite set claim_until=now() where state='working'",
	);
	assert.equal(
		(await complete(credential, { kind, claim_id, outcome })).status,
		404,
	);
	assert.deepEqual(await (await request(route + "/" + id)).json(), {
		state: "failed",
	});
});
test("an explicit proposal rewrite needs the author's unconfirmed reply", async () => {
	const body = {
		...edited,
		idempotency_key: randomUUID(),
		target: { kind: "proposal", turn_id: randomUUID() },
		instruction: "Warmer",
	};
	assert.equal((await request("/email-rewrites", body)).status, 404);
	assert.equal((await request(path, body)).status, 400);
});
