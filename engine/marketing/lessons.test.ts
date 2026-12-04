import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { nextPartnerRead } from "../next-connection.ts";
import { copyTest, useFixturePartners } from "../test-copy.ts";
import { runWeeklyDetectorLessons } from "./lessons.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const partnerA = "70000000-0000-4000-8000-000000000001";
const partnerB = "70000000-0000-4000-8000-000000000002";

before(async () => {
	await setup();
	await useFixturePartners(db);
	await db.query(`
		set engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${partnerA}', 'person', 'partner_a'), ('${partnerB}', 'person', 'partner_b');
		insert into app_user (id, slug) values ('${partnerA}', 'partner_a'), ('${partnerB}', 'partner_b');
		insert into social_account (owner_party_id, platform, handle) values
			('${partnerA}', 'linkedin', 'partner_a'), ('${partnerB}', 'linkedin', 'partner_b');
		insert into post (social_account_id, platform, format, scheduled_at, status, approval_reasons, external_publisher)
		select a.id, a.platform, 'text', t.day::timestamptz, 'drafted', array['ai_detector_warning'], 'blotato'
		from (values ('partner_a', '2027-01-12'), ('partner_a', '2027-01-13'), ('partner_b', '2027-01-14'),
			('partner_b', '2027-01-05')) t(owner, day)
		join social_account a on a.handle = t.owner;
		insert into post_text (post_id, version, body) select id, 1, 'Check the lease.' from post;
		insert into post_quality_check (post_id, text_version, check_kind, provider, attempt, result, score, threshold, word_count, findings)
		select id, 1, 'ai_writing_detector', 'example', attempt, 'flagged', .6, .3, 60,
			case scheduled_at::date
				when '2027-01-12' then '[{"pattern":"Generic opener","span":"An example."},"Long setup","One post only"]'::jsonb
				when '2027-01-13' then '[" generic  opener ","long setup"]'::jsonb
				when '2027-01-14' then '[{"pattern":"Long setup"}]'::jsonb
				else '["Generic opener","One post only"]'::jsonb
			end
		from post cross join generate_series(1, 2) as attempts(attempt);
	`);
});
after(cleanup);

test("weekly findings require distinct posts and stay personal only for one partner's posts", async () => {
	const sweep = (at: string) =>
		runWeeklyDetectorLessons(connectionString, new Date(at));
	await sweep("2027-01-18T05:59:00Z");
	assert.equal(
		(await db.query("select * from knowledge_item where kind = 'lesson'")).rows
			.length,
		0,
	);
	await sweep("2027-01-18T06:00:00Z");
	await sweep("2027-01-18T06:00:00Z");
	const { rows } = await db.query(`
		select i.private_to_user_id, r.status, t.topic, r.notes, count(s.id)::integer as sources,
			r.changed_by_job
		from knowledge_item i join knowledge_revision r on r.item_id = i.id
		join knowledge_revision_topic t using (item_id, version)
		join knowledge_source s using (item_id, version)
		group by i.private_to_user_id, r.status, t.topic, r.notes, r.changed_by_job
		order by t.topic
	`);
	assert.deepEqual(rows, [
		{
			private_to_user_id: null,
			status: "proposed",
			topic: "marketing_learning",
			sources: 3,
			notes:
				"Revise drafts that show this recurring writing pattern: long setup.",
			changed_by_job: "review_close",
		},
		{
			private_to_user_id: partnerA,
			status: "proposed",
			topic: "marketing_voice",
			sources: 2,
			notes:
				"Revise drafts that show this recurring writing pattern: generic opener.",
			changed_by_job: "review_close",
		},
	]);
	const visible = await nextPartnerRead(connectionString, "partner_b", (tx) =>
		tx
			.selectFrom("knowledge_revision_topic")
			.select("topic")
			.where("topic", "in", ["marketing_learning", "marketing_voice"])
			.orderBy("topic")
			.orderBy("item_id")
			.orderBy("version")
			.execute(),
	);
	assert.deepEqual(visible, [{ topic: "marketing_learning" }]);
});
