import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import { sql } from "kysely";
import type { AttachmentEnv } from "./attachments.ts";
import type { ValidateDealSource } from "./doc-deal-contract.ts";
import { readDealDigest } from "./doc-deal-contract.ts";
import { prepareDealEmail, withDealMailValidation } from "./doc-deal-mail.ts";
import {
	claimRewrite,
	draftRewriteRoutes,
	finishRewrite,
} from "./doc-draft-rewrites.ts";
import { changeDocEmail } from "./doc-email.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { nextTransaction } from "./next-connection.ts";
import { userStamp } from "./next-door.ts";
import { stampNextSave } from "./next-save.ts";
import { storeReplyDraft } from "./reply-drafts.ts";
import type { ReplySenderBindings } from "./reply-sender.ts";
import { sortedHash } from "./save.ts";
import { doorTest } from "./test-door.ts";
import { exampleReplySender } from "./test-worker.ts";

const { db, setup, cleanup, readerUrl, request, save, writerUrl } = doorTest();
const owner = randomUUID();
const other = randomUUID();
const broker = randomUUID();
const client = randomUUID();
const company = randomUUID();
const brokerAddress = "broker@example.test";
const clientAddress = "client@example.test";
const cc = "partner@example.test";
const job = { job: "mail_capture", for_user: "owner" };
const partner = { user: "owner" };
const clientWords = {
	subject: "Proposed rent",
	body: "The proposal is 32 per square foot per year.",
};
const brokerWords = {
	subject: "Re: Proposed rent",
	body: "Please leave room for a counteroffer.",
};
const asOwner = <T>(run: Parameters<typeof docLinkOwnerTransaction<T>>[2]) =>
	docLinkOwnerTransaction(writerUrl, owner, run);
const post = (actor: Parameters<typeof save>[0], path: string, body: object) =>
	save(actor, path, { idempotency_key: randomUUID(), ...body });

const doc = new Hono<AttachmentEnv & { Bindings: ReplySenderBindings }>();
doc.use("*", async (c, next) => {
	c.set("partner", { slug: "owner", display: "Example Partner" });
	await next();
});
doc.route("/", draftRewriteRoutes);
doc.post("/email-drafts/:id/approval", userStamp, changeDocEmail("approve"));
async function postDoc(path: string, args: object) {
	const response = await doc.request(
		path,
		{
			method: "POST",
			body: JSON.stringify({ idempotency_key: randomUUID(), ...args }),
		},
		{
			DATABASE_WRITER: { connectionString: writerUrl },
			DATABASE: { connectionString: readerUrl },
			OUTLOOK_REPLY_SENDER: exampleReplySender,
		},
	);
	return [
		response.status,
		await response.json<Record<string, unknown>>(),
	] as const;
}

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party(id,kind,name) values ('${owner}','person','Test Partner'),
			('${other}','person','Other Partner'),('${broker}','person','Test Broker'),
			('${client}','person','Test Client'),('${company}','company','Test Company');
		insert into app_user(id,slug,is_account_partner) values ('${owner}','owner',true),('${other}','other',true);
		insert into role(slug,label) values ('client_contact','Client Contact'),('listing_agent','Listing Agent') on conflict do nothing;
		insert into party_email(party_id,address,label,is_primary) values
			('${owner}','owner@example.test','work',true),('${other}','${cc}','work',true),
			('${broker}','${brokerAddress}','work',true),('${client}','${clientAddress}','work',true);
		insert into party_company(person_id,company_id) values ('${client}','${company}');
		insert into document_kind(slug,label) values ('other','Other');
		commit;`);
	await db.query("select set_config('engine.user_id',$1,false)", [owner]);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

async function inbound() {
	const deal_id = randomUUID();
	const activity_id = randomUUID();
	const document = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal(id,name,owner_user_id) values ('${deal_id}','Synthetic lease ${deal_id}','${owner}');
		insert into deal_party(deal_id,party_id,role) values ('${deal_id}','${broker}','listing_agent'),
			('${deal_id}','${client}','client_contact');
		insert into activity(id,kind,happened_at) values ('${activity_id}','email',now());
		insert into email(activity_id,message_id,conversation_id,sender,subject,body)
		values ('${activity_id}','${activity_id}','${activity_id}','${brokerAddress}','Proposed rent','We propose 32.');
		insert into email_mailbox(activity_id,user_id) values ('${activity_id}','${owner}');
		insert into activity_about(activity_id,deal_id) values ('${activity_id}','${deal_id}');
		insert into document(id,name,r2_key,deal_id,kind,content_type,sha256,bytes)
		values ('${document}','Offer.pdf','${document}','${deal_id}','other','application/pdf',repeat('a',64),100);
		insert into email_document values ('${activity_id}','${document}',now());
		set local engine.job = 'mail_capture';
		insert into doc_deal_decision(owner_user_id,activity_id,deal_id,source_session_id)
		values ('${owner}','${activity_id}','${deal_id}',null);
		commit;`);
	const digest = await asOwner((tx) =>
		readDealDigest(tx, { kind: "inbound", activity_id, deal_id }),
	);
	assert.ok(digest);
	return {
		kind: "inbound" as const,
		deal_id,
		activity_id,
		owner_user_id: owner,
		digest,
		document,
	};
}

const validate: ValidateDealSource = async (tx, source, draft) => {
	const broker = draft.kind === "reply" || source.kind !== "inbound";
	const recipient = broker ? brokerAddress : clientAddress;
	const audience = broker ? "broker" : "client";
	if (source.kind === "debrief")
		return { kind: "refused", reason: "source_changed" };
	const facts = source.kind === "inbound" ? source : { ...source, recipient };
	if (source.digest !== (await readDealDigest(tx, facts)))
		return { kind: "refused", reason: "source_changed" };
	return { kind: "current", recipient, audience };
};

async function prepareClient(source: Awaited<ReturnType<typeof inbound>>) {
	return asOwner(async (tx) => {
		const result = await prepareDealEmail(tx, source, "client", {
			recipient_party_id: client,
			recipient: clientAddress,
			...clientWords,
		});
		assert.equal(result.kind, "prepared", JSON.stringify(result));
		const {
			draft: { turn_id },
			conversation_id,
		} = result;
		await tx
			.updateTable("doc_deal_decision")
			.set({ client_turn_id: turn_id, basis_hash: source.digest })
			.where("deal_id", "=", source.deal_id)
			.execute();
		return { turn_id, conversation_id };
	});
}

async function scheduledCopy(turnId: string, recipient = clientAddress) {
	return asOwner(async (tx) => {
		const approval = randomUUID();
		await tx
			.insertInto("save_receipt")
			.values({
				idempotency_key: approval,
				verb: "doc-email-approval",
				request_hash: "fixture",
				answer: {},
				knowledge_user_id: owner,
			})
			.execute();
		const draft = await tx
			.updateTable("doc_email_draft")
			.set({ approval_id: approval, version: 2 })
			.where("id", "=", turnId)
			.returningAll()
			.executeTakeFirstOrThrow();
		const draft_id = randomUUID();
		const manifest = {
			kind: "doc_new_email",
			draft_id,
			approved_revision: 2,
			doc_email_draft_id: turnId,
			mailbox_user_id: owner,
			approval_id: approval,
			target_kind: "deal",
			target_id: draft.target_id,
			subject: draft.subject,
			body: draft.body,
			to: recipient,
			cc,
			attachments: [],
		};
		const manifest_sha256 = sortedHash(manifest);
		const scheduled = sql<string>`statement_timestamp() + interval '1 day'`;
		await tx
			.insertInto("reply_draft_release")
			.values({
				draft_id,
				approved_revision: 2,
				doc_email_draft_id: turnId,
				mailbox_user_id: owner,
				manifest,
				manifest_sha256,
				scheduled_for: scheduled,
				ready_at: scheduled,
			})
			.execute();
		await tx
			.updateTable("reply_draft_release")
			.set({ ready_at: sql<string>`statement_timestamp()` })
			.where("draft_id", "=", draft_id)
			.execute();
		return { draft_id, version: 2, manifest_sha256 };
	});
}

async function dispatchAfter(
	route: string,
	args: object,
	mutate: () => Promise<void>,
) {
	const reached = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	const dispatch = request(
		job,
		`${route}/dispatch`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				...args,
			}),
		},
		{
			OUTLOOK_REPLY_SENDER: {
				async profiles(mailbox: string) {
					reached.resolve();
					await resume.promise;
					return exampleReplySender.profiles(mailbox);
				},
			},
		},
	);
	try {
		await Promise.race([
			reached.promise,
			dispatch.then(async (response) => {
				assert.fail(
					`dispatch stopped before the fence: ${response.status} ${await response.clone().text()}`,
				);
			}),
		]);
		await mutate();
	} finally {
		resume.resolve();
	}
	return dispatch;
}

const cases = [
	"replacement PDF",
	"first contact hold",
	"company hold",
	"changed recipient",
	"unchanged",
] as const;
for (const change of cases) {
	test(`a scheduled decision copy dispatches only against the current statement snapshot: ${change}`, async () => {
		await withDealMailValidation(validate, async () => {
			const source = await inbound();
			const draft = await prepareClient(source);
			const release = await scheduledCopy(draft.turn_id);
			const route = `reply-drafts/${release.draft_id}`;
			const [claimed, claim] = await post(job, `${route}/claim`, {
				version: release.version,
			});
			assert.equal(claimed, 200, JSON.stringify(claim));
			const args = {
				version: release.version,
				claim_token: claim.claim_token,
				manifest_sha256: release.manifest_sha256,
				attempt_id: randomUUID(),
			};
			const [foreign] = await post(
				{ ...job, for_user: "other" },
				`${route}/dispatch`,
				args,
			);
			assert.ok(
				foreign === 403 || foreign === 404,
				`foreign mailbox status: ${foreign}`,
			);

			const response = await dispatchAfter(route, args, async () => {
				if (change === "replacement PDF") {
					await db.query(
						`insert into document(name,r2_key,deal_id,kind,content_type,sha256,bytes,version,supersedes_id)
						values ('New offer.pdf',$1,$2,'other','application/pdf',repeat('b',64),101,2,$3)`,
						[randomUUID(), source.deal_id, source.document],
					);
				}
				if (change === "first contact hold" || change === "company hold") {
					await db.query(
						"insert into do_not_contact(party_id,reason) values ($1,'Synthetic hold')",
						[change === "company hold" ? company : client],
					);
				}
				if (change === "changed recipient")
					await db.query(
						"delete from party_email where party_id=$1 and address=$2",
						[client, clientAddress],
					);
			});
			const result = await response.json<Record<string, unknown>>();
			const expectedGrant = change === "unchanged";
			assert.equal(
				response.status,
				expectedGrant ? 200 : 409,
				JSON.stringify(result),
			);
			assert.equal(result.granted === true, expectedGrant);
			const {
				rows: [saved],
			} = await db.query(
				`select dispatched_at, review_required_at, outcome, manifest, manifest_sha256
				from reply_draft_release where draft_id=$1`,
				[release.draft_id],
			);
			assert.equal(Boolean(saved.dispatched_at), expectedGrant);
			assert.equal(Boolean(saved.review_required_at), !expectedGrant);
			assert.equal(saved.outcome, "pending");
			assert.deepEqual(saved.manifest, claim.manifest);
			assert.equal(saved.manifest_sha256, release.manifest_sha256);
			assert.equal(saved.manifest.body, clientWords.body);
			assert.equal("sent_item_id" in result, false);
			if (expectedGrant) {
				const [status, duplicate] = await post(job, `${route}/dispatch`, args);
				assert.equal(status, 200);
				assert.equal(duplicate.granted, false);
			}
			await db.query(
				"delete from do_not_contact where party_id=any($1::uuid[])",
				[[client, company]],
			);
			await db.query(
				`insert into party_email(party_id,address,label,is_primary) values ($1,$2,'work',true) on conflict do nothing`,
				[client, clientAddress],
			);
		});
	});
}

test("broker and client drafts have separate steering inputs, versions and approval", async () => {
	await withDealMailValidation(validate, async () => {
		const source = await inbound();
		const [created, reply] = await post(job, "reply-drafts", {
			activity_id: source.activity_id,
			...brokerWords,
			evidence: "We propose 32.",
		});
		assert.equal(created, 201, JSON.stringify(reply));
		assert.equal(typeof reply.draft_id, "string");
		const draftId = String(reply.draft_id);
		const draft = await prepareClient(source);
		await asOwner((tx) =>
			tx
				.updateTable("doc_deal_decision")
				.set({ reply_id: draftId })
				.where("deal_id", "=", source.deal_id)
				.execute(),
		);
		assert.notEqual(draft.turn_id, draftId);
		for (const [kind, draft_id, words] of [
			["reply", draftId, brokerWords],
			["doc_email", draft.turn_id, clientWords],
		] as const) {
			const [status, queued] = await postDoc("/draft-rewrites", {
				target: { kind, draft_id, version: 1 },
				...words,
				instruction: "Make this concise.",
			});
			assert.equal(status, 202, JSON.stringify({ kind, queued }));
			assert.equal(typeof queued.id, "string");
			const work = await asOwner((tx) =>
				claimRewrite(
					tx,
					String(queued.id),
					{ provider: "claude", model: null, effort: null },
					readerUrl,
				),
			);
			assert.ok(work);
			assert.equal(work.body, words.body);
			assert.equal(
				await asOwner((tx) =>
					finishRewrite(
						tx,
						owner,
						work.claim_id,
						{
							kind: "answered",
							result: { ...words, body: `Review: ${words.body}` },
						},
						readerUrl,
					),
				),
				204,
			);
		}
		const [edited] = await post(partner, `reply-drafts/${draftId}/edit`, {
			version: 1,
			...brokerWords,
			body: "We may have room to negotiate.",
		});
		assert.equal(edited, 200);
		const [legacy] = await post(partner, `reply-drafts/${draftId}/submission`, {
			version: 2,
			...brokerWords,
			to: brokerAddress,
			cc,
			document_ids: [],
		});
		assert.equal(legacy, 409);
		const [blocked] = await postDoc(`/email-drafts/${draft.turn_id}/approval`, {
			version: 1,
			...clientWords,
			recipients: [brokerAddress],
			cc,
		});
		assert.equal(blocked, 409);
		const [approved, detail] = await postDoc(
			`/email-drafts/${draft.turn_id}/approval`,
			{
				version: 1,
				...clientWords,
				recipients: [clientAddress],
				cc,
			},
		);
		assert.equal(approved, 200, JSON.stringify(detail));
		const {
			rows: [brokerDraft],
		} = await db.query(
			"select status, revision, body from reply_draft where id=$1",
			[draftId],
		);
		assert.deepEqual(brokerDraft, {
			status: "pending",
			revision: 2,
			body: "We may have room to negotiate.",
		});
		const {
			rows: [clientCopy],
		} = await db.query(
			"select outcome, manifest, dispatched_at from reply_draft_release where doc_email_draft_id=$1",
			[draft.turn_id],
		);
		assert.equal(clientCopy.manifest.body, clientWords.body);
		assert.equal(clientCopy.manifest.to, clientAddress);
		assert.equal(clientCopy.outcome, "pending");
		assert.equal(clientCopy.dispatched_at, null);
		const [brokerApproved, brokerReceipt] = await post(
			partner,
			`reply-drafts/${draftId}/submission`,
			{
				version: 2,
				subject: brokerWords.subject,
				body: brokerDraft.body,
				to: brokerAddress,
				cc,
				document_ids: [],
				delivery_contract: "managed",
			},
		);
		assert.equal(brokerApproved, 200, JSON.stringify(brokerReceipt));
		assert.equal(brokerReceipt.version, 3);
		const {
			rows: [brokerCopy],
		} = await db.query(
			"select manifest, dispatched_at from reply_draft_release where draft_id=$1",
			[draftId],
		);
		assert.equal(brokerCopy.manifest.to, brokerAddress);
		assert.equal(brokerCopy.manifest.body, brokerDraft.body);
		assert.equal(brokerCopy.dispatched_at, null);
	});
});

test("a new outbound broker follow-up loses dispatch to a recipient change", async () => {
	await withDealMailValidation(validate, async () => {
		const source = await inbound();
		await db.query(
			"update email set sender='owner@example.test' where activity_id=$1",
			[source.activity_id],
		);
		await db.query(
			"insert into email_recipient(activity_id,position,address,kind) values ($1,0,$2,'to')",
			[source.activity_id, brokerAddress],
		);
		const target = `thread:${source.activity_id}` as const;
		const digest = await asOwner((tx) =>
			readDealDigest(tx, {
				kind: "nudge",
				deal_id: source.deal_id,
				target,
				recipient: brokerAddress,
			}),
		);
		assert.ok(digest);
		const reply = await nextTransaction(writerUrl, "save", async (tx) => {
			await stampNextSave(tx, { job: "follow_up_draft" });
			return storeReplyDraft(
				tx,
				{ activity_id: source.activity_id, owner_user_id: owner },
				{
					...brokerWords,
					proposed_by_job: "follow_up_draft",
					evidence: "Awaiting an answer.",
				},
			);
		});
		await db.query(
			`insert into doc_judgment_job(owner_user_id,activity_id,follow_up_deal_id,idempotency_key,kind,state,result)
			values ($1,$2,$3,$4,'follow_up_draft','answered',$5)`,
			[
				owner,
				source.activity_id,
				source.deal_id,
				randomUUID(),
				{ draft_id: reply.id, digest, recipient: brokerAddress },
			],
		);
		const route = `reply-drafts/${reply.id}`;
		const [approved, release] = await post(partner, `${route}/submission`, {
			version: 1,
			...brokerWords,
			to: brokerAddress,
			cc,
			document_ids: [],
			delivery_contract: "managed",
		});
		assert.equal(approved, 200, JSON.stringify(release));
		const [claimed, claim] = await post(job, `${route}/claim`, {
			version: release.version,
		});
		assert.equal(claimed, 200, JSON.stringify(claim));
		const response = await dispatchAfter(
			route,
			{
				version: release.version,
				claim_token: claim.claim_token,
				manifest_sha256: release.manifest_sha256,
				attempt_id: randomUUID(),
			},
			async () => {
				await db.query(
					"update email_recipient set address=$2 where activity_id=$1",
					[source.activity_id, clientAddress],
				);
			},
		);
		assert.equal(response.status, 409, await response.clone().text());
		const {
			rows: [saved],
		} = await db.query(
			"select dispatched_at, review_required_at, manifest from reply_draft_release where draft_id=$1",
			[reply.id],
		);
		assert.equal(saved.dispatched_at, null);
		assert.ok(saved.review_required_at);
		assert.deepEqual(saved.manifest, claim.manifest);
	});
});

async function scheduledNudge() {
	const source = await inbound();
	const target = `stalled:${source.deal_id}` as const;
	const brokerFields = {
		recipient_party_id: broker,
		recipient: brokerAddress,
		...brokerWords,
	};
	const digest = await asOwner((tx) =>
		readDealDigest(tx, {
			kind: "nudge",
			deal_id: source.deal_id,
			target,
			recipient: brokerAddress,
		}),
	);
	assert.ok(digest);
	const approvedSource = {
		kind: "nudge" as const,
		owner_user_id: owner,
		deal_id: source.deal_id,
		target,
		digest,
	};
	const refused = await asOwner((tx) =>
		prepareDealEmail(tx, approvedSource, "broker", brokerFields),
	);
	assert.deepEqual(refused, {
		kind: "refused",
		reason: "representation_required",
	});
	await db.query(
		"insert into document_kind(slug,label) values ('signed_representation_agreement','Signed agreement') on conflict do nothing",
	);
	await db.query(
		`insert into document(name,r2_key,deal_id,kind,content_type,sha256,bytes)
		values ('Agreement.pdf',$1,$2,'signed_representation_agreement','application/pdf',repeat('c',64),80)`,
		[randomUUID(), source.deal_id],
	);
	const { turn, nudge } = await asOwner(async (tx) => {
		const current = await readDealDigest(tx, {
			...approvedSource,
			recipient: brokerAddress,
		});
		assert.ok(current);
		const nudge = { ...approvedSource, digest: current };
		const result = await prepareDealEmail(tx, nudge, "broker", brokerFields);
		assert.equal(result.kind, "prepared", JSON.stringify(result));
		await tx
			.insertInto("doc_nudge_draft")
			.values({
				owner_user_id: owner,
				deal_id: source.deal_id,
				target,
				basis_hash: current,
				draft_turn_id: result.draft.turn_id,
			})
			.execute();
		return { turn: result.draft.turn_id, nudge };
	});
	return {
		release: await scheduledCopy(turn, brokerAddress),
		nudge,
		brokerFields,
	};
}

for (const change of [
	"paused watch",
	"quiet hours",
	"competing draft",
	"unchanged",
]) {
	test(`an approved non-mail nudge checks the dispatch snapshot: ${change}`, async (t) => {
		await withDealMailValidation(validate, async () => {
			const { release, nudge, brokerFields } = await scheduledNudge();
			const route = `reply-drafts/${release.draft_id}`;
			const [claimed, claim] = await post(job, `${route}/claim`, {
				version: release.version,
			});
			assert.equal(claimed, 200, JSON.stringify(claim));
			const args = {
				version: release.version,
				claim_token: claim.claim_token,
				manifest_sha256: release.manifest_sha256,
				attempt_id: randomUUID(),
			};
			const response = await dispatchAfter(route, args, async () => {
				if (change === "quiet hours") {
					await db.query(
						`insert into user_preference(user_id,time_zone,quiet_from,quiet_until)
						select $1, 'UTC', (local_now - interval '1 hour')::time, (local_now + interval '1 hour')::time
						from (select now() at time zone 'UTC' local_now) clock`,
						[owner],
					);
					t.after(async () => {
						await db.query("delete from user_preference where user_id=$1", [
							owner,
						]);
					});
				}
				if (change === "competing draft") {
					const competing = await asOwner((tx) =>
						prepareDealEmail(tx, nudge, "broker", {
							...brokerFields,
							subject: "Tour details",
						}),
					);
					assert.equal(competing.kind, "prepared");
				}
				if (change === "paused watch") {
					const { target } = nudge;
					await asOwner((tx) =>
						tx
							.insertInto("doc_watch")
							.values({
								owner_user_id: owner,
								target,
								paused: true,
								settings: { key: target },
							})
							.execute(),
					);
				}
			});
			const {
				rows: [saved],
			} = await db.query(
				"select dispatched_at, review_required_at, manifest from reply_draft_release where draft_id=$1",
				[release.draft_id],
			);
			assert.deepEqual(saved.manifest, claim.manifest);
			if (change === "unchanged") {
				assert.equal(response.status, 200, await response.clone().text());
				assert.equal(
					(await response.json<{ granted: boolean }>()).granted,
					true,
				);
				assert.ok(saved.dispatched_at);
				assert.equal(saved.review_required_at, null);
				const [status, duplicate] = await post(job, `${route}/dispatch`, args);
				assert.equal(status, 200);
				assert.equal(duplicate.granted, false);
			} else {
				assert.equal(response.status, 409, await response.clone().text());
				assert.equal(saved.dispatched_at, null);
				assert.ok(saved.review_required_at);
			}
		});
	});
}

test("a rewrite result and direct approval refuse changed evidence while retaining the owner's text", async () => {
	await withDealMailValidation(validate, async () => {
		const source = await inbound();
		const { turn_id } = await prepareClient(source);
		const [status, queued] = await postDoc("/draft-rewrites", {
			target: { kind: "doc_email", draft_id: turn_id, version: 1 },
			subject: clientWords.subject,
			body: "My unsaved edit.",
			instruction: "Make this concise.",
		});
		assert.equal(status, 202, JSON.stringify(queued));
		const work = await asOwner((tx) =>
			claimRewrite(
				tx,
				String(queued.id),
				{
					provider: "claude",
					model: null,
					effort: null,
				},
				readerUrl,
			),
		);
		assert.equal(work?.body, "My unsaved edit.");
		await db.query(
			`insert into document(name,r2_key,deal_id,kind,content_type,sha256,bytes,version,supersedes_id)
			values ('New offer.pdf',$1,$2,'other','application/pdf',repeat('b',64),101,2,$3)`,
			[randomUUID(), source.deal_id, source.document],
		);
		assert.ok(work);
		assert.equal(
			await asOwner((tx) =>
				finishRewrite(
					tx,
					owner,
					work.claim_id,
					{
						kind: "answered",
						result: {
							...clientWords,
							body: "New wording based on the earlier file.",
						},
					},
					readerUrl,
				),
			),
			404,
		);
		const [approval, detail] = await postDoc(
			`/email-drafts/${turn_id}/approval`,
			{
				version: 1,
				...clientWords,
				recipients: [clientAddress],
				cc,
			},
		);
		assert.equal(approval, 409, JSON.stringify(detail));
		assert.equal(detail.reason, "source_changed");
		const {
			rows: [draft],
		} = await db.query(
			"select version, approval_id, body from doc_email_draft where id=$1",
			[turn_id],
		);
		assert.deepEqual(draft, {
			version: 1,
			approval_id: null,
			body: clientWords.body,
		});
		const {
			rows: [rewrite],
		} = await db.query(
			"select state, input, result from doc_draft_rewrite where id=$1",
			[queued.id],
		);
		assert.equal(rewrite.state, "failed");
		assert.equal(rewrite.input.body, "My unsaved edit.");
		assert.equal(rewrite.result, null);
	});
});

test("a destination refusal rolls back the attempted private conversation and turn", async () => {
	const source = await inbound();
	const {
		rows: [before],
	} = await db.query("select count(*) from doc_turn where owner_user_id=$1", [
		owner,
	]);
	await db.query(
		"insert into do_not_contact(party_id,reason) values ($1,'Synthetic hold')",
		[client],
	);
	try {
		await withDealMailValidation(validate, async () => {
			const result = await asOwner((tx) =>
				prepareDealEmail(tx, source, "client", {
					recipient_party_id: client,
					recipient: clientAddress,
					...clientWords,
				}),
			);
			assert.deepEqual(result, {
				kind: "refused",
				reason: "recipient_unavailable",
			});
		});
		const {
			rows: [after],
		} = await db.query("select count(*) from doc_turn where owner_user_id=$1", [
			owner,
		]);
		assert.deepEqual(after, before);
	} finally {
		await db.query("delete from do_not_contact where party_id=$1", [client]);
	}
});
