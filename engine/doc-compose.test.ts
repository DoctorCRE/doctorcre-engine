import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type {
	ComposeClaim,
	Reserved,
	WritingClaim,
} from "../shared/doc-writing.ts";
import { saveKnowledgeDraftConfirmation } from "./doc-knowledge-draft.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { docLinkPromptBoundary } from "./doc-prompt.ts";
import { claimDocWork } from "./doc-queue.ts";
import { withDocTools } from "./doc-tool-session.ts";
import { approveOnSharedMail } from "./test-copy.ts";
import {
	complete,
	connectionString,
	db,
	docClientRequest,
	docPartnerCc,
	fixtureReplyReview,
	issue,
	mac,
	other,
	owner,
	replyEmail,
	sharedDeal,
	storeJobDraft,
} from "./test-doc.ts";

const path = "/email-compositions";
const send = docClientRequest();
const copy = { subject: "Plan", body: "Would Thursday work?\n\nExample One" };
const work = "draft_rewrite, email_writing, email_composition";
function poll(token: string, accepted = work) {
	return mac.request(
		"/claim",
		{
			method: "POST",
			headers: {
				Authorization: "Bearer " + token,
				"Doc-Link-Work": accepted,
				"Doc-Link-Backend": "claude",
				"Doc-Link-Prompt-Boundary": docLinkPromptBoundary,
			},
			body: JSON.stringify({
				providers: [
					{
						provider: "claude",
						readiness: "ready",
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

async function inbound(conversation = randomUUID(), covered = true) {
	const id = await replyEmail(conversation);
	await db.query(
		`with stamp as (select set_config('engine.job','old_system',true)),
 m as (update email set authored=body, history='' from stamp where activity_id=$1)
 insert into email_recipient select $1,ord-1,address,case when ord=1 then 'to' else 'cc' end from stamp,unnest($2::text[]) with ordinality r(address,ord)`,
		[id, ["mailbox-owner@example.test", ...(covered ? [docPartnerCc] : [])]],
	);
	await fixtureReplyReview(id);
	return {
		id,
		conversation,
		request: {
			target: { kind: "email", id, workflow: "email_reply" },
			instruction: "Ask about Thursday.",
			idempotency_key: randomUUID(),
		},
	};
}

async function reserve(source?: Awaited<ReturnType<typeof inbound>>) {
	const mail = source ?? (await inbound());
	const response = await send(path, mail.request);
	assert.equal(response.status, 202, await response.clone().text());
	const { conversation_id, turn } = await response.json<Reserved>();
	assert.equal(turn.state, "queued");
	assert.doesNotMatch(JSON.stringify(turn), /email_workbench/);
	const token = await issue(owner);
	return {
		...mail,
		token,
		turn,
		detail: () => send("/conversations/" + conversation_id),
		confirm: (edits: typeof copy & { rewrite_id?: string } = copy) =>
			send("/turns/" + turn.id + "/confirmation", {
				idempotency_key: randomUUID(),
				edits,
			}),
	};
}

async function started(job: Awaited<ReturnType<typeof reserve>>) {
	const response = await poll(job.token);
	assert.equal(response.status, 200, await response.clone().text());
	const claim = await response.json<ComposeClaim>();
	assert.deepEqual(Object.keys(claim).sort(), [
		"claim_id",
		"claim_until",
		"kind",
		"run_with",
		"writing",
	]);
	assert.equal(claim.writing.mode, "reply");
	assert.equal(claim.writing.current, null);
	const { claim_id } = claim;
	const finish = (answer: object) =>
		complete(job.token, {
			kind: "answered",
			claim_id,
			provider: "claude",
			answer,
		});
	assert.equal((await finish(copy)).status, 422);
	assert.equal(
		(await complete(job.token, { kind: "started", claim_id })).status,
		204,
	);
	return { claim, finish };
}

test("first reply needs an exact review, private owner and isolated Link before confirmation", async () => {
	const mail = await inbound();
	const { id, request } = mail;
	for (const extra of [
		{ context: {} },
		{ conversation_id: randomUUID() },
		{ files: [] },
		{ target: { ...request.target, workflow: "new" } },
		{ target: { kind: "deal", id, recipient: "reader@example.test" } },
		{ instruction: " " },
		{ instruction: "😀".repeat(4001) },
	])
		assert.equal((await send(path, { ...request, ...extra })).status, 400);
	assert.equal((await send(path + "?cover=dell", request)).status, 403);
	assert.equal(
		(
			await send(path, {
				...request,
				target: { ...request.target, id: await replyEmail(null, other) },
			})
		).status,
		404,
	);
	assert.equal(
		(
			await send(path, {
				...request,
				target: { ...request.target, id: await replyEmail() },
			})
		).status,
		404,
	);
	const offered = await send(path + "/" + id);
	assert.equal(offered.status, 200);
	assert.deepEqual(await offered.json(), {
		sender: "sender@example.test",
		cc: docPartnerCc,
		ask: "When can you meet?",
		draft_id: null,
	});
	const job = await reserve(mail);
	assert.equal(
		(await send(path, { ...request, instruction: "Warmer" })).status,
		409,
	);
	assert.equal(
		(await poll(job.token, "draft_rewrite, email_writing")).status,
		204,
	);
	for (const runner of ["backup", "mac", "backup_mail"] as const)
		assert.equal(
			await docLinkOwnerTransaction(connectionString, owner, (tx) =>
				claimDocWork(tx, owner, runner),
			),
			null,
		);
	const { finish, claim } = await started(job);
	assert.equal(
		await docLinkOwnerTransaction(connectionString, owner, (tx) =>
			withDocTools(
				tx,
				owner,
				claim.claim_id,
				connectionString,
				"local",
				async () => true,
			),
		),
		undefined,
	);
	assert.equal((await finish({ ...copy, proposal: {} })).status, 422);
	assert.equal(
		(await finish({ ...copy, body: "Signed by another sender" })).status,
		422,
	);
	const ok = await finish(copy);
	assert.equal(ok.status, 204, await ok.text());
	const replay = await send(path, request);
	assert.equal(replay.status, 200);
	const detail = await (await job.detail()).json<{
		conversation: { title: string };
		turns: {
			answer: { proposal: { target: { ref: { id: string } }; body: string } };
		}[];
	}>();
	assert.equal(detail.conversation.title, "Reply draft");
	const proposal = detail.turns[0]?.answer.proposal;
	assert.equal(proposal?.body, copy.body);
	assert.equal(proposal?.target.ref.id, id);
	assert.equal((await db.query("select from reply_draft")).rowCount, 0);
	const polish = {
		...copy,
		instruction: "Warmer",
		idempotency_key: randomUUID(),
		target: { kind: "proposal", turn_id: job.turn.id },
	};
	assert.equal(
		(await docClientRequest("dell")("/email-rewrites", polish)).status,
		404,
	);
	assert.equal((await send("/email-rewrites", polish)).status, 202);
	const rewrite = await (await poll(job.token)).json<WritingClaim>();
	assert.deepEqual(
		rewrite.writing.facts.thread.map((m) => m.text),
		["When can you meet?"],
	);
	const edits = {
		subject: "Tour",
		body: "Could we meet Thursday?\n\nExample One",
	};
	assert.equal(
		(
			await complete(job.token, {
				kind: "draft_rewrite",
				claim_id: rewrite.claim_id,
				outcome: { kind: "answered", result: edits },
			})
		).status,
		204,
	);
	const saved = await job.confirm({
		...edits,
		rewrite_id: polish.idempotency_key,
	});
	assert.equal(saved.status, 200, await saved.clone().text());
	assert.equal(
		(await saved.json<{ result: { existing: boolean } }>()).result.existing,
		false,
	);
	assert.deepEqual(
		(
			await db.query(
				"select subject,body,status,confirmed_doc_turn_id from reply_draft",
			)
		).rows,
		[{ ...edits, status: "pending", confirmed_doc_turn_id: job.turn.id }],
	);
	assert.equal(
		(await send("/email-rewrites/" + polish.idempotency_key)).status,
		409,
	);
	const draft = (
		await db.query(
			"select id from reply_draft where confirmed_doc_turn_id=$1",
			[job.turn.id],
		)
	).rows[0].id;
	assert.equal(
		(await (await send(path + "/" + id)).json<{ draft_id: string }>()).draft_id,
		draft,
	);
	try {
		const approved = await send("/reply-drafts/" + draft + "/submission", {
			idempotency_key: randomUUID(),
			version: 1,
			to: "sender@example.test",
			cc: docPartnerCc,
			...edits,
			document_ids: [],
			delivery_contract: "managed",
		});
		assert.equal(approved.status, 200, await approved.text());
		assert.deepEqual(
			(
				await db.query(
					"select status,to_address,cc_address from reply_draft where id=$1",
					[draft],
				)
			).rows,
			[
				{
					status: "approved",
					to_address: "sender@example.test",
					cc_address: docPartnerCc,
				},
			],
		);
	} finally {
		await db.query(
			"with stamp as (select set_config('engine.job','old_system',true)) delete from reply_draft_release using stamp where draft_id=$1",
			[draft],
		);
	}
});

test("Home shows a confirmed first reply immediately and holds a background draft", async (t) => {
	const job = await reserve();
	assert.equal((await (await started(job)).finish(copy)).status, 204);
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	const background = await storeJobDraft((await inbound()).id);
	const saved = await job.confirm();
	assert.equal(saved.status, 200, await saved.clone().text());
	const { result } = await saved.json<{
		result: { id: string; existing: boolean };
	}>();
	assert.equal(result.existing, false);
	const dashboard = await send(
		"/home/inbox?view=dashboard&contract=home-inbox.v6",
	);
	assert.equal(dashboard.status, 200, await dashboard.clone().text());
	const { inbox } = await dashboard.json<{
		inbox: { items: { reply_draft_id?: string }[] };
	}>();
	const drafts = inbox.items.map((item) => item.reply_draft_id);
	assert.ok(drafts.includes(result.id));
	assert.ok(!drafts.includes(background));
});

test("a pending reply wins a confirmation race without saving edits", async () => {
	const job = await reserve();
	assert.equal((await (await started(job)).finish(copy)).status, 204);
	const id = await storeJobDraft(job.id);
	const response = await job.confirm();
	assert.equal(response.status, 200, await response.clone().text());
	const { result } = await response.json<{
		result: { id: string; existing: boolean };
	}>();
	assert.equal(result.id, id);
	assert.equal(result.existing, true);
	assert.deepEqual((await db.query("select body from reply_draft")).rows, [
		{ body: "The job's reply." },
	]);
});
test("clarification and cancelled work never create a reply", async () => {
	const job = await reserve();
	assert.equal(
		(await (await started(job)).finish({ need: "time" })).status,
		204,
	);
	assert.match(await (await job.detail()).text(), /What time/);
	const pending = await reserve();
	assert.ok((await send("/turns/" + pending.turn.id + "/cancel", {})).ok);
	assert.equal((await poll(pending.token)).status, 204);
	assert.equal((await db.query("select from reply_draft")).rowCount, 0);
});
test("a newer inbound invalidates writing and confirmation", async () => {
	const job = await reserve();
	const { finish } = await started(job);
	await inbound(job.conversation);
	assert.equal((await finish(copy)).status, 409);
	const next = await reserve();
	assert.equal((await (await started(next)).finish(copy)).status, 204);
	await inbound(next.conversation);
	assert.equal((await next.confirm()).status, 409);
});

test("the reader cannot use a missing CC, revoked mailbox or superseded review", async () => {
	const unsafe = await inbound(randomUUID(), false);
	const question = await send(path, unsafe.request);
	assert.equal(question.status, 202);
	assert.match(await question.text(), /clarification/);
	const source = await inbound();
	assert.equal(
		(await docClientRequest("dell")(path + "/" + source.id)).status,
		404,
	);
	const job = await reserve(source);
	const { finish } = await started(job);
	await db.query(
		`with stamp as(select set_config('engine.job','old_system',true)) delete from email_mailbox using stamp where activity_id=$1`,
		[job.id],
	);
	assert.equal((await finish(copy)).status, 404);
	assert.equal((await send(path + "/" + job.id)).status, 404);
});

test("a linked playbook is cited outside the writer and changing its applicability invalidates the proposal", async () => {
	const source = await inbound();
	const deal_id = (await sharedDeal()).ref.id;
	await db.query(`begin; set local engine.job = 'old_system';
 insert into knowledge_topic values ('email_reply','Email reply') on conflict do nothing;
 insert into activity_about(activity_id,deal_id) values('${source.id}','${deal_id}');commit;`);
	const book = await docLinkOwnerTransaction(connectionString, owner, (tx) =>
		saveKnowledgeDraftConfirmation(
			tx,
			{
				kind: "knowledge_draft",
				knowledge_kind: "playbook",
				revision: { title: "Private playbook", notes: "Private instructions." },
				topics: ["email_reply"],
				scopes: [{ deal_id }],
				sources: [{ locator: "Synthetic handbook", observed_on: "2025-09-14" }],
			},
			"approve_live",
			undefined,
		),
	);
	const job = await reserve(source);
	const { claim, finish } = await started(job);
	assert.doesNotMatch(JSON.stringify(claim), /Private|handbook|deal:/);
	const done = await finish(copy);
	assert.equal(done.status, 204, await done.text());
	const detail = await (await job.detail()).text();
	assert.ok(detail.includes(book.item_id));
	await db.query(
		`with stamp as(select set_config('engine.job','old_system',true)) delete from activity_about using stamp where activity_id=$1 and deal_id=$2`,
		[job.id, deal_id],
	);
	assert.equal((await job.confirm()).status, 409);
});

test("private playbook evidence revoked during writing never becomes a usable proposal", async () => {
	const source = await inbound();
	const deal_id = (await sharedDeal()).ref.id;
	const foreign = await replyEmail(null, other);
	await db.query(
		"begin; set local engine.job='old_system'; insert into knowledge_topic values ('email_reply','Email reply') on conflict do nothing; insert into activity_about(activity_id,deal_id) values('" +
			source.id +
			"','" +
			deal_id +
			"');commit;",
	);
	const { job, finish } = await approveOnSharedMail(db, foreign, async () => {
		await docLinkOwnerTransaction(connectionString, owner, (tx) =>
			saveKnowledgeDraftConfirmation(
				tx,
				{
					kind: "knowledge_draft",
					knowledge_kind: "playbook",
					revision: {
						title: "Restricted plan",
						notes: "Private instructions.",
					},
					topics: ["email_reply"],
					scopes: [{ deal_id }],
					sources: [{ activity_id: foreign }],
				},
				"approve_live",
				undefined,
			),
		);
		const job = await reserve(source);
		const { claim, finish } = await started(job);
		assert.doesNotMatch(JSON.stringify(claim), /Restricted|Private/);
		return { job, finish };
	});
	const response = await finish(copy);
	assert.ok([404, 409, 422].includes(response.status), String(response.status));
	assert.doesNotMatch(
		await (await job.detail()).text(),
		/Restricted|Private|Would Thursday work/,
	);
	assert.equal((await db.query("select from reply_draft")).rowCount, 0);
});
