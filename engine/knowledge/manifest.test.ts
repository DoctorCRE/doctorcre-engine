import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import type {
	KnowledgeDistilledUnit,
	KnowledgeManifest,
	KnowledgeManifestFile,
	KnowledgeManifestRehearsal,
} from "../../shared/knowledge-manifest.ts";
import { doorTest } from "../test-door.ts";

const door = doorTest();
const { db, setup, cleanup } = door;
const joe = "32200000-0000-4000-8000-000000000001";
const dell = "32200000-0000-4000-8000-000000000002";

before(async () => {
	await setup();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${joe}', 'person', 'Example One'), ('${dell}', 'person', 'Example Two');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase') on conflict do nothing;
		insert into phase (slug, label) values ('negotiation', 'Negotiation') on conflict do nothing;
		commit;
	`);
});
after(cleanup);

const env = { DIRECTORY_READ_SCHEMA: "next", HOME_INBOX_READ_SCHEMA: "next" };
const post = (path: string, body: object, user: "joe" | "dell" = "joe") =>
	door.request(
		{ user },
		`knowledge/manifest/${path}`,
		{ method: "POST", body: JSON.stringify(body) },
		env,
	);

async function answer(response: Response, status: number) {
	const body = await response.json();
	assert.equal(response.status, status, JSON.stringify(body));
	return body as KnowledgeManifestRehearsal;
}
const rehearse = async (manifest: KnowledgeManifest) =>
	answer(await post("rehearsal", manifest), 200);
const importDrafts = async (manifest: KnowledgeManifest) =>
	answer(
		await post("drafts", { idempotency_key: randomUUID(), manifest }),
		201,
	);

const fingerprint = (seed: string) => seed.repeat(64).slice(0, 64);
const distilled = (
	child_key: string,
	overrides: Partial<KnowledgeDistilledUnit> = {},
): KnowledgeDistilledUnit => ({
	child_key,
	lesson_class: "rule",
	unit: "recording",
	title: `Example ${child_key}`,
	topic: "negotiation",
	actions: [`Example action for ${child_key}`],
	applies_to: { deal_kind: "lease" },
	timing: null,
	exceptions: [],
	citations: [
		{
			locator: `Example training ${child_key} at 04:10`,
			observed_on: "2026-11-02",
		},
	],
	supersedes_item_ids: [],
	...overrides,
});
const obtained = (
	locator: string,
	seed: string,
	units: KnowledgeDistilledUnit[],
): KnowledgeManifestFile => ({
	locator,
	access: "obtained",
	fingerprint: fingerprint(seed),
	units,
});

async function revisionCount() {
	const { rows } = await db.query<{ count: number }>(
		"select count(*)::integer as count from knowledge_revision",
	);
	return rows[0]?.count;
}

async function approvedRule(
	title: string,
	topic: string,
	deal_kind: string | null,
	kind: "company_rule" | "rule_of_thumb" = "company_rule",
) {
	const item = randomUUID();
	await db.query("begin");
	try {
		await db.query("select set_config('engine.user_id', $1, true)", [joe]);
		await db.query("insert into knowledge_item (id, kind) values ($1, $2)", [
			item,
			kind,
		]);
		await db.query("set local role engine");
		await db.query(
			`insert into knowledge_revision (item_id, title, notes, measure, unit, amount)
			values ($1, $2, 'Example local rule', case when $3 then 'space_per_operatory' end,
				case when $3 then 'square_feet_per_operatory' end, case when $3 then 250 end)`,
			[item, title, kind === "rule_of_thumb"],
		);
		await db.query(
			"insert into knowledge_source (item_id, version, locator) values ($1, 1, 'Example office memo')",
			[item],
		);
		await db.query("insert into knowledge_revision_topic values ($1, 1, $2)", [
			item,
			topic,
		]);
		await db.query(
			"insert into knowledge_scope (item_id, version, deal_kind, practice_type) values ($1, 1, $2, 'dental')",
			[item, deal_kind],
		);
		await db.query(
			"select decide_knowledge_revision($1, 1, 'draft', 'proposed')",
			[item],
		);
		await db.query(
			`select decide_knowledge_revision($1, 1, 'proposed', 'approved',
				knowledge_business_day() - 5, knowledge_business_day() - 5)`,
			[item],
		);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
	return item;
}

const live = async (item: string) =>
	(await db.query("select version from live_knowledge_revision($1)", [item]))
		.rows;

test("replaying the same dated manifest skips unchanged files and adds no duplicate drafts", async () => {
	const manifest = {
		manifest_on: "2026-12-01",
		files: [
			obtained("Example replay call.m4a", "a", [distilled("replay_rule")]),
		],
	} satisfies KnowledgeManifest;
	const before = await revisionCount();
	const first = await importDrafts(manifest);
	assert.equal(first.files[0]?.outcome, "new");
	assert.equal(await revisionCount(), (before ?? 0) + 1);

	const replayed = await rehearse(manifest);
	assert.deepEqual(
		replayed.files.map(({ locator, outcome, units }) => ({
			locator,
			outcome,
			units,
		})),
		[{ locator: "Example replay call.m4a", outcome: "unchanged", units: [] }],
	);
	const again = await importDrafts({ ...manifest, manifest_on: "2026-12-08" });
	assert.equal(again.files[0]?.outcome, "unchanged");
	assert.equal(await revisionCount(), (before ?? 0) + 1);

	const edited = await rehearse({
		manifest_on: "2026-12-09",
		files: [
			obtained("Example replay call.m4a", "b", [distilled("replay_rule")]),
		],
	});
	assert.deepEqual(
		edited.files.map(({ outcome, ...file }) => ({
			outcome,
			prior: "prior_fingerprints" in file ? file.prior_fingerprints : null,
		})),
		[{ outcome: "changed", prior: [fingerprint("a")] }],
	);
});

test("a blocked file stays unresolved, adds nothing, and is distilled only once it is obtained", async () => {
	const locator = "Example coach workshop.pdf";
	const blocked: KnowledgeManifestFile = {
		locator,
		access: "blocked",
		reason: "Example: the workshop owner has not granted access",
	};
	const before = await revisionCount();
	for (const manifest_on of ["2026-12-01", "2026-12-08"]) {
		const result = await importDrafts({ manifest_on, files: [blocked] });
		assert.deepEqual(
			result.files.filter((entry) => entry.locator === locator),
			[{ locator, outcome: "blocked", reason: blocked.reason, units: [] }],
		);
		assert.equal(await revisionCount(), before);
	}
	const withUnits = await post("rehearsal", {
		manifest_on: "2026-12-08",
		files: [{ ...blocked, units: [distilled("leaked")] }],
	});
	assert.equal(withUnits.status, 400);
	assert.equal(await revisionCount(), before);

	const finallyObtained = await importDrafts({
		manifest_on: "2026-12-15",
		files: [obtained(locator, "d", [distilled("workshop_rule")])],
	});
	assert.equal(finallyObtained.files[0]?.outcome, "new");
	assert.equal(await revisionCount(), (before ?? 0) + 1);

	const revoked = await importDrafts({
		manifest_on: "2026-12-22",
		files: [blocked],
	});
	assert.equal(revoked.files[0]?.outcome, "blocked");
	assert.equal(await revisionCount(), (before ?? 0) + 1);
});

test("newer advice that conflicts with an approved local rule is routed to exact revision approval and changes no policy", async () => {
	const rule = await approvedRule(
		"Example local counter rule",
		"lease_terms",
		"lease",
	);
	const elsewhere = await approvedRule(
		"Example purchase rule",
		"lease_terms",
		"purchase",
	);
	const manifest = {
		manifest_on: "2026-12-02",
		files: [
			obtained("Example seminar.m4a", "e", [
				distilled("counter_preference", {
					lesson_class: "preference",
					topic: "lease_terms",
					applies_to: { deal_kind: "lease" },
				}),
				distilled("counter_rule", {
					topic: "negotiation",
					supersedes_item_ids: [rule],
					applies_to: { deal_kind: "lease", practice_type: "dental" },
				}),
				distilled("counter_lesson", {
					lesson_class: "lesson",
					topic: "lease_terms",
				}),
			]),
		],
	} satisfies KnowledgeManifest;
	const rehearsal = await rehearse(manifest);
	const conflictsOf = (result: KnowledgeManifestRehearsal) =>
		result.files[0]?.units.map(({ child_key, conflicts, draft }) => ({
			child_key,
			conflicts: conflicts.map(({ item_id, version }) => ({
				item_id,
				version,
			})),
			drafted: Boolean(draft),
		}));
	assert.deepEqual(conflictsOf(rehearsal), [
		{
			child_key: "counter_preference",
			conflicts: [{ item_id: rule, version: 1 }],
			drafted: false,
		},
		{
			child_key: "counter_rule",
			conflicts: [{ item_id: rule, version: 1 }],
			drafted: false,
		},
		{ child_key: "counter_lesson", conflicts: [], drafted: false },
	]);
	assert.ok(
		rehearsal.files[0]?.units.every(({ conflicts }) =>
			conflicts.every(({ item_id }) => item_id !== elsewhere),
		),
	);

	const imported = await importDrafts(manifest);
	assert.deepEqual(conflictsOf(imported), [
		{
			child_key: "counter_preference",
			conflicts: [{ item_id: rule, version: 1 }],
			drafted: true,
		},
		{
			child_key: "counter_rule",
			conflicts: [{ item_id: rule, version: 1 }],
			drafted: true,
		},
		{ child_key: "counter_lesson", conflicts: [], drafted: true },
	]);
	const drafts = imported.files[0]?.units.map(({ draft }) => draft) ?? [];
	const { rows: statuses } = await db.query(
		`select r.item_id, r.status, array(select s.supersedes_item_id::text from knowledge_supersession s
			where (s.item_id, s.version) = (r.item_id, r.version)) as supersedes
		from knowledge_revision r where r.item_id = any($1::uuid[]) order by r.title`,
		[drafts.map((draft) => draft?.item_id)],
	);
	assert.deepEqual(
		statuses.map(({ status, supersedes }) => ({ status, supersedes })),
		[
			{ status: "draft", supersedes: [] },
			{ status: "draft", supersedes: [] },
			{ status: "draft", supersedes: [rule] },
		],
	);
	assert.deepEqual(await live(rule), [{ version: 1 }]);

	const exact = drafts[1];
	assert.ok(exact);
	for (const [user, decision] of [
		["joe", "submit"],
		["dell", "approve"],
	] as const) {
		const response = await door.request(
			{ user },
			`knowledge/${exact.item_id}/${exact.version}/decision`,
			{
				method: "POST",
				body: JSON.stringify({
					idempotency_key: randomUUID(),
					decision,
					...(decision === "approve" && {
						effective_on: "2026-12-01",
						last_checked_on: "2026-12-02",
					}),
				}),
			},
			env,
		);
		assert.equal(response.status, 200, await response.text());
	}
	assert.deepEqual(await live(rule), []);
	const later = await rehearse({
		manifest_on: "2026-12-03",
		files: [
			obtained("Example later seminar.m4a", "9", [
				distilled("later_preference", {
					lesson_class: "preference",
					topic: "lease_terms",
				}),
			]),
		],
	});
	assert.deepEqual(later.files[0]?.units[0]?.conflicts, []);
});

test("a rule naming a live rule of thumb it replaces shows that exact version before anything is saved", async () => {
	const measured = await approvedRule(
		"Example operatory size",
		"lease_terms",
		"lease",
		"rule_of_thumb",
	);
	const manifest = {
		manifest_on: "2026-12-05",
		files: [
			obtained("Example sizing call.m4a", "7", [
				distilled("sizing_rule", {
					topic: "lease_terms",
					supersedes_item_ids: [measured],
				}),
			]),
		],
	} satisfies KnowledgeManifest;
	const shown = (result: KnowledgeManifestRehearsal) =>
		result.files[0]?.units[0]?.conflicts.map(({ item_id, version, kind }) => ({
			item_id,
			version,
			kind,
		}));
	const expected = [{ item_id: measured, version: 1, kind: "rule_of_thumb" }];
	assert.deepEqual(shown(await rehearse(manifest)), expected);
	assert.deepEqual(shown(await importDrafts(manifest)), expected);
	assert.deepEqual(await live(measured), [{ version: 1 }]);
});

test("two partners importing the same new file at once leave one draft", async () => {
	const manifest = {
		manifest_on: "2026-12-06",
		files: [
			obtained("Example shared seminar.m4a", "8", [distilled("shared_rule")]),
		],
	} satisfies KnowledgeManifest;
	const before = await revisionCount();
	const waiting = async (count: number) => {
		for (;;) {
			const { rows } = await db.query<{ waiting: number }>(
				"select count(*)::int as waiting from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
			);
			if ((rows[0]?.waiting ?? 0) >= count) return;
		}
	};
	const locker = new pg.Client({
		connectionString: door.connectionString,
		options: "-c search_path=next",
	});
	await locker.connect();
	const pending: Promise<Response>[] = [];
	try {
		await locker.query("begin");
		await locker.query("lock table knowledge_item in share mode");
		for (const user of ["joe", "dell"] as const)
			pending.push(
				post("drafts", { idempotency_key: randomUUID(), manifest }, user),
			);
		await waiting(2);
		await locker.query("commit");
		const outcomes = await Promise.all(
			pending.map(async (response) => {
				const body = await answer(await response, 201);
				return body.files[0]?.outcome;
			}),
		);
		assert.deepEqual(outcomes.toSorted(), ["new", "unchanged"]);
		assert.equal(await revisionCount(), (before ?? 0) + 1);
	} finally {
		await locker.query("rollback");
		await Promise.allSettled(pending);
		await locker.end();
	}
});

test("lessons, preferences and rules stay separate and keep their actions, applicability, timing, exceptions and citations", async () => {
	const manifest = {
		manifest_on: "2026-12-03",
		files: [
			obtained("Example onboarding procedure.docx", "f", [
				distilled("intake_steps", {
					unit: "procedure",
					title: "Example intake steps",
					actions: ["Example first step", "Example second step"],
					applies_to: {
						deal_kind: "lease",
						phase: "negotiation",
						practice_type: "dental",
					},
					timing: "Example: before the first tour",
					exceptions: ["Example: skip for renewals"],
				}),
				distilled("tour_preference", {
					lesson_class: "preference",
					topic: "site_selection",
				}),
				distilled("tour_lesson", {
					lesson_class: "lesson",
					unit: "recording",
					topic: "site_selection",
				}),
				distilled("tour_rule", { topic: "site_selection" }),
			]),
		],
	} satisfies KnowledgeManifest;
	const imported = await importDrafts(manifest);
	const units = imported.files[0]?.units ?? [];
	assert.deepEqual(
		units.map(({ child_key, lesson_class, unit, kind }) => [
			child_key,
			lesson_class,
			unit,
			kind,
		]),
		[
			["intake_steps", "rule", "procedure", "procedure"],
			["tour_preference", "preference", "recording", "rubric"],
			["tour_lesson", "lesson", "recording", "lesson"],
			["tour_rule", "rule", "recording", "company_rule"],
		],
	);
	const steps = units[0];
	assert.ok(steps?.draft);
	const { rows } = await db.query(
		`select i.kind, r.notes, r.status,
			array(select t.topic from knowledge_revision_topic t where (t.item_id, t.version) = (r.item_id, r.version)) as topics,
			array(select jsonb_build_object('deal_kind', s.deal_kind, 'phase', s.phase, 'practice_type', s.practice_type)
				from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version)) as scopes,
			array(select concat(s.locator, ' | ', s.observed_on) from knowledge_source s
				where (s.item_id, s.version) = (r.item_id, r.version) order by s.locator) as sources
		from knowledge_revision r join knowledge_item i on i.id = r.item_id
		where (r.item_id, r.version) = ($1, $2)`,
		[steps.draft.item_id, steps.draft.version],
	);
	assert.deepEqual(rows, [
		{
			kind: "procedure",
			status: "draft",
			notes: [
				"Rule: binding once a partner approves this exact version. From a procedure.",
				"Steps:",
				"1. Example first step",
				"2. Example second step",
				"Timing: Example: before the first tour",
				"Exceptions:",
				"- Example: skip for renewals",
			].join("\n"),
			topics: ["negotiation"],
			scopes: [
				{ deal_kind: "lease", phase: "negotiation", practice_type: "dental" },
			],
			sources: [
				`Example onboarding procedure.docx sha256:${fingerprint("f")} | 2026-12-03`,
				"Example training intake_steps at 04:10 | 2026-11-02",
			],
		},
	]);
	const notes = (
		await db.query<{ notes: string }>(
			"select notes from knowledge_revision where item_id = any($1::uuid[]) order by title",
			[units.slice(1).map(({ draft }) => draft?.item_id)],
		)
	).rows.map(({ notes }) => notes.split("\n")[0]);
	assert.deepEqual(notes, [
		"Lesson: an example to learn from, not a requirement. From a recording.",
		"Preference: how Joe and Dell usually choose; not binding. From a recording.",
		"Rule: binding once a partner approves this exact version. From a recording.",
	]);
});

test("a manifest that would blur lessons into policy or reuse a file version is refused before anything is read", async () => {
	const refused = [
		{
			manifest_on: "2026-12-04",
			files: [
				obtained("Example a", "1", [
					distilled("x", {
						lesson_class: "lesson",
						supersedes_item_ids: [randomUUID()],
					}),
				]),
			],
		},
		{
			manifest_on: "2026-12-04",
			files: [
				obtained("Example a", "1", [distilled("x")]),
				obtained("Example b", "1", [distilled("y")]),
			],
		},
		{
			manifest_on: "2026-12-04",
			files: [obtained("Example a", "1", [distilled("x"), distilled("x")])],
		},
		{
			manifest_on: "2026-12-04",
			files: [
				obtained(`Example a sha256:${fingerprint("2")}`, "1", [distilled("x")]),
			],
		},
		{ manifest_on: "2026-12-04", files: [obtained("Example a", "1", [])] },
		{
			manifest_on: "not a day",
			files: [obtained("Example a", "1", [distilled("x")])],
		},
		{
			manifest_on: "2026-12-04",
			files: [obtained("Example a", "1", [distilled("x", { applies_to: {} })])],
		},
	];
	refused.push({
		manifest_on: "2026-12-04",
		files: [
			obtained("Example a", "1", [distilled("x")]),
			obtained("Example a", "2", [distilled("y")]),
		],
	});
	for (const manifest of refused) {
		const response = await post("rehearsal", manifest);
		assert.equal(response.status, 400, JSON.stringify(manifest));
		assert.partialDeepStrictEqual(await response.json(), {
			error: "invalid_field_value",
			fields: ["manifest"],
		});
	}
});
