import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { docWorkClaimPayload } from "../shared/doc-work.ts";
import { docLinkOwnerTransaction, issueDocLink } from "./doc-link.ts";
import type { readRankedHome } from "./doc-rank.ts";
import {
	claimDocWork,
	finishDocWork,
	queueDocWorkForEvent,
} from "./doc-work.ts";
import type { listReadyDocWork } from "./doc-work-decisions.ts";
import { nextTransaction } from "./next-connection.ts";
import { readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";
import worker from "./worker.ts";

const partner = { user: "partner_a" };
const peer = { user: "partner_b" };
const base = "doc/work";

async function fixture(t: TestContext) {
	const { db, setup, cleanup, save, request, writerUrl, readerUrl } =
		doorTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID();
	const other = randomUUID();
	const deal = randomUUID();
	const second = randomUUID();
	const mail = randomUUID();
	await db.query(await readSchema("add-doc-preferences.sql"));
	await db.query(`
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Partner A'), ('${other}', 'person', 'Example Partner B');
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', '${partner.user}', true), ('${other}', '${peer.user}', true);
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example Deal', '${owner}'), ('${second}', 'Second Example Deal', '${owner}');
		insert into activity (id, kind, happened_at) values ('${mail}', 'email', now());
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${mail}', 'doc-work@example.test', 'sender@example.test', 'Source subject', 'Source body');
		insert into email_mailbox (activity_id, user_id) values ('${mail}', '${owner}');
		insert into activity_about (activity_id, deal_id) values ('${mail}', '${deal}'), ('${mail}', '${second}');
	`);
	const addMail = async () => {
		const source = randomUUID();
		await db.query(`
			set local engine.job = 'old_system';
			insert into activity (id, kind, happened_at) values ('${source}', 'email', now());
			insert into email (activity_id, message_id, sender, subject, body)
				values ('${source}', '${source}@example.test', 'sender@example.test', 'Source subject', 'Source body');
			insert into email_mailbox (activity_id, user_id) values ('${source}', '${owner}');
			insert into activity_about (activity_id, deal_id) values ('${source}', '${deal}');
		`);
		return source;
	};
	const queue = async (
		kind = "email_unanswered",
		source = mail,
		recordKind: "activity" | "email" = "email",
	) => {
		const id = randomUUID();
		await db.query(
			`insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
			 values ($1, $1::uuid::text, $2, $3, $5, $4,
				(select max(id)::text from change where table_name = $5
					and record = jsonb_build_object(case $5 when 'email' then 'activity_id' else 'id' end, $4::uuid)))`,
			[id, kind, owner, source, recordKind],
		);
		return nextTransaction(writerUrl, "save", (tx) =>
			queueDocWorkForEvent(tx, { id }),
		);
	};
	const claim = async () =>
		docWorkClaimPayload.parse(
			await docLinkOwnerTransaction(writerUrl, owner, (tx) =>
				claimDocWork(tx, owner, "mac"),
			),
		);
	const ready = async (
		deals = [deal],
		source = mail,
		{
			beforeFinish,
			recordKind = "email",
		}: {
			beforeFinish?: () => Promise<void>;
			recordKind?: "activity" | "email";
		} = {},
	) => {
		await queue("email_unanswered", source, recordKind);
		const { claim_id, event, work_id } = await claim();
		await beforeFinish?.();
		await docLinkOwnerTransaction(writerUrl, owner, (tx) =>
			finishDocWork(tx, owner, claim_id, {
				outcome: "ready",
				source_version: event.source_version,
				title: "Review follow-up",
				why_now: "The reply is due.",
				proposals: deals.map((deal_id, index) => ({
					kind: "next_step",
					activity_id: source,
					deal_id,
					evidence: "Example evidence",
					what: `Review plan ${index + 1}`,
				})),
				drafts: [
					{
						email_activity_id: source,
						subject: "Draft subject",
						body: "Draft body",
						evidence: "Example evidence",
					},
				],
			}),
		);
		return work_id;
	};
	const read = async <T>(path: string, caller = partner) => {
		const r = await request(caller, `${base}/${path}`, { method: "GET" });
		assert.equal(r.status, 200, await r.clone().text());
		assert.match(r.headers.get("Cache-Control") ?? "", /private, no-store/);
		return r.json<T>();
	};
	const list = async (caller = partner) =>
		(await read<Awaited<ReturnType<typeof listReadyDocWork>>>("ready", caller))
			.items;
	const editMail = () =>
		db.query(
			`with job as (select set_config('engine.job', 'old_system', true))
			 update email set body = 'Updated source body' from job where activity_id = $1`,
			[mail],
		);
	return {
		db,
		owner,
		writerUrl,
		readerUrl,
		deal,
		second,
		mail,
		ready,
		queue,
		claim,
		read,
		list,
		save,
		addMail,
		editMail,
	};
}

test("Home and Ask Doc give the same first ready work, and Cover preserves the acting owner", async (t) => {
	const f = await fixture(t);
	const id = await f.ready();
	type Ranked = Awaited<ReturnType<typeof readRankedHome>>;
	const own = await f.read<Ranked>("ranked");
	const first = own.items[0];
	assert.ok(first);
	assert.equal(first.kind, "doc_work");
	assert.equal(first.record.ref.id, id);
	assert.match(first.rank_reason, /^Waiting since /);
	assert.deepEqual(own.unavailable_sources, []);
	const other = await f.read<Ranked>("ranked?cover=other", peer);
	assert.ok(!other.items.some(({ record }) => record.ref.id === id));
	assert.deepEqual(await f.read<Ranked>("ranked?cover=other"), own);

	const claim = randomUUID();
	const { credential } = await docLinkOwnerTransaction(
		f.writerUrl,
		f.owner,
		(tx) => issueDocLink(tx, f.owner),
	);
	await f.db.query(
		`with chat as (insert into doc_conversation (owner_user_id) values ($1) returning id)
		 insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash,
			question, state, claim_id, claim_until, claim_state)
		 select id, $1, 1, gen_random_uuid(), 'example', 'Sample', 'working', $2,
			clock_timestamp() + interval '60 seconds', '{"reads":0,"sources":{}}' from chat`,
		[f.owner, claim],
	);
	const response = await worker.request(
		"/api/engine/doc/mcp",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Doc-Claim-Id": claim,
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 7,
				method: "tools/call",
				params: { name: "attention_summary", arguments: {} },
			}),
		},
		{
			DATABASE: { connectionString: f.readerUrl },
			DATABASE_WRITER: { connectionString: f.writerUrl },
		},
	);
	assert.equal(response.status, 200);
	const { result } = await response.json<{
		result: { isError?: boolean; content: { text: string }[] };
	}>();
	assert.ok(!result.isError, JSON.stringify(result));
	const summary: unknown = JSON.parse(result.content[0]?.text ?? "null");
	assert.partialDeepStrictEqual(summary, {
		items: [
			{
				ref: first.record.ref,
				kind: first.kind,
				rank_reason: first.rank_reason,
			},
		],
		unavailable_sources: own.unavailable_sources,
	});
});

test("one tap applies every displayed proposal, leaves the draft pending, and replays the receipt", async (t) => {
	const f = await fixture(t);
	const id = await f.ready([f.deal, f.second]);
	const [item] = await f.list();
	assert.ok(item);
	assert.equal(item.id, id);
	assert.equal(item.proposals.length, 2);
	assert.equal(item.drafts[0]?.subject, "Draft subject");
	assert.deepEqual(await f.list(peer), []);
	const approve = (body: object, caller = partner) =>
		f.save(caller, `${base}/${id}/approve`, body);
	const input = { version: item.version, idempotency_key: randomUUID() };
	assert.equal((await approve({ version: item.version }))[0], 400);
	const [foreign, denied] = await approve(input, peer);
	assert.equal(foreign, 404);
	assert.equal(denied.error, "not_yours");
	const [status, receipt] = await approve(input);
	assert.equal(status, 200, JSON.stringify(receipt));
	assert.equal(receipt.state, "approved");
	assert.equal(receipt.can_undo, true);
	assert.deepEqual(await approve(input), [200, { replayed: true, ...receipt }]);
	assert.equal(
		(await approve({ ...input, idempotency_key: randomUUID() }))[1].error,
		"changed",
	);
	assert.equal((await f.db.query("select from next_step")).rowCount, 2);
	assert.deepEqual((await f.db.query("select status from reply_draft")).rows, [
		{ status: "pending" },
	]);
	assert.equal(
		(await f.db.query("select from reply_draft_release")).rowCount,
		0,
	);
	assert.deepEqual(await f.list(), []);
});

test("a failure saving the second proposal rolls back the first and leaves work ready", async (t) => {
	const f = await fixture(t);
	const id = await f.ready([f.deal, f.deal]);
	const [item] = await f.list();
	assert.ok(item);
	const [status, refusal] = await f.save(partner, `${base}/${id}/approve`, {
		version: item.version,
		idempotency_key: randomUUID(),
	});
	assert.equal(status, 409, JSON.stringify(refusal));
	assert.equal((await f.db.query("select from next_step")).rowCount, 0);
	assert.equal(item.proposals.length, 2);
	assert.deepEqual(await f.list(), [item]);
	assert.equal(
		(await f.db.query("select from doc_preference_signal")).rowCount,
		0,
	);
});

test("source and item changes refuse approval with zero partial saves", async (t) => {
	const f = await fixture(t);
	const id = await f.ready();
	const [item] = await f.list();
	assert.ok(item);
	const approve = (version: string) =>
		f.save(partner, `${base}/${id}/approve`, {
			version,
			idempotency_key: randomUUID(),
		});
	const [staleItem, itemRefusal] = await approve("stale");
	assert.equal(staleItem, 409);
	assert.equal(itemRefusal.error, "changed");
	const [draft] = item.drafts;
	assert.ok(draft);
	const [edited] = await f.save(partner, `reply-drafts/${draft.id}/edit`, {
		idempotency_key: randomUUID(),
		version: draft.revision,
		subject: "Revised elsewhere",
		body: draft.body,
	});
	assert.equal(edited, 200);
	assert.equal((await approve(item.version))[1].error, "changed");
	const [current] = await f.list();
	assert.ok(current);
	await f.editMail();
	const [staleSource, sourceRefusal] = await approve(current.version);
	assert.equal(staleSource, 409);
	assert.equal(sourceRefusal.error, "changed");
	assert.equal((await f.db.query("select from next_step")).rowCount, 0);
});

test("rejecting a stale reviewed source leaves work, proposals and drafts pending", async (t) => {
	const f = await fixture(t);
	const id = await f.ready();
	const [item] = await f.list();
	assert.ok(item);
	assert.deepEqual([item.proposals.length, item.drafts.length], [1, 1]);
	await f.editMail();
	const [status, refusal] = await f.save(partner, `${base}/${id}/reject`, {
		version: item.version,
		idempotency_key: randomUUID(),
		reason: "not_needed",
	});
	assert.equal(status, 409, JSON.stringify(refusal));
	assert.equal(refusal.error, "changed");
	assert.deepEqual(await f.list(), [item]);
	assert.equal((await f.db.query("select from next_step")).rowCount, 0);
	assert.equal(
		(
			await f.db.query(
				"select from doc_preference_signal where signal = 'rejected_work'",
			)
		).rowCount,
		0,
	);
});

for (const decision of ["approve", "reject"] as const) {
	test(`an email audit change refuses ${decision} of a reviewed activity-sourced email event`, async (t) => {
		const f = await fixture(t);
		const id = await f.ready([f.deal], f.mail, { recordKind: "activity" });
		const [item] = await f.list();
		assert.ok(item);
		assert.equal(item.record_kind, "activity");
		assert.deepEqual([item.proposals.length, item.drafts.length], [1, 1]);
		await f.editMail();
		const [status, refusal] = await f.save(
			partner,
			`${base}/${id}/${decision}`,
			{
				version: item.version,
				idempotency_key: randomUUID(),
				...(decision === "reject" && { reason: "not_needed" }),
			},
		);
		assert.equal(status, 409, JSON.stringify(refusal));
		assert.equal(refusal.error, "changed");
		assert.deepEqual(await f.list(), [item]);
		assert.equal((await f.db.query("select from next_step")).rowCount, 0);
		assert.equal(
			(await f.db.query("select from reply_draft_release")).rowCount,
			0,
		);
		assert.equal(
			(await f.db.query("select from doc_preference_signal")).rowCount,
			0,
		);
	});
}

test("a source edit with an earlier audit time that commits after finish still refuses approval", async (t) => {
	const f = await fixture(t);
	const id = await f.ready([f.deal], f.mail, {
		beforeFinish: async () => {
			await f.db.query("begin; set local engine.job = 'old_system'");
			await f.editMail();
		},
	});
	await f.db.query("commit");
	const [item] = await f.list();
	assert.ok(item);
	const [status, refusal] = await f.save(partner, `${base}/${id}/approve`, {
		version: item.version,
		idempotency_key: randomUUID(),
	});
	assert.equal(status, 409, JSON.stringify(refusal));
	assert.equal(refusal.error, "changed");
	assert.equal((await f.db.query("select from next_step")).rowCount, 0);
});

test("edit and approve saves the edited step and pending draft, with a kind-specific learning example", async (t) => {
	const f = await fixture(t);
	const id = await f.ready();
	const [item] = await f.list();
	assert.ok(item);
	const [proposal] = item.proposals;
	const [draft] = item.drafts;
	assert.ok(proposal && draft);
	const [status, receipt] = await f.save(partner, `${base}/${id}/approve`, {
		version: item.version,
		idempotency_key: randomUUID(),
		step_edits: [
			{
				proposal_id: proposal.id,
				what: "Check the revised plans",
				due_on: "2030-02-03",
			},
		],
		draft_edits: [
			{
				draft_id: draft.id,
				subject: "Revised subject",
				body: "Revised body",
			},
		],
	});
	assert.equal(status, 200, JSON.stringify(receipt));
	assert.equal(receipt.can_undo, false);
	assert.deepEqual(
		(await f.db.query("select what, due_on::text from next_step")).rows,
		[{ what: "Check the revised plans", due_on: "2030-02-03" }],
	);
	assert.deepEqual(
		(await f.db.query("select subject, body, status from reply_draft")).rows,
		[{ subject: "Revised subject", body: "Revised body", status: "pending" }],
	);
	assert.equal(
		(await f.db.query("select from reply_draft_release")).rowCount,
		0,
	);
	assert.deepEqual(
		(
			await f.db.query(
				"select signal, job_kind, source_action_id from doc_preference_signal",
			)
		).rows,
		[
			{
				signal: "edited_before_approve",
				job_kind: "email_unanswered",
				source_action_id: `edited_before_approve/${id}`,
			},
		],
	);
	await f.queue();
	const { signals } = await f.claim();
	assert.match(
		signals[0]?.edit_summary ?? "",
		/step wording.*step due date.*draft subject.*draft body/,
	);
});

test("reject with every reason, preserving records and keeping signals private", async (t) => {
	const f = await fixture(t);
	for (const reason of [
		"already_handled",
		"not_needed",
		"wrong_record",
		"too_early",
		"other",
	]) {
		const id = await f.ready([f.deal], await f.addMail());
		const [item] = await f.list();
		assert.ok(item);
		const body = {
			version: item.version,
			idempotency_key: randomUUID(),
			reason,
			...(reason === "other" && { note: "  Example note  " }),
		};
		const reject = (caller = partner) =>
			f.save(caller, `${base}/${id}/reject`, body);
		assert.equal((await reject(peer))[1].error, "not_yours");
		const [status, receipt] = await reject();
		assert.equal(status, 200, JSON.stringify(receipt));
		assert.deepEqual(await reject(), [200, { replayed: true, ...receipt }]);
		assert.deepEqual(
			(
				await f.db.query(
					"select reject_reason, reject_note, decided_by_user_id from doc_work where id = $1 and state = 'rejected' and decided_at is not null",
					[id],
				)
			).rows,
			[
				{
					reject_reason: reason,
					reject_note: reason === "other" ? "Example note" : null,
					decided_by_user_id: f.owner,
				},
			],
		);
		assert.deepEqual(
			(
				await f.db.query(
					"select status, dismiss_reason from proposal where doc_work_id = $1",
					[id],
				)
			).rows,
			[{ status: "dismissed", dismiss_reason: reason }],
		);
		assert.deepEqual(
			(
				await f.db.query(
					"select status from reply_draft where doc_work_id = $1",
					[id],
				)
			).rows,
			[{ status: "dismissed" }],
		);
		assert.deepEqual(
			(
				await f.db.query(
					"select signal, job_kind from doc_preference_signal where source_action_id = $1",
					[`rejected_work/${id}`],
				)
			).rows,
			[{ signal: "rejected_work", job_kind: "email_unanswered" }],
		);
	}
	assert.equal((await f.db.query("select from next_step")).rowCount, 0);
	assert.equal(
		(await f.db.query("select from reply_draft_release")).rowCount,
		0,
	);
	assert.deepEqual(await f.read("pause-offers", peer), { offers: [] });
});

test("the ranked read separates the owner's older suggestion from a current one on the same email", async (t) => {
	const f = await fixture(t);
	const older = randomUUID(),
		current = randomUUID();
	await f.db.query(`
		set local engine.job = 'old_system';
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id, created_at)
		values ('${older}', 'next_step', '${f.mail}', 'email', 'Example', 'old_system', '${f.deal}', 'Older plan', '${f.owner}', now() - interval '22 days'),
			('${current}', 'next_step', '${f.mail}', 'email', 'Example', 'old_system', '${f.second}', 'Current plan', '${f.owner}', now() - interval '20 days');
	`);
	type Ranked = Awaited<ReturnType<typeof readRankedHome>>;
	const own = await f.read<Ranked>("ranked");
	assert.deepEqual(own.unavailable_sources, []);
	assert.ok(own.items.some((item) => item.record.ref.id === current));
	assert.deepEqual(
		own.older_suggestions.map((item) => item.id),
		[older],
	);
	assert.deepEqual(
		(await f.read<Ranked>("ranked", peer)).older_suggestions,
		[],
	);
	assert.equal(
		(await f.db.query("select id from proposal where status = 'pending'"))
			.rowCount,
		2,
	);
	const displayed = own.older_suggestions[0];
	assert.ok(displayed?.version);
	const dismiss = () =>
		f.save(partner, `proposals/${older}/decision`, {
			expected_version: displayed.version,
			decision: "dismiss",
			idempotency_key: randomUUID(),
		});
	const [status, receipt] = await dismiss();
	assert.equal(status, 200, JSON.stringify(receipt));
	assert.equal(receipt.status, "dismissed");
	assert.equal((await dismiss())[0], 409);
	const after = await f.read<Ranked>("ranked");
	assert.deepEqual(after.older_suggestions, []);
	assert.ok(after.items.some((item) => item.record.ref.id === current));
});

test("an approved weekly letter stays on Home until its owner records one mailing", async (t) => {
	const f = await fixture(t);
	const candidate = randomUUID();
	await f.db.query(`
		set local engine.user_id = '${f.owner}';
		insert into role(slug,label) values ('lead','Lead');
		insert into stage(role,slug,label) values ('lead','new','New');
		insert into how_found(slug,label) values ('public_records','Public records');
		insert into candidate(id,source,source_key,name,qualification,source_row)
			values ('${candidate}','fixture','postal','Example Practice','Example signal','{"mailing_address":"Box 4, Example City"}');
		insert into doc_event(occurrence_key,kind,owner_user_id,record_kind,record_id,source_version)
		select 'weekly_practice_list:2026-12-14:${candidate}', 'weekly_practice_list','${f.owner}','candidate','${candidate}',max(id)::text
			from change where table_name='candidate' and record=jsonb_build_object('id','${candidate}'::uuid);
		insert into doc_work(event_id,owner_user_id,state,run_ceiling_seconds,spend_ceiling_cents,title,why_now,finished_at)
		select id,owner_user_id,'ready',1200,0,'Mail a letter to Example Practice','Box 4, Example City',now() from doc_event;
	`);
	const [work] = await f.list();
	assert.ok(work);
	const path = `${base}/${work.id}`;
	const sent = (idempotency_key = randomUUID(), caller = partner) =>
		f.save(caller, `${path}/mark-sent`, { idempotency_key });
	assert.equal((await sent())[0], 409);
	const [status, result] = await f.save(partner, `${path}/approve`, {
		version: work.version,
		idempotency_key: randomUUID(),
	});
	assert.equal(status, 200, JSON.stringify(result));
	const {
		rows: [lead],
	} = await f.db.query(
		"select party_id from party_role where role='lead' and owner_user_id=$1",
		[f.owner],
	);
	assert.ok(lead);
	assert.equal(
		(await f.db.query("select from activity where kind='mail'")).rowCount,
		0,
	);
	const ranked = async (caller = partner) =>
		(
			await f.read<Awaited<ReturnType<typeof readRankedHome>>>("ranked", caller)
		).items.some(({ record }) => record.ref.id === work.id);
	assert.equal(await ranked(), true);
	assert.equal(await ranked(peer), false);
	assert.deepEqual(await f.list(peer), []);
	assert.partialDeepStrictEqual(await f.list(), [
		{ id: work.id, state: "approved" },
	]);
	assert.equal((await sent(randomUUID(), peer))[0], 404);
	const keys = [randomUUID(), randomUUID()];
	const results = await Promise.all(keys.map((key) => sent(key)));
	assert.deepEqual(
		results.map(([code]) => code).sort(),
		[200, 409],
		JSON.stringify(results),
	);
	const winner = results.findIndex(([code]) => code === 200);
	const receipt = results[winner]?.[1];
	assert.equal(receipt?.state, "sent");
	assert.deepEqual(await sent(keys[winner]), [
		200,
		{ ...receipt, replayed: true },
	]);
	assert.equal((await sent(keys[winner], peer))[0], 404);
	assert.deepEqual(
		(
			await f.db.query(`select a.id,link.party_id,a.changed_by_user_id from activity a
		join activity_about link on link.activity_id=a.id where a.kind='mail'`)
		).rows,
		[
			{
				id: receipt.activity_id,
				party_id: lead.party_id,
				changed_by_user_id: f.owner,
			},
		],
	);
	assert.deepEqual(await f.list(), []);
	assert.equal(await ranked(), false);
});
