import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { copyTest } from "../test-copy.ts";
import { runReviewClose } from "./review-close.ts";

const { db, setup, cleanup, connectionString } = copyTest();
before(setup);
after(cleanup);

test("the close sweep records one no-response and cancels a draft still missing its approval", async () => {
	await db.query(`
		set engine.job = 'intake';
		insert into party (kind, name) values ('company', 'Example Brokerage');
		insert into social_account (owner_party_id, platform, handle)
			select id, 'facebook', handle from party cross join unnest(array['example-one', 'example-two', 'example-three']) handle
			where name = 'Example Brokerage';
		insert into post (social_account_id, platform, format, scheduled_at, status, approval_reasons, external_publisher)
			select id, 'facebook', 'text', now() + mins * interval '1 minute', state, reasons, 'blotato'
			from social_account cross join (values
				(30, 'drafted', array['quality_warning'], 'example-one'),
				(45, 'scheduled', '{}'::text[], 'example-two'),
				(120, 'scheduled', '{}'::text[], 'example-three')
			) as cases(mins, state, reasons, target) where handle = target;
		insert into post_text (post_id, version, body) select id, 1, 'Check the lease.' from post;
		insert into post_quality_check (post_id, text_version, check_kind, provider, attempt, result, word_count)
			select p.id, 1, kind, 'example', 1,
				case when kind = 'ai_writing_detector' then 'not_scored_short' else 'passed' end,
				case when kind = 'ai_writing_detector' then 3 end
			from post p cross join unnest(array['writing_lint', 'compliance_firewall', 'ai_writing_detector']) kind;
	`);
	const env = { DATABASE_WRITER: { connectionString } };
	const at = new Date("2027-01-17T12:00Z");
	await Promise.all([runReviewClose(env, at), runReviewClose(env, at)]);
	const { rows } = await db.query(`
		select p.status, p.reason, r.outcome, r.changed_by_job from post p
		left join post_review r on r.post_id = p.id order by p.scheduled_at, p.id
	`);
	assert.deepEqual(rows, [
		{
			status: "cancelled",
			reason: "approval_missing",
			outcome: null,
			changed_by_job: null,
		},
		{
			status: "scheduled",
			reason: null,
			outcome: "no_response",
			changed_by_job: "review_close",
		},
		{ status: "scheduled", reason: null, outcome: null, changed_by_job: null },
	]);
});
