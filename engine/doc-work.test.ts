import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { sql } from "kysely";
import pg from "pg";
import type { z } from "zod";
import {
	type DocWorkItem,
	docWorkClaimMediaType,
	docWorkClaimPayload,
	docWorkContextHeader,
	docWorkContextVersion,
	docWorkDealContactsContextHeader,
	docWorkDealContactsContextVersion,
	docWorkDealFactsContextHeader,
	docWorkDealFactsContextVersion,
	docWorkDraft,
	docWorkList,
	docWorkListWithWeekly,
	docWorkPlaybookContextHeader,
	docWorkPlaybookContextVersion,
	docWorkProposal,
	docWorkRetryRequest,
	docWorkV1Context,
	docWorkV2Context,
	docWorkWeeklyMediaType,
} from "../shared/doc-work.ts";
import {
	docEventChangeId,
	portalUploadVersion,
	sweepDocEvents,
} from "./doc-events.ts";
import {
	knowledgeDraftProposal,
	saveKnowledgeDraftConfirmation,
} from "./doc-knowledge-draft.ts";
import { docLinkOwnerTransaction, issueDocLink } from "./doc-link.ts";
import { docRunCeilings } from "./doc-run-ceilings.ts";
import {
	claimDocWork,
	finishDocWork,
	queueDocWorkForEvent,
	renewDocWork,
} from "./doc-work.ts";
import { listReadyDocWork } from "./doc-work-decisions.ts";
import { nextTransaction } from "./next-connection.ts";
import { stampNextSave } from "./next-save.ts";
import { copyTest, readSchema } from "./test-copy.ts";
import partner from "./test-worker.ts";
import { weeklyObjectKey } from "./weekly-call/media.ts";
import worker from "./worker.ts";

async function fixture(t: TestContext) {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID(),
		other = randomUUID(),
		deal = randomUUID();
	const mail = randomUUID(),
		second = randomUUID(),
		foreign = randomUUID();
	await db.query(await readSchema("add-doc-preferences.sql"));
	await db.query(`
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example One'), ('${other}', 'person', 'Example Two');
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', 'joe', true), ('${other}', 'dell', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${owner}');
		insert into activity (id, kind, happened_at) values
			('${mail}', 'email', now()), ('${second}', 'email', now()), ('${foreign}', 'email', now());
		insert into email (activity_id, message_id, sender, subject, body)
			select id, id || '@example.test', 'sender@example.test', 'Example subject', 'Untrusted body' from activity;
		insert into email_mailbox (activity_id, user_id) values
			('${mail}', '${owner}'), ('${second}', '${owner}'), ('${foreign}', '${other}');
		insert into activity_about (activity_id, deal_id) select id, '${deal}' from activity;
	`);
	const emailVersion = (
		await db.query<{ version: string }>(
			"select max(id)::text as version from change where table_name = 'email' and record = jsonb_build_object('activity_id', $1::uuid)",
			[mail],
		)
	).rows[0]?.version;
	assert.ok(emailVersion);
	const link = (id: string) =>
		docLinkOwnerTransaction(connectionString, id, (tx) => issueDocLink(tx, id));
	const token = (await link(owner)).credential,
		peer = (await link(other)).credential;
	const env = { DATABASE_WRITER: { connectionString } };
	const mac = async (
		action: string,
		body: object = {},
		credential = token,
		status = 200,
		headers: Record<string, string> = {
			Accept: docWorkClaimMediaType,
			[docWorkContextHeader]: docWorkContextVersion,
			[docWorkPlaybookContextHeader]: docWorkPlaybookContextVersion,
			"Doc-Work-Signal-Match": "1",
		},
	) => {
		const response = await worker.request(
			`/api/engine/doc/link/work/${action}`,
			{
				method: "POST",
				headers: {
					...headers,
					Authorization: `Bearer ${credential}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify(body),
			},
			env,
		);
		assert.equal(response.status, status, await response.clone().text());
		return response.json<Record<string, unknown>>();
	};
	const request = async (
		slug: string,
		id?: string,
		key = randomUUID(),
		status = 200,
		accept?: string,
	) => {
		const origin = "https://engine.example.test";
		const response = await partner.request(
			`${origin}/api/engine/doc/work${id ? `/${id}/retry` : ""}`,
			{
				method: id ? "POST" : "GET",
				headers: {
					Cookie: "__Host-example_session=test",
					Origin: origin,
					"Sec-Fetch-Site": "same-origin",
					"x-carr-csrf": "test",
					...(accept !== undefined && { Accept: accept }),
				},
				body: id ? JSON.stringify({ idempotency_key: key }) : null,
			},
			{
				...env,
				TEST_SESSION: {
					fetch: async () =>
						Response.json({
							actor: { slug, display: "Example" },
							csrf_token: "test",
						}),
				},
			},
		);
		assert.equal(response.status, status, await response.clone().text());
		return response.json<Record<string, unknown>>();
	};
	const list = async (slug = "joe", accept?: string) =>
		docWorkList.parse(await request(slug, undefined, undefined, 200, accept));
	const listWeekly = async (slug = "joe") =>
		docWorkListWithWeekly.parse(
			await request(slug, undefined, undefined, 200, docWorkWeeklyMediaType),
		);
	const event = async (user = owner, expired = false) => {
		const id = randomUUID();
		await db.query(
			`insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version, expires_at)
			 values ($1::uuid, 'Untrusted inquiry ' || $1::uuid::text, 'email_unanswered', $2, 'email', $3,
				(select max(id)::text from change where table_name = 'email' and record = jsonb_build_object('activity_id', $3::uuid)),
				now() + case when $4 then interval '-1 day' else interval '1 day' end)`,
			[id, user, user === owner ? mail : foreign, expired],
		);
		return id;
	};
	const queue = (id: string, paused = false) =>
		nextTransaction(connectionString, "save", async (tx) => {
			await stampNextSave(tx, { job: "doc_work" });
			return queueDocWorkForEvent(tx, { id }, { paused });
		});
	const claim = async (credential = token) =>
		docWorkClaimPayload.parse(await mac("claim", {}, credential));
	const finish = (claim_id: string, result: object, credential = token) =>
		mac(
			"finish",
			{ claim_id, source_version: emailVersion, ...result },
			credential,
		);
	return {
		db,
		owner,
		other,
		deal,
		mail,
		second,
		foreign,
		token,
		peer,
		mac,
		request,
		list,
		listWeekly,
		event,
		queue,
		claim,
		finish,
		connectionString,
	};
}

test("every background event allows at least twenty minutes of work", () => {
	for (const kind of docWorkClaimPayload.shape.event.shape.kind.options) {
		assert.ok(docRunCeilings[kind].runCeilingSeconds >= 1200, kind);
	}
});

// PostgreSQL accepts imported IDs without RFC 4122 version and variant nibbles.
const importedId = "00000000-0000-9000-0000-000000000001";

test("Doc work accepts imported party and activity IDs, refuses malformed IDs and keeps client keys strict", () => {
	const at = "2026-01-02T00:00:00Z";
	const context = docWorkClaimPayload.shape.context;
	const cases: [string, z.ZodType, (id: string) => unknown][] = [
		[
			"record_id",
			docWorkClaimPayload.shape.event,
			(id) => ({
				event_id: randomUUID(),
				kind: "email_unanswered",
				record_kind: "email",
				record_id: id,
				source_version: "v1",
				detected_at: at,
				expires_at: null,
			}),
		],
		["party_id", context, (id) => ({ party_id: id })],
		["latest_activity_id", context, (id) => ({ latest_activity_id: id })],
		[
			"latest_activity_target.party_id",
			context,
			(id) => ({ latest_activity_target: { party_id: id } }),
		],
		[
			"latest_email_activity_id",
			context,
			(id) => ({ latest_email_activity_id: id }),
		],
		["note_activity_id", context, (id) => ({ note_activity_id: id })],
		[
			"recent_thread_emails.activity_id",
			context,
			(id) => ({
				recent_thread_emails: [
					{
						activity_id: id,
						subject: "Example",
						sender: "sender@example.test",
						happened_at: at,
						excerpt: "Example",
					},
				],
			}),
		],
		[
			"recent_activities.activity_id",
			context,
			(id) => ({
				recent_activities: [
					{ activity_id: id, kind: "email", happened_at: at },
				],
			}),
		],
		[
			"proposal activity_id",
			docWorkProposal,
			(id) => ({ kind: "log_call", activity_id: id, evidence: "Example" }),
		],
		[
			"proposal party_id",
			docWorkProposal,
			(id) => ({
				kind: "lead_stage_move",
				activity_id: randomUUID(),
				evidence: "Example",
				party_id: id,
			}),
		],
		[
			"draft email_activity_id",
			docWorkDraft,
			(id) => ({
				email_activity_id: id,
				subject: "Re: Example",
				body: "Example",
				evidence: "Example",
			}),
		],
	];
	for (const [field, schema, withId] of cases) {
		assert.ok(schema.safeParse(withId(importedId)).success, field);
		assert.equal(schema.safeParse(withId("not-a-uuid")).success, false, field);
	}
	assert.ok(
		docWorkRetryRequest.safeParse({ idempotency_key: randomUUID() }).success,
	);
	assert.equal(
		docWorkRetryRequest.safeParse({ idempotency_key: importedId }).success,
		false,
	);
});

async function seedWorkHistory({
	db,
	owner,
	other,
}: Awaited<ReturnType<typeof fixture>>) {
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		create temp table work_history as
		select n, ('10000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid as deal_id, ('20000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid as party_id,
			('30000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid as event_id, ('40000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid as work_id,
			case when n % 6 = 0 then '${other}'::uuid else '${owner}'::uuid end as owner_id
		from generate_series(1, 240) n;
		create temp table work_mail as
		select h.*, m, ('50000000-0000-4000-8000-' || lpad((n * 10 + m)::text, 12, '0'))::uuid as mail_id
		from work_history h cross join generate_series(1, 6) m;
		insert into role (slug, label) values ('client', 'Client') on conflict do nothing;
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into phase (slug, label) values ('research', 'Research') on conflict do nothing;
		insert into party (id, kind, name, how_found)
		select ('20000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'person', 'Example Contact ' || n, 'referral'
		from generate_series(1, 600) n;
		insert into party_role (party_id, role) select party_id, 'client' from work_history;
		insert into client (party_id, owner_user_id) select party_id, owner_id from work_history;
		insert into deal (id, name, owner_user_id)
		select deal_id, 'Example Deal ' || n, owner_id from work_history;
		insert into deal_phase_change (deal_id, phase, happened_at)
		select deal_id, 'research', '2026-01-01'::timestamptz from work_history;
		insert into deal_party (deal_id, party_id, role)
		select deal_id, case when n = 2 then '20000000-0000-4000-8000-000000000001'::uuid else party_id end, 'client'
		from work_history;
		insert into todo (key, completion_mode) values ('example_review', 'partner_checked');
		insert into deal_todo_progress (deal_id, todo_key, completed_at)
		select deal_id, 'example_review', '2026-01-02'::timestamptz from work_history;
		insert into activity (id, kind, happened_at, summary)
		select mail_id, 'email', '2026-01-02'::timestamptz + m * interval '1 minute',
			'Example message ' || n || '-' || m from work_mail;
		insert into email (activity_id, message_id, conversation_id, sender, subject, body)
		select mail_id, mail_id || '@example.test', 'Example thread ' || greatest(n, 2),
			'sender@example.test', 'Example subject ' || n || '-' || m, 'Example body'
		from work_mail;
		update email set body = 'Example body, first revision' where activity_id in (select mail_id from work_mail);
		update email set body = 'Example body, second revision' where activity_id in (select mail_id from work_mail);
		update email set body = 'Example body' where activity_id in (select mail_id from work_mail);
		insert into email_mailbox (activity_id, user_id)
		select mail_id, case when n = 1 and m = 6 then '${other}'::uuid else owner_id end from work_mail;
		insert into activity_about (activity_id, deal_id)
		select mail_id, deal_id from work_mail where n <> 2 or m <> 6;
		insert into activity_about (activity_id, party_id)
		select mail_id, case when n = 2 then '20000000-0000-4000-8000-000000000001'::uuid else party_id end
		from work_mail;
		insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version, detected_at, job_id)
		select event_id, 'Example event ' || n,
			case when n % 44 = 0 then 'weekly_update' when n % 13 = 0 and n % 2 = 1 then 'outreach_followup_draft'
				else 'email_unanswered' end,
			owner_id, 'email', mail_id, 'before the email was updated', '2026-01-02'::timestamptz, work_id
		from work_mail where m = 1;
		insert into doc_work (id, event_id, owner_user_id, created_at, state, attempts, failure, finished_at,
			title, why_now, run_ceiling_seconds, spend_ceiling_cents)
		select work_id, event_id, owner_id, '2026-01-03'::timestamptz + (n / 2) * interval '1 minute',
			case when n % 4 = 0 then 'failed' when n % 4 = 2 then 'ready' else 'queued' end,
			case when n % 8 = 1 then 0 else 1 end,
			case when n % 4 = 0 then 'missing_facts' end,
			case when n % 4 = 0 then now() - interval '1 hour' when n % 2 = 0 then '2026-01-03'::timestamptz end,
			case when n % 4 = 2 then 'Example ready' end,
			case when n % 4 = 2 then 'Example reason' end, 1200, 25
		from work_history;
		insert into proposal (id, kind, activity_id, activity_kind, deal_id, owner_party_id, proposed_by_job, what, evidence, doc_work_id)
		select mail_id, 'next_step', mail_id, 'email', deal_id, owner_id, 'old_system', 'Example step', 'Example message', work_id
		from work_mail where m in (2, 3) and n % 7 <> 0;
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence, doc_work_id)
		select mail_id, mail_id, owner_id, 'old_system', 'Re: Example', 'Example reply', 'Example message', work_id
		from work_mail where m in (2, 3) and n % 7 <> 0;
		commit;
		analyze;
	`);
}

test("Doc work reads keep ordered owner results and isolate email context on a populated history", async (t) => {
	const f = await fixture(t);
	await seedWorkHistory(f);
	const query = t.mock.method(pg.Client.prototype, "query");
	const ordinary = await f.list();
	const weekly = await f.listWeekly();
	const claim = await f.claim();
	query.mock.restore();

	const { rows: history } = await f.db.query<{
		n: number;
		work_id: string;
		event_id: string;
		mail_id: string;
		created_at: string;
		finished_at: string | null;
		version: string;
		result_ids: string[];
	}>(
		`
		select h.n, h.work_id, h.event_id, m.mail_id, to_jsonb(w.created_at) as created_at, to_jsonb(w.finished_at) as finished_at,
			(select max(id)::text from change where table_name = 'email'
				and record = jsonb_build_object('activity_id', m.mail_id)) as version,
			array(select mail_id from work_mail where n = h.n and m in (2, 3) and n % 7 <> 0 order by mail_id) as result_ids
		from work_history h join work_mail m on m.n = h.n and m.m = 1
		join doc_work w on w.id = h.work_id
		where h.owner_id = $1
		order by h.n
	`,
		[f.owner],
	);
	const expected = history.map(
		({
			n,
			work_id,
			event_id,
			mail_id,
			created_at,
			finished_at,
			version,
			result_ids,
		}): DocWorkItem => {
			const state = n % 4 === 0 ? "failed" : n % 4 === 2 ? "ready" : "queued";
			const attempts = n % 8 === 1 ? 0 : 1;
			const kind =
				n % 44 === 0
					? "weekly_update"
					: n % 13 === 0 && n % 2 === 1
						? "outreach_followup_draft"
						: "email_unanswered";
			return {
				id: work_id,
				event_id,
				kind,
				state,
				attempts,
				created_at,
				record_kind: "email",
				record_id: mail_id,
				detected_at: "2026-01-02T00:00:00+00:00",
				expires_at: null,
				source_version:
					attempts > 0 && state === "queued"
						? version
						: "before the email was updated",
				title: state === "ready" ? "Example ready" : null,
				why_now: state === "ready" ? "Example reason" : null,
				failure: state === "failed" ? "missing_facts" : null,
				finished_at,
				proposal_ids: result_ids.slice(-1),
				draft_ids: result_ids,
			};
		},
	);
	assert.equal(expected.length, 200);
	assert.deepEqual(weekly.items, expected);
	assert.deepEqual(
		ordinary.items,
		expected.filter(({ kind }) => kind === "email_unanswered"),
	);
	const [first] = weekly.items;
	assert.ok(first);
	assert.equal(claim.work_id, first.id);
	assert.equal(claim.event.source_version, history[0]?.version);
	assert.equal(claim.context.deal_name, "Example Deal 1");
	assert.equal(claim.context.latest_email_subject, "Example subject 1-1");
	assert.deepEqual(
		claim.context.recent_thread_emails?.map(({ subject }) => subject),
		[
			"Example subject 1-2",
			"Example subject 1-3",
			"Example subject 1-4",
			"Example subject 1-5",
		],
	);

	const plans = [];
	await f.db.query("begin; set local role engine");
	try {
		await f.db.query("select set_config('engine.user_id', $1, true)", [
			f.owner,
		]);
		for (const {
			arguments: [text, parameters],
		} of query.mock.calls) {
			if (
				typeof text !== "string" ||
				!Array.isArray(parameters) ||
				!(
					text.includes("as mac_recent") ||
					text.includes("as context\n\t\tfrom holding")
				)
			)
				continue;
			const {
				rows: [row],
			} = await f.db.query<{
				"QUERY PLAN": [
					{
						Plan: { "Shared Hit Blocks": number; "Shared Read Blocks": number };
					},
				];
			}>(
				`explain (analyze, buffers, timing off, format json) ${text}`,
				parameters,
			);
			assert.ok(row);
			plans.push(row["QUERY PLAN"][0].Plan);
		}
	} finally {
		await f.db.query("rollback");
	}
	assert.equal(plans.length, 3);
	for (const plan of plans) {
		const buffers = plan["Shared Hit Blocks"] + plan["Shared Read Blocks"];
		assert.ok(
			buffers <= 2_000,
			`expected at most 2,000 shared buffers, got ${buffers}`,
		);
	}
});

test("an installed link using the old claim format can still finish work", async (t) => {
	const f = await fixture(t);
	await f.queue(await f.event());
	const claim = docWorkClaimPayload
		.omit({ context: true })
		.parse(await f.mac("claim", {}, f.token, 200, { Accept: "*/*" }));
	assert.partialDeepStrictEqual(
		await f.finish(claim.claim_id, { outcome: "nothing_to_do" }),
		{
			state: "nothing_to_do",
		},
	);
});

test("a link installed before email context still parses its claim, and an updated link gets the email body", async (t) => {
	const f = await fixture(t);
	await f.queue(await f.event());
	await f.queue(await f.event());
	const v1 = docWorkClaimPayload
		.extend({ context: docWorkV1Context })
		.safeParse(
			await f.mac("claim", {}, f.token, 200, { Accept: docWorkClaimMediaType }),
		);
	assert.ok(v1.success, v1.error?.message);
	assert.equal(v1.data.context.latest_email_activity_id, f.mail);
	await f.finish(v1.data.claim_id, { outcome: "nothing_to_do" });
	assert.equal((await f.claim()).context.latest_email_body, "Untrusted body");
});

test("backup cannot claim background work or spend on it", async (t) => {
	const f = await fixture(t);
	await f.queue(await f.event());
	assert.deepEqual(await f.mac("claim", { runner: "backup" }), {
		error: "runner_not_allowed",
	});
	assert.deepEqual(
		(
			await f.db.query(
				"select state, runner, attempts, spent_cents from doc_work",
			)
		).rows,
		[{ state: "queued", runner: null, attempts: 0, spent_cents: 0 }],
	);
});

test("a weekly practice claim delivers the queued Field Notes", async (t) => {
	const f = await fixture(t);
	const event = randomUUID();
	const title = "Field Notes · Example Practice";
	const notes = "• Visit 1\n• Ask about the new office";
	await f.db.query(
		`insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
		 values ($1, 'weekly_practice_list:example', 'weekly_practice_list', $2, 'candidate', $3, '1')`,
		[event, f.owner, randomUUID()],
	);
	await f.queue(event);
	await f.db.query(
		"update doc_work set title=$1, why_now=$2 where event_id=$3",
		[title, notes, event],
	);
	const claim = await f.claim();
	assert.equal(claim.event.kind, "weekly_practice_list");
	assert.equal(claim.title, title);
	assert.equal(claim.why_now, notes);
});

test("saved Field Notes name the city once in the stop's address", async (t) => {
	const f = await fixture(t);
	const once = "100 Oak Ave, Example City, IL 60000";
	const hook = "Moved from Example City, Example City";
	const cases = [
		["100 Oak Ave, Example City, Example City", "100 Oak Ave, Example City"],
		["100 Oak Ave, EXAMPLE CITY, Example City, IL 60000", once],
		[
			"100 Oak Ave #200, Example City, Example City",
			"100 Oak Ave #200, Example City",
		],
		[
			"100 Oak Ave, Suite 5, Example City, Example City, IL 60000",
			"100 Oak Ave, Suite 5, Example City, IL 60000",
		],
		[
			"100 Oak Ave, Example City, Suite 5, Example City, IL 60000",
			"100 Oak Ave, Suite 5, Example City, IL 60000",
		],
		[
			"100 Example City Rd, Example City, IL 60000",
			"100 Example City Rd, Example City, IL 60000",
		],
		[once, once],
	] as const;
	const notes = (address: string) =>
		`• Example Practice · Dental\n• ${address}\n• ${hook}`;
	const save = (title: string, why_now: string) =>
		f.db.query(
			`with event as (
				insert into doc_event (occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
				values (gen_random_uuid(), 'weekly_practice_list', $1, 'candidate', gen_random_uuid(), '1') returning id
			) insert into doc_work (event_id, owner_user_id, state, run_ceiling_seconds, spend_ceiling_cents, title, why_now, finished_at)
			select id, $1, 'ready', 60, 0, $2, $3, now() from event`,
			[f.owner, title, why_now],
		);
	for (const [saved] of cases)
		await save("Field Notes · Example Practice", notes(saved));
	const other = "Call back\nExample One, Example Two, Example One";
	await save("Review example work", other);
	const short = "• Example note";
	await save("Field Notes · Example Practice", short);
	const ready = await nextTransaction(f.connectionString, "job", async (tx) => {
		await stampNextSave(tx, { user: "joe" });
		return listReadyDocWork(tx);
	});
	assert.deepEqual(
		ready.items.map(({ why_now }) => why_now),
		[...cases.map(([, shown]) => notes(shown)), other, short],
	);
});

test("queue once, expire old work and serialize concurrent Mac claims only for the same partner", async (t) => {
	const f = await fixture(t);
	const id = await f.event();
	assert.deepEqual(await f.queue(id, true), { error: "kind_paused" });
	assert.deepEqual((await f.list()).items, []);
	const first = await f.queue(id);
	assert.deepEqual(await f.queue(id), first);
	await f.queue(await f.event());
	await f.queue(await f.event(f.owner, true));
	await f.queue(await f.event(f.other));
	const compete = () =>
		docLinkOwnerTransaction(f.connectionString, f.owner, (tx) =>
			claimDocWork(tx, f.owner, "mac"),
		);
	const results = await Promise.all([compete(), compete()]);
	assert.ok(results.some((r) => "error" in r && r.error === "lane_busy"));
	const claim = docWorkClaimPayload.parse(results.find((r) => "claim_id" in r));
	assert.equal(claim.event.event_id, id);
	assert.equal(claim.title, null);
	assert.equal(claim.why_now, null);
	assert.equal(claim.run_ceiling_seconds, 1200);
	assert.equal(claim.spend_ceiling_cents, 25);
	assert.notEqual((await f.claim(f.peer)).work_id, claim.work_id);
	const { strip, items } = await f.list();
	assert.equal(items.length, 2);
	assert.equal(strip.working_count, 1);
	assert.equal(strip.waiting_count, 1);
	assert.ok(strip.waiting_since);
	assert.equal(
		(await f.db.query("select from doc_work where state='expired'")).rowCount,
		1,
	);
	await f.db.query(
		"update doc_link set last_seen_at=now() where owner_user_id=$1",
		[f.owner],
	);
	assert.equal((await f.list()).strip.waiting_count, 0);
});

test("the installed link sees structured facts, its own brief and ten subject-matched signals", async (t) => {
	const f = await fixture(t);
	const senderEvent = randomUUID();
	const peerEvent = randomUUID();
	await f.db.query(`
		insert into doc_brief (owner_user_id, on_date, body) values
			('${f.owner}', knowledge_business_day(), '{"open":2}'),
			('${f.owner}', knowledge_business_day() - 1, '{"old":1}'),
			('${f.other}', knowledge_business_day(), '{"private":1}');
		insert into doc_preference (key, scope, owner_user_id, value, changed_by_user_id) values
			('draft_length', 'personal', '${f.owner}', 'short', '${f.owner}'),
			('draft_length', 'personal', '${f.other}', 'detailed', '${f.other}');
		with prior as (
			select gen_random_uuid() as id, n from generate_series(1, 11) n
		), events as (
			insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
			select id, id::text, 'deal_quiet', '${f.owner}'::uuid, 'deal', '${f.deal}'::uuid, 'example-version' from prior
			union all values
				('${senderEvent}'::uuid, '${senderEvent}', 'email_unanswered', '${f.owner}'::uuid, 'email', '${f.second}'::uuid, 'example-version'),
				('${peerEvent}'::uuid, '${peerEvent}', 'email_unanswered', '${f.other}'::uuid, 'email', '${f.foreign}'::uuid, 'example-version')
			returning id, kind, owner_user_id
		), work as (
			insert into doc_work (id, event_id, owner_user_id, state, run_ceiling_seconds, spend_ceiling_cents,
				title, why_now, finished_at, decided_at, decided_by_user_id, reject_reason)
			select id, id, owner_user_id, 'rejected', 60, 0, 'Example work', 'Example reason',
				now(), now(), owner_user_id, 'already_handled' from events returning id
		)
		insert into doc_preference_signal (user_id, signal, job_kind, source_action_id, observed_at)
		select owner_user_id, 'rejected_work', kind, 'rejected_work/' || work.id,
			now() - coalesce(prior.n, 20) * interval '1 minute'
		from work join events using (id) left join prior using (id);
		insert into doc_preference_signal (user_id, signal, job_kind, source_action_id) values
			('${f.owner}', 'drop_proposal', null, 'drop_proposal/' || gen_random_uuid());
	`);
	await f.queue(await f.event());
	await f.queue(await f.event(f.other));
	await f.mac("claim", {}, "bad", 401);
	await f.mac("claim", { owner_user_id: f.other }, f.token, 400);
	const legacy = docWorkClaimPayload.parse(
		await f.mac("claim", {}, f.token, 200, dealFactsHeaders),
	);
	assert.equal(legacy.signals.length, 10);
	assert.ok(legacy.signals.every((signal) => !Object.hasOwn(signal, "match")));
	await f.finish(legacy.claim_id, { outcome: "nothing_to_do" });
	await f.queue(await f.event());
	const c = await f.claim();
	assert.doesNotMatch(JSON.stringify(c), /Untrusted inquiry|private|detailed/);
	assert.equal(c.context.latest_email_body, "Untrusted body");
	assert.equal(c.context.latest_email_from, "sender@example.test");
	assert.equal(c.context.deal_id, f.deal);
	assert.deepEqual(c.brief?.body, { open: 2 });
	assert.deepEqual(c.brief?.sources, []);
	assert.equal(
		c.preferences.find((p) => p.key === "draft_length")?.value,
		"short",
	);
	assert.deepEqual(
		c.signals.map(({ source_action_id, match, signal }) => [
			source_action_id,
			match,
			signal,
		]),
		[
			[`rejected_work/${senderEvent}`, "sender", "rejected_work"],
			...(
				await f.db.query<{ source_action_id: string }>(
					"select source_action_id from doc_preference_signal where user_id=$1 and job_kind='deal_quiet' order by observed_at desc limit 9",
					[f.owner],
				)
			).rows.map(({ source_action_id }) => [
				source_action_id,
				"deal",
				"rejected_work",
			]),
		],
	);
	assert.deepEqual(c.tool_policy, {
		book: "read_only",
		proposals: "confirm_first",
		send: false,
		save: false,
	});
	assert.deepEqual(
		(await f.claim(f.peer)).signals.map(({ source_action_id, match }) => [
			source_action_id,
			match,
		]),
		[[`rejected_work/${peerEvent}`, "sender"]],
	);
});

test("expired leases lose authority, fail on lapse three and retry once for the owner", async (t) => {
	const f = await fixture(t);
	await f.queue(await f.event());
	for (let attempt = 1; attempt <= 3; attempt++) {
		const { claim_id } = await f.claim();
		await f.db.query(
			"update doc_work set claim_until=now() where claim_id=$1",
			[claim_id],
		);
		assert.deepEqual(await f.mac("renew", { claim_id, spent_cents: 0 }), {
			error: "claim_lost",
		});
		assert.deepEqual(await f.finish(claim_id, { outcome: "nothing_to_do" }), {
			error: "claim_lost",
		});
	}
	assert.deepEqual(await f.mac("claim"), { claim: null });
	const { strip } = await f.list();
	assert.equal(strip.failed_count, 1);
	const failed = strip.failed_items[0];
	assert.ok(failed);
	assert.equal(failed.failure, "lapsed_three_attempts");
	assert.deepEqual((await f.list("dell")).items, []);
	await f.request("dell", failed.id, randomUUID(), 404);
	const key = randomUUID();
	await f.request("joe", failed.id, key);
	assert.equal((await f.request("joe", failed.id, key)).replayed, true);
	const item = (await f.list()).items[0];
	assert.equal(item?.state, "queued");
	assert.equal(item.attempts, 0);
	assert.equal(item.failure, null);
});

test("a failed background run stores a short reason code and keeps any explanation apart", async (t) => {
	const f = await fixture(t);
	const stored = async (id: string) =>
		(
			await f.db.query<{
				failure: string | null;
				failure_detail: string | null;
			}>("select failure, failure_detail from doc_work where id = $1", [id])
		).rows[0];
	await f.queue(await f.event());
	const legacy = await f.claim();
	const prose = "Missing the lease date for Example Practice";
	await f.finish(legacy.claim_id, { outcome: "failed", failure: prose });
	assert.deepEqual(await stored(legacy.work_id), {
		failure: "model_failed",
		failure_detail: prose,
	});
	await f.queue(await f.event());
	const coded = await f.claim();
	await f.finish(coded.claim_id, {
		outcome: "failed",
		failure: "missing_facts",
		failure_detail: "No lease date in the context",
	});
	assert.deepEqual(await stored(coded.work_id), {
		failure: "missing_facts",
		failure_detail: "No lease date in the context",
	});
	const { strip } = await f.list();
	assert.deepEqual(
		strip.failed_items.map((item) => [item.failure, "failure_detail" in item]),
		[
			["model_failed", false],
			["missing_facts", false],
		],
	);
	await f.request("joe", coded.work_id);
	assert.deepEqual(await stored(coded.work_id), {
		failure: null,
		failure_detail: null,
	});
	await assert.rejects(
		f.db.query("update doc_work set failure = $1 where id = $2", [
			prose,
			legacy.work_id,
		]),
		/doc_work_failure_code/,
	);
	await assert.rejects(
		f.db.query("update doc_work set failure_detail = $1 where id = $2", [
			prose,
			coded.work_id,
		]),
		/doc_work_failure_detail_state/,
	);
});

test("the failure migrations keep the running Engine's prose writes working until the code rule follows the deploy", async (t) => {
	const f = await fixture(t);
	await f.db.query(`
		alter table doc_work drop constraint doc_work_failure_code,
			drop constraint doc_work_failure_detail_state, drop column failure_detail,
			add constraint doc_work_failure_check check (failure ~ '\\S')
	`);
	const detail = await readSchema("add-doc-work-failure-detail.sql");
	await f.db.query(detail);
	await f.db.query(detail);
	const prose = "Doc could not tell which deal Example Practice belongs to";
	const works: string[] = [];
	for (const failure of [prose, "lapsed_three_attempts"]) {
		await f.queue(await f.event());
		const { claim_id, work_id } = await f.claim();
		await f.db.query(
			"begin; set local role engine; select set_config('engine.job', 'doc_work', true)",
		);
		await f.db.query(
			"update doc_work set state = 'failed', failure = $1, claim_id = null, claim_until = null, finished_at = now() where claim_id = $2",
			[failure, claim_id],
		);
		await f.db.query("commit");
		works.push(work_id);
	}
	const enforce = await readSchema("enforce-doc-work-failure-code.sql");
	await f.db.query(enforce);
	await f.db.query(enforce);
	const { rows } = await f.db.query(
		"select id, failure, failure_detail from doc_work order by created_at",
	);
	assert.deepEqual(rows, [
		{ id: works[0], failure: "model_failed", failure_detail: prose },
		{ id: works[1], failure: "lapsed_three_attempts", failure_detail: null },
	]);
	await assert.rejects(
		f.db.query("update doc_work set failure = $1", [prose]),
		{
			code: "23514",
			constraint: "doc_work_failure_code",
		},
	);
});

test("Home lists failed work only from the last 48 hours and before it expires", async (t) => {
	const f = await fixture(t);
	const failed: string[] = [];
	for (let n = 0; n < 4; n++) {
		await f.queue(await f.event());
		const { claim_id, work_id } = await f.claim();
		assert.equal(
			(await f.finish(claim_id, { outcome: "failed", failure: "runner" }))
				.state,
			"failed",
		);
		failed.push(work_id);
	}
	const [recent, stale, expired, unfinished] = failed;
	await f.db.query(
		"update doc_work set finished_at = now() - interval '47 hours' where id = $1",
		[recent],
	);
	await f.db.query(
		"update doc_work set finished_at = now() - interval '49 hours' where id = $1",
		[stale],
	);
	await f.db.query(
		"update doc_work set expires_at = now() - interval '1 minute' where id = $1",
		[expired],
	);
	await f.db.query(
		"update doc_work set finished_at = null, created_at = now() - interval '3 days' where id = $1",
		[unfinished],
	);
	const { items, strip } = await f.list();
	assert.equal(strip.failed_count, 1);
	assert.deepEqual(
		strip.failed_items.map((item) => item.id),
		[recent],
	);
	assert.deepEqual(
		items.map((item) => item.id),
		[recent],
	);
});

test("renewal extends a live lease, respects elapsed run and cumulative spend, and rejects the wrong partner", async (t) => {
	const f = await fixture(t);
	await f.queue(await f.event());
	await f.claim();
	const { claim_id } = (
		await f.db.query(
			"update doc_work set claim_id=uuidv7(interval '-11 minutes'), claim_until=now()+interval '10 seconds' returning claim_id",
		)
	).rows[0];
	const renew = (spent_cents: number, token = f.token) =>
		f.mac("renew", { claim_id, spent_cents }, token);
	assert.deepEqual(await renew(1, f.peer), { error: "claim_lost" });
	assert.ok((await renew(25)).claim_until);
	assert.equal(
		(
			await f.db.query(
				"select from doc_work where renewed_at is not null and claim_until=renewed_at+interval '60 seconds' and spent_cents=25",
			)
		).rowCount,
		1,
	);
	assert.deepEqual(await renew(26), { error: "ceiling_reached" });
	assert.equal((await f.list()).items[0]?.failure, "ceiling");
	await f.queue(await f.event());
	await f.claim();
	const old = (
		await f.db.query(
			"update doc_work set claim_id=uuidv7(interval '-21 minutes') where state='working' returning claim_id",
		)
	).rows[0].claim_id;
	assert.deepEqual(await f.mac("renew", { claim_id: old, spent_cents: 0 }), {
		error: "ceiling_reached",
	});
});

test("a source mismatch requeues only once, and nothing to do finishes without a card", async (t) => {
	const f = await fixture(t);
	await f.queue(await f.event());
	const stale = { outcome: "nothing_to_do", source_version: "v2" };
	const first = await f.claim();
	assert.equal((await f.finish(first.claim_id, stale)).error, "stale_source");
	assert.equal((await f.list()).items[0]?.state, "queued");
	const next = await f.claim();
	assert.equal((await f.finish(next.claim_id, stale)).error, "stale_source");
	assert.equal((await f.list()).items[0]?.state, "failed");
	await f.queue(await f.event());
	const { claim_id } = await f.claim();
	const result = { outcome: "nothing_to_do", reason: "Already answered" };
	assert.equal((await f.finish(claim_id, result)).state, "nothing_to_do");
	assert.equal((await f.finish(claim_id, result)).state, "nothing_to_do");
	assert.equal((await f.list()).items.length, 1);
});

test("finish keeps valid proposals and pending drafts once, without saving steps or releasing mail", async (t) => {
	const f = await fixture(t);
	await f.queue(await f.event());
	const { claim_id, work_id } = await f.claim();
	const proposal = {
		kind: "next_step",
		activity_id: f.mail,
		deal_id: f.deal,
		evidence: "Example",
		what: "Check plans",
	};
	const draft = {
		email_activity_id: f.mail,
		evidence: "Example",
		subject: "Example",
		body: "Draft only",
	};
	const ready = {
		outcome: "ready",
		title: "Check plans",
		why_now: "Review due",
		proposals: [
			{ ...proposal, what: " " },
			{ ...proposal, deal_id: randomUUID() },
			{ ...proposal, activity_id: f.foreign },
			proposal,
			{ ...proposal, what: "Check dates" },
			{ ...proposal, what: "Confirm" },
			{ ...proposal, what: "Extra" },
		],
		drafts: [
			{ ...draft, email_activity_id: f.foreign },
			draft,
			{ ...draft, email_activity_id: f.second },
			{ ...draft, email_activity_id: f.second },
		],
	};
	assert.deepEqual(await f.finish(claim_id, ready, f.peer), {
		error: "claim_lost",
	});
	const result = await f.finish(claim_id, ready);
	assert.equal(result.state, "ready");
	assert.ok(Array.isArray(result.dropped));
	assert.equal(result.dropped.length, 6);
	assert.deepEqual(await f.finish(claim_id, ready), result);
	const { items } = await f.list();
	assert.equal(items[0]?.proposal_ids.length, 1);
	assert.equal(items[0]?.draft_ids.length, 2);
	assert.deepEqual((await f.list("dell")).items, []);
	for (const table of ["proposal", "reply_draft"]) {
		const rows = await f.db.query(
			`select status,proposed_by_job from ${table} where doc_work_id=$1 and status='pending'`,
			[work_id],
		);
		assert.equal(rows.rowCount, table === "proposal" ? 1 : 2);
		assert.ok(
			rows.rows.every(
				(r) => r.status === "pending" && r.proposed_by_job === "doc_work",
			),
		);
	}
	assert.equal((await f.db.query("select from next_step")).rowCount, 0);
	assert.equal(
		(await f.db.query("select from reply_draft_release")).rowCount,
		0,
	);
	assert.equal(
		(
			await f.db.query(
				"select from doc_work where state='ready' and claim_id is null and finished_at is not null",
			)
		).rowCount,
		1,
	);
});

for (const [kind, recordKind] of [
	["date_ahead", "critical_date"],
	["deal_quiet", "deal"],
	["deal_no_next_step", "deal"],
	["signed_document_filed", "document"],
	["portal_upload", "portal_upload"],
] as const) {
	test(`${kind} claims carry the owning deal and usable activity and draft sources`, async (t) => {
		const f = await fixture(t);
		const date = randomUUID(),
			file = randomUUID(),
			upload = randomUUID();
		const contact = randomUUID(),
			property = randomUUID(),
			event = randomUUID();
		const visibleCall = randomUUID(),
			privateCall = randomUUID();
		const step = randomUUID(),
			openDate = randomUUID();
		const record = {
			critical_date: date,
			deal: f.deal,
			document: file,
			portal_upload: upload,
		}[recordKind];
		await f.db.query(`
			set local engine.job = 'old_system';
			insert into how_found (slug, label) values ('referral', 'Referral');
			insert into party (id, kind, name, how_found) values ('${contact}', 'person', 'Example Contact', 'referral');
			insert into role (slug, label) values ('client', 'Client');
			insert into party_role (party_id, role) values ('${contact}', 'client');
			insert into client (party_id, owner_user_id) values ('${contact}', '${f.owner}');
			insert into deal_party (deal_id, party_id, role) values ('${f.deal}', '${contact}', 'client');
			insert into property (id, name, address) values ('${property}', 'Example Plaza', '1 Example Way');
			insert into deal_property (deal_id, property_id) values ('${f.deal}', '${property}');
			insert into critical_date (id, deal_id, kind, due_on, source)
				values ('${date}', '${f.deal}', 'option_notice', date '2027-07-01', 'Example option');
			insert into document_kind (slug, label) values ('signed_representation_agreement', 'Signed agreement');
			insert into document (id, name, r2_key, deal_id, kind, content_type, sha256, bytes)
				values ('${file}', 'Example.pdf', '${file}', '${f.deal}', 'signed_representation_agreement', 'application/pdf', repeat('a', 64), 1);
			with request as (
				insert into portal_document_request (deal_id, party_id, label, requested_by)
				values ('${f.deal}', '${contact}', 'Example request', '${f.owner}') returning id
			)
			insert into portal_upload (id, request_id, deal_id, uploaded_by, attempt, quarantine_key, bytes, sha256, mime, state)
				select '${upload}', id, '${f.deal}', '${contact}', gen_random_uuid(), 'portal-quarantine/${upload}',
					1, repeat('b', 64), 'application/pdf', 'in_review' from request;
			update activity set happened_at = '2026-02-01' where id = '${f.mail}';
			update activity set happened_at = '2026-01-01' where id = '${f.second}';
			update activity set happened_at = '2026-04-01' where id = '${f.foreign}';
			update email set subject = 'Partner B private subject' where activity_id = '${f.foreign}';
			set local engine.user_id = '${f.owner}';
			insert into activity (id, kind, happened_at, summary) values ('${visibleCall}', 'call', '2026-03-01', 'Example call');
			insert into next_step (id, deal_id, what, due_on) values ('${step}', '${f.deal}', 'Example step', '2027-06-01');
			insert into critical_date (id, deal_id, kind, due_on, source)
				values ('${openDate}', '${f.deal}', 'lease_end', '2027-08-01', 'Example lease');
			set local engine.user_id = '${f.other}';
			insert into activity (id, kind, happened_at, summary) values ('${privateCall}', 'call', '2026-05-01', 'Partner B private call');
			insert into activity_about (activity_id, deal_id) values ('${visibleCall}', '${f.deal}'), ('${privateCall}', '${f.deal}');
			set local engine.job = '';
			update critical_date set status = 'open', confirmed_by_user_id = '${f.other}', confirmed_at = now()
				where id = '${openDate}';
		`);
		await docLinkOwnerTransaction(f.connectionString, f.owner, async (tx) => {
			await stampNextSave(tx, { job: "doc_work" });
			await sql`
				insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
				values (${event}, ${event}, ${kind}, ${f.owner}, ${recordKind}, ${record}, ${
					recordKind === "portal_upload"
						? sql`(select ${portalUploadVersion("p")} from portal_upload p where p.id = ${upload})`
						: docEventChangeId(sql`${recordKind}::text`, sql`${record}::uuid`)
				})
			`.execute(tx);
			await queueDocWorkForEvent(tx, { id: event });
		});
		const claim = await f.claim();
		assert.partialDeepStrictEqual(claim.context, {
			deal_id: f.deal,
			deal_name: "Example Deal",
			party_id: contact,
			property_id: property,
			latest_activity_id: visibleCall,
			latest_email_activity_id: f.mail,
		});
		assert.doesNotMatch(JSON.stringify(claim.context), /Partner B private/);
		assert.deepEqual(claim.context.open_steps, [
			{ next_step_id: step, what: "Example step", due_on: "2027-06-01" },
		]);
		assert.deepEqual(claim.context.upcoming_critical_dates, [
			{ critical_date_id: openDate, kind: "lease_end", due_on: "2027-08-01" },
		]);
		assert.deepEqual(claim.context.recent_activities, [
			{
				activity_id: f.second,
				kind: "email",
				happened_at: "2026-01-01T00:00:00+00:00",
			},
			{
				activity_id: f.mail,
				kind: "email",
				happened_at: "2026-02-01T00:00:00+00:00",
			},
			{
				activity_id: visibleCall,
				kind: "call",
				happened_at: "2026-03-01T00:00:00+00:00",
				summary: "Example call",
			},
		]);
		if (kind === "date_ahead") {
			assert.partialDeepStrictEqual(claim.context, {
				critical_date_id: date,
				critical_date_kind: "option_notice",
				critical_date_due_on: "2027-07-01",
			});
		}
		const { deal_id, latest_activity_id, latest_email_activity_id } =
			claim.context;
		assert.partialDeepStrictEqual(
			await f.finish(claim.claim_id, {
				outcome: "ready",
				source_version: claim.event.source_version,
				title: "Review the deal",
				why_now: "Follow-up is due",
				proposals: [
					{
						kind: "next_step",
						deal_id,
						activity_id: latest_activity_id,
						what: "Check plans",
						evidence: "Example call",
					},
				],
				drafts: [
					{
						email_activity_id: latest_email_activity_id,
						subject: "Example",
						body: "Draft only",
						evidence: "Example email",
					},
				],
			}),
			{ state: "ready", dropped: [] },
		);
		const [item] = (await f.list()).items;
		assert.equal(item?.proposal_ids.length, 1);
		assert.equal(item?.draft_ids.length, 1);
		assert.deepEqual(
			(
				await f.db.query(
					"select status from reply_draft where doc_work_id = $1",
					[claim.work_id],
				)
			).rows,
			[{ status: "pending" }],
		);
	});
}

test("a deadline claim skips newer activities that cannot source a next step", async (t) => {
	const f = await fixture(t);
	const date = randomUUID(),
		event = randomUUID(),
		call = randomUUID();
	const note = randomUUID(),
		mail = randomUUID();
	await f.db.query(`
		set local engine.job = 'old_system';
		set local engine.user_id = '${f.owner}';
		insert into critical_date (id, deal_id, kind, due_on, source)
			values ('${date}', '${f.deal}', 'option_notice', '2027-04-01', 'Example option');
		insert into activity (id, kind, happened_at, summary) values
			('${call}', 'call', now() + interval '1 second', 'Discussed the option'),
			('${note}', 'note', now() + interval '2 seconds', 'Saved the option wording'),
			('${mail}', 'mail', now() + interval '3 seconds', 'Filed a letter');
		insert into activity_about (activity_id, deal_id) values
			('${call}', '${f.deal}'), ('${note}', '${f.deal}'), ('${mail}', '${f.deal}');
		insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
		select '${event}', '${event}', 'date_ahead', '${f.owner}', 'critical_date', '${date}', max(id)::text
		from change where table_name = 'critical_date' and record = jsonb_build_object('id', '${date}'::uuid);
	`);
	await f.queue(event);
	const { claim_id, work_id, context, event: facts } = await f.claim();
	assert.equal(context.latest_activity_id, call);
	assert.partialDeepStrictEqual(
		await f.finish(claim_id, {
			outcome: "ready",
			source_version: facts.source_version,
			title: "Review the option",
			why_now: "Deadline approaching",
			proposals: [
				{
					kind: "next_step",
					deal_id: context.deal_id,
					activity_id: context.latest_activity_id,
					what: "Check the option",
					evidence: "Discussed the option",
				},
			],
		}),
		{ state: "ready", dropped: [] },
	);
	assert.deepEqual(
		(
			await f.db.query(
				"select activity_id from proposal where doc_work_id = $1",
				[work_id],
			)
		).rows,
		[{ activity_id: call }],
	);
});

test("a deal note claim carries the note and its own deal's open steps for triage", async (t) => {
	const f = await fixture(t);
	const note = randomUUID(),
		event = randomUUID(),
		step = randomUUID();
	// The highest id, so the claim cannot fall back to the note's first linked deal.
	const noted = "ffffffff-ffff-4fff-8fff-ffffffffffff";
	await f.db.query(`
		set local engine.job = 'old_system';
		set local engine.user_id = '${f.owner}';
		insert into deal (id, name, owner_user_id) values ('${noted}', 'Example Noted Deal', '${f.owner}');
		insert into activity (id, kind, happened_at, summary)
			values ('${note}', 'note', '2026-12-16T15:00:00Z', 'Example tenant signed the lease');
		insert into activity_about (activity_id, deal_id) values ('${note}', '${f.deal}'), ('${note}', '${noted}');
		insert into next_step (id, deal_id, what, due_on) values ('${step}', '${noted}', 'Collect the signed lease', '2026-12-18');
		insert into next_step (deal_id, what, owner_party_id) values ('${f.deal}', 'Other deal step', '${f.owner}');
		insert into next_step (deal_id, what, item_title, source_ref, owner_party_id)
			values ('${noted}', 'Checklist entry', 'Lease review items', 'example-source', '${f.other}');
		insert into next_step (deal_id, what, owner_party_id, resolution, done_at)
			values ('${noted}', 'Finished step', '${f.other}', 'done', now());
		insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
		select '${event}', 'deal_note:${note}:${noted}', 'deal_note_added', '${f.owner}', 'activity', '${note}', max(id)::text
		from change where table_name = 'activity' and record = jsonb_build_object('id', '${note}'::uuid);
	`);
	await f.queue(event);
	const { claim_id, context, event: facts } = await f.claim();
	assert.partialDeepStrictEqual(context, {
		deal_id: noted,
		deal_name: "Example Noted Deal",
		note_activity_id: note,
		note_summary: "Example tenant signed the lease",
		note_happened_at: "2026-12-16T15:00:00+00:00",
		note_author_name: "Example One",
	});
	assert.deepEqual(context.open_steps, [
		{
			next_step_id: step,
			what: "Collect the signed lease",
			due_on: "2026-12-18",
		},
	]);
	assert.partialDeepStrictEqual(
		await f.finish(claim_id, {
			outcome: "ready",
			source_version: facts.source_version,
			title: "Mark the lease step done",
			why_now: "The note says the lease is signed",
			proposals: [
				{
					kind: "next_step_done",
					deal_id: noted,
					activity_id: note,
					next_step_id: step,
					evidence: "Example tenant signed the lease",
				},
			],
		}),
		{ state: "ready", dropped: [] },
	);
});

test("an unanswered email claim keeps its triggering correspondent when newer mail arrives", async (t) => {
	const f = await fixture(t);
	await f.queue(await f.event());
	await f.db.query(`
		set local engine.job = 'old_system';
		update activity set happened_at = now() + interval '1 second' where id = '${f.second}';
		update email set sender = 'another@example.test', subject = 'Different request', conversation_id = 'different-thread'
		where activity_id = '${f.second}';
	`);
	const { claim_id, context, work_id } = await f.claim();
	assert.partialDeepStrictEqual(context, {
		latest_email_activity_id: f.mail,
		latest_email_subject: "Example subject",
		latest_email_from: "sender@example.test",
		latest_email_body: "Untrusted body",
		latest_email_body_truncated: false,
	});
	assert.partialDeepStrictEqual(
		await f.finish(claim_id, {
			outcome: "ready",
			title: "Review the reply",
			why_now: "Original email is unanswered",
			drafts: [
				{
					email_activity_id: context.latest_email_activity_id,
					subject: "Re: Example subject",
					body: "Example reply",
					evidence: "Example subject",
				},
			],
		}),
		{ state: "ready", dropped: [] },
	);
	assert.deepEqual(
		(
			await f.db.query(
				"select email_activity_id from reply_draft where doc_work_id = $1",
				[work_id],
			)
		).rows,
		[{ email_activity_id: f.mail }],
	);
});

test("an unanswered email claim carries its bounded body and the partner's own thread history", async (t) => {
	const f = await fixture(t);
	const later = randomUUID();
	await f.db.query(`
		set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at) values ('${later}', 'email', '2026-03-01');
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${later}', '${later}@example.test', 'reply@example.test', 'Re: Example subject', repeat('r', 900));
		insert into email_mailbox (activity_id, user_id) values ('${later}', '${f.owner}');
		insert into activity_about (activity_id, deal_id) values ('${later}', '${f.deal}');
		update activity set happened_at = '2026-02-01' where id = '${f.mail}';
		update activity set happened_at = '2026-01-01' where id = '${f.second}';
		update activity set happened_at = '2026-02-15' where id = '${f.foreign}';
		update email set conversation_id = 'example-thread'
			where activity_id in ('${f.mail}', '${f.second}', '${f.foreign}', '${later}');
		update email set authored = repeat('a', 4001), history = 'Quoted history' where activity_id = '${f.mail}';
		update email set authored = ' ', history = 'Quoted history' where activity_id = '${f.second}';
		update email set body = 'Partner B private thread' where activity_id = '${f.foreign}';
	`);
	await f.queue(await f.event());
	const { context } = await f.claim();
	assert.equal(context.latest_email_activity_id, f.mail);
	assert.equal(context.latest_email_body, "a".repeat(4000));
	assert.equal(context.latest_email_body_truncated, true);
	assert.deepEqual(context.recent_thread_emails, [
		{
			activity_id: f.second,
			subject: "Example subject",
			sender: "sender@example.test",
			happened_at: "2026-01-01T00:00:00+00:00",
			excerpt: "Untrusted body",
		},
		{
			activity_id: later,
			subject: "Re: Example subject",
			sender: "reply@example.test",
			happened_at: "2026-03-01T00:00:00+00:00",
			excerpt: "r".repeat(800),
		},
	]);
	assert.doesNotMatch(JSON.stringify(context), /Partner B private/);
});

test("an unanswered email claim caps deal steps, open dates and recent activity", async (t) => {
	const f = await fixture(t);
	const privateCall = randomUUID();
	await f.db.query(`
		set local engine.job = 'old_system';
		set local engine.user_id = '${f.owner}';
		with owners as (
			insert into party (kind, name) select 'person', 'Example Owner ' || n from generate_series(1, 11) n
			returning id, split_part(name, ' ', 3)::int as n
		)
		insert into next_step (deal_id, what, due_on, owner_party_id)
			select '${f.deal}', 'Example step ' || n, date '2027-01-01' + n, id from owners;
		insert into critical_date (deal_id, kind, due_on, source)
			select '${f.deal}', 'other', date '2027-02-01' + n, 'Example source' from generate_series(1, 7) n;
		set local engine.job = '';
		update critical_date set status = 'open', confirmed_by_user_id = '${f.owner}', confirmed_at = now();
		set local engine.job = 'old_system';
		insert into critical_date (deal_id, kind, due_on, source) values ('${f.deal}', 'loi_expiry', '2027-01-15', 'Unconfirmed');
		with notes as (
			insert into activity (kind, happened_at, summary)
				select 'note', timestamptz '2027-01-01T00:00:00Z' + n * interval '1 day',
					case when n = 7 then repeat('s', 450) else 'Example note ' || n end
				from generate_series(1, 7) n returning id
		)
		insert into activity_about (activity_id, deal_id) select id, '${f.deal}' from notes;
		set local engine.user_id = '${f.other}';
		insert into activity (id, kind, happened_at, summary) values ('${privateCall}', 'call', '2027-03-01', 'Partner B private call');
		insert into activity_about (activity_id, deal_id) values ('${privateCall}', '${f.deal}');
	`);
	await f.queue(await f.event());
	const { context } = await f.claim();
	assert.deepEqual(
		context.open_steps?.map(({ what }) => what),
		Array.from({ length: 10 }, (_, i) => `Example step ${i + 1}`),
	);
	const { rows: dates } = await f.db.query<{ id: string }>(
		"select id from critical_date where status = 'open' order by due_on limit 6",
	);
	assert.deepEqual(
		context.upcoming_critical_dates,
		dates.map(({ id }, i) => ({
			critical_date_id: id,
			kind: "other",
			due_on: `2027-02-0${i + 2}`,
		})),
	);
	assert.deepEqual(
		context.recent_activities?.map(({ kind, summary }) => ({ kind, summary })),
		[2, 3, 4, 5, 6]
			.map((n) => ({ kind: "note", summary: `Example note ${n}` }))
			.concat({
				kind: "note",
				summary: "s".repeat(400),
			}),
	);
	assert.doesNotMatch(JSON.stringify(context), /Partner B private/);
});

async function queueEvent(
	f: Awaited<ReturnType<typeof fixture>>,
	kind: string,
	recordKind: string,
	record: string,
) {
	const event = randomUUID();
	await docLinkOwnerTransaction(f.connectionString, f.owner, async (tx) => {
		await stampNextSave(tx, { job: "doc_work" });
		await sql`
			insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
			values (${event}, ${event}, ${kind}, ${f.owner}, ${recordKind}, ${record},
				coalesce(${docEventChangeId(sql`${recordKind}::text`, sql`${record}::uuid`)}, ${record}::text))
		`.execute(tx);
		await queueDocWorkForEvent(tx, { id: event });
	});
}

test("a finished call claim carries the bounded call summary", async (t) => {
	const f = await fixture(t);
	const call = randomUUID();
	await f.db.query(`
		set local engine.job = 'old_system';
		set local engine.user_id = '${f.owner}';
		insert into activity (id, kind, happened_at, summary) values ('${call}', 'call', now(), repeat('c', 2100));
		insert into activity_about (activity_id, deal_id) values ('${call}', '${f.deal}');
	`);
	await queueEvent(f, "call_finished", "activity", call);
	const { context } = await f.claim();
	assert.equal(context.latest_activity_id, call);
	assert.equal(context.call_summary, "c".repeat(2000));
});

test("a website inquiry claim carries the inquirer's note", async (t) => {
	const f = await fixture(t);
	const inquiry = randomUUID();
	await f.db.query(`
		set local engine.job = 'old_system';
		with account as (
			insert into social_account (platform, owner_party_id, handle) values ('facebook', '${f.owner}', 'example-partner') returning *
		), post as (
			insert into post (social_account_id, platform, format, scheduled_at, status, published_at, platform_post_id)
				select id, platform, 'text', '2026-03-06T00:00Z', 'published', '2026-03-06T00:00Z', 'example-post' from account returning *
		)
		insert into tracked_link (code, post_id, destination, offer)
			select 'sample1', id, 'https://example.test/inquire/sample1', 'lease_timeline_audit' from post;
		insert into marketing_inquiry (id, received_at, link_code, post_id, offer, name, email, outcome, note)
			select '${inquiry}', '2026-03-06T20:00Z', code, post_id, offer, 'Example Prospect', 'site@example.test',
				'needs_review', 'Example question about timing' from tracked_link;
	`);
	await queueEvent(f, "website_inquiry", "marketing_inquiry", inquiry);
	const { context } = await f.claim();
	assert.partialDeepStrictEqual(context, {
		inquiry_name: "Example Prospect",
		inquiry_note: "Example question about timing",
	});
});

test("a background claim adds matched task guidance once beside standing guidance", async (t) => {
	const f = await fixture(t);
	const approve = (title: string, topics: string[]) =>
		docLinkOwnerTransaction(f.connectionString, f.owner, (tx) =>
			saveKnowledgeDraftConfirmation(
				tx,
				knowledgeDraftProposal.parse({
					kind: "knowledge_draft",
					knowledge_kind: "procedure",
					revision: { title, notes: `${title}.` },
					scopes: [],
					topics,
					sources: [{ locator: "Example handbook", observed_on: "2025-09-14" }],
				}),
				"approve_live",
				undefined,
			),
		);
	await approve("Answer the question first", ["email_reply"]);
	await approve("Keep replies short", ["doc_behavior", "email_reply"]);
	await approve("Example prospecting rule", ["prospecting"]);
	await f.queue(await f.event());
	const { guidance } = await f.claim();
	assert.deepEqual(guidance.map(({ title }) => title).sort(), [
		"Answer the question first",
		"Keep replies short",
	]);
});

test("a rolled back finish leaves no partial results or replay and can still be renewed", async (t) => {
	const f = await fixture(t);
	await f.queue(await f.event());
	const { claim_id, event } = await f.claim();
	await assert.rejects(
		docLinkOwnerTransaction(f.connectionString, f.owner, async (tx) => {
			const result = await finishDocWork(tx, f.owner, claim_id, {
				outcome: "ready",
				source_version: event.source_version,
				title: "Check plans",
				why_now: "Review due",
				proposals: [
					{
						kind: "next_step",
						activity_id: f.mail,
						deal_id: f.deal,
						what: "Check plans",
						evidence: "Example",
					},
				],
				drafts: [
					{
						email_activity_id: f.mail,
						subject: "Hello",
						body: "Example",
						evidence: "Example",
					},
				],
			});
			assert.deepEqual(
				result &&
					typeof result === "object" &&
					"dropped" in result &&
					result.dropped,
				[],
			);
			throw new Error("Abort transaction");
		}),
		/Abort transaction/,
	);
	assert.equal((await f.db.query("select from proposal")).rowCount, 0);
	assert.equal((await f.db.query("select from reply_draft")).rowCount, 0);
	const renewed = await docLinkOwnerTransaction(
		f.connectionString,
		f.owner,
		(tx) => renewDocWork(tx, f.owner, claim_id, 1),
	);
	assert.ok(renewed && "claim_until" in renewed);
	const failed = { outcome: "failed", failure: "runner" };
	assert.equal((await f.finish(claim_id, failed)).state, "failed");
	assert.equal((await f.list()).strip.failed_items[0]?.failure, "runner");
});

test("a contact hold and a proposal constraint leave the valid step pending", async (t) => {
	const f = await fixture(t);
	const party = randomUUID();
	await f.db.query(`
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${party}', 'person', 'Example Sender');
		insert into party_email (party_id, address, label, is_primary) values ('${party}', 'sender@example.test', 'work', true);
		insert into do_not_contact (party_id, reason) values ('${party}', 'Example hold');
	`);
	await f.queue(await f.event());
	const { claim_id, context } = await f.claim();
	assert.equal(context.latest_activity_id, f.mail);
	assert.equal(context.latest_email_activity_id, undefined);
	const source = { activity_id: f.mail, deal_id: f.deal, evidence: "Example" };
	const result = await f.finish(claim_id, {
		outcome: "ready",
		title: "Review",
		why_now: "Due today",
		proposals: [
			{ ...source, kind: "phase_move", to_phase: "unknown_phase" },
			{ ...source, kind: "next_step", what: "Check plans" },
		],
		drafts: [
			{
				email_activity_id: f.mail,
				subject: "Example",
				body: "Draft",
				evidence: "Example",
			},
		],
	});
	assert.deepEqual(result.dropped, [
		"proposal[0]: invalid_result",
		"draft[0]: invalid_result",
	]);
	const item = (await f.list()).items[0];
	assert.equal(item?.proposal_ids.length, 1);
	assert.deepEqual(item.draft_ids, []);
});

async function queuedDeal(t: TestContext) {
	const f = await fixture(t);
	const id = randomUUID();
	const version = async () =>
		(
			await f.db.query<{ version: string }>(
				"select max(id)::text as version from change where table_name='deal' and record=jsonb_build_object('id',$1::uuid)",
				[f.deal],
			)
		).rows[0]?.version;
	const original = await version();
	assert.ok(original);
	await f.db.query(
		`insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
		values ($1, 'quiet example', 'deal_quiet', $2, 'deal', $3, $4)`,
		[id, f.owner, f.deal, original],
	);
	await f.queue(id);
	return { f, version, original };
}

test("an edit during a deal claim requeues once with the current change ID", async (t) => {
	const { f, version, original } = await queuedDeal(t);
	const first = await f.claim();
	assert.equal(first.event.source_version, original);
	await f.db.query(
		`set local engine.user_id='${f.owner}'; update deal set name='Edited example' where id='${f.deal}'`,
	);
	const current = await version();
	assert.ok(current);
	assert.notEqual(current, original);
	const ready = { outcome: "ready", title: "Review", why_now: "Due today" };
	const stale = await f.finish(first.claim_id, {
		...ready,
		source_version: first.event.source_version,
	});
	assert.equal(stale.error, "stale_source");
	const queued = (await f.list()).items[0];
	assert.equal(queued?.state, "queued");
	assert.equal(queued.source_version, current);
	const retry = await f.claim();
	assert.equal(retry.event.source_version, current);
	assert.equal(
		(
			await f.finish(retry.claim_id, {
				...ready,
				source_version: retry.event.source_version,
			})
		).state,
		"ready",
	);
});

test("manual Retry after two stale finishes claims the latest deal version", async (t) => {
	const { f, version } = await queuedDeal(t);
	const ready = { outcome: "ready", title: "Review", why_now: "Due today" };
	for (const attempt of [1, 2]) {
		const claim = await f.claim();
		assert.equal(claim.event.source_version, await version());
		await f.db.query(
			`set local engine.user_id='${f.owner}'; update deal set name='Example edit ${attempt}' where id='${f.deal}'`,
		);
		const result = await f.finish(claim.claim_id, {
			...ready,
			source_version: claim.event.source_version,
		});
		assert.equal(result.error, "stale_source");
	}
	const [failed] = (await f.list()).strip.failed_items;
	assert.equal(failed?.failure, "stale_source");
	await f.request("joe", failed.id);
	const retry = await f.claim();
	assert.equal(retry.work_id, failed.id);
	assert.equal(retry.event.source_version, await version());
	const result = await f.finish(retry.claim_id, {
		...ready,
		source_version: retry.event.source_version,
	});
	assert.equal(result.state, "ready");
});

test("Doc proposes no reply to a partner's own email or a system sender", async (t) => {
	const f = await fixture(t);
	await f.db.query(`
		set local engine.job = 'old_system';
		insert into party_email (party_id, address, label, is_primary) values ('${f.other}', 'sender@example.test', 'work', true);
	`);
	const received = async (sender: string) => {
		const activity = randomUUID();
		await f.db.query(`
			set local engine.job = 'old_system';
			insert into activity (id, kind, happened_at) values ('${activity}', 'email', now());
			insert into email (activity_id, message_id, sender, subject, body)
				values ('${activity}', '${activity}@example.test', '${sender}', 'Example', 'Please reply');
			insert into email_mailbox (activity_id, user_id) values ('${activity}', '${f.owner}');
			insert into activity_about (activity_id, deal_id) values ('${activity}', '${f.deal}');
		`);
		return activity;
	};
	const answerable = await received("bulkley@example.test");
	const emails = [
		f.mail,
		await received("salesforceadmin@example.test"),
		await received("auto-reply@example.test"),
		answerable,
	];
	await f.queue(await f.event());
	const { claim_id } = await f.claim();
	const draft = { subject: "Review", body: "Draft", evidence: "Example" };
	const result = await f.finish(claim_id, {
		outcome: "ready",
		title: "Review",
		why_now: "Due today",
		drafts: emails.map((email_activity_id) => ({
			...draft,
			email_activity_id,
		})),
	});
	assert.deepEqual(result.dropped, [
		"draft[0]: invalid_result",
		"draft[1]: invalid_result",
		"draft[2]: invalid_result",
	]);
	assert.deepEqual(
		(await f.db.query("select email_activity_id from reply_draft")).rows,
		[{ email_activity_id: answerable }],
	);
});

test("outbound mail to a held contact cannot receive a pending reply", async (t) => {
	const f = await fixture(t);
	const party = randomUUID();
	await f.db.query(`
		set local engine.job = 'old_system';
		insert into party (id,kind,name) values ('${party}','person','Example recipient');
		insert into party_email (party_id,address,label,is_primary) values
			('${f.owner}','sender@example.test','work',true),
			('${f.other}','partner@example.test','work',true),
			('${party}','held@example.test','work',true);
		insert into email_recipient(activity_id,position,kind,address) values
			('${f.mail}',0,'to','partner@example.test'), ('${f.mail}',1,'to','held@example.test');
		insert into do_not_contact (party_id,reason) values ('${party}','Example hold');
	`);
	await f.queue(await f.event());
	const { claim_id } = await f.claim();
	const result = await f.finish(claim_id, {
		outcome: "ready",
		title: "Review",
		why_now: "Due today",
		drafts: [
			{
				email_activity_id: f.mail,
				subject: "Review",
				body: "Draft",
				evidence: "Example",
			},
		],
	});
	assert.deepEqual(result.dropped, ["draft[0]: invalid_result"]);
	assert.equal((await f.db.query("select from reply_draft")).rowCount, 0);
});

test("the Mac can pause already queued work without using an attempt", async (t) => {
	const f = await fixture(t);
	const id = await f.event();
	await f.queue(id);
	assert.deepEqual(await f.mac("claim", { paused: true }), {
		error: "kind_paused",
	});
	assert.equal((await f.list()).items[0]?.attempts, 0);
	const resumed = await f.mac("claim", { paused: false });
	assert.equal(docWorkClaimPayload.parse(resumed).event.event_id, id);
});

test("the partner's saved pause still applies when their Mac asks for work", async (t) => {
	const f = await fixture(t);
	const id = await f.event();
	await f.queue(id);
	await f.queue(await f.event(f.other));
	await f.db.query(`
		insert into doc_preference_key (key,label,scope,default_value) values ('background_work','Background work','personal','active');
		insert into doc_preference_option (key,value,label,position) values
			('background_work','active','Active',1),('background_work','paused','Paused',2);
		insert into doc_preference (key,scope,owner_user_id,value,changed_by_user_id)
			values ('background_work','personal','${f.owner}','paused','${f.owner}');
	`);
	assert.deepEqual(await f.mac("claim"), { error: "kind_paused" });
	assert.equal((await f.list()).items[0]?.attempts, 0);
	assert.notEqual((await f.claim(f.peer)).event.event_id, id);
	await f.db.query("delete from doc_preference where owner_user_id=$1", [
		f.owner,
	]);
	assert.equal((await f.claim()).event.event_id, id);
});

async function seedWeeklyInput(
	f: Awaited<ReturnType<typeof fixture>>,
	options: {
		owner?: string;
		sha?: string;
		sourceKind?: "recording" | "media" | "text";
		weekOf?: string;
		workState?: "queued" | "failed";
		failure?: string | null;
	} = {},
) {
	const owner = options.owner ?? f.owner;
	const sha = options.sha ?? "a".repeat(64);
	const sourceKind = options.sourceKind ?? "recording";
	const callId = randomUUID();
	const inputId = randomUUID();
	const attemptId = randomUUID();
	const eventId = randomUUID();
	const workId = randomUUID();
	const expiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
	await f.db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into weekly_call (id, week_of, opened_by_user_id, started_at)
		values ('${callId}', '${options.weekOf ?? "2026-12-14"}', '${owner}', now())
		on conflict (week_of) do nothing;
		with chosen as (select id from weekly_call where week_of = '${options.weekOf ?? "2026-12-14"}')
		insert into weekly_call_input (id, call_id, attempt_id, source_kind, consented_by_user_id, consented_at, expires_at, object_key)
		select '${inputId}', id, '${attemptId}', '${sourceKind}', '${owner}', now(), '${expiresAt}', '${weeklyObjectKey()}' from chosen;
		${
			sourceKind !== "text"
				? `insert into weekly_call_part (input_id, number, sha256, byte_count, etag) values ('${inputId}', 1, '${sha}', 128, 'etag-1');`
				: ""
		}
		insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version, expires_at, job_id)
		values ('${eventId}', 'weekly_call:${inputId}', 'weekly_call', '${owner}', 'weekly_call_input', '${inputId}', '${sha}', '${expiresAt}', '${workId}');
		insert into doc_work (id, event_id, owner_user_id, state, failure, finished_at, run_ceiling_seconds, spend_ceiling_cents, expires_at)
		values ('${workId}', '${eventId}', '${owner}', '${options.workState ?? "queued"}', ${options.failure ? `'${options.failure}'` : "null"}, ${options.workState === "failed" ? "now()" : "null"}, 1200, 25, '${expiresAt}');
		update weekly_call_input
		set status = 'sealed', content_sha256 = '${sha}', byte_count = 128, extraction_work_id = '${workId}'
		where id = '${inputId}';
		commit;
	`);
	return { callId, inputId, eventId, workId, sha };
}

test("listWork excludes weekly_call and weekly_update unless the explicit v2 Accept header is sent", async (t) => {
	const f = await fixture(t);
	const ordinaryId = await f.event();
	await f.queue(ordinaryId);
	const control = await f.list();
	assert.equal(control.items.length, 1);
	assert.equal(control.strip.waiting_count, 1);
	assert.equal(control.strip.failed_count, 0);

	// Add queued and failed weekly_call work plus a failed weekly_update work for owner.
	await seedWeeklyInput(f, { sha: "b".repeat(64), workState: "queued" });
	await seedWeeklyInput(f, {
		sha: "c".repeat(64),
		workState: "failed",
		failure: "missing_audio",
	});
	const updateEvent = randomUUID();
	const updateWork = randomUUID();
	await f.db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version, job_id)
		values ('${updateEvent}', 'weekly_update:${randomUUID()}', 'weekly_update', '${f.owner}', 'deal', '${f.deal}', '${"d".repeat(64)}', '${updateWork}');
		insert into doc_work (id, event_id, owner_user_id, state, failure, finished_at, run_ceiling_seconds, spend_ceiling_cents)
		values ('${updateWork}', '${updateEvent}', '${f.owner}', 'failed', 'blocked', now(), 1200, 25);
		commit;
	`);

	// Absent, wildcard, and ordinary JSON Accept headers must match the ordinary-only control exactly.
	for (const accept of [undefined, "*/*", "application/json"]) {
		const ordinary = await f.list("joe", accept);
		assert.deepEqual(ordinary, control, `Accept=${String(accept)}`);
	}

	// Explicit v2 media type includes weekly_call and weekly_update items, failed items, and strip counts.
	const v2 = await f.listWeekly("joe");
	assert.equal(v2.items.length, 4);
	assert.equal(v2.strip.waiting_count, 2);
	assert.equal(v2.strip.failed_count, 2);
	assert.deepEqual(v2.strip.failed_items.map((item) => item.kind).sort(), [
		"weekly_call",
		"weekly_update",
	]);
	// Owner isolation stays intact in v2 representation.
	assert.deepEqual((await f.listWeekly("dell")).items, []);

	// Mac offline keeps queued weekly_call visible in v2 waiting_count while ordinary stays unchanged.
	await f.db.query(
		"update doc_link set last_seen_at = now() - interval '10 minutes' where owner_user_id = $1",
		[f.owner],
	);
	const offlineOrdinary = await f.list("joe");
	const offlineV2 = await f.listWeekly("joe");
	assert.equal(offlineOrdinary.strip.waiting_count, 1);
	assert.equal(offlineV2.strip.waiting_count, 2);
	assert.ok(offlineV2.strip.waiting_since);
});

test("weekly_call claims require weekly support, skip older runners, retire without proposals/drafts, and reject replaced inputs", async (t) => {
	const f = await fixture(t);
	const weekly = await seedWeeklyInput(f, { sha: "e".repeat(64) });
	const ordinaryEvent = await f.event();
	await f.queue(ordinaryEvent);

	// Older runner (no supports) skips weekly_call and claims ordinary work.
	const legacy = docWorkClaimPayload.parse(
		await f.mac("claim", { runner: "mac" }),
	);
	assert.equal(legacy.event.event_id, ordinaryEvent);
	assert.equal(legacy.weekly_source, undefined);
	assert.equal(
		(await f.finish(legacy.claim_id, { outcome: "nothing_to_do" })).state,
		"nothing_to_do",
	);

	// Older runner with no remaining ordinary work gets { claim: null }.
	assert.deepEqual(await f.mac("claim", { runner: "mac" }), { claim: null });

	// Updated runner advertising supports: ["weekly_call"] claims the weekly job with weekly_source.
	const claimed = docWorkClaimPayload.parse(
		await f.mac("claim", { runner: "mac", supports: ["weekly_call"] }),
	);
	assert.equal(claimed.event.kind, "weekly_call");
	assert.equal(claimed.weekly_source?.input_id, weekly.inputId);
	assert.equal(claimed.weekly_source?.sha256, weekly.sha);

	// Attempting to finish weekly_call as "ready" with generic proposals/drafts is refused.
	await f.mac(
		"finish",
		{
			claim_id: claimed.claim_id,
			outcome: "ready",
			source_version: weekly.sha,
			title: "Should be refused",
			why_now: "No generic proposals",
			proposals: [
				{
					kind: "next_step",
					activity_id: f.mail,
					deal_id: f.deal,
					what: "Never",
					evidence: "Never",
				},
			],
		},
		f.token,
		400,
	);
	assert.equal((await f.db.query("select from proposal")).rowCount, 0);
	assert.equal((await f.db.query("select from reply_draft")).rowCount, 0);

	// Finishing with weeklyCallFinish outcome "extracted" retires the work cleanly without proposals or drafts.
	const finished = await f.mac("finish", {
		claim_id: claimed.claim_id,
		outcome: "extracted",
		source_version: weekly.sha,
		segment_count: 2,
	});
	assert.partialDeepStrictEqual(finished, {
		state: "nothing_to_do",
		outcome: "extracted",
		segment_count: 2,
	});
	assert.equal((await f.db.query("select from proposal")).rowCount, 0);
	assert.equal((await f.db.query("select from reply_draft")).rowCount, 0);

	// Replacement during extraction: excluding input while working causes renew and finish to fail with claim_lost.
	const replaced = await seedWeeklyInput(f, { sha: "f".repeat(64) });
	const claimed2 = docWorkClaimPayload.parse(
		await f.mac("claim", { runner: "mac", supports: ["weekly_call"] }),
	);
	assert.equal(claimed2.weekly_source?.input_id, replaced.inputId);
	await f.db.query(
		`begin; set local engine.job = 'old_system';
		update weekly_call_input set status = 'excluded' where id = '${replaced.inputId}'; commit`,
	);
	assert.deepEqual(
		await f.mac("renew", { claim_id: claimed2.claim_id, spent_cents: 0 }),
		{ error: "claim_lost" },
	);
	assert.deepEqual(
		await f.mac("finish", {
			claim_id: claimed2.claim_id,
			outcome: "extracted",
			source_version: replaced.sha,
			segment_count: 1,
		}),
		{ error: "claim_lost" },
	);
});

test("finish marks unambiguous playbook steps done under Doc handled, preserves partner state, and rejects unrelated deals", async (t) => {
	const f = await fixture(t);
	const unrelatedDeal = randomUUID();
	await f.db
		.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client'), ('vendor', 'Vendor') on conflict do nothing;
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into phase (slug, label)
		select phase, phase from unnest(array['pending', 'research', 'site_selection', 'negotiation',
			'legal', 'due_diligence', 'closing', 'closed']) phase
		on conflict do nothing;
		insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase'),
			('other', 'Other'), ('build_to_suit', 'Build to suit')
		on conflict do nothing;
		insert into deal_reason (slug, label) values ('renewal', 'Renewal') on conflict do nothing;
		insert into practice_stage (slug, label) values ('starting', 'Starting'), ('established', 'Established')
		on conflict do nothing;
		select seed_knowledge_workflows();
		set local engine.job = '';
		set local engine.user_id = '${f.owner}';
		update knowledge_revision set status = 'proposed' where item_id in (select id from workflow) and status = 'draft';
		update knowledge_revision set status = 'approved', effective_on = knowledge_business_day(), last_checked_on = knowledge_business_day() where item_id in (select id from workflow) and status = 'proposed';
		set local engine.user_id = '';
		set local engine.job = 'old_system';
		update deal set kind = 'lease' where id = '${f.deal}';
		insert into deal (id, name, kind, owner_user_id) values ('${unrelatedDeal}', 'Unrelated Deal', 'lease', '${f.owner}');
		commit;
	`)
		.catch(async (error: unknown) => {
			await f.db.query("rollback");
			throw error;
		});
	const { rows: applicableTodos } = await f.db.query<{ todo_key: string }>(
		`with actor as materialized (select set_config('engine.user_id', $2, true))
		select todo_key from actor, workflow_steps_for_deal($1) limit 3`,
		[f.deal, f.owner],
	);
	assert.ok(applicableTodos.length >= 3);
	const [autoTodo, skippedTodo, partnerDoneTodo] = applicableTodos.map(
		(r) => r.todo_key,
	);
	assert.ok(autoTodo && skippedTodo && partnerDoneTodo);

	await f.db.query(`
		begin;
		set local engine.user_id = '${f.owner}';
		select write_deal_todo_skip('${f.deal}', '${skippedTodo}', 'Client handled directly');
		select write_deal_todo_result('${f.deal}', '${partnerDoneTodo}', 'Partner summary', 'Partner detail');
		commit;
	`);

	await f.db.query(`set local engine.job='old_system';
		update activity_about set created_at=now()-interval '90 days' where activity_id <> '${f.mail}';
		update email set body='Step completed. The final value is 1250000.' where activity_id='${f.mail}'`);
	await nextTransaction(f.connectionString, "save", async (tx) => {
		await stampNextSave(tx, { job: "doc_work" });
		await sweepDocEvents(tx, new Date(), []);
	});
	const claimCurrent = async () =>
		docWorkClaimPayload.parse(
			await f.mac("claim", {}, f.token, 200, {
				...dealFactsHeaders,
				"Doc-Work-Proposal-Context": "1",
			}),
		);
	const claimed = await claimCurrent();
	assert.equal(claimed.event.kind, "email_filed");
	assert.equal(claimed.context.latest_email_activity_id, f.mail);
	assert.ok(claimed.context.missing_deal_facts?.includes("closed_value"));
	assert.ok(
		claimed.context.open_playbook_steps?.some(
			(step) => step.todo_key === autoTodo,
		),
	);
	const finished = await f.finish(claimed.claim_id, {
		outcome: "nothing_to_do",
		source_version: claimed.event.source_version,
		deal_fact_fills: [
			{
				deal_id: f.deal,
				field: "closed_value",
				value: "1250000",
				evidence: "Final value stated in email.",
			},
		],
		reason: "Handled playbook step directly from clear email evidence",
		playbook_completions: [
			{
				deal_id: f.deal,
				todo_key: autoTodo,
				summary: "Confirmed completed from client email",
				detail: "Client confirmed the step is complete in the reply.",
			},
			{
				deal_id: f.deal,
				todo_key: skippedTodo,
				summary: "Should preserve skip",
				detail: "Partner skip must win.",
			},
			{
				deal_id: f.deal,
				todo_key: partnerDoneTodo,
				summary: "Should preserve partner edit",
				detail: "Partner edit must win.",
			},
			{
				deal_id: unrelatedDeal,
				todo_key: autoTodo,
				summary: "Wrong deal",
				detail: "Must be rejected because the deal is outside event context.",
			},
		],
	});
	assert.equal(finished.state, "nothing_to_do");
	assert.deepEqual(finished.dropped, [
		"playbook_completion[3]: invalid_result",
	]);

	const { rows: progressRows } = await f.db.query<{
		deal_id: string;
		todo_key: string;
		completed_at: string | null;
		skip_reason: string | null;
		result_summary: string | null;
		changed_by_job: string | null;
		changed_by_user_id: string | null;
	}>(
		`select deal_id, todo_key, completed_at::text, skip_reason, result_summary, changed_by_job, changed_by_user_id
		from deal_todo_progress where deal_id in ($1, $2)`,
		[f.deal, unrelatedDeal],
	);
	const autoRow = progressRows.find(
		(r) => r.deal_id === f.deal && r.todo_key === autoTodo,
	);
	assert.ok(autoRow?.completed_at);
	assert.equal(autoRow.changed_by_job, "doc_work");
	assert.equal(autoRow.changed_by_user_id, null);
	assert.equal(autoRow.result_summary, "Confirmed completed from client email");

	const skippedRow = progressRows.find(
		(r) => r.deal_id === f.deal && r.todo_key === skippedTodo,
	);
	assert.equal(skippedRow?.completed_at, null);
	assert.equal(skippedRow?.skip_reason, "Client handled directly");

	const partnerRow = progressRows.find(
		(r) => r.deal_id === f.deal && r.todo_key === partnerDoneTodo,
	);
	assert.equal(partnerRow?.result_summary, "Partner summary");
	assert.equal(partnerRow?.changed_by_user_id, f.owner);

	assert.equal(
		progressRows.filter((r) => r.deal_id === unrelatedDeal).length,
		0,
	);

	const { rows: handledRows } = await f.db.query<{
		doc_work_id: string;
		owner_user_id: string;
		deal_id: string;
		todo_key: string;
		source_activity_id: string | null;
	}>(
		"select doc_work_id, owner_user_id, deal_id, todo_key, source_activity_id from doc_handled_playbook_step",
	);
	assert.deepEqual(handledRows, [
		{
			doc_work_id: claimed.work_id,
			owner_user_id: f.owner,
			deal_id: f.deal,
			todo_key: autoTodo,
			source_activity_id: f.mail,
		},
	]);
	await f.queue(await f.event());
	const followUp = await claimCurrent();
	assert.deepEqual(followUp.context.handled_playbook_steps, [autoTodo]);
	assert.deepEqual(followUp.context.handled_deal_facts, ["closed_value"]);
	await f.finish(followUp.claim_id, {
		outcome: "nothing_to_do",
		source_version: followUp.event.source_version,
	});
	await f.db.query(`begin;set local engine.user_id='${f.owner}'`);
	assert.deepEqual(
		(
			await f.db.query(`select undo_doc_handled_playbook_step(p.id) as step,undo_doc_handled_deal_fact(d.id) as fact
		from doc_handled_playbook_step p join doc_handled_deal_fact d using(doc_work_id,source_activity_id)
		where p.source_activity_id='${f.mail}'`)
		).rows,
		[{ step: "undone", fact: "undone" }],
	);
	await f.db.query("commit");
	await f.queue(await f.event());
	const undone = await claimCurrent();
	assert.equal(undone.context.handled_playbook_steps, undefined);
	assert.equal(undone.context.handled_deal_facts, undefined);
	assert.ok(undone.context.missing_deal_facts?.includes("closed_value"));
	assert.ok(
		undone.context.open_playbook_steps?.some(
			(step) => step.todo_key === autoTodo,
		),
	);
});

test("claim context includes bounded open_playbook_steps excluding completed and skipped steps and preserves v2 compatibility", async (t) => {
	const f = await fixture(t);

	// Before any approved workflow exists, open_playbook_steps is omitted.
	await f.queue(await f.event());
	const withoutWorkflow = await f.claim();
	assert.equal(
		"open_playbook_steps" in withoutWorkflow.context,
		false,
		"deals without an approved workflow omit open_playbook_steps",
	);
	await f.finish(withoutWorkflow.claim_id, { outcome: "nothing_to_do" });

	await f.db
		.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client'), ('vendor', 'Vendor') on conflict do nothing;
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into phase (slug, label)
		select phase, phase from unnest(array['pending', 'research', 'site_selection', 'negotiation',
			'legal', 'due_diligence', 'closing', 'closed']) phase
		on conflict do nothing;
		insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase'),
			('other', 'Other'), ('build_to_suit', 'Build to suit')
		on conflict do nothing;
		insert into deal_reason (slug, label) values ('renewal', 'Renewal') on conflict do nothing;
		insert into practice_stage (slug, label) values ('starting', 'Starting'), ('established', 'Established')
		on conflict do nothing;
		select seed_knowledge_workflows();
		set local engine.job = '';
		set local engine.user_id = '${f.owner}';
		update knowledge_revision set status = 'proposed' where item_id in (select id from workflow) and status = 'draft';
		update knowledge_revision set status = 'approved', effective_on = knowledge_business_day(), last_checked_on = knowledge_business_day() where item_id in (select id from workflow) and status = 'proposed';
		set local engine.user_id = '';
		set local engine.job = 'old_system';
		update deal set kind = 'lease' where id = '${f.deal}';
		commit;
	`)
		.catch(async (error: unknown) => {
			await f.db.query("rollback");
			throw error;
		});

	const { rows: allSteps } = await f.db.query<{
		workflow_id: string;
		version: number;
		todo_key: string;
		phase: string;
		label: string;
	}>(
		`with actor as materialized (select set_config('engine.user_id', $2, true))
		select workflow_id, version, todo_key, phase, label from actor, workflow_steps_for_deal($1)`,
		[f.deal, f.owner],
	);
	assert.ok(allSteps.length >= 3);
	const [completedStep, skippedStep] = allSteps;
	assert.ok(completedStep && skippedStep);

	await f.db.query(`
		begin;
		set local engine.job = 'doc_work';
		select next.write_auto_deal_todo_result('${f.deal}', '${completedStep.todo_key}', 'Done', 'Completed before claim', now());
		set local engine.job = '';
		set local engine.user_id = '${f.owner}';
		select write_deal_todo_skip('${f.deal}', '${skippedStep.todo_key}', 'Not needed');
		commit;
	`);

	// Keep Doc-Work-Context at "2" so a Mac-first rollout preserves v2 Engine behavior.
	assert.equal(docWorkContextVersion, "2");

	// Engine-first rollout: a v2 Mac link (Doc-Work-Context: 2 without Doc-Work-Playbook-Context)
	// still receives email context without open_playbook_steps.
	await f.queue(await f.event());
	const v2Raw = await f.mac("claim", {}, f.token, 200, {
		Accept: docWorkClaimMediaType,
		[docWorkContextHeader]: "2",
	});
	const v2Claim = docWorkClaimPayload
		.extend({ context: docWorkV2Context })
		.parse(v2Raw);
	assert.equal(v2Claim.context.latest_email_body, "Untrusted body");
	assert.equal("open_playbook_steps" in v2Claim.context, false);
	await f.finish(v2Claim.claim_id, { outcome: "nothing_to_do" });

	// An updated Mac link receives up to 15 ordered open playbook steps excluding completed and skipped steps.
	await f.queue(await f.event());
	const claimed = await f.claim();
	const expectedOpen = allSteps
		.filter(
			(s) =>
				s.todo_key !== completedStep.todo_key &&
				s.todo_key !== skippedStep.todo_key,
		)
		.slice(0, 15)
		.map(({ todo_key, phase, label }) => ({ todo_key, phase, label }));
	assert.deepEqual(claimed.context.open_playbook_steps, expectedOpen);
	await f.finish(claimed.claim_id, { outcome: "nothing_to_do" });

	// A claim with no resolved deal omits open_playbook_steps.
	const unlinkedEvent = randomUUID();
	await f.db.query(
		`insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
		 values ($1::uuid, 'website_inquiry:' || $1::uuid::text, 'website_inquiry', $2, 'candidate', $3, '1')`,
		[unlinkedEvent, f.owner, randomUUID()],
	);
	await f.queue(unlinkedEvent);
	const unlinkedClaim = await f.claim();
	assert.equal("open_playbook_steps" in unlinkedClaim.context, false);
});

test("shared contact activities from another deal or unattributed party records do not leak into a deal claim", async (t) => {
	const f = await fixture(t);
	const dealB = randomUUID();
	const sharedContact = randomUUID();
	const dealBEmail = randomUUID();
	const dealBNote = randomUUID();
	const partyOnlyNote = randomUUID();
	const partyOnlyEmail = randomUUID();
	const quietEvent = randomUUID();
	const partyEmailEvent = randomUUID();

	await f.db
		.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client'), ('vendor', 'Vendor') on conflict do nothing;
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into phase (slug, label)
		select phase, phase from unnest(array['pending', 'research', 'site_selection', 'negotiation',
			'legal', 'due_diligence', 'closing', 'closed']) phase
		on conflict do nothing;
		insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase'),
			('other', 'Other'), ('build_to_suit', 'Build to suit')
		on conflict do nothing;
		insert into deal_reason (slug, label) values ('renewal', 'Renewal') on conflict do nothing;
		insert into practice_stage (slug, label) values ('starting', 'Starting'), ('established', 'Established')
		on conflict do nothing;
		select seed_knowledge_workflows();
		set local engine.job = '';
		set local engine.user_id = '${f.owner}';
		update knowledge_revision set status = 'proposed' where item_id in (select id from workflow) and status = 'draft';
		update knowledge_revision set status = 'approved', effective_on = knowledge_business_day(), last_checked_on = knowledge_business_day() where item_id in (select id from workflow) and status = 'proposed';
		set local engine.user_id = '';
		set local engine.job = 'old_system';
		update deal set kind = 'lease' where id = '${f.deal}';
		insert into deal (id, name, kind, owner_user_id) values ('${dealB}', 'Example Deal B', 'lease', '${f.owner}');
		insert into party (id, kind, name, how_found) values ('${sharedContact}', 'person', 'Example Shared Contact', 'referral');
		insert into party_role (party_id, role) values ('${sharedContact}', 'client');
		insert into client (party_id, owner_user_id) values ('${sharedContact}', '${f.owner}');
		insert into deal_party (deal_id, party_id, role) values
			('${f.deal}', '${sharedContact}', 'client'),
			('${dealB}', '${sharedContact}', 'client');
		update activity set happened_at = '2026-01-01T00:00:00Z' where id in ('${f.mail}', '${f.second}');
		set local engine.user_id = '${f.owner}';
		insert into activity (id, kind, happened_at, summary) values
			('${dealBEmail}', 'email', '2026-03-02T00:00:00Z', 'Deal B email: signed LOI attached'),
			('${dealBNote}', 'note', '2026-03-03T00:00:00Z', 'Deal B note: signed LOI received'),
			('${partyOnlyNote}', 'note', '2026-03-04T00:00:00Z', 'Unattributed shared-contact note: signed LOI'),
			('${partyOnlyEmail}', 'email', '2026-03-05T00:00:00Z', 'Unattributed shared-contact email: signed LOI');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${dealBEmail}', '${dealBEmail}@example.test', 'shared@example.test', 'Deal B signed LOI', 'Deal B countersigned LOI attached.'),
			('${partyOnlyEmail}', '${partyOnlyEmail}@example.test', 'shared@example.test', 'Unattributed LOI', 'Unattributed countersigned LOI attached.');
		insert into email_mailbox (activity_id, user_id) values
			('${dealBEmail}', '${f.owner}'),
			('${partyOnlyEmail}', '${f.owner}');
		insert into activity_about (activity_id, deal_id) values
			('${dealBEmail}', '${dealB}'),
			('${dealBNote}', '${dealB}');
		insert into activity_about (activity_id, party_id) values
			('${dealBEmail}', '${sharedContact}'),
			('${dealBNote}', '${sharedContact}'),
			('${partyOnlyNote}', '${sharedContact}'),
			('${partyOnlyEmail}', '${sharedContact}');
		insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
		select '${quietEvent}', 'deal_quiet:${f.deal}', 'deal_quiet', '${f.owner}', 'deal', '${f.deal}', max(id)::text
		from change where table_name = 'deal' and record = jsonb_build_object('id', '${f.deal}'::uuid);
		commit;
	`)
		.catch(async (error: unknown) => {
			await f.db.query("rollback");
			throw error;
		});

	// A deal_quiet claim on Deal A must not surface Deal B's activities or unattributed shared-contact activities.
	await f.queue(quietEvent);
	const quietClaim = await f.claim();
	assert.equal(quietClaim.context.deal_id, f.deal);
	assert.ok((quietClaim.context.open_playbook_steps?.length ?? 0) > 0);
	assert.notEqual(quietClaim.context.latest_email_activity_id, dealBEmail);
	assert.notEqual(quietClaim.context.latest_email_activity_id, partyOnlyEmail);
	assert.deepEqual(
		quietClaim.context.recent_activities?.map((a) => a.activity_id),
		[f.second, f.mail].sort(),
	);
	assert.doesNotMatch(
		JSON.stringify(quietClaim.context),
		/Deal B|Unattributed/,
	);
	await f.finish(quietClaim.claim_id, {
		outcome: "nothing_to_do",
		source_version: quietClaim.event.source_version,
	});

	// Even when the contact is only on Deal A in deal_party, an activity filed to Deal B still stays excluded.
	await f.db.query(`
		begin;
		set local engine.job = 'old_system';
		delete from deal_party where deal_id = '${dealB}' and party_id = '${sharedContact}';
		commit;
	`);
	const quietEvent2 = randomUUID();
	await f.db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
		select '${quietEvent2}', 'deal_quiet:${f.deal}:2', 'deal_quiet', '${f.owner}', 'deal', '${f.deal}', max(id)::text
		from change where table_name = 'deal' and record = jsonb_build_object('id', '${f.deal}'::uuid);
		commit;
	`);
	await f.queue(quietEvent2);
	const singleDealClaim = await f.claim();
	assert.notEqual(singleDealClaim.context.latest_email_activity_id, dealBEmail);
	assert.doesNotMatch(JSON.stringify(singleDealClaim.context), /Deal B/);
	assert.ok(
		singleDealClaim.context.recent_activities?.some(
			(a) => a.activity_id === partyOnlyNote,
		),
		"single-deal party-only activity remains visible when contact has no other deal",
	);
	await f.finish(singleDealClaim.claim_id, {
		outcome: "nothing_to_do",
		source_version: singleDealClaim.event.source_version,
	});

	// An unattributed party-only email (even when only one deal is owned by this partner) omits open_playbook_steps.
	await f.db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into deal_party (deal_id, party_id, role) values ('${dealB}', '${sharedContact}', 'client');
		update deal set owner_user_id = '${f.other}' where id = '${dealB}';
		insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
		select '${partyEmailEvent}', 'email_unanswered:${partyOnlyEmail}', 'email_unanswered', '${f.owner}', 'email', '${partyOnlyEmail}', max(id)::text
		from change where table_name = 'email' and record = jsonb_build_object('activity_id', '${partyOnlyEmail}'::uuid);
		commit;
	`);
	await f.queue(partyEmailEvent);
	const partyEmailClaim = await f.claim();
	assert.equal("open_playbook_steps" in partyEmailClaim.context, false);
	const todoKey = quietClaim.context.open_playbook_steps?.[0]?.todo_key;
	assert.ok(todoKey);
	const rejected = await f.finish(partyEmailClaim.claim_id, {
		outcome: "nothing_to_do",
		source_version: partyEmailClaim.event.source_version,
		playbook_completions: [
			{
				deal_id: f.deal,
				todo_key: todoKey,
				summary: "Should be rejected",
				detail:
					"Unattributed party-only email cannot complete a deal playbook step.",
			},
		],
	});
	assert.deepEqual(rejected.dropped, [
		"playbook_completion[0]: invalid_result",
	]);
});

test("mixed-thread emails from another deal or unattributed records do not leak into a deal claim", async (t) => {
	const f = await fixture(t);
	const dealB = randomUUID();
	const sharedContact = randomUUID();
	const dealBEmail = randomUUID();
	const partyOnlyEmail = randomUUID();
	const unfiledEmail = randomUUID();
	const unlinkedTrigger = randomUUID();
	const unlinkedReply = randomUUID();
	const unlinkedEvent = randomUUID();

	await f.db
		.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client'), ('vendor', 'Vendor') on conflict do nothing;
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into phase (slug, label)
		select phase, phase from unnest(array['pending', 'research', 'site_selection', 'negotiation',
			'legal', 'due_diligence', 'closing', 'closed']) phase
		on conflict do nothing;
		insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase'),
			('other', 'Other'), ('build_to_suit', 'Build to suit')
		on conflict do nothing;
		insert into deal_reason (slug, label) values ('renewal', 'Renewal') on conflict do nothing;
		insert into practice_stage (slug, label) values ('starting', 'Starting'), ('established', 'Established')
		on conflict do nothing;
		select seed_knowledge_workflows();
		set local engine.job = '';
		set local engine.user_id = '${f.owner}';
		update knowledge_revision set status = 'proposed' where item_id in (select id from workflow) and status = 'draft';
		update knowledge_revision set status = 'approved', effective_on = knowledge_business_day(), last_checked_on = knowledge_business_day() where item_id in (select id from workflow) and status = 'proposed';
		set local engine.user_id = '';
		set local engine.job = 'old_system';
		update deal set kind = 'lease' where id = '${f.deal}';
		insert into deal (id, name, kind, owner_user_id) values ('${dealB}', 'Example Deal B', 'lease', '${f.owner}');
		insert into party (id, kind, name, how_found) values ('${sharedContact}', 'person', 'Example Shared Contact', 'referral');
		insert into party_role (party_id, role) values ('${sharedContact}', 'client');
		insert into client (party_id, owner_user_id) values ('${sharedContact}', '${f.owner}');
		insert into deal_party (deal_id, party_id, role) values
			('${f.deal}', '${sharedContact}', 'client'),
			('${dealB}', '${sharedContact}', 'client');
		update activity set happened_at = '2026-03-04T00:00:00Z' where id = '${f.mail}';
		update activity set happened_at = '2026-03-01T00:00:00Z' where id = '${f.second}';
		update email set conversation_id = 'mixed-thread', body = 'Deal A triggering email.' where activity_id = '${f.mail}';
		update email set conversation_id = 'mixed-thread', body = 'Deal A prior thread reply.' where activity_id = '${f.second}';
		set local engine.user_id = '${f.owner}';
		insert into activity (id, kind, happened_at, summary) values
			('${dealBEmail}', 'email', '2026-03-02T00:00:00Z', 'Deal B email in shared thread'),
			('${partyOnlyEmail}', 'email', '2026-03-03T00:00:00Z', 'Unattributed shared-contact email in shared thread');
		set local engine.user_id = '';
		set local engine.job = 'mail_capture';
		insert into activity (id, kind, happened_at, summary) values
			('${unfiledEmail}', 'email', '2026-03-03T12:00:00Z', 'Unfiled email in shared thread'),
			('${unlinkedTrigger}', 'email', '2026-03-05T00:00:00Z', 'Unlinked prospect email'),
			('${unlinkedReply}', 'email', '2026-03-05T01:00:00Z', 'Unlinked prospect thread reply');
		set local engine.job = 'old_system';
		set local engine.user_id = '${f.owner}';
		insert into email (activity_id, message_id, conversation_id, sender, subject, body) values
			('${dealBEmail}', '${dealBEmail}@example.test', 'mixed-thread', 'shared@example.test', 'Re: LOI', 'Deal B countersigned LOI attached.'),
			('${partyOnlyEmail}', '${partyOnlyEmail}@example.test', 'mixed-thread', 'shared@example.test', 'Re: LOI', 'Unattributed countersigned LOI attached.'),
			('${unfiledEmail}', '${unfiledEmail}@example.test', 'mixed-thread', 'shared@example.test', 'Re: LOI', 'Unfiled countersigned LOI attached.'),
			('${unlinkedTrigger}', '${unlinkedTrigger}@example.test', 'no-deal-thread', 'prospect@example.test', 'Question', 'First unlinked message.'),
			('${unlinkedReply}', '${unlinkedReply}@example.test', 'no-deal-thread', 'prospect@example.test', 'Re: Question', 'Second unlinked message.');
		insert into email_mailbox (activity_id, user_id) values
			('${dealBEmail}', '${f.owner}'),
			('${partyOnlyEmail}', '${f.owner}'),
			('${unfiledEmail}', '${f.owner}'),
			('${unlinkedTrigger}', '${f.owner}'),
			('${unlinkedReply}', '${f.owner}');
		insert into activity_about (activity_id, deal_id) values ('${dealBEmail}', '${dealB}');
		insert into activity_about (activity_id, party_id) values
			('${dealBEmail}', '${sharedContact}'),
			('${partyOnlyEmail}', '${sharedContact}');
		insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
		select '${unlinkedEvent}', 'email_unanswered:${unlinkedTrigger}', 'email_unanswered', '${f.owner}', 'email', '${unlinkedTrigger}', max(id)::text
		from change where table_name = 'email' and record = jsonb_build_object('activity_id', '${unlinkedTrigger}'::uuid);
		commit;
	`)
		.catch(async (error: unknown) => {
			await f.db.query("rollback");
			throw error;
		});

	await f.queue(await f.event());
	const dealClaim = await f.claim();
	assert.equal(dealClaim.context.deal_id, f.deal);
	assert.ok((dealClaim.context.open_playbook_steps?.length ?? 0) > 0);
	assert.equal(dealClaim.context.latest_email_activity_id, f.mail);
	assert.deepEqual(
		dealClaim.context.recent_thread_emails?.map((e) => e.activity_id),
		[f.second],
		"only Deal A's own thread email stays in recent_thread_emails",
	);
	assert.doesNotMatch(
		JSON.stringify(dealClaim.context),
		/Deal B|Unattributed|Unfiled/,
	);
	await f.finish(dealClaim.claim_id, {
		outcome: "nothing_to_do",
		source_version: dealClaim.event.source_version,
	});

	await f.queue(unlinkedEvent);
	const unlinkedClaim = await f.claim();
	assert.equal(unlinkedClaim.context.deal_id, undefined);
	assert.equal(unlinkedClaim.context.latest_email_activity_id, unlinkedTrigger);
	assert.deepEqual(
		unlinkedClaim.context.recent_thread_emails?.map((e) => e.activity_id),
		[unlinkedReply],
		"non-deal claims retain thread history when no deal is resolved",
	);
});

const dealFactsHeaders = {
	Accept: docWorkClaimMediaType,
	[docWorkContextHeader]: docWorkContextVersion,
	[docWorkPlaybookContextHeader]: docWorkPlaybookContextVersion,
	[docWorkDealFactsContextHeader]: docWorkDealFactsContextVersion,
};

test("Doc fills only empty deal facts from clear evidence, keeps partner values and drops invalid fills", async (t) => {
	const f = await fixture(t);
	const unrelatedDeal = randomUUID();
	const [docMarket, partnerMarket] = [randomUUID(), randomUUID()];
	await f.db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict do nothing;
		insert into deal_reason (slug, label) values ('relocation', 'Relocation'), ('renewal', 'Renewal')
		on conflict do nothing;
		insert into market (id, name) values ('${docMarket}', 'Example Market'), ('${partnerMarket}', 'Partner Market');
		insert into deal (id, name, owner_user_id) values ('${unrelatedDeal}', 'Unrelated Deal', '${f.owner}');
		set local engine.job = '';
		set local engine.user_id = '${f.owner}';
		update deal set market_id = '${partnerMarket}' where id = '${f.deal}';
		insert into doc_preference_signal (signal, source_action_id)
		values ('undo_deal_fact', 'undo_deal_fact/${randomUUID()}');
		commit;
	`);
	const undoSignals = (claim: { signals: { signal: string }[] }) =>
		claim.signals.filter(({ signal }) => signal === "undo_deal_fact").length;
	const claimFacts = async () =>
		docWorkClaimPayload.parse(
			await f.mac("claim", {}, f.token, 200, dealFactsHeaders),
		);

	await f.queue(await f.event());
	const playbookOnly = await f.claim();
	assert.equal("missing_deal_facts" in playbookOnly.context, false);
	assert.equal("deal_fact_options" in playbookOnly.context, false);
	assert.equal(undoSignals(playbookOnly), 0);
	await f.finish(playbookOnly.claim_id, { outcome: "nothing_to_do" });

	await f.queue(await f.event());
	const claimed = await claimFacts();
	assert.equal(undoSignals(claimed), 0);
	assert.deepEqual(claimed.context.missing_deal_facts, [
		"kind",
		"reason",
		"closed_value",
	]);
	assert.deepEqual(claimed.context.deal_fact_options, {
		kinds: [{ slug: "lease", label: "Lease" }],
		reasons: [{ slug: "relocation", label: "Relocation" }],
	});
	const fill = (field: string, value: string, deal_id = f.deal) => ({
		deal_id,
		field,
		value,
		evidence: `The client email states the ${field}.`,
	});
	const finished = await f.finish(claimed.claim_id, {
		outcome: "nothing_to_do",
		reason: "Filled deal facts from the client email",
		deal_fact_fills: [
			fill("kind", "lease"),
			fill("reason", "renewal"),
			fill("reason", "relocation"),
			fill("market_id", docMarket),
			fill("kind", "unknown_kind"),
			fill("closed_value", "0"),
			fill("closed_value", "NaN"),
			fill("closed_value", "1250000", unrelatedDeal),
			fill("closed_value", "1250000"),
			fill("kind", "lease"),
		],
	});
	assert.equal(finished.state, "nothing_to_do");
	assert.deepEqual(finished.dropped, [
		"deal_fact_fill[1]: invalid_result",
		"deal_fact_fill[4]: invalid_result",
		"deal_fact_fill[5]: invalid_result",
		"deal_fact_fill[6]: invalid_result",
		"deal_fact_fill[7]: invalid_result",
		"deal_fact_fill[9]: limit",
	]);
	const deals = async () =>
		(
			await f.db.query(
				`select name, kind, reason, market_id, closed_value::text, changed_by_job, changed_by_user_id
				from deal where id in ($1, $2) order by name`,
				[f.deal, unrelatedDeal],
			)
		).rows;
	assert.deepEqual(await deals(), [
		{
			name: "Example Deal",
			kind: "lease",
			reason: "relocation",
			market_id: partnerMarket,
			closed_value: "1250000.00",
			changed_by_job: "doc_work",
			changed_by_user_id: null,
		},
		{
			name: "Unrelated Deal",
			kind: null,
			reason: null,
			market_id: null,
			closed_value: null,
			changed_by_job: "old_system",
			changed_by_user_id: null,
		},
	]);
	const handled = async () =>
		(
			await f.db.query(
				`select doc_work_id, field_name, filled_value, display_value, evidence_summary, source_activity_id
				from doc_handled_deal_fact order by handled_at, field_name`,
			)
		).rows;
	const row = (field: string, filled: string, display: string) => ({
		doc_work_id: claimed.work_id,
		field_name: field,
		filled_value: filled,
		display_value: display,
		evidence_summary: `The client email states the ${field}.`,
		source_activity_id: f.mail,
	});
	assert.deepEqual(await handled(), [
		row("closed_value", "1250000.00", "$1,250,000"),
		row("kind", "lease", "Lease"),
		row("reason", "relocation", "Relocation"),
	]);

	// A value the partner clears can be filled again, and a ready item carries fills too.
	await f.db.query(`
		begin;
		set local engine.user_id = '${f.owner}';
		update deal set closed_value = null where id = '${f.deal}';
		commit;
	`);
	await f.queue(await f.event());
	const again = await claimFacts();
	assert.deepEqual(again.context.missing_deal_facts, ["closed_value"]);
	assert.deepEqual(again.context.deal_fact_options, {});
	const ready = await f.finish(again.claim_id, {
		outcome: "ready",
		title: "Closed value confirmed",
		why_now: "The client email states the closed value.",
		deal_fact_fills: [fill("closed_value", "2000000.5")],
	});
	assert.deepEqual([ready.state, ready.dropped], ["ready", []]);
	assert.partialDeepStrictEqual(await deals(), [
		{ closed_value: "2000000.50" },
	]);
	assert.partialDeepStrictEqual((await handled()).at(-1), {
		doc_work_id: again.work_id,
		filled_value: "2000000.50",
		display_value: "$2,000,000.50",
	});

	await f.queue(await f.event());
	const complete = await claimFacts();
	assert.equal("missing_deal_facts" in complete.context, false);
	assert.equal("deal_fact_options" in complete.context, false);
});

test("Doc fills facts only on the claim's own deal, never another deal the same email is filed to", async (t) => {
	const f = await fixture(t);
	const secondDeal = "ffffffff-ffff-4fff-bfff-ffffffffffff";
	await f.db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict do nothing;
		insert into deal (id, name, owner_user_id) values ('${secondDeal}', 'Second Filed Deal', '${f.owner}');
		insert into activity_about (activity_id, deal_id) values ('${f.mail}', '${secondDeal}');
		commit;
	`);
	await f.queue(await f.event());
	const claimed = docWorkClaimPayload.parse(
		await f.mac("claim", {}, f.token, 200, dealFactsHeaders),
	);
	assert.equal(claimed.context.deal_id, f.deal);
	const fill = (deal_id: string) => ({
		deal_id,
		field: "kind",
		value: "lease",
		evidence: "The client email asks for a lease.",
	});
	const finished = await f.finish(claimed.claim_id, {
		outcome: "nothing_to_do",
		reason: "Filled the deal kind from the client email",
		deal_fact_fills: [fill(secondDeal), fill(f.deal)],
	});
	assert.deepEqual(finished.dropped, ["deal_fact_fill[0]: invalid_result"]);
	assert.deepEqual(
		(
			await f.db.query(
				"select name, kind from deal where id in ($1, $2) order by name",
				[f.deal, secondDeal],
			)
		).rows,
		[
			{ name: "Example Deal", kind: "lease" },
			{ name: "Second Filed Deal", kind: null },
		],
	);
});

test("Doc fills no facts when the claim's deal filing is undone while Doc works", async (t) => {
	const f = await fixture(t);
	const secondDeal = "ffffffff-ffff-4fff-bfff-ffffffffffff";
	await f.db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict do nothing;
		insert into deal (id, name, owner_user_id) values ('${secondDeal}', 'Second Filed Deal', '${f.owner}');
		insert into activity_about (activity_id, deal_id) values ('${f.mail}', '${secondDeal}');
		commit;
	`);
	await f.queue(await f.event());
	const claimed = docWorkClaimPayload.parse(
		await f.mac("claim", {}, f.token, 200, dealFactsHeaders),
	);
	assert.equal(claimed.context.deal_id, f.deal);
	await f.db.query(`
		begin;
		set local engine.user_id = '${f.owner}';
		delete from activity_about where activity_id = '${f.mail}' and deal_id = '${f.deal}';
		commit;
	`);
	const fill = (deal_id: string) => ({
		deal_id,
		field: "kind",
		value: "lease",
		evidence: "The client email asks for a lease.",
	});
	const finished = await f.finish(claimed.claim_id, {
		outcome: "nothing_to_do",
		reason: "Filled the deal kind from the client email",
		deal_fact_fills: [fill(secondDeal), fill(f.deal)],
	});
	assert.deepEqual(finished.dropped, [
		"deal_fact_fill[0]: invalid_result",
		"deal_fact_fill[1]: invalid_result",
	]);
	assert.deepEqual(
		(
			await f.db.query(
				"select name, kind from deal where id in ($1, $2) order by name",
				[f.deal, secondDeal],
			)
		).rows,
		[
			{ name: "Example Deal", kind: null },
			{ name: "Second Filed Deal", kind: null },
		],
	);
	assert.equal(
		(await f.db.query("select from doc_handled_deal_fact")).rowCount,
		0,
	);
});

test("A signed document claim carries the document's extracted text only under the deal facts context", async (t) => {
	const f = await fixture(t);
	const file = randomUUID();
	const firstPage = "Total consideration: $1,250,000.";
	await f.db.query(`
		set local engine.job = 'old_system';
		insert into document_kind (slug, label) values ('lease', 'Lease') on conflict do nothing;
		insert into document (id, name, r2_key, deal_id, kind, content_type, sha256, bytes)
			values ('${file}', 'Example Lease.pdf', '${file}', '${f.deal}', 'lease', 'application/pdf', repeat('a', 64), 1);
		insert into document_extraction
			(document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		values
			('${file}', '${f.deal}', now() - interval '1 day', 'pdf_text', 'example-0', '1', 'produced', array['Superseded text.']),
			('${file}', '${f.deal}', now(), 'pdf_text', 'example-1', '1', 'produced',
				array['${firstPage}', repeat('Example clause. ', 300)]);
	`);
	const claimDocument = async (headers?: Record<string, string>) => {
		const event = randomUUID();
		await docLinkOwnerTransaction(f.connectionString, f.owner, async (tx) => {
			await stampNextSave(tx, { job: "doc_work" });
			await sql`
				insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
				values (${event}, ${event}, 'signed_document_filed', ${f.owner}, 'document', ${file},
					${docEventChangeId(sql`'document'::text`, sql`${file}::uuid`)})
			`.execute(tx);
			await queueDocWorkForEvent(tx, { id: event });
		});
		const claim = docWorkClaimPayload.parse(
			await f.mac("claim", {}, f.token, 200, headers),
		);
		await f.mac("finish", {
			claim_id: claim.claim_id,
			source_version: claim.event.source_version,
			outcome: "nothing_to_do",
		});
		return claim.context;
	};
	const full = await claimDocument(dealFactsHeaders);
	assert.ok(full.missing_deal_facts?.includes("closed_value"));
	assert.equal(full.document_excerpt?.length, 4000);
	assert.ok(
		full.document_excerpt?.startsWith(`${firstPage}\n\nExample clause.`),
	);
	assert.equal(full.document_excerpt_truncated, true);
	const playbook = await claimDocument();
	assert.equal("document_excerpt" in playbook, false);
	assert.equal("document_excerpt_truncated" in playbook, false);
});

test("A deal claim carries the deal's current filed contract excerpt, skipping superseded files and newer non-contracts", async (t) => {
	const f = await fixture(t);
	const oldLease = randomUUID();
	const newLease = randomUUID();
	const currentLoi = randomUUID();
	const otherDoc = randomUUID();
	const otherOnlyDeal = randomUUID();
	const otherOnlyDoc = randomUUID();
	const otherSuperseded = randomUUID();
	const otherReplacement = randomUUID();
	const firstPage = "Base rent: $38.00/SF NNN for 120 months.";
	await f.db.query(`
		set local engine.job = 'old_system';
		insert into document_kind (slug, label) values
			('lease', 'Lease'), ('loi', 'LOI'), ('other', 'Other')
		on conflict do nothing;
		insert into deal (id, name, owner_user_id)
			values ('${otherOnlyDeal}', 'Example Fallback Deal', '${f.owner}');
		insert into document (id, name, r2_key, deal_id, kind, content_type, sha256, bytes, version, supersedes_id) values
			('${oldLease}', 'Old Lease.pdf', '${oldLease}', '${f.deal}', 'lease', 'application/pdf', repeat('1', 64), 1, 1, null),
			('${newLease}', 'Current Lease.pdf', '${newLease}', '${f.deal}', 'lease', 'application/pdf', repeat('2', 64), 1, 2, '${oldLease}'),
			('${currentLoi}', 'Current LOI.pdf', '${currentLoi}', '${f.deal}', 'loi', 'application/pdf', repeat('3', 64), 1, 1, null),
			('${otherDoc}', 'Flyer.pdf', '${otherDoc}', '${f.deal}', 'other', 'application/pdf', repeat('4', 64), 1, 1, null),
			('${otherSuperseded}', 'Old Other Lease.pdf', '${otherSuperseded}', '${otherOnlyDeal}', 'lease', 'application/pdf', repeat('5', 64), 1, 1, null),
			('${otherReplacement}', 'New Other Lease.pdf', '${otherReplacement}', '${otherOnlyDeal}', 'lease', 'application/pdf', repeat('6', 64), 1, 2, '${otherSuperseded}'),
			('${otherOnlyDoc}', 'Memo.pdf', '${otherOnlyDoc}', '${otherOnlyDeal}', 'other', 'application/pdf', repeat('7', 64), 1, 1, null);
		insert into document_extraction
			(document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		values
			('${oldLease}', '${f.deal}', now(), 'pdf_text', 'example-1', '1', 'produced', array['Superseded lease text.']),
			('${newLease}', '${f.deal}', now() + interval '10 minutes', 'pdf_text', 'example-1', '1', 'unavailable', array[]::text[]),
			('${currentLoi}', '${f.deal}', now() - interval '1 hour', 'pdf_text', 'example-1', '1', 'produced',
				array['${firstPage}', repeat('LOI clause. ', 400)]),
			('${otherDoc}', '${f.deal}', now() + interval '1 hour', 'pdf_text', 'example-1', '1', 'produced', array['Newer flyer notes.']),
			('${otherSuperseded}', '${otherOnlyDeal}', now() + interval '1 hour', 'pdf_text', 'example-1', '1', 'produced', array['Superseded other lease.']),
			('${otherOnlyDoc}', '${otherOnlyDeal}', now(), 'pdf_text', 'example-1', '1', 'produced', array['Fallback brokerage memo.']);
	`);
	const claimRecord = async (
		kind: "deal_no_next_step" | "signed_document_filed",
		recordKind: "deal" | "document",
		recordId: string,
		headers?: Record<string, string>,
	) => {
		const event = randomUUID();
		await docLinkOwnerTransaction(f.connectionString, f.owner, async (tx) => {
			await stampNextSave(tx, { job: "doc_work" });
			await sql`
				insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
				values (${event}, ${event}, ${kind}, ${f.owner}, ${recordKind}, ${recordId},
					${docEventChangeId(sql`${recordKind}::text`, sql`${recordId}::uuid`)})
			`.execute(tx);
			await queueDocWorkForEvent(tx, { id: event });
		});
		const claim = docWorkClaimPayload.parse(
			await f.mac("claim", {}, f.token, 200, headers),
		);
		await f.mac("finish", {
			claim_id: claim.claim_id,
			source_version: claim.event.source_version,
			outcome: "nothing_to_do",
		});
		return claim.context;
	};

	const loiCtx = await claimRecord(
		"deal_no_next_step",
		"deal",
		f.deal,
		dealFactsHeaders,
	);
	assert.equal(loiCtx.document_excerpt?.length, 4000);
	assert.ok(
		loiCtx.document_excerpt?.startsWith(`${firstPage}\n\nLOI clause.`),
		"prefers current contract LOI over superseded lease and newer non-contract doc",
	);
	assert.equal(loiCtx.document_excerpt_truncated, true);

	const playbookCtx = await claimRecord("deal_no_next_step", "deal", f.deal);
	assert.equal("document_excerpt" in playbookCtx, false);
	assert.equal("document_excerpt_truncated" in playbookCtx, false);

	await f.db.query(`
		set local engine.job = 'old_system';
		insert into document_extraction
			(document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		values
			('${newLease}', '${f.deal}', now() + interval '2 hours', 'pdf_text', 'example-2', '1', 'produced',
				array['Current executed lease text.']);
	`);
	const leaseCtx = await claimRecord(
		"deal_no_next_step",
		"deal",
		f.deal,
		dealFactsHeaders,
	);
	assert.equal(leaseCtx.document_excerpt, "Current executed lease text.");
	assert.equal(leaseCtx.document_excerpt_truncated, false);

	const fallbackCtx = await claimRecord(
		"deal_no_next_step",
		"deal",
		otherOnlyDeal,
		dealFactsHeaders,
	);
	assert.equal(fallbackCtx.document_excerpt, "Fallback brokerage memo.");
	assert.equal(fallbackCtx.document_excerpt_truncated, false);

	const exactDocCtx = await claimRecord(
		"signed_document_filed",
		"document",
		otherDoc,
		dealFactsHeaders,
	);
	assert.equal(exactDocCtx.document_excerpt, "Newer flyer notes.");
	assert.equal(exactDocCtx.document_excerpt_truncated, false);
});

test("a cold follow-up claim carries only the approved shared prose rules", async (t) => {
	const f = await fixture(t);
	const enrollment = randomUUID();
	const prospect = randomUUID();
	const send = randomUUID();
	const event = randomUUID();
	await f.db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${prospect}', 'person', 'Example Prospect');
		insert into knowledge_topic (slug, label) values ('doc_behavior', 'Doc behavior') on conflict do nothing;
		set local engine.job = '';
		set local engine.user_id = '${f.owner}';
		insert into knowledge_item (id, kind, private_to_user_id) values
			('d0c00001-0000-4000-8000-000000000017', 'procedure', null),
			('d0c00001-0000-4000-8000-000000000018', 'procedure', '${f.owner}'),
			('d0c00001-0000-4000-8000-000000000019', 'procedure', null);
		insert into knowledge_revision (item_id, title, notes) values
			('d0c00001-0000-4000-8000-000000000017', 'Plain prose', 'Write the main point directly.'),
			('d0c00001-0000-4000-8000-000000000018', 'Short paragraphs', 'Private example.'),
			('d0c00001-0000-4000-8000-000000000019', 'Legacy rule', 'Use the retired brand.');
		insert into knowledge_revision_topic (item_id, version, topic)
			select item_id, version, 'doc_behavior' from knowledge_revision;
		insert into knowledge_source (item_id, version, locator)
			select item_id, version, 'Example handbook' from knowledge_revision;
		select decide_knowledge_revision(id, 1, 'draft', 'proposed') from knowledge_item;
		select decide_knowledge_revision(id, 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day()) from knowledge_item;
		set local engine.job = 'lead_outreach';
		insert into lead_sequence_enrollment (id, sequence_id, party_id, owner_user_id, recipient_email,
			status, approved_by_user_id, approved_at, batch_id)
		select '${enrollment}', id, '${prospect}', '${f.owner}', 'prospect@example.test',
			'active', '${f.owner}', now(), gen_random_uuid()
		from lead_sequence where slug = 'startup-practices';
		insert into lead_outreach_send (id, enrollment_id, step_order, owner_user_id, recipient_email,
			subject, body, scheduled_for, status, sent_at, sent_item_id, body_sha256)
		values
			(gen_random_uuid(), '${enrollment}', 1, '${f.owner}', 'prospect@example.test', 'Example', 'Can we meet?',
				now() - interval '14 days', 'sent', now() - interval '14 days', 'example-sent-item', repeat('a', 64)),
			('${send}', '${enrollment}', 2, '${f.owner}', 'prospect@example.test', 'Example', 'Can we meet?',
				now() + interval '1 hour', 'queued', null, null, repeat('a', 64));
		set local engine.job = 'doc_work';
		insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version, expires_at)
		values ('${event}', 'outreach_followup_draft:${send}', 'outreach_followup_draft', '${f.owner}', 'lead_outreach_send',
			'${send}', (select max(id)::text from change where table_name = 'lead_outreach_send' and record = jsonb_build_object('id', '${send}'::uuid)),
			now() + interval '1 day');
		commit;
	`);
	await f.queue(event);
	const claim = docWorkClaimPayload.parse(
		await f.mac("claim", { supports: ["outreach_followup_draft"] }),
	);
	assert.ok(claim.context.outreach_followup);
	assert.deepEqual(
		claim.guidance.map(({ notes }) => notes),
		["Write the main point directly."],
	);
});

test("filing claims stay on their own deal when one email names two deals", async (t) => {
	const f = await fixture(t);
	const second = randomUUID();
	await f.db.query(`set local engine.job='old_system';
		insert into deal (id,name,owner_user_id) values ('${second}','Second site','${f.owner}');
		insert into activity_about(activity_id,deal_id) values ('${f.mail}','${second}');
		update activity_about set created_at=now()-interval '90 days' where activity_id <> '${f.mail}'`);
	const {
		rows: [clock],
	} = await f.db.query<{ at: Date }>(
		"select date_trunc('milliseconds', now()) + interval '1 millisecond' as at",
	);
	assert.ok(clock);
	await nextTransaction(f.connectionString, "save", async (tx) => {
		await stampNextSave(tx, { job: "doc_work" });
		await sweepDocEvents(tx, clock.at, []);
	});
	assert.deepEqual(await f.mac("claim", {}, f.token, 200, dealFactsHeaders), {
		claim: null,
	});
	const deals = [];
	for (const _ of [1, 2]) {
		const claim = docWorkClaimPayload.parse(
			await f.mac("claim", {}, f.token, 200, {
				...dealFactsHeaders,
				"Doc-Work-Proposal-Context": "1",
			}),
		);
		const { deal_id } = claim.context;
		assert.ok(deal_id);
		assert.deepEqual(claim.context.latest_activity_target, { deal_id });
		deals.push(deal_id);
		await f.finish(claim.claim_id, {
			outcome: "nothing_to_do",
			source_version: claim.event.source_version,
		});
	}
	assert.deepEqual(deals.sort(), [f.deal, second].sort());
});

test("only a link that asks for deal contacts sees who could join the deal", async (t) => {
	const f = await fixture(t);
	await f.db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role (slug, label) values ('listing_agent', 'Listing agent');
		insert into party_email (party_id, address, label) values ('${f.owner}', 'joe@firm.example', 'work');
		insert into email_recipient (activity_id, position, address, kind) values ('${f.mail}', 0, 'joe@firm.example', 'to');
		commit;
	`);
	const review = async (headers: Record<string, string>) => {
		await f.queue(await f.event());
		const claim = docWorkClaimPayload.parse(
			await f.mac("claim", {}, f.token, 200, headers),
		);
		await f.finish(claim.claim_id, { outcome: "nothing_to_do" });
		return claim.context.deal_contact_review;
	};
	const proposals = {
		...dealFactsHeaders,
		"Doc-Work-Proposal-Context": "1",
	};
	assert.equal(await review(proposals), undefined);
	assert.deepEqual(
		await review({
			...proposals,
			[docWorkDealContactsContextHeader]: docWorkDealContactsContextVersion,
		}),
		{
			source_activity_id: f.mail,
			roles: ["listing_agent"],
			candidates: [{ email: "sender@example.test", name: null }],
		},
	);
});
