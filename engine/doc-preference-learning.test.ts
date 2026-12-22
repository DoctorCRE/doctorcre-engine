import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { DocEventKind } from "../shared/doc-work.ts";
import {
	docWorkPauseOffers,
	recentWorkSignals,
} from "./doc-preference-learning.ts";
import { nextTransaction } from "./next-connection.ts";
import { stampNextSave } from "./next-save.ts";
import { readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";

test("work signals rank reasoned feedback by sender, deal and kind while pause offers stay private", async (t) => {
	const { db, setup, cleanup, writerUrl, save } = doorTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID();
	const other = randomUUID();
	const deal = randomUUID();
	const date = randomUUID();
	const mail = randomUUID();
	const privateMail = randomUUID();
	const kind = "deal_quiet";
	await db.query(await readSchema("add-doc-preferences.sql"));
	await db.query(`
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Partner A'), ('${other}', 'person', 'Example Partner B');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'partner_a', true), ('${other}', 'partner_b', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${owner}');
		insert into critical_date (id, deal_id, kind, due_on, source)
			values ('${date}', '${deal}', 'option_notice', date '2027-07-01', 'Example option');
		insert into activity (id, kind, happened_at)
			values ('${mail}', 'email', now()), ('${privateMail}', 'email', now());
		insert into email (activity_id, message_id, sender, subject, body)
			select id, id || '@example.test', 'sender@example.test', 'Example subject', 'Example body'
			from activity where id in ('${mail}', '${privateMail}');
		insert into email_mailbox (activity_id, user_id)
			values ('${mail}', '${owner}'), ('${mail}', '${other}'), ('${privateMail}', '${other}');
		insert into activity_about (activity_id, deal_id) values ('${mail}', '${deal}');
		insert into activity_about (activity_id, party_id) values ('${privateMail}', '${other}');
	`);
	async function reject(
		user: string,
		jobKind: DocEventKind,
		days: number,
		reason = "not_needed",
		record = { kind: "deal", id: user },
	) {
		const id = randomUUID();
		await db.query(
			`
			with e as (
				insert into doc_event (occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
				values ($1, $2, $3, $6, $7, 'example-version') returning id
			), w as (
				insert into doc_work (id, event_id, owner_user_id, state, run_ceiling_seconds, spend_ceiling_cents,
					title, why_now, finished_at, decided_at, decided_by_user_id, reject_reason)
				select $1::uuid, e.id, $3, 'rejected', 60, 0, 'Review work', 'Example reason',
					now() - make_interval(days => $4), now() - make_interval(days => $4), $3, $5 from e
				returning id
			)
			insert into doc_preference_signal (user_id, signal, source_action_id, job_kind, observed_at)
			select $3, 'rejected_work', 'rejected_work/' || w.id, $2, now() - make_interval(days => $4) from w
		`,
			[id, jobKind, user, days, reason, record.kind, record.id],
		);
		return `rejected_work/${id}`;
	}
	const first = await reject(owner, kind, 14);
	const second = await reject(owner, kind, 21);
	const old = await reject(owner, kind, 31);
	const sameDeal = await reject(owner, "date_ahead", 4, "too_early", {
		kind: "critical_date",
		id: date,
	});
	const sameSender = await reject(
		owner,
		"email_unanswered",
		8,
		"already_handled",
		{
			kind: "email",
			id: mail,
		},
	);
	const latest = await reject(owner, kind, 1, "already_handled");
	await reject(other, kind, 1);
	const peerSender = await reject(other, "email_unanswered", 1, "not_needed", {
		kind: "email",
		id: mail,
	});
	await reject(owner, "email_unanswered", 1, "wrong_record", {
		kind: "activity",
		id: privateMail,
	});
	const offers = (user: string) =>
		nextTransaction(writerUrl, "job", async (tx) => {
			await stampNextSave(tx, { user });
			return docWorkPauseOffers(tx);
		});
	assert.deepEqual(await offers("partner_a"), { offers: [] });
	const third = await reject(owner, kind, 2);
	assert.deepEqual(
		await save({ user: "partner_a" }, "doc/work/pause-offers", {}, "GET"),
		[200, { offers: [{ job_kind: kind }] }],
	);
	assert.deepEqual(await offers("partner_b"), { offers: [] });

	const draft = randomUUID();
	const step = randomUUID();
	const proposal = randomUUID();
	const daily = randomUUID();
	const sources = [
		["drop_reply", `drop_reply/${draft}/1`],
		["drop_reply_too_short", `drop_reply/${draft}/2`],
		["drop_step", `drop_step/${step}/3`],
		["drop_proposal", `drop_proposal/${proposal}`],
		["drop_mark", "drop_mark/4"],
		["daily_skip", `daily_skip/${daily}`],
		["undo_mail_link", "undo_mail_link/5"],
	];
	for (const [index, [signal, source]] of sources.entries()) {
		await db.query(
			`insert into doc_preference_signal (user_id, signal, source_action_id, observed_at)
			values ($1, $2, $3, now() - make_interval(hours => $4)), ($5, $2, $3, now())`,
			[owner, signal, source, index + 1, other],
		);
	}
	const ownEdit = `edited_before_approve/${randomUUID()}`;
	await db.query(
		`insert into doc_preference_signal (user_id, signal, source_action_id, job_kind)
		values ($1, 'edited_before_approve', $2, $3),
			($1, 'edited_before_approve', 'edited_before_approve/' || gen_random_uuid(), 'call_finished'),
			($4, 'edited_before_approve', 'edited_before_approve/' || gen_random_uuid(), $3)`,
		[owner, ownEdit, kind, other],
	);
	const [edited, noSummary] = [randomUUID(), randomUUID()];
	await db.query(
		`with e as (
			insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
			select id, id::text, $4, $3, 'deal', $3, 'example-version'
			from unnest(array[$1, $2]::uuid[]) id returning id
		), w as (
			insert into doc_work (id, event_id, owner_user_id, state, run_ceiling_seconds, spend_ceiling_cents,
				title, why_now, finished_at, decided_at, decided_by_user_id)
			select id, id, $3, 'approved', 60, 0, 'Review work', 'Example reason', now(), now(), $3 from e returning id
		)
		insert into doc_preference_signal (user_id, signal, source_action_id, job_kind)
		select $3, 'edited_before_approve', 'edited_before_approve/' || id, $4 from w`,
		[edited, noSummary, owner, kind],
	);
	await db.query(
		`insert into save_receipt (idempotency_key, verb, request_hash, answer, knowledge_user_id)
		values (gen_random_uuid(), 'doc-work-approve', 'example', jsonb_build_object('work_id', $1::uuid, 'edit_summary', 'Changed draft subject'), $3),
			(gen_random_uuid(), 'doc-work-approve', 'example', jsonb_build_object('work_id', $2::uuid), $3)`,
		[edited, noSummary, owner],
	);
	const signals = (user: string) =>
		nextTransaction(writerUrl, "job", async (tx) => {
			await stampNextSave(tx, { user });
			return recentWorkSignals(tx, kind, {
				deal_id: deal,
				sender: " SeNder@example.TEST ",
			});
		});
	assert.deepEqual(
		(await signals("partner_a")).map(
			({ source_action_id, match, reject_reason, edit_summary }) => [
				source_action_id,
				match,
				reject_reason ?? edit_summary,
			],
		),
		[
			[sameSender, "sender", "already_handled"],
			[sameDeal, "deal", "too_early"],
			[`edited_before_approve/${edited}`, "kind", "Changed draft subject"],
			[latest, "kind", "already_handled"],
			[third, "kind", "not_needed"],
			[first, "kind", "not_needed"],
			[second, "kind", "not_needed"],
			[old, "kind", "not_needed"],
		],
	);
	assert.deepEqual(
		(await signals("partner_b")).map(({ match }) => match),
		["sender", "kind"],
	);
	assert.equal((await signals("partner_b"))[0]?.source_action_id, peerSender);
});
