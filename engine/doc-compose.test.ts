import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type {
	ComposeClaim,
	Reserved,
	WritingClaim,
} from "../shared/doc-writing.ts";
import { recordEmail } from "./activity/next-record.ts";
import { saveKnowledgeDraftConfirmation } from "./doc-knowledge-draft.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { docLinkPromptBoundary } from "./doc-prompt.ts";
import { claimDocWork } from "./doc-queue.ts";
import { withDocTools } from "./doc-tool-session.ts";
import { nextTransaction } from "./next-connection.ts";
import { stampNextSave } from "./next-save.ts";
import { answeredDraftReason } from "./reply-dismissal.ts";
import { approveOnSharedMail } from "./test-copy.ts";
import {
	complete,
	connectionString,
	db,
	docClientRequest,
	docPartnerCc,
	exampleLead,
	fixtureReplyReview,
	issue,
	mac,
	other,
	owner,
	replyEmail,
	setDocPartnerCc,
	sharedDeal,
	storeJobDraft,
} from "./test-doc.ts";
import { blockedBy } from "./test-lock.ts";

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
		{ target: { kind: "deal", id, recipient: "invalid" } },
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
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into user_preference (user_id, time_zone, sweep_holds_enabled)
		select $1, 'America/Chicago', true from stamp
		on conflict (user_id) do update set sweep_holds_enabled = true`,
		[owner],
	);
	t.after(async () => {
		await db.query(
			`with stamp as (select set_config('engine.job', 'old_system', true))
			update user_preference set sweep_holds_enabled = false from stamp where user_id = $1`,
			[owner],
		);
	});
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
test("a confirmation and the capture of the partner's own reply both save on one conversation", async () => {
	const job = await reserve();
	assert.equal((await (await started(job)).finish(copy)).status, 204);
	await db.query("begin");
	let confirming: Promise<Response>;
	let capturing: Promise<unknown>;
	try {
		await db.query("select lock_reply_review_conversation($1)", [
			job.conversation,
		]);
		confirming = Promise.resolve(job.confirm());
		const confirmation = await blockedBy(db, confirming);
		assert.ok(confirmation);
		capturing = nextTransaction(connectionString, "save", async (tx) => {
			await stampNextSave(tx, { job: "mail_capture", for_user: "joe" });
			return recordEmail(
				tx,
				{
					kind: "email",
					happened_at: new Date(Date.now() + 60_000).toISOString(),
					summary: null,
					from_party_id: null,
					reached: null,
				},
				[{ party_id: owner }],
				{
					message_id: randomUUID(),
					conversation_id: job.conversation,
					sender: "mailbox-owner@example.test",
					sender_name: null,
					recipients: [{ address: "sender@example.test", kind: "to" }],
					subject: "Re: Plan",
					body: "Thursday works.",
				},
			);
		});
		assert.ok(await blockedBy(db, capturing, confirmation));
	} finally {
		await db.query("commit");
	}
	const [confirmed, captured] = await Promise.allSettled([
		confirming,
		capturing,
	]);
	assert.equal(captured.status, "fulfilled", JSON.stringify(captured));
	assert.ok(confirmed.status === "fulfilled");
	assert.equal(confirmed.value.status, 200);
	assert.deepEqual(
		(await db.query("select status, dismiss_reason from reply_draft")).rows,
		[{ status: "dismissed", dismiss_reason: answeredDraftReason }],
	);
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

test("a linked playbook reaches the writer as bounded guidance and changing its applicability invalidates the proposal", async () => {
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
	assert.deepEqual(claim.writing.guidance, [
		{ title: "Private playbook", notes: "Private instructions." },
	]);
	assert.doesNotMatch(JSON.stringify(claim), /handbook|deal:/);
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
		assert.deepEqual(claim.writing.guidance, [
			{ title: "Restricted plan", notes: "Private instructions." },
		]);
		assert.doesNotMatch(JSON.stringify(claim), /foreign|deal:/);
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

async function addressBook(kind: "deal" | "lead" | "vendor") {
	const person = randomUUID();
	const id =
		kind === "deal"
			? (await sharedDeal()).ref.id
			: kind === "lead"
				? (await exampleLead("Sample Reader", "person")).ref.id
				: randomUUID();
	const contact = kind === "lead" ? id : person;
	const recipient = contact + "@example.test";
	await db.query(`begin; set local engine.job='old_system';
 insert into role(slug,label) values ('client_contact','Client contact'), ('vendor','Vendor') on conflict do nothing;
 ${kind === "lead" ? "" : `insert into party(id,kind,name) values ('${person}','person','Sample Reader');`}
 ${kind === "deal" ? `insert into deal_party(deal_id,party_id,role) values ('${id}','${person}','client_contact');` : ""}
 ${
		kind === "vendor"
			? `insert into party(id,kind,name) values ('${id}','company','Example Vendor');
 insert into party_role(party_id,role) values ('${id}','vendor');
 insert into party_company(person_id,company_id) values ('${person}','${id}');`
			: ""
 }
 insert into party_email(party_id,address,label,is_primary) values ('${contact}','${recipient}','work',true);
 commit;`);
	const target = { kind, id, recipient };
	const request = {
		target,
		instruction: "Ask about Thursday.",
		idempotency_key: randomUUID(),
	};
	const get = () => send(path + "/" + kind + "/" + id + "/recipients");
	return { id, contact, recipient, target, request, get };
}

async function newJob(
	request: Awaited<ReturnType<typeof addressBook>>["request"],
) {
	const response = await send(path, request);
	assert.equal(response.status, 202, await response.clone().text());
	const { conversation_id, turn } = await response.json<Reserved>();
	const token = await issue(owner);
	const claimed = await poll(token);
	assert.equal(claimed.status, 200, await claimed.clone().text());
	const { claim_id, writing } = await claimed.json<ComposeClaim>();
	assert.equal(writing.mode, "new");
	assert.equal(writing.current, null);
	assert.deepEqual(writing.facts.thread, []);
	assert.equal(writing.facts.readers[0]?.name, "Sample Reader");
	assert.equal(
		(await complete(token, { kind: "started", claim_id })).status,
		204,
	);
	const finish = (answer: object = copy) =>
		complete(token, { kind: "answered", provider: "claude", claim_id, answer });
	return { turn, conversation_id, finish, writing, token };
}

for (const kind of ["deal", "lead", "vendor"] as const)
	test(
		"new email from a " + kind + " saves one private draft before approval",
		async () => {
			const { id, recipient, get, request, target } = await addressBook(kind);
			const offered = await get();
			assert.equal(offered.status, 200, await offered.clone().text());
			assert.deepEqual(await offered.json(), {
				cc: docPartnerCc,
				recipients: [{ address: recipient, name: "Sample Reader" }],
			});
			assert.equal(
				(await send(path, { ...request, target: { kind, id } })).status,
				400,
			);
			assert.equal(
				(
					await send(path, {
						...request,
						target: { ...target, recipient: "unknown@example.test" },
					})
				).status,
				409,
			);
			const { turn, conversation_id, finish, token } = await newJob(request);
			assert.equal(
				(await finish({ ...copy, document_ids: [randomUUID()] })).status,
				422,
			);
			const done = await finish();
			assert.equal(done.status, 204, await done.text());
			assert.equal((await send(path, request)).status, 200);
			await send("/turns/" + turn.id + "/cancel", {});
			const detail = await (
				await send("/conversations/" + conversation_id)
			).json();
			assert.partialDeepStrictEqual(detail, {
				conversation: { title: "New email" },
				turns: [
					{
						id: turn.id,
						state: "answered",
						answer: {
							proposal: {
								kind: "new_email",
								target: { ref: { kind, id } },
								recipients: [recipient],
								...copy,
							},
						},
					},
				],
			});
			const url = "/email-drafts/" + turn.id;
			assert.partialDeepStrictEqual(await (await send(url)).json(), {
				id: turn.id,
				conversation_id,
				approved: false,
				version: 1,
				recipients: [recipient],
				cc: docPartnerCc,
				attachments: [],
				...copy,
			});
			assert.equal((await docClientRequest("dell")(url)).status, 404);
			assert.equal((await db.query("select from doc_email_draft")).rowCount, 1);
			assert.equal(
				(await db.query("select from doc_skill_session")).rowCount,
				0,
			);
			assert.equal(
				(await db.query("select from reply_draft_release")).rowCount,
				0,
			);
			const polish = {
				...copy,
				idempotency_key: randomUUID(),
				instruction: "Shorter",
				target: { kind: "doc_email", draft_id: turn.id, version: 1 },
			};
			assert.equal(
				(
					await send("/email-rewrites", {
						...polish,
						recipients: ["unknown@example.test"],
					})
				).status,
				400,
			);
			const queued = await send("/email-rewrites", polish);
			assert.equal(queued.status, 202, await queued.clone().text());
			const rewrite = await (await poll(token)).json<WritingClaim>();
			assert.equal(rewrite.writing.mode, "rewrite");
			assert.equal(rewrite.writing.facts.readers[0]?.name, "Sample Reader");
			const edited = { subject: "Visit", body: "Thursday?\n\nExample One" };
			assert.equal(
				(
					await complete(token, {
						kind: "draft_rewrite",
						claim_id: rewrite.claim_id,
						outcome: { kind: "answered", result: edited },
					})
				).status,
				204,
			);
			const fields = {
				...edited,
				recipients: [recipient],
				rewrite_id: polish.idempotency_key,
			};
			assert.equal(
				(
					await send(url + "/edit", {
						...fields,
						idempotency_key: randomUUID(),
						version: 1,
					})
				).status,
				200,
			);
			assert.equal(
				(
					await send("/email-rewrites", {
						...polish,
						idempotency_key: randomUUID(),
					})
				).status,
				409,
			);
			const approve = {
				...edited,
				recipients: [recipient],
				idempotency_key: randomUUID(),
				version: 2,
				cc: docPartnerCc,
			};
			assert.equal((await send(url + "/approval", approve)).status, 200);
			assert.equal((await send(url + "/approval", approve)).status, 200);
			assert.partialDeepStrictEqual(
				(await db.query("select manifest from reply_draft_release")).rows,
				[
					{
						manifest: {
							...edited,
							to: recipient,
							cc: docPartnerCc,
							attachments: [],
						},
					},
				],
			);
		},
	);

test("a shared address hold removes only the held choice and blocks approval without losing edits", async () => {
	const { id, request, get, recipient } = await addressBook("deal");
	const second = randomUUID();
	const alias = randomUUID();
	const email = second + "@example.test";
	await db.query(`begin; set local engine.job='old_system';
 insert into party(id,kind,name) values ('${second}','person','Second Reader'),('${alias}','person','Shared Reader');
 insert into deal_party(deal_id,party_id,role) values ('${id}','${second}','client_contact');
 insert into party_email(party_id,address,label) values ('${alias}','${recipient}','work'),('${second}','${email}','work');commit`);
	const choices = await (await get()).json<{ recipients: object[] }>();
	assert.equal(choices.recipients.length, 2);
	const { turn, finish } = await newJob(request);
	assert.equal((await finish()).status, 204);
	await db.query(
		`begin; set local engine.job='old_system'; insert into do_not_contact(party_id,reason) values ('${alias}','Example hold');commit`,
	);
	assert.deepEqual(await (await get()).json(), {
		cc: docPartnerCc,
		recipients: [{ name: "Second Reader", address: email }],
	});
	assert.equal((await send(path, request)).status, 409);
	const url = "/email-drafts/" + turn.id;
	const fields = {
		...copy,
		idempotency_key: randomUUID(),
		version: 1,
		recipients: [recipient],
	};
	assert.equal(
		(await send(url + "/approval", { ...fields, cc: docPartnerCc })).status,
		409,
	);
	const polish = {
		...copy,
		idempotency_key: randomUUID(),
		target: { kind: "doc_email", draft_id: turn.id, version: 1 },
		instruction: "Shorter",
	};
	assert.equal((await send("/email-rewrites", polish)).status, 409);
	assert.equal(
		(await send(url + "/edit", { ...fields, recipients: [email] })).status,
		200,
	);
	assert.equal(
		(
			await send("/email-rewrites", {
				...polish,
				target: { ...polish.target, version: 2 },
			})
		).status,
		202,
	);
	assert.equal((await db.query("select from reply_draft_release")).rowCount, 0);
});

for (const change of [
	"cc",
	"party",
	"version",
	"style",
	"inactive",
	"template",
] as const)
	test("new email rechecks " + change + " before saving", async () => {
		const { id, request } = await addressBook(
			change === "inactive" ? "lead" : "deal",
		);
		if (change === "style")
			await db.query(
				"insert into doc_voice_house(kind,audience,purpose,sample) values ('example','client','first','Example style')",
			);
		if (change === "template") request.instruction = "Ask about cash deal cya.";
		const { finish, writing } = await newJob(request);
		try {
			if (change === "cc") await setDocPartnerCc("changed@example.test");
			if (change === "party")
				await db.query(
					`begin;set local engine.job='old_system'; delete from deal_party where deal_id='${id}';commit`,
				);
			if (change === "version")
				await db.query(
					`begin;set local engine.job='old_system';update deal set name=id::text||' revised' where id='${id}';commit`,
				);
			if (change === "inactive")
				await db.query(
					`begin;set local engine.user_id='${owner}';insert into stage(role,slug,label) values ('lead','closed_won','Won') on conflict do nothing;update party_role set stage='closed_won' where party_id='${id}';commit`,
				);
			if (change === "style") {
				assert.deepEqual(writing.style.examples, ["Example style"]);
				await db.query("delete from doc_voice_house");
			}
			if (change === "template")
				await db.query(`begin;set local engine.job='old_system';
 insert into email_template_variant(template_key,source_file) values ('closing_documents','Test.emltpl');
 insert into knowledge_concept_synonym(concept,alias) values ('cash_deal_cya','cash deal cya') on conflict do nothing;
 insert into knowledge_concept_link(concept,email_template_key,enforcement) values ('cash_deal_cya','closing_documents','mandatory_template');commit`);
			const response = await finish();
			assert.ok(
				[404, 409, 422].includes(response.status),
				await response.text(),
			);
			assert.equal((await db.query("select from doc_email_draft")).rowCount, 0);
		} finally {
			if (change === "cc") await setDocPartnerCc(docPartnerCc);
		}
	});

test("removed party before claim never reaches the writer", async () => {
	const { id, request } = await addressBook("deal");
	assert.equal((await send(path, request)).status, 202);
	await db.query(
		`begin;set local engine.job='old_system';delete from deal_party where deal_id='${id}';commit`,
	);
	assert.equal((await poll(await issue(owner))).status, 204);
	assert.equal((await db.query("select from doc_email_draft")).rowCount, 0);
});

for (const kind of ["deal", "lead"] as const)
	test(
		"new email stops after " +
			(kind === "deal" ? "closing a deal" : "archiving a lead"),
		async () => {
			const { id, request, get, recipient } = await addressBook(kind);
			const { turn, finish } = await newJob(request);
			assert.equal((await finish()).status, 204);
			await db.query(
				kind === "deal"
					? `begin; set local engine.job='old_system';
					insert into phase values ('closed','Closed') on conflict do nothing;
					insert into deal_phase_change(deal_id,phase,happened_at) values ('${id}','closed',now());
					commit`
					: `begin; set local engine.user_id='${owner}';
					insert into stage(role,slug,label) values ('lead','archived','Archived') on conflict do nothing;
					insert into lead_stage_move(party_id,from_stage,to_stage,strength,reason,changed_at)
						values ('${id}','qualified','archived','weak','Example archive',now());
					commit`,
			);
			const offer = await get();
			const replay = await send(path, request);
			const approval = await send("/email-drafts/" + turn.id + "/approval", {
				...copy,
				idempotency_key: randomUUID(),
				version: 1,
				recipients: [recipient],
				cc: docPartnerCc,
			});
			assert.equal(offer.status, 200);
			assert.deepEqual(await offer.json(), {
				cc: docPartnerCc,
				recipients: [],
			});
			assert.equal(replay.status, 409);
			assert.equal(approval.status, 409);
		},
	);

test("a lead closed after drafting cannot be approved", async () => {
	const { id, request, recipient } = await addressBook("lead");
	const { turn, finish } = await newJob(request);
	assert.equal((await finish()).status, 204);
	await db.query(
		`begin;set local engine.user_id='${owner}';insert into stage(role,slug,label) values ('lead','closed_won','Won') on conflict do nothing;update party_role set stage='closed_won' where party_id='${id}';commit`,
	);
	assert.equal(
		(
			await send("/email-drafts/" + turn.id + "/approval", {
				...copy,
				idempotency_key: randomUUID(),
				version: 1,
				recipients: [recipient],
				cc: docPartnerCc,
			})
		).status,
		409,
	);
});

test("new email receives top 5 ranked knowledge items and succeeds with tied playbooks and stale items", async () => {
	const { id, request } = await addressBook("deal");
	await db.query(
		"begin; set local engine.job = 'old_system'; insert into knowledge_topic values ('deal_follow_up', 'Deal follow-up') on conflict do nothing; commit;",
	);
	const created: string[] = [];
	const addItem = async (
		kind: "playbook" | "procedure" | "company_rule",
		title: string,
		notes: string,
		opts: { checkedDaysAgo?: number; dealScope?: boolean } = {},
	) => {
		const itemId = randomUUID();
		await db.query("begin");
		try {
			await db.query("select set_config('engine.user_id', $1, true)", [owner]);
			await db.query("insert into knowledge_item (id, kind) values ($1, $2)", [
				itemId,
				kind,
			]);
			await db.query(
				"insert into knowledge_revision (item_id, title, notes) values ($1, $2, $3)",
				[itemId, title, notes],
			);
			await db.query(
				"insert into knowledge_revision_topic (item_id, version, topic) values ($1, 1, 'deal_follow_up')",
				[itemId],
			);
			await db.query(
				"insert into knowledge_source (item_id, version, locator) values ($1, 1, 'Example handbook')",
				[itemId],
			);
			if (opts.dealScope) {
				await db.query(
					"insert into knowledge_scope (item_id, version, deal_id) values ($1, 1, $2)",
					[itemId, id],
				);
			}
			await db.query(
				"select decide_knowledge_revision($1, 1, 'draft', 'proposed')",
				[itemId],
			);
			await db.query(
				`select decide_knowledge_revision($1, 1, 'proposed', 'approved',
					knowledge_business_day() - $2::int, knowledge_business_day() - $2::int)`,
				[itemId, opts.checkedDaysAgo ?? 0],
			);
			await db.query("commit");
			created.push(itemId);
		} catch (error) {
			await db.query("rollback");
			throw error;
		}
	};
	try {
		await addItem("playbook", "Stale deal playbook", "Dropped stale.", {
			checkedDaysAgo: 400,
			dealScope: true,
		});
		await addItem("playbook", "Older follow-up playbook", "Older playbook.");
		await addItem(
			"playbook",
			"Newer follow-up playbook",
			"Use concise bullets.",
		);
		await addItem("company_rule", "Deal follow-up rule", "Mention Thursday.", {
			dealScope: true,
		});
		for (let i = 1; i <= 10; i++) {
			await addItem("procedure", `Follow-up procedure ${i}`, `Note ${i}.`);
		}
		const { writing, finish } = await newJob(request);
		assert.equal(writing.guidance?.length, 5);
		assert.equal(writing.guidance?.[0]?.title, "Deal follow-up rule");
		assert.equal(writing.guidance?.[1]?.title, "Newer follow-up playbook");
		assert.ok(
			!writing.guidance?.some(
				(g) =>
					g.title === "Stale deal playbook" ||
					g.title === "Older follow-up playbook",
			),
		);
		assert.equal((await finish()).status, 204);
	} finally {
		for (const itemId of created) {
			await db.query("begin");
			await db.query("select set_config('engine.user_id', $1, true)", [owner]);
			await db.query(
				"insert into knowledge_revision (item_id, title, notes) values ($1, 'Retired', 'Retired.')",
				[itemId],
			);
			await db.query(
				"insert into knowledge_revision_topic (item_id, version, topic) values ($1, 2, 'deal_follow_up')",
				[itemId],
			);
			await db.query(
				"insert into knowledge_source (item_id, version, locator) values ($1, 2, 'Example handbook')",
				[itemId],
			);
			await db.query(
				"insert into knowledge_scope (item_id, version, deal_id) select item_id, 2, deal_id from knowledge_scope where item_id = $1 and version = 1",
				[itemId],
			);
			await db.query(
				"select decide_knowledge_revision($1, 2, 'draft', 'proposed')",
				[itemId],
			);
			await db.query(
				"select decide_knowledge_revision($1, 2, 'proposed', 'retired', knowledge_business_day(), knowledge_business_day())",
				[itemId],
			);
			await db.query("commit");
		}
	}
});
