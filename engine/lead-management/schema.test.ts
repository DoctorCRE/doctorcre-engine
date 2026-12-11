import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { after, before, test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { promisify } from "node:util";
import { loadNextSection } from "../../scripts/test-database.ts";
import { copyTest } from "../test-copy.ts";

const tables = [
	["lead_radar_source", "id"],
	["lead_radar_run", "id"],
	["candidate_signal", "id"],
	["candidate_email_check", "email"],
	["lead_sequence", "id"],
	["lead_sequence_step", "id"],
	["lead_sequence_enrollment", "id"],
	["lead_outreach_send", "id"],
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
		"select id, enabled from lead_radar_source order by id",
	);
	const { rows: sequences } = await db.query(`
		select s.slug, count(step.id)::int as steps
		from lead_sequence s left join lead_sequence_step step on step.sequence_id = s.id
		group by s.slug order by s.slug
	`);
	return { sources, sequences };
}

function priorSchema() {
	const git = (...args: string[]) =>
		execFileSync("git", args, {
			cwd: fileURLToPath(new URL("../../", import.meta.url)),
			encoding: "utf8",
			env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
			stdio: ["ignore", "pipe", "pipe"],
		});
	try {
		return git(
			"show",
			"03265a063dda169bee6dfad46c1052c5a6550c01:schema/next.sql",
		);
	} catch (error) {
		// CI shards can have only the commit under test.
		if (git("rev-parse", "--is-shallow-repository").trim() !== "true")
			throw error;
		return undefined;
	}
}

test("fresh Lead Management installation seeds four sources and five multi-touch sequences", async () => {
	const { sources, sequences } = await seedRows();
	assert.deepEqual(sources, [
		{ id: "costar-lease-csv", enabled: true },
		{ id: "fl-doh-licensure", enabled: false },
		{ id: "nppes-weekly", enabled: true },
		{ id: "pecos-quarterly", enabled: false },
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
				"select slug from job where slug in ('lead_radar', 'lead_outreach') order by slug",
			)
		).rows,
		[{ slug: "lead_outreach" }, { slug: "lead_radar" }],
	);
});

test("migration installs on the prior schema and reruns without replacing partner edits", async () => {
	const schema = priorSchema();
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
				drop table lead_outreach_send, lead_sequence_enrollment, lead_outreach_control,
					lead_walkin_log, lead_sequence_step, lead_sequence, candidate_signal, candidate_email_check;
				alter table lead_radar_source drop column last_run_id;
				drop table lead_radar_run, lead_radar_source;
				delete from change where table_name in ('lead_sequence', 'lead_sequence_step');
				delete from job where slug in ('lead_radar', 'lead_outreach');
				drop index candidate_status_source, candidate_email, candidate_status_segment, candidate_status_vertical;
			`);
		} else {
			await loadNextSection(prior.connectionString, schema);
		}
		await apply();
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
			[{ daily_cap: 5, allow_mx_only: true }],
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

test("engine_reader can read all ten tables and cannot insert or update any", () =>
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
