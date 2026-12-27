import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { leadCampaignScorecardSchema } from "../../shared/lead-management.ts";
import type { WriterEnv } from "../save.ts";
import { copyTest } from "../test-copy.ts";
import { leadManagement } from "./routes.ts";

test("the scorecard includes all partners, late bounces and the last touch before reply", async (t) => {
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	await database.db.query(`
		set engine.job = 'lead_outreach';
		insert into party (id, name, kind) values
			('00000000-0000-4000-8000-000000000221', 'Example Partner', 'person'),
			('00000000-0000-4000-8000-000000000222', 'Another Partner', 'person'),
			('00000000-0000-4000-8000-000000000223', 'Example Associate', 'person');
		insert into app_user (id, slug, is_account_partner) values
			('00000000-0000-4000-8000-000000000221', 'example_partner', true),
			('00000000-0000-4000-8000-000000000222', 'another_partner', true);
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		update party set how_found = 'referral', created_at = '2023-12-31Z' where id = '00000000-0000-4000-8000-000000000223';
		insert into role (slug, label) values ('lead', 'Lead') on conflict do nothing;
		insert into stage (role, slug, label) values ('lead', 'engaged', 'Engaged') on conflict do nothing;
		insert into party_role (party_id, role, stage, owner_user_id, created_at)
			values ('00000000-0000-4000-8000-000000000223', 'lead', 'engaged', '00000000-0000-4000-8000-000000000221', '2024-01-05Z');
		insert into lead_sequence (id, slug, name, play_category)
			values ('00000000-0000-4000-8000-000000000224', 'scorecard-example', 'Example Scorecard', 'associate');
		insert into lead_sequence_step (sequence_id, step_order, delay_days, subject_template, body_template, offer_label)
			select '00000000-0000-4000-8000-000000000224', n, n, 'Example', 'Example', 'Example' from generate_series(1, 3) n;
		insert into candidate (id, source, source_key, source_row, name, qualification)
			values ('00000000-0000-4000-8000-000000000225', 'nppes-weekly', 'scorecard-example',
				'{"play_category":"associate","vertical":"dental","county":"Example County"}', 'Example Associate', 'Example'),
				('00000000-0000-4000-8000-000000000226', 'nppes-weekly', 'scorecard-second',
				'{"county":"EXAMPLE"}', 'Example Second', 'Example');
		insert into deal (id, name, owner_user_id, created_at)
			values ('00000000-0000-4000-8000-000000000227', 'Example Opened', '00000000-0000-4000-8000-000000000221', '2024-01-08Z');
		insert into deal_party (deal_id, party_id, role)
			values ('00000000-0000-4000-8000-000000000227', '00000000-0000-4000-8000-000000000223', 'lead');
		with enrollments as (
			insert into lead_sequence_enrollment (sequence_id, candidate_id, party_id, owner_user_id,
				recipient_email, status, approved_by_user_id, approved_at, batch_id, stopped_at)
			values ('00000000-0000-4000-8000-000000000224', '00000000-0000-4000-8000-000000000225',
				'00000000-0000-4000-8000-000000000223', '00000000-0000-4000-8000-000000000221',
				'reply-score@example.test', 'stopped_reply', '00000000-0000-4000-8000-000000000221',
				'2024-01-01Z', gen_random_uuid(), '2024-01-05Z'),
				('00000000-0000-4000-8000-000000000224', '00000000-0000-4000-8000-000000000226',
				'00000000-0000-4000-8000-000000000223', '00000000-0000-4000-8000-000000000222',
				'bounce-score@example.test', 'stopped_bounce', '00000000-0000-4000-8000-000000000222',
				'2024-02-01Z', gen_random_uuid(), '2024-02-02Z')
			returning id, owner_user_id, recipient_email
		)
		insert into lead_outreach_send (enrollment_id, step_order, owner_user_id, recipient_email, subject, body,
			scheduled_for, status, body_sha256, sent_at, sent_item_id)
		select e.id, v.touch, e.owner_user_id, e.recipient_email, 'Example', 'Example', v.sent_at::timestamptz,
			v.status, repeat('a', 64), v.sent_at::timestamptz, 'example-' || v.touch
		from enrollments e join (values ('reply-score@example.test', 1, 'sent', '2024-01-02Z'),
			('reply-score@example.test', 2, 'sent', '2024-01-04Z'), ('reply-score@example.test', 3, 'sent', '2024-01-06Z'),
			('bounce-score@example.test', 1, 'bounced', '2024-02-03Z')) v(recipient, touch, status, sent_at)
			on v.recipient = e.recipient_email
	`);
	await database.db.query(`
		set engine.job = 'old_system';
		insert into phase (slug, label) values ('closed', 'Closed') on conflict do nothing;
		insert into deal_phase_change (deal_id, happened_at, phase)
			values ('00000000-0000-4000-8000-000000000227', '2024-01-09Z', 'closed');
	`);
	const router = new Hono<WriterEnv>();
	router.use("*", async (c, next) => {
		c.set("partner", { slug: "example_partner", display: "Example Partner" });
		await next();
	});
	router.route("/", leadManagement);
	const path = "/lead-management/campaigns/scorecard";
	const env = { DATABASE: { connectionString: database.connectionString } };
	const legacy = await router.request(path, undefined, env);
	assert.equal(legacy.status, 200);
	const scorecard = leadCampaignScorecardSchema.parse(await legacy.json());
	const sequence = scorecard.sequences.find(
		({ slug }) => slug === "scorecard-example",
	);
	assert.ok(sequence);
	const optedIn = await router.request(
		`${path}?include=attribution`,
		undefined,
		env,
	);
	assert.equal(optedIn.status, 200);
	const withAttribution = leadCampaignScorecardSchema.parse(
		await optedIn.json(),
	);
	assert.partialDeepStrictEqual(withAttribution.attribution, {
		totals: {
			unique_inquiries: 0,
			actual_responses: 0,
			qualified_conversations: 0,
			wins: 1,
		},
		sources: [{ origin: "referral", wins: 1 }],
	});
	assert.equal(Object.hasOwn(scorecard, "attribution"), false);
	// A later promotion and deal cannot retroactively establish reply intent.
	assert.ok(sequence.touches.every((touch) => touch.positive === 0));
	assert.deepEqual(sequence.totals, {
		enrolled: 2,
		sent: 4,
		replied: 1,
		positive: 0,
		bounced: 1,
		promoted: 1,
		deals_opened: 1,
	});
	assert.deepEqual(
		sequence.touches.map(
			({ step_order, replied, bounced, promoted, deals_opened }) => [
				step_order,
				replied,
				bounced,
				promoted,
				deals_opened,
			],
		),
		[
			[1, 0, 1, 0, 0],
			[2, 1, 0, 1, 1],
			[3, 0, 0, 0, 0],
		],
	);
	assert.partialDeepStrictEqual(
		scorecard.by_county.find(({ county }) => county === "Example"),
		{ enrolled: 2, deals_opened: 1, bounced: 1 },
	);
	assert.partialDeepStrictEqual(
		scorecard.by_play.find(
			({ play_category }) => play_category === "unclassified",
		),
		{ enrolled: 1, bounced: 1 },
	);
});
