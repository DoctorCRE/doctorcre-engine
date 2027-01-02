import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { sql, type Transaction } from "kysely";
import type { Refusal } from "./answer.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import {
	claimDocWork,
	finishDocWork,
	queueDocWorkForEvent,
} from "./doc-work.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { type Stamp, stampNextSave } from "./next-save.ts";
import { replacedDraftReason } from "./reply-dismissal.ts";
import {
	changePendingDraft,
	dismissAnsweredDrafts,
	lockDraftConversation,
	moveDraft,
	replyEvidence,
	saveReviewedReplyText,
	storeReplyDraft,
} from "./reply-draft-store.ts";
import { SaveRefusal } from "./save.ts";
import { copyTest, readSchema } from "./test-copy.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const owner = id(1);
const source = (n: number) => ({ activity_id: id(n), owner_user_id: owner });
const words = { subject: "Re: Example inquiry", body: "Thanks for asking." };
const proposal = { ...words, evidence: "Example inquiry" };
const partner = "blair@example.test";
const day = "2026-01-02T12:00:00Z";

function as<T>(stamp: Stamp, run: (tx: Transaction<DB>) => Promise<T>) {
	return nextTransaction(connectionString, "save", async (tx) => {
		await stampNextSave(tx, stamp);
		return run(tx);
	});
}
const asOwner = <T>(run: (tx: Transaction<DB>) => Promise<T>) =>
	as({ user: "alex" }, run);
const store = (
	n: number,
	job: "mail_capture" | "follow_up_draft" = "mail_capture",
) =>
	as({ job, for_user: "alex" }, (tx) =>
		storeReplyDraft(tx, source(n), { ...proposal, proposed_by_job: job }),
	);

function refusal(
	status: Refusal["status"],
	error: Refusal["error"],
	extra: object,
) {
	return (cause: unknown) => {
		assert.ok(cause instanceof SaveRefusal);
		assert.deepEqual({ ...cause.refusal }, { status, error, extra });
		return true;
	};
}

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Alex Example'), ('${id(2)}', 'person', 'Blair Example');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'alex', true), ('${id(2)}', 'blair', true);
		insert into party_email (party_id, address, label, is_primary) values
			('${owner}', 'alex@example.test', 'work', true), ('${id(2)}', '${partner}', 'work', true);
		insert into activity (id, kind, happened_at)
			select v.id, 'email', '${day}'::timestamptz from unnest(array[
				'${id(10)}', '${id(11)}', '${id(20)}', '${id(21)}', '${id(22)}', '${id(23)}', '${id(24)}',
				'${id(25)}', '${id(26)}', '${id(30)}', '${id(31)}', '${id(40)}', '${id(41)}', '${id(42)}'
			]::uuid[]) v(id);
		insert into email (activity_id, message_id, sender, subject, body, conversation_id)
			select id, '<' || id || '@example.test>', 'sender@example.test', 'Example', 'Example inquiry',
				case when id between '${id(20)}' and '${id(22)}' then 'Reuse'
					when id between '${id(23)}' and '${id(24)}' then 'Confirm'
					when id between '${id(25)}' and '${id(26)}' then 'Work'
					when id between '${id(30)}' and '${id(31)}' then 'Replace'
					when id between '${id(40)}' and '${id(42)}' then 'Evidence' end
			from activity;
		update email set sender = '${partner}', body = 'First partner reply' where activity_id = '${id(41)}';
		insert into activity_about (activity_id, party_id) select activity_id, '${owner}' from email;
		insert into email_mailbox (activity_id, user_id) select activity_id, '${owner}' from email;
		commit;
		begin;
		set local engine.job = 'mail_capture'; set local engine.user_id = '${owner}';
		insert into activity (id, kind, happened_at) values ('${id(50)}', 'email', '${day}');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${id(50)}', '<note@example.test>', 'alex@example.test', 'Reminder', 'Call the designer.');
		insert into email_recipient (activity_id, position, address, kind) values
			('${id(50)}', 0, 'alex@example.test', 'to');
		insert into email_mailbox (activity_id, user_id) values ('${id(50)}', '${owner}');
		commit;`);
});
after(cleanup);

test("moveDraft permits the draft transition matrix and scopes each update to the old state", async () => {
	const statuses = [
		"pending",
		"approved",
		"failed",
		"sent",
		"dismissed",
	] as const;
	type Status = (typeof statuses)[number];
	const allowed: Record<Status, readonly Status[]> = {
		pending: ["approved", "dismissed"],
		approved: ["approved", "sent", "failed"],
		failed: ["approved", "sent", "failed"],
		sent: [],
		dismissed: [],
	};
	await asOwner(async (tx) => {
		for (const from of [...statuses, "unknown"] as const) {
			for (const to of statuses) {
				const draft = { id: id(90), revision: 7, status: from };
				const move = () => moveDraft(tx, draft, to, { failure_reason: null });
				if (from !== "unknown" && allowed[from].includes(to)) {
					assert.deepEqual(move().compile().parameters, [
						null,
						to,
						draft.id,
						from,
					]);
				} else
					assert.throws(move, refusal(409, "draft_changed", { version: 7 }));
			}
		}
	});
});

test("saveReviewedReplyText checks the revision and pending status before saving edit or dismissal", async () => {
	const { id: draftId } = await store(10);
	const draft = { id: draftId, revision: 1, status: "pending" };
	const edit = { subject: "Re: Corrected subject", body: "Corrected reply." };
	await asOwner(async (tx) => {
		assert.throws(
			() => saveReviewedReplyText(tx, draft, { version: 2, ...edit }),
			refusal(409, "version_conflict", { version: 1 }),
		);
		assert.throws(
			() =>
				saveReviewedReplyText(
					tx,
					{ ...draft, status: "approved" },
					{ version: 1, ...edit },
				),
			refusal(409, "draft_changed", { version: 1 }),
		);
		assert.deepEqual(
			await saveReviewedReplyText(tx, draft, { version: 1, ...edit }),
			{
				draft_id: draftId,
				version: 2,
				status: "pending",
			},
		);
		assert.deepEqual(
			await saveReviewedReplyText(
				tx,
				{ ...draft, revision: 2 },
				{ version: 2, reason: "  No reply needed. \n" },
			),
			{ draft_id: draftId, version: 3, status: "dismissed" },
		);
	});
	const { rows } = await db.query(
		"select subject, body, dismiss_reason from reply_draft where id = $1",
		[draftId],
	);
	assert.deepEqual(rows, [{ ...edit, dismiss_reason: "No reply needed." }]);
});

test("changePendingDraft lets an independent draft be edited and dismisses a deal draft that needs review", async () => {
	const { id: draftId } = await store(11);
	const draft = {
		id: draftId,
		revision: 1,
		status: "pending",
		owner_user_id: owner,
	};
	const edit = { subject: "Re: Visiting", body: "Would Friday work?" };
	await asOwner(async (tx) => {
		assert.deepEqual(
			await changePendingDraft(tx, draft, { version: 1, ...edit }),
			{
				draft_id: draftId,
				version: 2,
				status: "pending",
			},
		);
	});
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal (id, owner_user_id, name) values ('${id(70)}', '${owner}', 'Example property');
		insert into activity_about (activity_id, deal_id) values ('${id(11)}', '${id(70)}');
		set local engine.job = 'mail_capture'; set local engine.user_id = '${owner}';
		insert into doc_deal_decision (owner_user_id, activity_id, deal_id, basis_hash, reply_id)
			values ('${owner}', '${id(11)}', '${id(70)}', repeat('a', 64), '${draftId}');
		commit;`);
	const changed = { ...draft, revision: 2 };
	await assert.rejects(
		asOwner((tx) => changePendingDraft(tx, changed, { version: 2, ...words })),
		refusal(409, "draft_changed", { version: 2, reason: "review_required" }),
	);
	assert.deepEqual(
		await asOwner((tx) =>
			changePendingDraft(tx, changed, {
				version: 2,
				reason: "No reply needed.",
			}),
		),
		{ draft_id: draftId, version: 3, status: "dismissed" },
	);
});

test("lockDraftConversation shares a lock per mailbox and conversation, with a per-email fallback", async () => {
	await asOwner(async (tx) => {
		const locks = async () => {
			const {
				rows: [counts],
			} = await sql<{ count: number }>`
				select count(*)::int as count from pg_locks
				where pid = pg_backend_pid() and locktype = 'advisory'
			`.execute(tx);
			return counts?.count;
		};
		await dismissAnsweredDrafts(tx, owner, "Reuse", id(20));
		assert.equal(await locks(), 1);
		assert.equal(await lockDraftConversation(tx, source(20)), "Reuse");
		assert.equal(await lockDraftConversation(tx, source(21)), "Reuse");
		assert.equal(await locks(), 1);
		assert.equal(
			await lockDraftConversation(tx, { ...source(21), owner_user_id: id(2) }),
			"Reuse",
		);
		assert.equal(await locks(), 2);
		assert.equal(await lockDraftConversation(tx, source(10)), null);
		assert.equal(await lockDraftConversation(tx, source(11)), null);
		assert.equal(await lockDraftConversation(tx, source(99)), null);
		assert.equal(await locks(), 4);
	});
});

test("storeReplyDraft refuses a self note", async () => {
	await assert.rejects(
		store(50),
		refusal(422, "invalid_field_value", { fields: ["activity_id"] }),
	);
	const { rows } = await db.query(
		"select id from reply_draft where email_activity_id = $1",
		[id(50)],
	);
	assert.deepEqual(rows, []);
});

async function storeConfirmed(n: number) {
	const [conversation, turn, receipt, key] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	await db.query(`begin; set local engine.user_id = '${owner}';
		insert into doc_conversation (id, owner_user_id) values ('${conversation}', '${owner}');
		insert into save_receipt (idempotency_key, verb, request_hash, answer)
			values ('${receipt}', 'example-confirmation', repeat('a', 64), '{}');
		insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key,
			request_hash, question, state, confirmation_key, answer)
		values ('${turn}', '${conversation}', '${owner}', 1, '${key}', repeat('a', 64),
			'Draft a reply', 'answered', '${receipt}', '{"proposal":{"kind":"reply_draft","target":{"ref":{"kind":"email","id":"${id(n)}"}}}}');
		commit;`);
	return asOwner((tx) =>
		storeReplyDraft(tx, source(n), { ...words, confirmed_doc_turn_id: turn }),
	);
}

async function assertReplaced(older: string, newer: string) {
	const { rows } = await db.query(
		"select id, status, dismiss_reason, to_address from reply_draft where id = any($1::uuid[]) order by email_activity_id",
		[[older, newer]],
	);
	assert.deepEqual(rows, [
		{
			id: older,
			status: "dismissed",
			dismiss_reason: replacedDraftReason,
			to_address: null,
		},
		{ id: newer, status: "pending", dismiss_reason: null, to_address: null },
	]);
}

test("mail capture reuses a confirmed conversation draft while follow-up replaces it", async () => {
	const confirmed = await storeConfirmed(20);
	assert.equal(confirmed.existing, false);
	assert.deepEqual(await store(21), {
		id: confirmed.id,
		revision: 1,
		existing: true,
	});
	const followUp = await store(22, "follow_up_draft");
	assert.equal(followUp.existing, false);
	await assertReplaced(confirmed.id, followUp.id);
	assert.deepEqual(await store(22, "follow_up_draft"), {
		...followUp,
		existing: true,
	});
});

test("mail capture dismisses the older pending draft", async () => {
	const older = await store(30);
	const newer = await store(31);
	await assertReplaced(older.id, newer.id);
});

test("a confirmed draft dismisses an older pending draft it cannot reuse", async () => {
	const older = await store(23);
	// A draft whose email left the mailbox is never offered for reuse.
	await db.query(`begin; set local engine.job = 'old_system';
		delete from email_mailbox where activity_id = '${id(23)}'; commit;`);
	const confirmed = await storeConfirmed(24);
	assert.equal(confirmed.existing, false);
	await assertReplaced(older.id, confirmed.id);
});

test("a finished Doc work draft dismisses an older pending draft and keeps its work link", async () => {
	await db.query(await readSchema("add-doc-preferences.sql"));
	const older = await store(25);
	const event = randomUUID();
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
		select $1, 'example-unanswered', 'email_unanswered', $2, 'activity', $3, max(id)::text
		from stamp, change where table_name = 'email' and record = jsonb_build_object('activity_id', $3::uuid)`,
		[event, owner, id(26)],
	);
	await nextTransaction(connectionString, "save", (tx) =>
		queueDocWorkForEvent(tx, { id: event }),
	);
	const claim = await docLinkOwnerTransaction(connectionString, owner, (tx) =>
		claimDocWork(tx, owner, "mac"),
	);
	assert.ok("claim_id" in claim, JSON.stringify(claim));
	const finished = await docLinkOwnerTransaction(
		connectionString,
		owner,
		(tx) =>
			finishDocWork(tx, owner, claim.claim_id, {
				outcome: "ready",
				source_version: claim.event.source_version,
				title: "Answer the inquiry",
				why_now: "The sender is waiting",
				proposals: [],
				drafts: [{ ...proposal, email_activity_id: id(26) }],
			}),
	);
	assert.partialDeepStrictEqual(finished, { state: "ready", dropped: [] });
	const { rows } = await db.query(
		`select d.id, w.event_id from reply_draft d join doc_work w on w.id = d.doc_work_id
		where d.email_activity_id = $1`,
		[id(26)],
	);
	assert.equal(rows[0]?.event_id, event);
	await assertReplaced(older.id, rows[0]?.id);
});

test("replyEvidence uses the stored review basis for observed and writing modes and detects a newer reply", async () => {
	const draft = await store(40);
	const { rows } = await db.query(
		"select review_activity_id, review_happened_at from reply_draft_review_basis where draft_id = $1",
		[draft.id],
	);
	assert.deepEqual(rows, [
		{ review_activity_id: id(41), review_happened_at: new Date(day) },
	]);
	await asOwner(async (tx) => {
		const observed = await replyEvidence(tx, draft.id);
		assert.equal(observed.activity_id, id(41));
		assert.equal(observed.after_source, true);
		assert.equal(observed.newer, false);
		assert.equal(observed.body, "First partner reply");
		assert.deepEqual(await replyEvidence(tx, draft.id, "release"), {
			...observed,
			newer: true,
		});
		assert.deepEqual(await replyEvidence(tx, draft.id, "writing"), {
			...observed,
			body: null,
		});
		await assert.rejects(replyEvidence(tx, id(99)), {
			message: "Reply draft source missing",
		});
	});
	await db.query(`begin; set local engine.job = 'old_system';
		update email set sender = '${partner}', body = 'New partner reply' where activity_id = '${id(42)}';
		commit;`);
	await asOwner(async (tx) => {
		const observed = await replyEvidence(tx, draft.id);
		assert.equal(observed.activity_id, id(42));
		assert.equal(observed.newer, true);
		assert.equal(observed.body, "New partner reply");
	});
});
