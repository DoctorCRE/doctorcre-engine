import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock, type TestContext, test } from "node:test";
import pg from "pg";
import { docWorkClaimPayload } from "../shared/doc-work.ts";
import type { HomeDashboard, HomeDashboardCard } from "../shared/home.ts";
import { docLinkOwnerTransaction, issueDocLink } from "./doc-link.ts";
import type { readRankedHome } from "./doc-rank.ts";
import {
	claimDocWork,
	finishDocWork,
	queueDocWorkForEvent,
} from "./doc-work.ts";
import type { listReadyDocWork } from "./doc-work-decisions.ts";
import { bindHomeCommand } from "./home-doc-notes.ts";
import { nextTransaction } from "./next-connection.ts";
import { stampNextSave } from "./next-save.ts";
import { applyProposalDedupe, readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";
import worker from "./worker.ts";

const partner = { user: "partner_a" };
const peer = { user: "partner_b" };
const base = "doc/work";
type DropCard = HomeDashboardCard & {
	base_version: string;
	suggestions?: {
		id: string;
		activity_id: string;
		routing_revision: string;
	}[];
};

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
			secondSource,
			recordKind = "email",
			why_now = "The reply is due.",
			evidence = "Example evidence",
		}: {
			beforeFinish?: () => Promise<void>;
			secondSource?: string;
			recordKind?: "activity" | "email";
			why_now?: string;
			evidence?: string;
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
				why_now,
				proposals: deals.map((deal_id, index) => ({
					kind: "next_step",
					activity_id: index === 1 && secondSource ? secondSource : source,
					deal_id,
					evidence,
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
		request,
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
	assert.match(
		first.rank_reason,
		/^Waiting since [A-Z][a-z]{2} \d{1,2}(, \d{4})?$/,
	);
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
	const id = await f.ready([f.deal, f.deal], f.mail, {
		secondSource: await f.addMail(),
	});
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

test("Home asks a ready Doc work step once and keeps every other decision", async (t) => {
	const f = await fixture(t);
	type Ranked = Awaited<ReturnType<typeof readRankedHome>>;
	const ranked = async () => {
		const { items, unavailable_sources } = await f.read<Ranked>("ranked");
		assert.deepEqual(unavailable_sources, []);
		return items;
	};
	const suggestions = async () =>
		(await ranked())
			.filter(({ kind }) => kind === "email")
			.map(({ record }) => record.ref.id)
			.sort();
	const work = await f.ready();
	const [linked] = (await f.list())[0]?.proposals ?? [];
	assert.ok(linked);
	const [only, ...others] = await ranked();
	assert.deepEqual(others, []);
	assert.equal(only?.record.ref.id, work);
	assert.deepEqual(
		only && "suggestion_ids" in only ? only.suggestion_ids : null,
		[linked.id],
	);

	// Older, so the step the work asks is the one that names the card.
	const distinct = randomUUID();
	await f.db.query(`
		set local engine.job = 'old_system';
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id, created_at)
		values ('${distinct}', 'next_step', '${f.mail}', 'email', 'Example', 'old_system', '${f.second}', 'Order the survey', '${f.owner}', now() - interval '1 day')`);
	const standalone = await f.ready([], await f.addMail());
	const [replying, answered] = [await f.addMail(), await f.addMail()];
	const reply = randomUUID();
	await f.db.query(`
		set local engine.job = 'old_system';
		update email set conversation_id = 'one-thread' where activity_id in ('${replying}', '${answered}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
		values ('${reply}', '${answered}', '${f.owner}', 'old_system', 'Re: Source subject', 'I will check.', 'Source body')`);
	const answering = await f.ready([f.deal], replying);
	const rows = await ranked();
	assert.deepEqual(await suggestions(), [distinct, reply].sort());
	assert.equal(
		rows.find(({ record }) => record.ref.id === distinct)?.record.href,
		`/inbox/card/${encodeURIComponent(`suggestion:${distinct}`)}`,
	);
	assert.deepEqual(
		rows
			.filter(({ kind }) => kind === "doc_work")
			.map(({ record }) => record.ref.id)
			.sort(),
		[work, standalone, answering].sort(),
	);

	await f.db.query(
		`with job as (select set_config('engine.job', 'old_system', true))
		 update proposal set due_on = current_date - 3 from job where id = $1`,
		[linked.id],
	);
	const overdue = (await ranked()).find(({ record }) => record.ref.id === work);
	assert.match(overdue?.rank_reason ?? "", /overdue$/);
	await f.editMail();
	const changed = (await ranked()).find(({ record }) => record.ref.id === work);
	assert.deepEqual(
		changed && "suggestion_ids" in changed ? changed.suggestion_ids : null,
		[],
		"work whose source changed refuses a decision, so its step stays its own card",
	);
	assert.ok((await suggestions()).includes(linked.id));
});

test("ready Doc work claims only its own pending steps that the other partner neither asked for nor holds", async (t) => {
	const f = await fixture(t);
	type Ranked = Awaited<ReturnType<typeof readRankedHome>>;
	const claimed = async () =>
		(await f.read<Ranked>("ranked")).items.flatMap((row) =>
			"suggestion_ids" in row ? row.suggestion_ids : [],
		);
	const id = await f.ready([f.deal, f.second]);
	const [asked, kept] = (await f.list())[0]?.proposals ?? [];
	assert.ok(asked && kept);
	assert.deepEqual(await claimed(), [asked.id, kept.id].sort());
	await f.db.query(`
		set local engine.job = 'old_system';
		insert into phase (slug, label) values ('negotiation', 'Negotiating');
		update proposal set due_on = '2020-01-02' where id = '${asked.id}';
		update proposal set due_on = '2020-01-01' where id = '${kept.id}';
		set local engine.job = 'doc_work';
		insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job, doc_work_id, deal_id, what, owner_party_id, due_on)
			values ('next_step', '${await f.addMail()}', 'email', 'Example', 'doc_work', '${id}', '${f.deal}', 'Settled plan', '${f.owner}', '2019-01-01');
		insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job, doc_work_id, deal_id, to_phase)
			values ('phase_move', '${f.mail}', 'email', 'Example', 'doc_work', '${id}', '${f.deal}', 'negotiation');
		set local engine.job = '';
		set local engine.user_id = '${f.owner}';
		update proposal set status = 'dismissed', dismiss_reason = 'Not needed' where what = 'Settled plan'`);
	assert.deepEqual(await claimed(), [asked.id, kept.id].sort());
	assert.equal(
		(await f.read<Ranked>("ranked")).items.find(
			({ record }) => record.ref.id === id,
		)?.due_on,
		"2020-01-01",
	);
	const other = "(select id from app_user where slug = 'partner_b')";
	await f.db.query(`
		set local engine.job = 'old_system';
		insert into email_mailbox (activity_id, user_id) values ('${f.mail}', ${other});
		alter table partner_ask disable trigger keep_proposal_ask;
		insert into partner_ask (id, proposal_id, author_id, recipient_id, target_kind)
			values (gen_random_uuid(), '${asked.id}', ${other}, '${f.owner}', 'proposal');
		set constraints all immediate;
		alter table partner_ask enable trigger keep_proposal_ask`);
	assert.deepEqual(await claimed(), [kept.id]);
	await f.db.query(`
		set local engine.job = 'old_system';
		update partner_ask set first_read_at = now(), resolved_at = now()`);
	assert.deepEqual(await claimed(), [asked.id, kept.id].sort());
	await f.db.query(`
		set local engine.user_id = '${f.owner}';
		update proposal set ball_user_id = ${other} where id = '${kept.id}';
		insert into partner_ask (id, proposal_id, author_id, recipient_id, target_kind, deal_id)
			select gen_random_uuid(), id, '${f.owner}', ball_user_id, 'deal', deal_id from proposal where id = '${kept.id}'`);
	assert.deepEqual(await claimed(), []);
});

test("ready Doc work and its step name records in plain words, and approval still matches the stored text", async (t) => {
	const f = await fixture(t);
	const missing = randomUUID();
	const [property, call] = [randomUUID(), randomUUID()];
	await f.db.query(`
		set local engine.job = 'old_system';
		insert into property (id, address) values ('${property}', '1 Example Way');
		insert into activity (id, kind, happened_at) values ('${call}', 'call', now());
		insert into activity_about (activity_id, deal_id) values ('${call}', '${f.second}')`);
	const id = await f.ready([f.deal], f.mail, {
		why_now: `The deal has been quiet. It is still in site_selection (deal ${f.deal}).`,
		evidence: `Email activity ${f.mail} is flagged email_unanswered for deal ${f.second} and contact ${missing}. Compare ${f.owner}, ${property} and ${call}.`,
	});
	const [item] = await f.list();
	assert.ok(item);
	assert.equal(
		item.why_now,
		"The deal has been quiet. It is still in site selection (deal Example Deal).",
	);
	const evidence =
		"Email activity is flagged unanswered email for deal Second Example Deal and linked contact. Compare Example Partner A, 1 Example Way and linked call.";
	assert.equal(item.proposals[0]?.evidence, evidence);
	const review = await f.request(
		partner,
		`proposals/${item.proposals[0]?.id}`,
		{ method: "GET" },
	);
	assert.equal((await review.json<{ evidence: string }>()).evidence, evidence);
	const [status, receipt] = await f.save(partner, `${base}/${id}/approve`, {
		version: item.version,
		idempotency_key: randomUUID(),
	});
	assert.equal(status, 200, JSON.stringify(receipt));
});

test("dropping a Home card leaves the step its ready Doc work still asks", async (t) => {
	const f = await fixture(t);
	await f.ready([f.deal]);
	const covered = (await f.list())[0]?.proposals[0]?.id;
	assert.ok(covered);
	const [distinct, other] = [randomUUID(), randomUUID()];
	const suggest = (id: string, source: string, kind = "next_step") =>
		f.db.query(`
			set local engine.job = 'old_system';
			insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id)
			values ('${id}', '${kind}', '${source}', 'email', 'Example', 'old_system', '${f.second}',
				${kind === "next_step" ? `'Order the survey', '${f.owner}'` : "null, null"})`);
	await suggest(distinct, f.mail);
	await suggest(other, await f.addMail());
	const cardWith = async (proposal: string, size = 2) => {
		const response = await f.request(
			partner,
			"home/inbox?view=dashboard&contract=home-inbox.v6",
			{ method: "GET" },
		);
		const home = await response.json<HomeDashboard<DropCard>>();
		assert.ok(home.schema_version === "home-inbox.v6");
		const card = home.inbox.items.find(({ suggestions }) =>
			suggestions?.some(({ id }) => id === proposal),
		);
		assert.equal(card?.suggestions?.length, size);
		return card;
	};
	const drop = (card: DropCard, ids: string[], item_id = card.item_id) =>
		f.save(partner, "home/cards/drop", {
			idempotency_key: randomUUID(),
			card_id: card.card_id,
			item_id,
			base_version: card.base_version,
			draft: null,
			proposals: card.suggestions
				?.filter(({ id }) => ids.includes(id))
				.map(({ id, activity_id, routing_revision }) => ({
					id,
					activity_id,
					routing_revision,
				})),
		});
	const droppedIds = (saved: Record<string, unknown>) =>
		(saved.dropped as { proposal_ids: string[] }).proposal_ids.sort();
	const card = await cardWith(covered);
	assert.equal((await drop(card, [covered], `suggestion:${covered}`))[0], 409);
	const [status, receipt] = await drop(
		card,
		[distinct],
		`suggestion:${distinct}`,
	);
	assert.equal(status, 200, JSON.stringify(receipt));
	assert.deepEqual(receipt.dropped, {
		draft_id: null,
		proposal_ids: [distinct],
	});
	const { rows } = await f.db.query(
		"select id from proposal where status = 'pending' and id = any($1) order by id",
		[[covered, distinct, other]],
	);
	assert.deepEqual(
		rows.map(({ id }) => id),
		[covered, other].sort(),
	);

	// Inbox has no Doc work, so its card still carries and drops both steps.
	const mail = await f.addMail();
	const beside = randomUUID();
	await f.ready([f.deal], mail);
	await suggest(beside, mail);
	const whole = await cardWith(beside);
	const both = whole.suggestions?.map(({ id }) => id) ?? [];
	const [dropped, answer] = await drop(whole, both);
	assert.equal(dropped, 200, JSON.stringify(answer));
	assert.deepEqual(droppedIds(answer), both.sort());

	// The card keeps its own name when the step it opens with is not the one the work asks.
	const filed = await f.addMail();
	const [filing, named] = [randomUUID(), randomUUID()];
	await f.ready([f.deal], filed);
	await suggest(filing, filed, "file_to_deal");
	await suggest(named, filed);
	const mixed = await cardWith(named, 3);
	assert.equal(mixed.item_id, `suggestion:${named}`);
	const claimed = mixed.suggestions?.find(
		({ id }) => id !== filing && id !== named,
	)?.id;
	assert.equal(
		(await drop(mixed, [filing, named], `suggestion:${claimed}`))[0],
		409,
	);
	const [kept, result] = await drop(mixed, [filing, named]);
	assert.equal(kept, 200, JSON.stringify(result));
	assert.deepEqual(droppedIds(result), [filing, named].sort());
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

test("GET /doc/work/ranked batches owner reads and skips duplicate meeting preps", async (t) => {
	const f = await fixture(t);
	const workId = await f.ready([f.deal], f.mail);
	const contact = randomUUID();
	const stepId = randomUUID();
	const clearedStepId = randomUUID();
	const olderProposal = randomUUID();
	const noteConv = randomUUID();
	await f.db.query(`
		set local engine.job = 'old_system';
		insert into role (slug, label) values ('client_contact', 'Client contact') on conflict do nothing;
		insert into party (id, kind, name) values ('${contact}', 'person', 'Example Guest');
		insert into party_email (party_id, address, label) values ('${contact}', 'guest@example.test', 'work');
		insert into deal_party (deal_id, party_id, role) values ('${f.deal}', '${contact}', 'client_contact');
		insert into next_step (id, deal_id, owner_party_id, what, due_on)
			values ('${stepId}', '${f.deal}', '${f.owner}', 'Confirm lease terms', (now() at time zone 'America/Chicago')::date - 2),
				('${clearedStepId}', '${f.second}', '${f.owner}', 'Cleared by home note', (now() at time zone 'America/Chicago')::date - 1);
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id, created_at)
			values ('${olderProposal}', 'next_step', '${f.mail}', 'email', 'Example', 'old_system', '${f.second}', 'Older plan', '${f.owner}', now() - interval '25 days');
		set local engine.job = 'mail_capture';
		insert into calendar_agenda (user_id, observed_at, snapshot)
		values ('${f.owner}', date_trunc('second', now()) - interval '1 minute', json_build_object(
			'schema', 'carr-calendar-agenda.v1',
			'observed_at', to_char((date_trunc('second', now()) - interval '1 minute') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
			'warnings', '[]'::json,
			'follow_up_reviews', '[]'::json,
			'items', json_build_array(
				json_build_object(
					'key', 'a000000000000099',
					'title', 'Example lease review',
					'start', to_char((date_trunc('second', now()) + interval '2 hours') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
					'end', to_char((date_trunc('second', now()) + interval '3 hours') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
					'location', 'Online',
					'organizer', json_build_object('name', 'Example Guest', 'email', 'guest@example.test'),
					'attendees', '[]'::json
				),
				json_build_object(
					'key', 'a000000000000098',
					'title', 'Cancelled review',
					'start', to_char((date_trunc('second', now()) + interval '4 hours') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
					'end', to_char((date_trunc('second', now()) + interval '5 hours') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
					'location', 'Online',
					'organizer', json_build_object('name', 'Example Guest', 'email', 'guest@example.test'),
					'attendees', '[]'::json
				)
			)
		));
		insert into calendar_occurrence (user_id, key, revision, status, starts_at, ends_at, observed_at)
		values
			('${f.owner}', 'a000000000000099', 1, 'scheduled', date_trunc('second', now()) + interval '2 hours', date_trunc('second', now()) + interval '3 hours', date_trunc('second', now()) - interval '1 minute'),
			('${f.owner}', 'a000000000000098', 1, 'cancelled', date_trunc('second', now()) + interval '4 hours', date_trunc('second', now()) + interval '5 hours', date_trunc('second', now()) - interval '1 minute');
	`);
	const versionResult = await f.db.query<{ version: string }>(
		`select coalesce(max(id), 0)::text as version from change where table_name = 'next_step' and record = jsonb_build_object('id', $1::uuid)`,
		[clearedStepId],
	);
	const clearedStepVersion = versionResult.rows[0]?.version ?? "0";
	await nextTransaction(f.writerUrl, "save", async (tx) => {
		await stampNextSave(tx, partner);
		const { binding } = await bindHomeCommand(tx, {
			action: "leave",
			idempotency_key: randomUUID(),
			target: {
				kind: "step",
				item_id: `next_action:${clearedStepId}`,
				base_version: `${clearedStepVersion}:0:inbox`,
			},
			question: "Handle this for me",
		});
		await tx
			.insertInto("doc_conversation")
			.values({ id: noteConv, owner_user_id: f.owner })
			.execute();
		await tx
			.insertInto("doc_turn")
			.values({
				conversation_id: noteConv,
				owner_user_id: f.owner,
				position: 1,
				idempotency_key: randomUUID(),
				request_hash: "note-hash",
				question: "Handle this for me",
				state: "queued",
				context: { home_note: binding },
			})
			.execute();
	});

	const calls: string[] = [];
	const origQuery = pg.Client.prototype.query;
	const patch = mock.method(
		pg.Client.prototype,
		"query",
		function (this: pg.Client, ...args: unknown[]) {
			const [first] = args;
			const text =
				typeof first === "string"
					? first
					: first && typeof first === "object" && "text" in first
						? String(first.text)
						: "";
			calls.push(text.replace(/\s+/g, " ").trim());
			return Reflect.apply(origQuery, this, args);
		},
	);
	let response: Response;
	try {
		response = await f.request(partner, `${base}/ranked`, { method: "GET" });
	} finally {
		patch.mock.restore();
	}
	assert.equal(response.status, 200, await response.clone().text());
	const payload =
		await response.json<Awaited<ReturnType<typeof readRankedHome>>>();
	assert.deepEqual(payload.unavailable_sources, []);
	const ids = payload.items.map((item) => item.record.ref.id);
	assert.ok(ids.includes(workId), "includes ready doc_work");
	assert.ok(ids.includes(stepId), "includes overdue step");
	assert.ok(!ids.includes(clearedStepId), "excludes step cleared by home note");
	assert.ok(ids.includes("a000000000000099"), "includes upcoming meeting prep");
	assert.ok(
		!ids.includes("a000000000000098"),
		"excludes cancelled meeting occurrence",
	);
	assert.deepEqual(
		payload.older_suggestions.map((s) => s.id),
		[olderProposal],
	);
	assert.equal(
		calls.filter((q) => q.includes("meeting_links as materialized")).length,
		0,
		"ranked read must not run heavy readMeetingPreps context queries",
	);
	assert.equal(
		calls.filter(
			(q) =>
				q.includes("visible_steps as materialized") &&
				q.includes("calendar_agenda"),
		).length,
		0,
		"ranked snapshot must not re-query calendar_agenda or unused dashboard sections",
	);
	assert.equal(
		calls.filter((q) => q.includes('from "next_step" where "owner_party_id"'))
			.length,
		0,
		"ranked read must reuse step created_at instead of re-querying next_step",
	);
	assert.ok(
		calls.length <= 25,
		`expected <= 25 total DB calls for GET /doc/work/ranked with active home note (excluding auth), got ${calls.length}`,
	);
});

test("GET /doc/work/ranked preps a meeting no attendee links by the deal its title names", async (t) => {
	const f = await fixture(t);
	const at = (hours: number) =>
		`to_char((date_trunc('second', now()) + interval '${hours} hours') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
	await f.db.query(`
		set local engine.job = 'mail_capture';
		insert into calendar_agenda (user_id, observed_at, snapshot)
		values ('${f.owner}', date_trunc('second', now()) - interval '1 minute', json_build_object(
			'schema', 'carr-calendar-agenda.v1',
			'observed_at', ${at(-1 / 60)},
			'warnings', '[]'::json,
			'follow_up_reviews', '[]'::json,
			'items', json_build_array(json_build_object(
				'key', 'a000000000000097',
				'title', 'Example Deal site tour',
				'start', ${at(2)},
				'end', ${at(3)},
				'location', null,
				'organizer', json_build_object('name', 'Example Partner A'),
				'attendees', '[]'::json
			))
		));
	`);
	const { items } =
		await f.read<Awaited<ReturnType<typeof readRankedHome>>>("ranked");
	assert.deepEqual(
		items.flatMap(({ kind, record_name, record }) =>
			kind === "meeting_prep" ? [[record.ref.id, record_name]] : [],
		),
		[["a000000000000097", "Example Deal"]],
	);
});

for (const [kind, from, evidence, to] of [
	["lease", "negotiation", "Executed LOI received", "legal"],
	["purchase", "negotiation", "PSA circulated for legal review", "legal"],
	["purchase", "legal", "PSA fully executed", "due_diligence"],
	["purchase", "due_diligence", "Closing scheduled for Friday", "closing"],
	["lease", "legal", "Signed lease attached", "closing"],
] as const) {
	test(`Doc proposes only the evidenced move from ${from} to ${to} for a ${kind} and the partner can approve it`, async (t) => {
		const f = await fixture(t);
		await f.db.query(`set local engine.job='old_system';
			insert into phase(slug,label) values ('${from}','Before'),('${to}','After'),('research','Earlier');
			insert into deal_kind(slug,label) values ('${kind}','Example');
			update deal set kind='${kind}' where id='${f.deal}';
			insert into deal_phase_change(deal_id,phase,happened_at) values ('${f.deal}','${from}',now()-interval '1 day')`);
		await f.queue();
		const claim = await f.claim();
		const move = {
			kind: "phase_move",
			activity_id: f.mail,
			deal_id: f.deal,
			evidence,
		};
		await docLinkOwnerTransaction(f.writerUrl, f.owner, (tx) =>
			finishDocWork(tx, f.owner, claim.claim_id, {
				outcome: "ready",
				title: "Review phase",
				why_now: evidence,
				source_version: claim.event.source_version,
				proposals: [
					{ ...move, to_phase: to },
					{ ...move, to_phase: "research" },
				],
				drafts: [],
			}),
		);
		const [item] = await f.list();
		assert.ok(item);
		assert.deepEqual(
			item.proposals.map((p) => p.to_phase),
			[to],
		);
		const [status, receipt] = await f.save(
			partner,
			`${base}/${item.id}/approve`,
			{ version: item.version, idempotency_key: randomUUID() },
		);
		assert.equal(status, 200, JSON.stringify(receipt));
		assert.equal(
			(
				await f.db.query("select phase from deal_state where deal_id=$1", [
					f.deal,
				])
			).rows[0].phase,
			to,
		);
	});
}

test("Home hides replaced work in both lists but keeps Field Notes and pending drafts", async (t) => {
	const f = await fixture(t);
	const newer = await f.addMail();
	const notes = randomUUID();
	const first = randomUUID();
	const last = randomUUID();
	await f.db.query(`set local engine.job='old_system';
		update email set conversation_id='shared-thread';
		update activity set happened_at=now()-interval '1 hour' where id='${f.mail}';
		with events as (
			insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version) values
				('${first}', 'quiet', 'deal_quiet', '${f.owner}', 'deal', '${f.deal}', '1'),
				('${last}', 'unanswered', 'email_unanswered', '${f.owner}', 'activity', '${newer}', '1'),
				('${notes}', 'notes', 'weekly_practice_list', '${f.owner}', 'candidate', gen_random_uuid(), '1')
			returning *
		)
		insert into doc_work (id, event_id, owner_user_id, state, run_ceiling_seconds, spend_ceiling_cents, title, why_now, finished_at)
			select id, id, owner_user_id, 'ready', 1200, 0, case when id='${notes}' then 'Field Notes · Example' else kind end, 'Review', now() from events;
		set local engine.job='doc_work';
		insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job, doc_work_id, deal_id, what, owner_party_id)
			values ('next_step', '${f.mail}', 'email', 'Example', 'doc_work', '${first}', '${f.deal}', 'Review plans', '${f.owner}');`);
	const visible = async (...ids: string[]) => {
		const ready = (await f.list()).map(({ id }) => id).sort();
		const ranked = (
			await f.read<Awaited<ReturnType<typeof readRankedHome>>>("ranked")
		).items
			.filter(({ kind }) => kind === "doc_work")
			.map(({ record }) => record.ref.id)
			.sort();
		assert.deepEqual({ ready, ranked }, { ready: ids.sort(), ranked: ids });
	};
	await visible(first, last, notes);
	await f.db.query(`set local engine.job='doc_work';
		insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job, doc_work_id, deal_id, what, owner_party_id)
			values ('next_step', '${newer}', 'email', 'Example', 'doc_work', '${last}', '${f.deal}', 'Confirm terms', '${f.owner}');`);
	await visible(last, notes);
	await f.db.query(`set local engine.job='doc_work';
		insert into reply_draft (doc_work_id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${first}', '${f.mail}', '${f.owner}', 'doc_work', 'Example', 'Example', 'Example')`);
	await visible(first, last, notes);
});

test("concurrent Doc suggestions leave one pending step on the newest email, including retries", async (t) => {
	const f = await fixture(t);
	const newer = await f.addMail();
	await f.db.query(`set local engine.job='old_system';
		update email set conversation_id='shared-thread';
		update activity set happened_at=now()-interval '1 hour' where id='${f.mail}'`);
	const suggest = (id: string, what: string) =>
		nextTransaction(f.writerUrl, "save", async (tx) => {
			await stampNextSave(tx, { job: "doc_work" });
			await tx
				.insertInto("proposal")
				.values({
					activity_id: id,
					activity_kind: "email",
					kind: "next_step",
					deal_id: f.deal,
					what,
					evidence: "Example",
					proposed_by_job: "doc_work",
					owner_party_id: f.owner,
					changed_at: new Date().toISOString(),
				})
				.onConflict((c) => c.doNothing())
				.execute();
		});
	await suggest(f.mail, "First request");
	await Promise.all([
		suggest(newer, "Call"),
		suggest(newer, "Check terms"),
		suggest(f.mail, "Late retry"),
	]);
	await suggest(newer, "Confirm terms");
	await suggest(f.mail, "Stale request");
	await suggest(newer, "Call");
	const pending = async () =>
		(
			await f.db.query(
				"select activity_id,what from proposal where status='pending'",
			)
		).rows;
	assert.deepEqual(await pending(), [
		{ activity_id: newer, what: "Confirm terms" },
	]);
	await f.queue("email_unanswered", newer);
	const { context } = await f.claim();
	assert.partialDeepStrictEqual(context, {
		pending_proposals: [
			{ kind: "next_step", activity_id: newer, what: "Confirm terms" },
		],
	});
});

test("proposal migration retires existing duplicates before indexing and matches fresh schema twice", async (t) => {
	const f = await fixture(t);
	const schema = async () =>
		(
			await f.db.query(`select
		array(select indexdef from pg_indexes where schemaname='next' and tablename='proposal' order by indexname) as indexes,
		array(select pg_get_constraintdef(oid) from pg_constraint where conrelid in ('next.proposal'::regclass,'next.doc_event'::regclass,'next.doc_preference_signal'::regclass) order by conname) as constraints,
		array(select pg_get_functiondef(oid) from pg_proc where pronamespace='next'::regnamespace and proname in ('withdraw_workflow_suggestion','replace_pending_step','settle_filed_requests','supersede_filing') order by proname) as functions`)
		).rows;
	const fresh = await schema();
	await f.db.query(`drop index if exists next.proposal_one_pending_email_step;
		drop trigger if exists replace_pending_step on proposal;
		set local engine.job='doc_work';
		insert into proposal(kind,activity_kind,activity_id,deal_id,evidence,what,proposed_by_job,created_at)
		select 'next_step','email','${f.mail}','${f.deal}','Example','Plan '||n,'doc_work',now()+n*interval '1 second' from generate_series(1,5) n`);
	assert.equal(
		(await f.db.query("select from proposal where status='pending'")).rowCount,
		5,
	);
	for (const run of [1, 2]) {
		await applyProposalDedupe(f.db);
		assert.deepEqual(await schema(), fresh, `migration run ${run}`);
		assert.deepEqual(
			(await f.db.query("select what,status from next.proposal order by what"))
				.rows,
			[1, 2, 3, 4, 5].map((n) => ({
				what: `Plan ${n}`,
				status: n === 5 ? "pending" : "withdrawn",
			})),
		);
	}
});
