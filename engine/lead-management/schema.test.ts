import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { promisify } from "node:util";
import { loadNextSection } from "../../scripts/test-database.ts";
import { LEAD_RADAR_SOURCE_IDS } from "../../shared/lead-management-wire.ts";
import { applyProposalDedupe, copyTest, readSchema } from "../test-copy.ts";
import { personalize } from "./campaigns.ts";
import { validateOutreachDraft } from "./outreach-text.ts";

const tables = [
	["lead_radar_source", "id"],
	["lead_radar_run", "id"],
	["candidate_signal", "id"],
	["candidate_email_check", "email"],
	["lead_sequence", "id"],
	["lead_sequence_step", "id"],
	["lead_sequence_enrollment", "id"],
	["lead_outreach_send", "id"],
	["lead_outreach_draft_edit", "enrollment_id"],
	["lead_outreach_control", "owner_user_id"],
	["lead_walkin_log", "id"],
] as const;

const { db, setup, cleanup } = copyTest();
before(setup);
after(cleanup);

async function rolledBack(run: () => Promise<void>) {
	await db.query("begin");
	try {
		await run();
	} finally {
		await db.query("rollback");
	}
}

async function refuses(
	sql: string,
	error: { code: string; constraint?: string },
) {
	await db.query("savepoint refusal");
	try {
		await assert.rejects(db.query(sql), error);
	} finally {
		await db.query("rollback to savepoint refusal; release savepoint refusal");
	}
}

const partner = "00000000-0000-4000-8000-000000002705";
const lead = "00000000-0000-4000-8000-000000002706";
const runKey = "00000000-0000-4000-8000-000000002707";
const setActor = async (job = "", user = "") => {
	await db.query(
		"select set_config('engine.job', $1, true), set_config('engine.user_id', $2, true)",
		[job, user],
	);
};

async function seedPartner() {
	await setActor("", partner);
	await db.query(`
		insert into party (id, kind, name) values ('${partner}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${partner}', 'example-partner', true);
	`);
}

async function seedRows() {
	const { rows: sources } = await db.query(
		"select id, enabled, adapter, cadence from lead_radar_source order by id",
	);
	const { rows: sequences } = await db.query(`
		select s.slug, count(step.id)::int as steps
		from lead_sequence s left join lead_sequence_step step on step.sequence_id = s.id
		group by s.slug order by s.slug
	`);
	return { sources, sequences };
}

const firstTouch = (
	body_template: string,
	estimated_lease_on: string | null = null,
	facts?: Parameters<typeof personalize>[3],
) =>
	personalize(
		{
			steps: [
				{
					id: "example-step",
					step_order: 1,
					delay_days: 0,
					subject_template: "Example",
					body_template,
					offer_label: "Example Offer",
				},
			],
		},
		{
			name: "Example Person",
			city: "Example City",
			source_row: {},
			estimated_lease_on,
			recipient_email: "person@example.test",
		},
		"Example Partner",
		facts,
	)[0] ?? { subject: "", body: "" };

function priorSchema(commit: string) {
	const git = (...args: string[]) =>
		execFileSync("git", args, {
			cwd: fileURLToPath(new URL("../../", import.meta.url)),
			encoding: "utf8",
			env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
			stdio: ["ignore", "pipe", "pipe"],
		});
	try {
		return git("show", `${commit}:schema/next.sql`);
	} catch (error) {
		// CI shards can have only the commit under test.
		if (git("rev-parse", "--is-shallow-repository").trim() !== "true")
			throw error;
		return undefined;
	}
}

test("fresh Lead Management installation seeds six enabled sources and five multi-touch sequences", async () => {
	const { sources, sequences } = await seedRows();
	assert.deepEqual(
		sources.filter(({ enabled }) => enabled).map(({ id }) => id),
		LEAD_RADAR_SOURCE_IDS.toSorted(),
	);
	assert.deepEqual(sources, [
		{
			id: "costar-lease-csv",
			enabled: true,
			adapter: "costar-csv",
			cadence: "manual",
		},
		{
			id: "fl-doh-licensure",
			enabled: true,
			adapter: "fl-doh-licensure",
			cadence: "manual",
		},
		{ id: "nppes-weekly", enabled: true, adapter: "nppes", cadence: "weekly" },
		{
			id: "pecos-quarterly",
			enabled: true,
			adapter: "pecos",
			cadence: "quarterly",
		},
		{
			id: "practice-website",
			enabled: true,
			adapter: "enrich-contact",
			cadence: "daily",
		},
		{
			id: "sunbiz-fl-daily",
			enabled: true,
			adapter: "sunbiz",
			cadence: "daily",
		},
		{
			id: "territory-radar",
			enabled: false,
			adapter: "territory-radar",
			cadence: "manual",
		},
	]);
	assert.deepEqual(sequences, [
		{ slug: "dental-opto-associates", steps: 3 },
		{ slug: "medical-aprn-associates", steps: 3 },
		{ slug: "practice-owner-expansion", steps: 3 },
		{ slug: "practice-transitions", steps: 3 },
		{ slug: "startup-practices", steps: 3 },
	]);
	assert.deepEqual(
		(
			await db.query(
				"select distinct step_order, delay_days from lead_sequence_step order by step_order",
			)
		).rows,
		[
			{ step_order: 1, delay_days: 0 },
			{ step_order: 2, delay_days: 14 },
			{ step_order: 3, delay_days: 30 },
		],
		"follow-ups go 14 and 30 days after touch 1",
	);
	assert.deepEqual(
		(
			await db.query(
				"select slug from job where slug in ('lead_radar', 'lead_outreach') order by slug",
			)
		).rows,
		[{ slug: "lead_outreach" }, { slug: "lead_radar" }],
	);
});

test("fresh candidate signals have a valid index for the latest filing lookup", async () =>
	rolledBack(async () => {
		const { rows } = await db.query(`
			select indisvalid, pg_get_indexdef(indexrelid) as definition
			from pg_index
			where indexrelid = to_regclass('next.candidate_signal_by_candidate')
		`);
		assert.deepEqual(rows, [
			{
				indisvalid: true,
				definition:
					"CREATE INDEX candidate_signal_by_candidate ON next.candidate_signal USING btree (candidate_id, signal_date DESC NULLS LAST, id DESC)",
			},
		]);

		await db.query("set local enable_seqscan = off");
		const plan = await db.query<{ "QUERY PLAN": string }>(`
			explain (costs off)
			select signal_kind, signal_date from candidate_signal
			where candidate_id = '${lead}'
			order by signal_date desc nulls last, id desc limit 1
		`);
		assert.match(
			plan.rows.map((row) => row["QUERY PLAN"]).join("\n"),
			/Index Scan using candidate_signal_by_candidate on candidate_signal/,
		);
	}));

test("the candidate signal index migration restores the fresh catalog and reruns", async (t) => {
	const copy = copyTest();
	await copy.setup();
	t.after(copy.cleanup);
	const catalogSql = await readFile(
		new URL("../../scripts/catalog.sql", import.meta.url),
		"utf8",
	);
	const catalog = async () => (await copy.db.query(catalogSql, [true])).rows;
	const apply = () =>
		promisify(execFile)("psql", [
			"-X",
			"-f",
			fileURLToPath(
				new URL("../../schema/add-candidate-signal-index.sql", import.meta.url),
			),
			copy.connectionString,
		]);

	const fresh = await catalog();
	await copy.db.query("drop index next.candidate_signal_by_candidate");
	await apply();
	assert.deepEqual(await catalog(), fresh);
	await apply();
	assert.deepEqual(await catalog(), fresh);

	await copy.db.query(`
		set engine.job = 'lead_radar';
		with prospect as (
			insert into candidate (source, source_key, source_row, name, qualification)
			values ('nppes-weekly', 'index-recovery', '{}', 'Example Candidate', 'Example')
			returning id
		)
		insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary)
		select id, 'nppes-weekly', 'license_issued', filed_on, 'Example filing'
		from prospect cross join (values (date '2026-01-01'), (date '2026-01-02')) dates(filed_on);
		drop index next.candidate_signal_by_candidate;
	`);
	await assert.rejects(
		copy.db.query(`
			create unique index concurrently candidate_signal_by_candidate
			on next.candidate_signal (candidate_id)
		`),
		{ code: "23505" },
	);
	const { rows } = await copy.db.query(`
		select indisvalid from pg_index
		where indexrelid = 'next.candidate_signal_by_candidate'::regclass
	`);
	assert.deepEqual(rows, [{ indisvalid: false }]);
	await apply();
	assert.deepEqual(await catalog(), fresh);
});

test("migration installs on the prior schema and reruns without replacing partner edits", async () => {
	const schema = priorSchema("03265a063dda169bee6dfad46c1052c5a6550c01");
	const template = process.env.TEST_SNAPSHOT;
	assert.ok(template, "Run npm run check");
	const prior = schema === undefined ? copyTest() : copyTest({ template });
	const apply = () =>
		promisify(execFile)("psql", [
			"-X",
			"-f",
			fileURLToPath(
				new URL("../../schema/add-lead-management.sql", import.meta.url),
			),
			prior.connectionString,
		]);
	await prior.setup();
	try {
		if (schema === undefined) {
			await prior.db.query(`
				drop table if exists lead_opportunity_review;
				drop table lead_outreach_draft_edit, lead_outreach_send, lead_sequence_enrollment, lead_outreach_control,
					lead_walkin_log, lead_sequence_step, lead_sequence, candidate_signal, candidate_email_check;
				alter table lead_radar_source drop column last_run_id;
				drop table lead_radar_run, lead_radar_source;
				delete from change where table_name in ('lead_sequence', 'lead_sequence_step');
				delete from job where slug in ('lead_radar', 'lead_outreach');
				drop index if exists candidate_status_source, candidate_email, candidate_status_segment, candidate_status_vertical;
			`);
		} else {
			await loadNextSection(prior.connectionString, schema, {
				includePortal: false,
			});
		}
		await apply();
		await prior.db.query(await readSchema("add-outreach-followup-prep.sql"));
		const facts = await readSchema("add-daily-outreach-facts.sql");
		const touchOne = `
			select s.slug, t.body_template from lead_sequence s join lead_sequence_step t on t.sequence_id = s.id
			where t.step_order = 1 order by s.slug
		`;
		const seeded = (
			await prior.db.query<{ slug: string; body_template: string }>(touchOne)
		).rows;
		const edited = "practice-transitions";
		const editTouchOne = async (body: string) => {
			await prior.db.query("begin; set local engine.job = 'lead_outreach'");
			await prior.db.query(
				`update lead_sequence_step t set body_template = $1 from lead_sequence s
				where s.id = t.sequence_id and s.slug = $2 and t.step_order = 1`,
				[body, edited],
			);
			await prior.db.query("commit");
		};
		const partnerWording = `${seeded.find(({ slug }) => slug === edited)?.body_template} Example partner line.`;
		await editTouchOne(partnerWording);
		await prior.db.query(facts);
		const migrated = (
			await prior.db.query<{ slug: string; body_template: string }>(touchOne)
		).rows;
		assert.equal(
			migrated.find(({ slug }) => slug === edited)?.body_template,
			partnerWording,
			"a partner's own Touch 1 keeps its wording",
		);
		for (const [index, { slug, body_template }] of seeded.entries()) {
			if (slug === edited) continue;
			const updated = migrated[index]?.body_template ?? "";
			assert.notEqual(updated, body_template, slug);
			assert.equal(
				firstTouch(updated).body,
				firstTouch(body_template).body,
				`${slug} reads as before when no fact is on file`,
			);
		}
		await editTouchOne(
			seeded.find(({ slug }) => slug === edited)?.body_template ?? "",
		);
		await prior.db.query(facts);
		await prior.db.query(facts);
		const sequences = `
			select s.slug, s.name, s.play_category, s.vertical, s.active,
				t.step_order, t.delay_days, t.subject_template, t.body_template
			from lead_sequence s join lead_sequence_step t on t.sequence_id = s.id
			order by s.slug, t.step_order
		`;
		assert.deepEqual(
			(await prior.db.query(sequences)).rows,
			(await db.query(sequences)).rows,
		);
		await prior.db.query(`
			begin;
			set local engine.job = 'lead_outreach';
			update lead_sequence set name = 'Example edited sequence' where slug = 'startup-practices';
			commit;
		`);
		const beforeRetry = (await prior.db.query(sequences)).rows;
		await prior.db.query(
			"update pg_index set indisvalid = false where indexrelid = 'candidate_email'::regclass",
		);
		await apply();
		await prior.db.query(facts);
		assert.deepEqual((await prior.db.query(sequences)).rows, beforeRetry);
		const installedEmailIndex =
			"select indisvalid, pg_get_indexdef(indexrelid) as definition from pg_index where indexrelid = 'candidate_email'::regclass";
		assert.deepEqual(
			(await prior.db.query(installedEmailIndex)).rows,
			(await db.query(installedEmailIndex)).rows,
		);
	} finally {
		await prior.cleanup();
	}
});

test("seeded Touch 1 templates read naturally with every mix of practice, lease and corridor facts", async () => {
	const { rows } = await db.query<{ slug: string; body_template: string }>(`
		select s.slug, t.body_template from lead_sequence s join lead_sequence_step t on t.sequence_id = s.id
		where t.step_order = 1 order by s.slug
	`);
	const day = (offset: number) =>
		new Date(Date.now() + offset * 24 * 60 * 60_000).toISOString().slice(0, 10);
	const practice = "a new professional license (dated May 12, 2026)";
	const corridor = "a medical project (filed, recorded December 10, 2026)";
	const lease = {
		"soon, if it has not already": day(-30),
		"within the next 12 months": day(180),
		"in 12 to 24 months": day(540),
		"in 24 to 36 months": day(900),
	};
	const uses = {
		"dental-opto-associates": [practice, corridor],
		"medical-aprn-associates": [practice, corridor],
		"practice-owner-expansion": [practice, "lease", corridor],
		"practice-transitions": ["lease", corridor],
		"startup-practices": [practice, corridor],
	};
	assert.deepEqual(
		rows.map(({ slug }) => slug),
		Object.keys(uses),
	);
	for (const { slug, body_template } of rows) {
		const used: readonly string[] = uses[slug as keyof typeof uses];
		for (const practice_signal of [null, practice])
			for (const corridor_signal of [null, corridor])
				for (const [timing, estimated_lease_on] of [
					[null, null],
					...Object.entries(lease),
				]) {
					const touch = firstTouch(body_template, estimated_lease_on ?? null, {
						practice_signal,
						corridor_signal,
					});
					const { body } = touch;
					const label = `${slug} ${practice_signal} ${timing} ${corridor_signal}`;
					assert.equal(validateOutreachDraft(touch).ok, true, label);
					assert.doesNotMatch(
						body,
						/ {2}| [.,;)]|\( |\n{3,}|^\s|\s$|\n[ \t]|[ \t]\n/,
						label,
					);
					for (const paragraph of body.split("\n\n"))
						assert.match(paragraph, /^\p{Lu}/u, label);
					for (const [fact, present] of [
						[practice, practice_signal],
						[corridor, corridor_signal],
						["lease", timing],
					] as const) {
						const shown = fact === "lease" ? `wrap up ${timing}` : fact;
						assert.equal(
							present !== null && used.includes(fact) && body.includes(shown),
							present !== null && used.includes(fact),
							`${label}: ${fact}`,
						);
					}
					if (!practice_signal && !corridor_signal && !timing)
						assert.doesNotMatch(body, /public records|nearby|lease may/, label);
				}
	}
});

test("the draft wording migration installs the table next.sql defines and reruns", async () => {
	const shape = `
		select 'column' as kind, column_name || ' ' || data_type || ' ' || is_nullable as definition
		from information_schema.columns where table_schema = 'next' and table_name = 'lead_outreach_draft_edit'
		union all select 'constraint', conname || ' ' || pg_get_constraintdef(oid)
		from pg_constraint where conrelid = 'lead_outreach_draft_edit'::regclass
		union all select 'trigger', pg_get_triggerdef(oid)
		from pg_trigger where tgrelid = 'lead_outreach_draft_edit'::regclass and not tgisinternal
		union all select 'grant', grantee || ' ' || privilege_type
		from information_schema.role_table_grants where table_schema = 'next' and table_name = 'lead_outreach_draft_edit'
		union all select 'column grant', grantee || ' ' || privilege_type || ' ' || column_name
		from information_schema.column_privileges where table_schema = 'next' and table_name = 'lead_outreach_draft_edit'
			and privilege_type = 'UPDATE'
		order by 1, 2
	`;
	const prior = copyTest();
	await prior.setup();
	try {
		await prior.db.query("drop table lead_outreach_draft_edit");
		const migration = await readSchema("add-lead-outreach-draft-edit.sql");
		await prior.db.query(migration);
		await prior.db.query(migration);
		const installed = (await prior.db.query(shape)).rows;
		assert.ok(installed.length > 10);
		assert.deepEqual(installed, (await db.query(shape)).rows);
	} finally {
		await prior.cleanup();
	}
});

test("the follow-up migration adds the Message-ID next.sql defines, moves the cadence and queued follow-ups, and reruns", async () => {
	const shape = `
		select 'column' as kind, column_name || ' ' || data_type || ' ' || is_nullable as definition
		from information_schema.columns where table_schema = 'next' and table_name = 'lead_outreach_send'
		union all select 'constraint', conname || ' ' || pg_get_constraintdef(oid)
		from pg_constraint where conrelid = 'lead_outreach_send'::regclass
		union all select 'column grant', grantee || ' ' || privilege_type || ' ' || column_name
		from information_schema.column_privileges where table_schema = 'next' and table_name = 'lead_outreach_send'
			and privilege_type = 'UPDATE'
		order by 1, 2
	`;
	const sends = `
		select e.recipient_email, s.step_order, s.status, s.scheduled_for
		from lead_outreach_send s join lead_sequence_enrollment e on e.id = s.enrollment_id
		order by 1, 2
	`;
	const steps = `
		select s.slug, t.step_order, t.delay_days
		from lead_sequence s join lead_sequence_step t on t.sequence_id = s.id
		where s.slug in ('dental-opto-associates', 'practice-transitions', 'startup-practices') and t.step_order > 1
		order by 1, 2
	`;
	const prior = copyTest();
	await prior.setup();
	try {
		await prior.db.query(`
			begin;
			alter table lead_outreach_send drop constraint lead_outreach_send_message_id, drop column sent_message_id;
			select set_config('engine.job', 'lead_outreach', true), set_config('engine.user_id', '', true);
			update lead_sequence_step t set delay_days = case t.step_order when 2 then 7 else 18 end
			from lead_sequence s where s.id = t.sequence_id and t.step_order > 1
				and s.slug in ('dental-opto-associates', 'startup-practices');
			update lead_sequence_step t set delay_days = 21
			from lead_sequence s where s.id = t.sequence_id and t.step_order = 2 and s.slug = 'practice-transitions';
			insert into party (id, kind, name) values ('${partner}', 'person', 'Example Partner'),
				('${lead}', 'person', 'Example Prospect');
			insert into app_user (id, slug, is_account_partner) values ('${partner}', 'example-partner', true);
			with enrollment as (
				insert into lead_sequence_enrollment (sequence_id, party_id, owner_user_id, recipient_email, status,
					approved_by_user_id, approved_at, batch_id)
				select s.id, '${lead}', '${partner}', e.email, 'active', '${partner}', now(), gen_random_uuid()
				from (values ('sent@example.test', 'startup-practices'), ('queued@example.test', 'startup-practices'),
					('weekend@example.test', 'dental-opto-associates'), ('kept@example.test', 'practice-transitions'))
					e(email, slug) join lead_sequence s on s.slug = e.slug
				returning id, recipient_email
			)
			insert into lead_outreach_send (enrollment_id, step_order, owner_user_id, recipient_email, subject, body,
				scheduled_for, status, sent_at, sent_item_id, body_sha256)
			select e.id, t.step_order, '${partner}', e.recipient_email, 'Example subject', 'Example body',
				t.scheduled_for::timestamptz, t.status, t.sent_at::timestamptz, t.sent_item_id, repeat('a', 64)
			from enrollment e join (values
				('sent@example.test', 1, '2026-12-01T15:00:00Z', 'sent', '2026-12-01T15:02:00Z', 'example-1'),
				('sent@example.test', 2, '2026-12-08T16:30:00Z', 'queued', null, null),
				('sent@example.test', 3, '2026-12-21T17:00:00Z', 'queued', null, null),
				('queued@example.test', 1, '2026-12-04T15:00:00Z', 'queued', null, null),
				('queued@example.test', 2, '2026-12-11T15:00:00Z', 'queued', null, null),
				('queued@example.test', 3, '2026-12-22T15:00:00Z', 'dispatched', null, null),
				('weekend@example.test', 1, '2026-11-26T15:00:00Z', 'sent', '2026-11-26T15:00:00Z', 'example-2'),
				('weekend@example.test', 2, '2026-12-14T16:00:00Z', 'queued', null, null),
				('weekend@example.test', 3, '2026-12-14T15:00:00Z', 'queued', null, null),
				('kept@example.test', 1, '2026-12-02T15:00:00Z', 'sent', '2026-12-02T15:00:00Z', 'example-3'),
				('kept@example.test', 2, '2026-12-10T15:00:00Z', 'queued', null, null)
			) t(email, step_order, scheduled_for, status, sent_at, sent_item_id) on t.email = e.recipient_email;
			commit;
		`);
		const state = async () => ({
			sends: (await prior.db.query(sends)).rows,
			steps: (await prior.db.query(steps)).rows,
			changes: (await prior.db.query("select count(*)::int from change")).rows,
		});
		const migration = await readSchema("add-outreach-followup-prep.sql");
		await prior.db.query(migration);
		const once = await state();
		await prior.db.query(migration);
		assert.deepEqual(
			await state(),
			once,
			"a second application changes nothing",
		);
		assert.deepEqual(
			(await prior.db.query(shape)).rows,
			(await db.query(shape)).rows,
		);
		assert.deepEqual(
			once.steps.map(
				({ slug, step_order, delay_days }) =>
					`${slug} ${step_order} ${delay_days}`,
			),
			[
				"dental-opto-associates 2 14",
				"dental-opto-associates 3 30",
				"practice-transitions 2 21",
				"practice-transitions 3 30",
				"startup-practices 2 14",
				"startup-practices 3 30",
			],
		);
		assert.deepEqual(
			once.sends.map(
				({ recipient_email, step_order, status, scheduled_for }) =>
					`${recipient_email} ${step_order} ${status} ${new Date(scheduled_for).toISOString()}`,
			),
			[
				"kept@example.test 1 sent 2026-12-02T15:00:00.000Z",
				"kept@example.test 2 queued 2026-12-23T15:00:00.000Z",
				"queued@example.test 1 queued 2026-12-04T15:00:00.000Z",
				"queued@example.test 2 queued 2026-12-18T15:00:00.000Z",
				"queued@example.test 3 dispatched 2026-12-22T15:00:00.000Z",
				"sent@example.test 1 sent 2026-12-01T15:00:00.000Z",
				"sent@example.test 2 queued 2026-12-15T16:30:00.000Z",
				"sent@example.test 3 queued 2026-12-31T17:00:00.000Z",
				"weekend@example.test 1 sent 2026-11-26T15:00:00.000Z",
				"weekend@example.test 2 queued 2026-12-14T16:00:00.000Z",
				"weekend@example.test 3 queued 2026-12-28T15:00:00.000Z",
			],
		);
	} finally {
		await prior.cleanup();
	}
});

test("engine can set a daily cap of 0, 5 or 15 and cannot set -1 or 16", () =>
	rolledBack(async () => {
		await seedPartner();
		await db.query(`
			set local role engine;
			insert into lead_outreach_control (owner_user_id) values ('${partner}');
		`);
		assert.deepEqual(
			(
				await db.query(
					"select daily_cap, allow_mx_only from lead_outreach_control",
				)
			).rows,
			[{ daily_cap: 5, allow_mx_only: false }],
		);
		for (const cap of [0, 5, 15]) {
			assert.deepEqual(
				(
					await db.query(
						"update lead_outreach_control set daily_cap = $1 returning daily_cap",
						[cap],
					)
				).rows,
				[{ daily_cap: cap }],
			);
		}
		for (const cap of [-1, 16]) {
			await refuses(`update lead_outreach_control set daily_cap = ${cap}`, {
				code: "23514",
				constraint: "lead_outreach_control_daily_cap_check",
			});
		}
		assert.deepEqual(
			(await db.query("select changed_by_user_id from lead_outreach_control"))
				.rows,
			[{ changed_by_user_id: partner }],
		);
		assert.equal(
			(
				await db.query(
					"select id from change where table_name = 'lead_outreach_control' and action = 'update'",
				)
			).rowCount,
			3,
		);
	}));

test("only a sent touch keeps a Message-ID, stored bare on one line", () =>
	rolledBack(async () => {
		await seedPartner();
		await db.query(`
			with enrollment as (
				insert into lead_sequence_enrollment (sequence_id, party_id, owner_user_id, recipient_email, batch_id)
				select id, '${partner}', '${partner}', 'prospect@example.test', gen_random_uuid()
				from lead_sequence where slug = 'startup-practices'
				returning id
			)
			insert into lead_outreach_send (enrollment_id, step_order, owner_user_id, recipient_email, subject, body,
				scheduled_for, body_sha256)
			select id, 1, '${partner}', 'prospect@example.test', 'Example subject', 'Example body', now(), repeat('a', 64)
			from enrollment;
		`);
		const refused = {
			code: "23514",
			constraint: "lead_outreach_send_message_id",
		};
		await refuses(
			"update lead_outreach_send set sent_message_id = 'touch@example.test'",
			refused,
		);
		await db.query(
			"update lead_outreach_send set status = 'sent', sent_at = now(), sent_item_id = 'example-item'",
		);
		for (const id of [
			"<touch@example.test>",
			" touch@example.test",
			"touch@example.test>",
			"touch\r\n@example.test",
			" ",
		])
			await refuses(
				`update lead_outreach_send set sent_message_id = E'${id}'`,
				refused,
			);
		assert.deepEqual(
			(
				await db.query(
					"update lead_outreach_send set sent_message_id = 'touch@example.test' returning sent_message_id",
				)
			).rows,
			[{ sent_message_id: "touch@example.test" }],
		);
	}));

test("a radar run occupies its run key even when a retry changes the request hash", () =>
	rolledBack(async () => {
		await db.query("set local role engine");
		const insert = (digit: string) => `
			insert into lead_radar_run (run_key, source_id, request_sha256, started_at, finished_at)
			values ('${runKey}', 'nppes-weekly', repeat('${digit}', 64), now(), now())
		`;
		await db.query(insert("a"));
		await refuses(insert("a"), {
			code: "23505",
			constraint: "lead_radar_run_run_key_key",
		});
		await refuses(insert("b"), {
			code: "23505",
			constraint: "lead_radar_run_run_key_key",
		});
	}));

test("promotion requires a partner even when outreach performs it", () =>
	rolledBack(async () => {
		await seedPartner();
		await db.query(`
			insert into role (slug, label) values ('lead', 'Lead');
			insert into stage (role, slug, label) values ('lead', 'new', 'New');
			insert into how_found (slug, label) values ('public_records', 'Public records');
			insert into party (id, kind, name, how_found) values ('${lead}', 'person', 'Example Prospect', 'public_records');
			insert into party_role (party_id, role, stage) values ('${lead}', 'lead', 'new');
			set local role engine;
		`);
		await setActor("lead_radar");
		await db.query(`
			insert into candidate (source, source_key, source_row, name, qualification)
			values ('nppes-weekly', 'example-human', '{}', 'Example Practice', 'New practice'),
				('nppes-weekly', 'example-reply', '{}', 'Example Reply', 'New provider');
		`);
		const promote = (key: string) => `update candidate set status = 'promoted',
			promoted_party_id = '${lead}' where source_key = '${key}'`;
		const error = { code: "23514", constraint: "candidate_user_decides" };
		for (const [job, user] of [
			["candidate_sweep", ""],
			["lead_outreach", ""],
		] as const) {
			await setActor(job, user);
			await refuses(promote("example-reply"), error);
		}
		await setActor("lead_outreach");
		await refuses(
			"update candidate set status = 'declined', reason = 'Example declined'",
			error,
		);
		await setActor("lead_outreach", partner);
		await db.query(promote("example-reply"));
		await setActor("", partner);
		await db.query(promote("example-human"));
		await db.query("set constraints all immediate");
		assert.deepEqual(
			(
				await db.query(`select source_key, status, promoted_party_id, changed_by_user_id,
				changed_by_job, changed_for_user_id from candidate order by source_key`)
			).rows,
			[
				{
					source_key: "example-human",
					status: "promoted",
					promoted_party_id: lead,
					changed_by_user_id: partner,
					changed_by_job: null,
					changed_for_user_id: null,
				},
				{
					source_key: "example-reply",
					status: "promoted",
					promoted_party_id: lead,
					changed_by_user_id: null,
					changed_by_job: "lead_outreach",
					changed_for_user_id: partner,
				},
			],
		);
	}));

test("engine_reader can read every Lead Management table and cannot insert or update any", () =>
	rolledBack(async () => {
		await db.query("set local role engine_reader");
		for (const [table, key] of tables) {
			await db.query(`select * from ${table} where false`);
			await refuses(`insert into ${table} default values`, { code: "42501" });
			await refuses(`update ${table} set ${key} = default where false`, {
				code: "42501",
			});
		}
	}));

const classificationFixtures = [
	{
		source_key: "pool",
		source_row: {
			specialty: "Orthodontist",
			city: "\u00a0Example City\t",
			pool: {
				vertical: "medical",
				segment: "T1",
				city: "Ignored",
				county: "Example COUNTY",
				practice_state: " Florida ",
			},
		},
	},
	{
		source_key: "original",
		source_row: {
			email: 42,
			state: " \uFEFF",
			city: [],
			pool: { county: " ", email_address: " PERSON+LEASE@EXAMPLE.TEST " },
			row: {
				city: "Example Town",
				state: "ALABAMA",
				county: "Other County County",
				specialty: "Optometrist",
				segment_play: "post-sale",
			},
		},
	},
	{
		source_key: "alias-order",
		source_row: {
			email: "not-an-email",
			email_address: "ignored@example.test",
			state: "FL",
			previous_state: "Florida",
			play: "startup",
			segment: "out-of-state",
			vertical: "other",
			specialty: "Dental",
		},
	},
	{
		source_key: "relocating",
		source_row: {
			play_category: "associate",
			state: "FL",
			from_state: "Alabama",
			taxonomy_label: "Advanced Practice Registered Nurse",
		},
	},
	{
		source_key: "owner",
		source_row: {
			occupancy: "owner_occupier",
			vertical: "Physician",
			email: ".invalid@example.test",
		},
	},
	{
		source_key: "lease",
		estimated_lease_on: "2027-01-01",
		source_row: { vertical: "Physical Therapist" },
	},
	{
		source_key: "institutional",
		source_row: {
			segment: "institutional",
			address: "Example Building",
			specialty: "Chiropractor",
		},
	},
	{
		source_key: "credentials",
		source_row: {
			segment: "New formations",
			specialty: "DPM",
			email: "DPM@example.test",
		},
	},
	{
		source_key: "priority",
		source_row: {
			segment: "exit associate T2",
			specialty: "Psychologist and PT",
			row: { email: "ignored@example.test" },
			address: "bad@example",
		},
	},
	{
		source_key: "unicode",
		source_row: {
			segment: "New-practice",
			specialty: "DVM",
			state: "Straße",
			city: " \u202fExample City\u3000",
			email: "K@example.test",
		},
	},
	{ source_key: "unknown", source_row: { pool: [1, 2], row: false } },
	{
		source_key: "word-boundaries",
		source_row: {
			segment: "notassociate start_ups2",
			specialty: "medical",
			address: "user@a.example.test",
		},
	},
];

async function insertClassificationFixtures(client: typeof db) {
	await client.query("select set_config('engine.job', 'lead_radar', true)");
	await client.query(
		`
		insert into candidate (source, source_key, source_row, name, qualification, estimated_lease_on, lease_estimate_source)
		select 'nppes-weekly', source_key, source_row, 'Example Prospect', 'Example qualification',
			estimated_lease_on, case when estimated_lease_on is not null then 'Example estimate' end
		from jsonb_to_recordset($1::jsonb) as f(source_key text, source_row jsonb, estimated_lease_on date)
	`,
		[JSON.stringify(classificationFixtures)],
	);
}

const expectedClassification: Record<
	string,
	{
		play_category: string;
		vertical: string;
		action_channel: string;
		county: string | null;
		state: string | null;
		city: string | null;
	}
> = {
	pool: {
		play_category: "lease_renewal",
		vertical: "dental",
		action_channel: "walk_in",
		county: "Example",
		state: "FL",
		city: "Example City",
	},
	original: {
		play_category: "transition",
		vertical: "optometry",
		action_channel: "email",
		county: "Other County",
		state: "AL",
		city: "Example Town",
	},
	"alias-order": {
		play_category: "startup",
		vertical: "other",
		action_channel: "research",
		county: null,
		state: "FL",
		city: null,
	},
	relocating: {
		play_category: "relocating",
		vertical: "aprn",
		action_channel: "research",
		county: null,
		state: "FL",
		city: null,
	},
	owner: {
		play_category: "expansion",
		vertical: "medical",
		action_channel: "walk_in",
		county: null,
		state: null,
		city: null,
	},
	lease: {
		play_category: "lease_renewal",
		vertical: "therapy",
		action_channel: "walk_in",
		county: null,
		state: null,
		city: null,
	},
	institutional: {
		play_category: "expansion",
		vertical: "chiropractic",
		action_channel: "walk_in",
		county: null,
		state: null,
		city: null,
	},
	credentials: {
		play_category: "startup",
		vertical: "podiatry",
		action_channel: "email",
		county: null,
		state: null,
		city: null,
	},
	priority: {
		play_category: "lease_renewal",
		vertical: "behavioral",
		action_channel: "walk_in",
		county: null,
		state: null,
		city: null,
	},
	unicode: {
		play_category: "startup",
		vertical: "veterinary",
		action_channel: "email",
		county: null,
		state: "STRASSE",
		city: "Example City",
	},
	unknown: {
		play_category: "unclassified",
		vertical: "other",
		action_channel: "research",
		county: null,
		state: null,
		city: null,
	},
	"word-boundaries": {
		play_category: "unclassified",
		vertical: "medical",
		action_channel: "email",
		county: null,
		state: null,
		city: null,
	},
};

async function checkClassification(
	client: typeof db,
	overrides: Partial<typeof expectedClassification> = {},
) {
	const { rows } = await client.query<{
		source_key: string;
		play_category: string;
		vertical: string;
		action_channel: string;
		county: string | null;
		state: string | null;
		city: string | null;
	}>(`
		select source_key, play_category, vertical, action_channel, county, state, city
		from candidate order by source_key
	`);
	assert.equal(rows.length, classificationFixtures.length);
	for (const { source_key, ...stored } of rows) {
		const expected =
			overrides[source_key] ?? expectedClassification[source_key];
		assert.ok(expected, source_key);
		assert.deepEqual(stored, expected, source_key);
	}
}

test("fresh generated classification agrees with Batch 1 and refreshes when source facts change", () =>
	rolledBack(async () => {
		await db.query("set local role engine");
		await insertClassificationFixtures(db);
		await checkClassification(db);
		await db.query(`
			update candidate set source_row = source_row || '{"email":"refreshed@example.test","state":"Florida","vertical":"veterinary"}'
			where source_key = 'unknown'
		`);
		await checkClassification(db, {
			unknown: {
				play_category: "unclassified",
				vertical: "veterinary",
				action_channel: "email",
				county: null,
				state: "FL",
				city: null,
			},
		});
	}));

async function batch2Catalog(client: typeof db) {
	const { rows: indexes } = await client.query(`
		select i.relname, pg_get_indexdef(i.oid) as definition, x.indisvalid, x.indisready
		from pg_index x join pg_class i on i.oid = x.indexrelid
		where x.indrelid in ('candidate'::regclass, 'lead_sequence_enrollment'::regclass)
		order by i.relname
	`);
	assert.ok(
		indexes.every(({ indisvalid, indisready }) => indisvalid && indisready),
	);
	for (const name of [
		"candidate_email",
		"candidate_reservoir_play",
		"candidate_reservoir_channel",
		"candidate_reservoir_place",
		"candidate_reservoir_lease",
		"candidate_npi",
		"lead_sequence_enrollment_held_email",
		"lead_sequence_enrollment_held_candidate",
	])
		assert.ok(
			indexes.some(({ relname }) => relname === name),
			name,
		);
	for (const name of [
		"candidate_status_segment",
		"candidate_status_vertical",
		"lead_sequence_enrollment_active_email",
	])
		assert.ok(!indexes.some(({ relname }) => relname === name), name);
	const { rows: definitions } = await client.query(`
		select attname, attgenerated, pg_get_expr(d.adbin, d.adrelid) as expression
		from pg_attribute a join pg_attrdef d on (d.adrelid, d.adnum) = (a.attrelid, a.attnum)
		where a.attrelid = 'candidate'::regclass and attgenerated = 's'
		order by attname
	`);
	assert.deepEqual(
		definitions.map(({ attname }) => attname),
		[
			"action_channel",
			"city",
			"county",
			"lead_role",
			"play_category",
			"state",
			"vertical",
		],
	);
	const { rows: constraints } = await client.query(`
		select conname, pg_get_constraintdef(oid) as definition from pg_constraint
		where conrelid in ('candidate'::regclass, 'lead_radar_source'::regclass, 'lead_sequence_enrollment'::regclass)
		order by conname
	`);
	const { rows: sources } = await client.query(
		"select * from lead_radar_source where enabled order by id",
	);
	return { indexes, definitions, constraints, sources };
}

async function seedBatch1Holds(client: typeof db) {
	await client.query(`
		select set_config('engine.user_id', '${partner}', true), set_config('engine.job', '', true);
		insert into party (id, kind, name) values ('${partner}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${partner}', 'example-partner', true);

		alter table lead_sequence_enrollment disable trigger stamp_change;
		with fixtures (slot, candidate, address, status, approved, changed) as (values
			(1, 'pool', 'first', 'active', '2026-01-01', '2026-01-01'),
			(2, 'pool', 'second', 'active', '2026-01-02', '2026-01-02'),
			(3, 'owner', 'first', 'draft_batch', null, '2026-01-04'),
			(4, 'owner', 'owner', 'draft_batch', null, '2026-01-03'),
			(5, 'lease', 'repeat', 'draft_batch', null, '2026-01-03'),
			(6, 'lease', 'repeat', 'draft_batch', null, '2026-01-02'),
			(7, null, 'party-first', 'draft_batch', null, '2026-01-01'),
			(8, null, 'party-second', 'draft_batch', null, '2026-01-01')
		)
		insert into lead_sequence_enrollment (id, sequence_id, candidate_id, party_id,
			owner_user_id, recipient_email, status, approved_by_user_id, approved_at, batch_id,
			changed_by_user_id, changed_at)
		select ('00000000-0000-4000-8000-00000000270' || f.slot)::uuid, s.id, c.id,
			case when f.candidate is null then '${partner}'::uuid end,
			'${partner}', f.address || '@example.test', f.status,
			case when f.approved is not null then '${partner}'::uuid end,
			f.approved::timestamptz, gen_random_uuid(), '${partner}', f.changed::timestamptz
		from fixtures f
		left join candidate c on c.source_key = f.candidate
		cross join lead_sequence s
		where s.slug = 'startup-practices';
		alter table lead_sequence_enrollment enable trigger stamp_change;

		insert into lead_outreach_send (enrollment_id, step_order, owner_user_id, recipient_email,
			subject, body, scheduled_for, body_sha256, status)
		select e.id, touch, e.owner_user_id, e.recipient_email, 'Example', 'Example', now(), repeat('a', 64),
			case touch when 1 then 'queued' else 'dispatched' end
		from lead_sequence_enrollment e cross join generate_series(1, 2) as touch
		where e.status = 'active';
	`);
}

async function holdState(client: typeof db) {
	const { rows: holds } = await client.query(`
		select right(id::text, 1) as slot, status, stop_reason, changed_by_job, stopped_at is not null as stopped
		from lead_sequence_enrollment order by id
	`);
	const { rows: sends } = await client.query(`
		select right(enrollment_id::text, 1) as slot, step_order, status
		from lead_outreach_send order by enrollment_id, step_order
	`);
	return { holds, sends };
}

test("Batch 2 migrates existing candidates and overlapping holds, and replay leaves them in place", async (t) => {
	const schema = priorSchema("d59fd577a842e1039567d063ef69f018afec8aa7");
	if (schema === undefined)
		return t.skip("Batch 1 pin is unavailable in this shallow checkout");
	const template = process.env.TEST_SNAPSHOT;
	assert.ok(template, "Run npm run check");
	const prior = copyTest({ template });
	const apply = () =>
		promisify(execFile)("psql", [
			"-X",
			"-v",
			"ON_ERROR_STOP=1",
			"-f",
			fileURLToPath(
				new URL("../../schema/add-lead-management-batch2.sql", import.meta.url),
			),
			prior.connectionString,
		]);
	await prior.setup();
	try {
		await loadNextSection(prior.connectionString, schema, {
			includePortal: false,
		});
		await prior.db.query("begin");
		await insertClassificationFixtures(prior.db);
		await seedBatch1Holds(prior.db);
		await prior.db.query("commit");
		await apply();

		await checkClassification(prior.db);
		assert.deepEqual(await batch2Catalog(prior.db), await batch2Catalog(db));
		const state = await holdState(prior.db);
		assert.deepEqual(
			state.holds.map(
				({ slot, status, stop_reason, changed_by_job, stopped }) => [
					slot,
					status,
					stop_reason,
					changed_by_job,
					stopped,
				],
			),
			[
				["1", "active", null, null, false],
				["2", "stopped_manual", "held_by_partner", "lead_outreach", true],
				["3", "stopped_manual", "draft_superseded", "lead_outreach", true],
				["4", "draft_batch", null, null, false],
				["5", "draft_batch", null, null, false],
				["6", "stopped_manual", "draft_superseded", "lead_outreach", true],
				["7", "draft_batch", null, null, false],
				["8", "draft_batch", null, null, false],
			],
		);
		assert.deepEqual(state.sends, [
			{ slot: "1", step_order: 1, status: "queued" },
			{ slot: "1", step_order: 2, status: "dispatched" },
			{ slot: "2", step_order: 1, status: "cancelled" },
			{ slot: "2", step_order: 2, status: "dispatched" },
		]);
		await apply();
		assert.deepEqual(await holdState(prior.db), state);
		assert.deepEqual(await batch2Catalog(prior.db), await batch2Catalog(db));

		await prior.db.query(
			"select set_config('engine.job', 'lead_outreach', false)",
		);
		const duplicate = (candidate: string, recipient_email: string) =>
			prior.db.query(
				`
			insert into lead_sequence_enrollment (sequence_id, candidate_id, owner_user_id, recipient_email, batch_id)
			select e.sequence_id, c.id, e.owner_user_id, $2, gen_random_uuid()
			from lead_sequence_enrollment e cross join candidate c
			where e.recipient_email = 'first@example.test' and e.status = 'active' and c.source_key = $1
		`,
				[candidate, recipient_email],
			);
		await assert.rejects(duplicate("original", "first@example.test"), {
			code: "23505",
			constraint: "lead_sequence_enrollment_held_email",
		});
		await assert.rejects(duplicate("pool", "new@example.test"), {
			code: "23505",
			constraint: "lead_sequence_enrollment_held_candidate",
		});
	} finally {
		await prior.cleanup();
	}
});

test("the outreach follow-up Doc migration adds personalized_at, grants update columns, widens doc_event kinds, and reruns with zero drift", async () => {
	const shape = `
		select 'column' as kind, table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable as definition
		from information_schema.columns where table_schema = 'next'
			and table_name in ('lead_outreach_send', 'doc_event', 'doc_preference_signal')
		union all select 'constraint', conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid)
		from pg_constraint where conrelid in (
			'lead_outreach_send'::regclass, 'doc_event'::regclass, 'doc_preference_signal'::regclass
		)
		union all select 'column grant', table_name || ' ' || grantee || ' ' || privilege_type || ' ' || column_name
		from information_schema.column_privileges where table_schema = 'next' and table_name = 'lead_outreach_send'
			and privilege_type = 'UPDATE'
		order by 1, 2
	`;
	const prior = copyTest();
	await prior.setup();
	try {
		await prior.db.query(`
			begin;
			alter table lead_outreach_send drop constraint if exists lead_outreach_send_personalized,
				drop column if exists personalized_at;
			revoke update (subject, body, body_sha256) on lead_outreach_send from engine;
			alter table doc_event drop constraint doc_event_kind_check,
				add constraint doc_event_kind_check check (kind in (
					'date_ahead', 'development_match', 'deal_no_next_step', 'deal_quiet', 'email_unanswered',
					'signed_document_filed', 'call_finished', 'portal_upload', 'website_inquiry', 'collector_failed',
					'weekly_practice_list', 'weekly_call', 'weekly_update', 'deal_note_added'
				));
			alter table doc_preference_signal drop constraint doc_preference_signal_job_kind_check,
				add constraint doc_preference_signal_job_kind_check check (job_kind in (
					'date_ahead', 'development_match', 'deal_no_next_step', 'deal_quiet', 'email_unanswered',
					'signed_document_filed', 'call_finished', 'portal_upload', 'website_inquiry', 'collector_failed',
					'weekly_practice_list', 'weekly_call', 'weekly_update', 'deal_note_added'
				));
			commit;
		`);
		const migration = await readSchema("add-outreach-followup-doc.sql");
		await prior.db.query(migration);
		await applyProposalDedupe(prior.db);
		const once = (await prior.db.query(shape)).rows;
		await prior.db.query(migration);
		await applyProposalDedupe(prior.db);
		assert.deepEqual(
			(await prior.db.query(shape)).rows,
			once,
			"second application changes nothing",
		);
		assert.deepEqual(once, (await db.query(shape)).rows);
	} finally {
		await prior.cleanup();
	}
});

test("personalized_at stays finite, follow-up only, never after sent_at, and engine can update follow-up copy columns", () =>
	rolledBack(async () => {
		await seedPartner();
		await db.query(`
			set local role engine;
			with enrollment as (
				insert into lead_sequence_enrollment (sequence_id, party_id, owner_user_id, recipient_email, batch_id)
				select id, '${partner}', '${partner}', 'followup-schema@example.test', gen_random_uuid()
				from lead_sequence where slug = 'startup-practices'
				returning id
			)
			insert into lead_outreach_send (enrollment_id, step_order, owner_user_id, recipient_email, subject, body,
				scheduled_for, body_sha256)
			select id, step_order, '${partner}', 'followup-schema@example.test', 'Example subject', 'Example body',
				now() + make_interval(days => step_order), repeat('a', 64)
			from enrollment cross join (values (1), (2)) s(step_order);
		`);
		await refuses(
			"update lead_outreach_send set personalized_at = now() where step_order = 1",
			{ code: "23514", constraint: "lead_outreach_send_personalized" },
		);
		await refuses(
			"update lead_outreach_send set personalized_at = 'infinity' where step_order = 2",
			{ code: "23514", constraint: "lead_outreach_send_personalized" },
		);
		const updated = await db.query<{
			subject: string;
			body: string;
			body_sha256: string;
			personalized_at: string;
		}>(
			`update lead_outreach_send
			 set subject = 'Fresh subject', body = 'Fresh body', body_sha256 = repeat('b', 64),
			 	personalized_at = '2026-12-20T15:00:00Z'::timestamptz
			 where step_order = 2
			 returning subject, body, body_sha256, personalized_at::text`,
		);
		assert.equal(updated.rowCount, 1);
		assert.equal(updated.rows[0]?.subject, "Fresh subject");
		await db.query(
			`update lead_outreach_send
			 set status = 'sent', sent_at = '2026-12-20T16:00:00Z'::timestamptz, sent_item_id = 'item-2'
			 where step_order = 2`,
		);
		await refuses(
			`update lead_outreach_send
			 set personalized_at = '2026-12-20T17:00:00Z'::timestamptz
			 where step_order = 2`,
			{ code: "23514", constraint: "lead_outreach_send_personalized" },
		);
		await refuses(
			`update lead_outreach_send
			 set sent_at = null, sent_item_id = null, personalized_at = '2026-12-20T15:30:00Z'::timestamptz
			 where step_order = 2`,
			{ code: "23514", constraint: "lead_outreach_send_receipt" },
		);
	}));
