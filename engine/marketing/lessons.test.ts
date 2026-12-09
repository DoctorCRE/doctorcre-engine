import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { nextPartnerRead, nextTransaction } from "../next-connection.ts";
import { stampNextSave } from "../next-save.ts";
import { copyTest } from "../test-copy.ts";
import type { CohortMember, LearningCandidate } from "./diagnostics.ts";
import {
	proposeGuardedPerformanceLesson,
	runWeeklyDetectorLessons,
} from "./lessons.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const partnerA = "70000000-0000-4000-8000-000000000001";
const partnerB = "70000000-0000-4000-8000-000000000002";

before(async () => {
	await setup();
	await db.query(`
		set engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${partnerA}', 'person', 'partner_a'), ('${partnerB}', 'person', 'partner_b');
		insert into app_user (id, slug, is_account_partner) values ('${partnerA}', 'partner_a', true), ('${partnerB}', 'partner_b', true);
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

const hoursAgo = (hours: number) =>
	new Date(Date.now() - hours * 3_600_000).toISOString();
const cohort = (
	prefix: string,
	count: number,
	successes: number,
	change: Partial<CohortMember> = {},
): CohortMember[] =>
	Array.from({ length: count }, (_, n) => ({
		locator: `post:${prefix}-${n}`,
		platform: "linkedin",
		finished_at: hoursAgo(200),
		impressions: 600,
		successes,
		...change,
	}));
const candidate = (
	prefix: string,
	change: Partial<LearningCandidate> = {},
): LearningCandidate & { title: string; notes: string } => ({
	title: `Example ${prefix} lesson`,
	notes: `Example ${prefix} notes.`,
	platform: "linkedin",
	mode: "organic",
	horizon: "tactical",
	baseline_rate: 0.03,
	members: cohort(prefix, 5, 30),
	...change,
});
const propose = (
	proposal: LearningCandidate & { title: string; notes: string },
	user = "partner_a",
) =>
	nextTransaction(connectionString, "save", async (tx) => {
		await stampNextSave(tx, { user });
		return proposeGuardedPerformanceLesson(tx, proposal, new Date());
	});
const performanceLessons = async (titles: string[]) =>
	(
		await db.query(
			`
			select i.private_to_user_id, r.title, r.status, r.expires_on::text,
				(r.expires_on - knowledge_business_day()) as days, t.topic,
				substring(r.import_key from '^marketing:generated:performance:linkedin:(paid|organic|macro):[a-f0-9]{64}:shared:1$') as class,
				array(select locator from knowledge_source s where (s.item_id, s.version) = (r.item_id, r.version)
					order by locator) as sources
			from knowledge_item i join knowledge_revision r on r.item_id = i.id
			join knowledge_revision_topic t using (item_id, version)
			where r.import_key like 'marketing:generated:performance:%' and r.title = any($1)
			order by r.title
		`,
			[titles],
		)
	).rows;

test("a guarded performance lesson writes nothing until all six gates pass", async () => {
	const refusals: [Partial<LearningCandidate>, string[]][] = [
		[{ platform: "all" }, ["single_channel", "sample_floor"]],
		[
			{ members: cohort("young", 5, 30, { finished_at: hoursAgo(100) }) },
			["maturity"],
		],
		[{ members: cohort("small", 4, 30) }, ["sample_floor"]],
		[
			{
				members: [
					...cohort("mixed-high", 2, 70),
					...cohort("mixed-low", 3, 10),
				],
			},
			["consistency"],
		],
		[{ members: cohort("flat", 5, 22) }, ["effect_size"]],
		[
			{
				mode: "paid",
				baseline_rate: 0.06,
				members: cohort("sprint", 2, 8, {
					impressions: 100,
					finished_at: hoursAgo(80),
				}),
			},
			["bound_separation"],
		],
	];
	for (const [change, gates] of refusals) {
		assert.deepEqual(await propose(candidate("refused", change)), {
			proposed: false,
			failed_gates: gates,
		});
	}
	assert.deepEqual(await performanceLessons(["Example refused lesson"]), []);
});

test("passing lessons are shared proposals that expire by mode and horizon, once per cohort", async () => {
	const organic = await propose(candidate("organic"));
	assert.equal(organic.proposed, true);
	assert.deepEqual(await propose(candidate("organic"), "partner_b"), organic);
	await propose(
		candidate("paid", {
			mode: "paid",
			members: cohort("paid", 2, 40, { finished_at: hoursAgo(80) }),
		}),
	);
	await propose(
		candidate("macro", { horizon: "macro", members: cohort("macro", 5, 9) }),
	);
	const lesson = (
		title: string,
		prefix: string,
		days: number,
		count: number,
	) => ({
		private_to_user_id: null,
		title,
		status: "proposed",
		days,
		topic: "marketing_learning",
		class: prefix,
		sources: Array.from({ length: count }, (_, n) => `post:${prefix}-${n}`),
	});
	const rows = await performanceLessons(
		["macro", "organic", "paid"].map((mode) => `Example ${mode} lesson`),
	);
	assert.deepEqual(
		rows.map(({ expires_on: _, ...row }) => row),
		[
			lesson("Example macro lesson", "macro", 180, 5),
			lesson("Example organic lesson", "organic", 90, 5),
			lesson("Example paid lesson", "paid", 60, 2),
		],
	);
	assert.equal(organic.proposed && organic.expires_on, rows[1]?.expires_on);
	const {
		rows: [notes],
	} = await db.query(
		"select notes from knowledge_revision where title = 'Example macro lesson'",
	);
	assert.match(
		notes.notes,
		/^Example macro notes\.\nEvidence: 5 organic linkedin results, negative at 0\.50x the channel median, 90% bounds 0\.\d{4}-0\.\d{4}\.$/,
	);
});

const approve = (title: string) =>
	db.query(`begin; set local engine.user_id = '${partnerA}'; set local engine.job = '';
		select decide_knowledge_revision(r.item_id, r.version, 'proposed', 'approved',
			knowledge_business_day(), knowledge_business_day())
		from knowledge_revision r where r.title = '${title}';
		commit`);

test("a partner can approve an expiring lesson, and only lessons may expire", async () => {
	assert.equal((await propose(candidate("approval"))).proposed, true);
	await approve("Example approval lesson");
	const {
		rows: [approved],
	} = await db.query(
		"select status, expires_on > effective_on as expires_later from knowledge_revision where title = 'Example approval lesson'",
	);
	assert.deepEqual(approved, { status: "approved", expires_later: true });
	await runWeeklyDetectorLessons(
		connectionString,
		new Date("2027-01-18T06:00:00Z"),
	);
	const { rows: undated } = await db.query(
		"select expires_on from knowledge_revision where import_key like 'marketing:generated:detector:%'",
	);
	assert.ok(undated.length > 0);
	assert.ok(undated.every(({ expires_on }) => expires_on === null));

	const refused = async (statement: string, message: RegExp) => {
		await db.query("begin");
		try {
			await assert.rejects(db.query(statement), message);
		} finally {
			await db.query("rollback");
		}
	};
	const key = `performance:linkedin:organic:${"a".repeat(64)}`;
	const call = (owner: string, locators = "array['post:a', 'post:b']") =>
		`select propose_marketing_lesson(${owner}, '${key}', 'Example', 'Example', ${locators})`;
	await refused(call("null"), /requires a partner/);
	await db.query(`set engine.user_id = '${partnerA}'; set engine.job = ''`);
	try {
		await refused(
			call(`'${partnerA}'`),
			/requires a partner and a shared cohort/,
		);
		for (const locators of ["array['post:a']", "null", "'{}'::text[]"])
			await refused(
				call("null", locators),
				/requires a partner and a shared cohort/,
			);
		for (const unknown of [
			`performance:all:organic:${"a".repeat(64)}`,
			`performance:linkedin:weekly:${"a".repeat(64)}`,
		])
			await refused(
				`select propose_marketing_lesson(null, '${unknown}', 'Example', 'Example', array['post:a', 'post:b'])`,
				/Unknown marketing lesson key/,
			);
		await refused(
			`insert into knowledge_item (id, kind) values ('70000000-0000-4000-8000-000000000009', 'playbook');
			insert into knowledge_revision (item_id, title, notes, expires_on)
			values ('70000000-0000-4000-8000-000000000009', 'Example', 'Example', knowledge_business_day() + 90)`,
			/Knowledge measure, unit, or value is invalid/,
		);
	} finally {
		await db.query("reset engine.user_id; set engine.job = 'old_system'");
	}
});

test("an expired approved lesson stops feeding the weekly brief", async () => {
	for (const prefix of ["current", "expired"]) {
		assert.equal((await propose(candidate(prefix))).proposed, true);
		await approve(`Example ${prefix} lesson`);
	}
	await db.query(`begin; set local session_replication_role = replica;
		update knowledge_revision set expires_on = knowledge_business_day()
		where title = 'Example expired lesson';
		commit`);
	await db.query("begin");
	try {
		await db.query(`set local engine.user_id = '${partnerA}'`);
		const {
			rows: [{ titles }],
		} = await db.query(
			`select array(select r->>'title' from jsonb_array_elements(
				marketing_week($1, knowledge_business_day())->'lessons'->'revisions') r
				where r->>'title' in ('Example current lesson', 'Example expired lesson')) as titles`,
			[partnerA],
		);
		assert.deepEqual(titles, ["Example current lesson"]);
	} finally {
		await db.query("rollback");
	}
});
