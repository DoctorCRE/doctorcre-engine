import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, save } = doorTest();
const empty = doorTest();
const joe = "00000000-0000-4000-8000-000000000001";
const dell = "00000000-0000-4000-8000-000000000002";
const outsider = "00000000-0000-4000-8000-000000000003";
const now = "2026-03-11T15:00:00.000Z";
const friday = "2026-03-06T16:00:00Z";
const monday = "2026-03-09T15:00:00Z";
const tuesday = "2026-03-10T15:00:00Z";
const old = "2026-03-04T15:59:59Z";
const boundary = "2026-03-04T16:00:00Z";

async function seedPartners(database: typeof db) {
	await database.query(`
		set engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Fixture partner one'), ('${dell}', 'person', 'Fixture partner two'),
			('${outsider}', 'person', 'Fixture outsider');
		insert into app_user (id, slug, is_account_partner) values
			('${joe}', 'joe', true), ('${dell}', 'dell', true), ('${outsider}', 'fixture-outsider', false);
	`);
}
before(async () => {
	await setup();
	await empty.setup();
	await seedPartners(db);
	await seedPartners(empty.db);
});
after(cleanup);
after(empty.cleanup);

const zero = {
	drafts: { sent_unchanged: 0, sent_edited: 0, dropped: 0, waiting: 0 },
	suggestions: { accepted: 0, decided: 0, by_kind: [] },
	timeliness: { decided_within_two_workdays: 0, total_shown: 0 },
	background_runs: { approved: 0, total: 0, produced_item: 0, failed: 0 },
	handled_automatically: { total: 0, undone: 0 },
	rejection_reasons: [],
};

const scoreboard = (partners: unknown[]) => ({
	schema: "doc-scoreboard.v1",
	window_days: 7,
	generated_at: now,
	partners,
});

function read(user = "joe") {
	return save({ user }, "job-runs/doc-scoreboard", {}, "GET");
}

test("the weekly scoreboard starts at zero for both account partners", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
	assert.deepEqual(
		await empty.save({ user: "joe" }, "job-runs/doc-scoreboard", {}, "GET"),
		[
			200,
			scoreboard([
				{ partner: "joe", ...zero },
				{ partner: "dell", ...zero },
			]),
		],
	);
	assert.equal(
		(
			await empty.save(
				{ user: "fixture-outsider" },
				"job-runs/doc-scoreboard",
				{},
				"GET",
			)
		)[0],
		403,
	);
});

test("the scoreboard counts weekly outcomes, the current backlog and Central workdays without private text", async (t) => {
	await db
		.query(`
		begin;
		-- Historical imports bypass live reply and proposal transitions.
		alter table reply_draft disable trigger user;
		alter table proposal disable trigger user;
		create temporary table scoreboard_mail (key integer, activity uuid default gen_random_uuid(), owner_id uuid) on commit drop;
		insert into scoreboard_mail (key, owner_id) values
			(1, '${joe}'), (2, '${joe}'), (3, '${joe}'), (4, '${joe}'), (5, '${joe}'),
			(6, '${dell}'), (7, '${dell}'), (8, '${dell}'), (9, '${outsider}'), (10, '${joe}'), (11, '${dell}');
		insert into activity (id, kind, happened_at) select activity, 'email', '${old}' from scoreboard_mail;
		insert into email (activity_id, message_id, sender, subject, body)
			select activity, 'scoreboard-' || key, 'source@example.test', 'Private fixture subject', 'Private fixture body' from scoreboard_mail;
		insert into email_mailbox (activity_id, user_id) select activity, owner_id from scoreboard_mail;
		insert into activity_about (activity_id, party_id) select activity, owner_id from scoreboard_mail;
		insert into reply_draft (
			id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence, revision,
			created_at, status, decided_at, sent_at, sent_item_id, dismiss_reason, to_address, cc_address, changed_by_job, changed_at
		)
		select m.activity, m.activity, m.owner_id, 'doc_work', 'Private fixture subject', 'Private fixture body', 'Private fixture evidence', f.revision,
			f.shown, f.status, f.decided, f.sent, case when f.sent is not null then 'sent-' || m.key end,
			case when f.status = 'dismissed' then 'Private fixture rejection' end,
			case when f.sent is not null then 'recipient@example.test' end,
			case when f.sent is not null then 'copy@example.test' end, 'old_system', '${old}'
		from scoreboard_mail m join (values
			(1, '${friday}'::timestamptz, 'sent', '${tuesday}'::timestamptz, '${tuesday}'::timestamptz, 2),
			(2, '${monday}', 'sent', '${now}', '${now}', 3),
			(3, '${friday}', 'dismissed', '${now}', null, 2),
			(4, '${old}', 'pending', null, null, 1),
			(5, '${old}', 'sent', '${old}', '${old}', 2),
			(6, '${boundary}', 'pending', null, null, 1),
			(9, '${monday}', 'pending', null, null, 1)
		) f(key, shown, status, decided, sent, revision) using (key);
		set local engine.user_id = '${joe}';
		set local engine.job = '';
		insert into change (table_name, record, action, old_value, new_value)
		select 'reply_draft', jsonb_build_object('id', activity), 'update',
			'{"body":"Private fixture body"}'::jsonb, '{"body":"Private fixture edit"}'::jsonb
		from scoreboard_mail where key = 2;
		set local engine.job = 'old_system';
		set local engine.user_id = '';
		insert into proposal (
			kind, activity_id, activity_kind, evidence, proposed_by_job, created_at, status,
			decided_at, decided_by_user_id, ball_user_id, dismiss_reason, changed_by_job, changed_at
		)
		select 'possible_new_deal', m.activity, 'email', 'Private fixture evidence', 'mail_capture', f.shown, f.status,
			f.decided, case when f.decided is not null then m.owner_id end, m.owner_id,
			case when f.status = 'dismissed' then 'Private fixture rejection' end, 'old_system', '${old}'
		from scoreboard_mail m join (values
			(7, '${friday}'::timestamptz, 'accepted', '${tuesday}'::timestamptz),
			(8, '${friday}', 'dismissed', '${now}'),
			(10, '${monday}', 'pending', null),
			(11, '${old}', 'dismissed', '${old}')
		) f(key, shown, status, decided) using (key);
		with events as (
			insert into doc_event (kind, owner_user_id, record_kind, record_id, source_version, occurrence_key)
			select 'email_unanswered', owner_id, 'activity', activity, 'fixture', 'scoreboard-' || key from scoreboard_mail where key in (1, 2, 3, 4, 6, 7)
			returning id, owner_user_id, record_id
		), runs as (
			insert into doc_work (event_id, owner_user_id, run_ceiling_seconds, spend_ceiling_cents, state, created_at, finished_at,
				title, why_now, decided_at, decided_by_user_id, reject_reason, reject_note, failure)
			select e.id, e.owner_user_id, 10, 0, f.state, f.finished, f.finished,
				'Private fixture title', 'Private fixture rationale', f.decided, case when f.decided is not null then e.owner_user_id end,
				f.reason, case when f.reason is not null then 'Private fixture note' end, f.failure
			from events e join scoreboard_mail m on m.activity = e.record_id
			join (values
				(1, 'approved', '${monday}'::timestamptz, '${tuesday}'::timestamptz, null, null),
				(2, 'nothing_to_do', '${monday}', null, null, null),
				(3, 'rejected', '${tuesday}', '${now}', 'not_needed', null),
				(4, 'failed', '${old}', null, null, 'Private fixture failure'),
				(6, 'failed', '${tuesday}', null, null, 'Private fixture failure'),
				(7, 'nothing_to_do', '${tuesday}', null, null, null)
			) f(key, state, finished, decided, reason, failure) using (key)
			returning id, event_id
		)
		update reply_draft d set doc_work_id = r.id from runs r
		join events e on r.event_id = e.id join scoreboard_mail m on m.activity = e.record_id
		where d.id = e.record_id and m.key in (1, 3);
		insert into doc_preference_signal (user_id, signal, source_action_id, observed_at)
			select owner_id, 'drop_reply_too_short', 'drop_reply/' || activity || '/1', '${now}' from scoreboard_mail where key = 3;
		set constraints all immediate;
		alter table change disable trigger user;
		with filings as (
			insert into change (table_name, record, action, changed_at, changed_by_job)
			select 'activity_about', jsonb_build_object('activity_id', activity), 'insert',
				case when key = 4 then '${old}'::timestamptz else '${monday}' end, 'mail_capture'
			from scoreboard_mail where key in (1, 4, 6)
			returning id, record
		)
		insert into doc_handled_mail (change_id, owner_user_id, activity_id, reason)
		select f.id, m.owner_id, m.activity, 'conversation' from filings f join scoreboard_mail m on m.activity::text = f.record->>'activity_id';
		alter table change enable trigger user;
		insert into doc_preference_signal (user_id, signal, source_action_id, observed_at)
			select owner_user_id, 'undo_mail_link', 'undo_mail_link/' || change_id, '${tuesday}'
			from doc_handled_mail where owner_user_id = '${joe}';
		alter table reply_draft enable trigger user;
		alter table proposal enable trigger user;
		commit;
	`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
	t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
	const expected = scoreboard([
		{
			partner: "joe",
			drafts: { sent_unchanged: 1, sent_edited: 1, dropped: 1, waiting: 1 },
			suggestions: zero.suggestions,
			timeliness: { decided_within_two_workdays: 2, total_shown: 4 },
			background_runs: { approved: 1, total: 3, produced_item: 2, failed: 0 },
			handled_automatically: { total: 1, undone: 1 },
			rejection_reasons: [
				{ reason: "draft_too_short", count: 1 },
				{ reason: "not_needed", count: 1 },
			],
		},
		{
			partner: "dell",
			drafts: { ...zero.drafts, waiting: 1 },
			suggestions: {
				accepted: 1,
				decided: 2,
				by_kind: [{ kind: "possible_new_deal", accepted: 1, decided: 2 }],
			},
			timeliness: { decided_within_two_workdays: 1, total_shown: 3 },
			background_runs: { approved: 0, total: 2, produced_item: 0, failed: 1 },
			handled_automatically: { total: 1, undone: 0 },
			rejection_reasons: [{ reason: "suggestion_dismissed", count: 1 }],
		},
	]);
	assert.deepEqual(await read(), [200, expected]);
	assert.deepEqual(await read("dell"), [200, expected]);
});
