import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type pg from "pg";
import { copyTest, readSchema } from "./test-copy.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const copy = await readSchema("copy-activity.sql");
const { db, setup, cleanup } = copyTest();
const rows = async (sql: string) => (await db.query(sql)).rows;
const run = async (onlyId?: string): Promise<pg.QueryResultRow[]> => {
	await db.query("begin");
	try {
		if (onlyId) {
			await db.query(
				"create temp table copy_activity_scope (id uuid primary key) on commit drop",
			);
			await db.query("insert into copy_activity_scope values ($1)", [onlyId]);
		}
		const results = await db.query(copy);
		assert.ok(Array.isArray(results));
		await db.query("commit");
		return results.at(-1)?.rows ?? [];
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
};
const reasons = (report: pg.QueryResultRow[]) =>
	report.map((r) => `${r.old_id.slice(-2)} ${r.field} ${r.reason}`);
const about = () =>
	rows(
		"select activity_id, deal_id, party_id, created_at::text from activity_about order by activity_id, deal_id, party_id",
	);

const activity = (
	n: number,
	kind: string,
	links: Partial<
		Record<"deal" | "client" | "lead" | "vendor" | "party", number>
	>,
	extra = "null, null, null, null",
) =>
	`('${id(n)}', '${kind}', '2024-01-0${n % 9 || 1}', '2024-02-01', '2024-03-01', '${id(links.party ? 2 : 1)}', 'Example ${kind}', ${[
		"deal",
		"client",
		"lead",
		"vendor",
		"party",
	]
		.map((k) => {
			const v = links[k as keyof typeof links];
			return v ? `'${id(v)}'` : "null";
		})
		.join(", ")}, ${extra})`;

before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
 insert into public.actor (id, slug, kind, display_name) values ('${id(1)}', 'partner_one', 'human', 'Example User'),
  ('${id(2)}', 'claude', 'automation', 'Example Agent');
 insert into party (id, kind, name) values ('${id(1)}', 'person', 'Example User');
 insert into app_user (id, slug) values ('${id(1)}', 'user-${id(1)}');
 insert into public.contact_state (slug, label, contactable, sort) values ('active', 'Example active', true, 1);
 insert into public.party (id, kind, name, created_by, updated_by)
  select v, case when v in ('${id(10)}'::uuid, '${id(12)}') then 'org' else 'person' end, 'Example Party ' || v, '${id(1)}', '${id(1)}'
  from unnest(array['${id(10)}', '${id(11)}', '${id(12)}', '${id(13)}', '${id(14)}', '${id(15)}']::uuid[]) v;
 insert into party (id, kind, name) select v, case when v in ('${id(10)}'::uuid, '${id(12)}') then 'company' else 'person' end, 'Example Party'
  from unnest(array['${id(10)}', '${id(11)}', '${id(12)}', '${id(14)}']::uuid[]) v;
 insert into outside_id (source, value, party_id) values ('old_system', '${id(1)}', '${id(1)}'), ('old_system', '${id(10)}', '${id(10)}'),
  ('old_system', '${id(11)}', '${id(11)}'), ('old_system', '${id(12)}', '${id(12)}'), ('old_system', '${id(13)}', '${id(14)}'), ('old_system', '${id(14)}', '${id(14)}');
 insert into public.client (id, party_id, created_by, updated_by) values ('${id(20)}', '${id(10)}', '${id(1)}', '${id(1)}');
 insert into public.lead_stage (slug, label) values ('new', 'Example new');
 insert into public.lead (id, party_id, stage, created_by, updated_by) values ('${id(21)}', '${id(11)}', 'new', '${id(1)}', '${id(1)}'),
  ('${id(25)}', '${id(15)}', 'new', '${id(1)}', '${id(1)}');
 insert into public.vendor_disposition (slug, label, workable, sort) values ('active', 'Example active', true, 1);
 insert into public.vendor (id, party_id, category, created_by, updated_by) values ('${id(23)}', '${id(10)}', 'lender', '${id(1)}', '${id(1)}');
 insert into public.deal_type_ref (slug, label, sort) values ('lease', 'Example lease', 1);
 insert into public.deal_phase (slug, label) values ('loi', 'Example LOI'), ('negotiation', 'Negotiation'),
  ('due_diligence', 'Due Diligence'), ('site_selection', 'Site selection'), ('pending', 'Pending');
 insert into public.deal (id, client_id, name, deal_type, phase, owner, created_by, updated_by)
  select v, '${id(20)}', 'Example Deal', 'lease', 'loi', 'partner_one', '${id(1)}', '${id(1)}' from unnest(array['${id(30)}', '${id(31)}']::uuid[]) v;
 insert into deal (id, name, owner_user_id) values ('${id(30)}', 'Example Deal', '${id(1)}');
 insert into outside_id (source, value, deal_id) values ('old_system', '${id(30)}', '${id(30)}');
 insert into public.activity_kind (slug, label, is_contact) select s, s, true from unnest(array['call', 'tour', 'note', 'email_in', 'meeting']) s;
 insert into public.activity_kind (slug, label, is_contact) values ('text', 'Text', true), ('analysis', 'Analysis', false), ('loi', 'LOI', true),
  ('counter_sent', 'Counter Sent', true), ('counter_received', 'Counter Received', true), ('lease_signed', 'Lease Signed', true), ('task', 'Task', false);
 insert into public.activity (id, kind, occurred_at, recorded_at, updated_at, actor_id, summary, deal_id, client_id, lead_id, vendor_id, party_id,
  detail, owed, connected, email_context) values
  ${[
		activity(
			40,
			"call",
			{ deal: 30, client: 20 },
			"'Example call notes from 2024-04-09. Keep 2024-04-09.txt.', null, null, null",
		),
		activity(41, "tour", { lead: 21 }),
		activity(42, "note", { party: 13 }),
		activity(43, "email_in", { deal: 30 }),
		activity(
			44,
			"note",
			{ deal: 30 },
			`'Example full text', null, null, '{"subject": "Example"}'`,
		),
		activity(45, "text", { deal: 30 }),
		activity(46, "call", { deal: 31 }),
		activity(
			47,
			"call",
			{ deal: 30, lead: 25 },
			`'{"match": "exact"}', 'Example figure', false, null`,
		),
		activity(
			48,
			"meeting",
			{ client: 20, vendor: 23 },
			"'Met on (2024-04-09).', null, null, null",
		),
		activity(49, "note", { deal: 30 }),
		activity(
			54,
			"analysis",
			{ deal: 30 },
			"'Example analysis detail', null, null, null",
		),
		activity(55, "loi", { deal: 30 }),
		activity(56, "counter_sent", { deal: 30 }),
		activity(57, "counter_received", { deal: 30 }),
		activity(58, "lease_signed", { client: 20 }),
		activity(59, "task", { deal: 30 }),
	].join(",\n  ")};
 update public.activity set summary = 'Full text of email: Example subject' where id = '${id(49)}';
 insert into public.activity (id, kind, occurred_at, recorded_at, updated_at, actor_id, summary, deal_id, detail) values
  ('${id(39)}', 'note', '2024-01-03', '2024-02-01', '2024-03-01', '${id(1)}', 'Links from matched email', '${id(30)}', 'https://example.com/listing');
 insert into public.event (actor_id, verb, subject_type, subject_id, new_value, cause, occurred_at, sponsoring_human_slug)
  values ('${id(2)}', 'log-activity', 'party', '${id(13)}', '{"activity": "${id(42)}"}', 'automation_job', '2024-01-06', 'partner_one');
 insert into public.deal_note (id, deal_id, kind, text, actor_id, created_at) values
  ('${id(50)}', '${id(30)}', 'note', '2024-04-09 phase moved negotiation to due_diligence. Revisit site_selection. Still pending. Keep due_diligence.pdf, 2024-04-09.txt and 2024-02-31.', '${id(1)}', '2024-05-01'),
  ('${id(51)}', '${id(30)}', 'next_step', 'Example next step', '${id(1)}', '2024-05-02'),
  ('${id(52)}', '${id(30)}', 'note', 'Example agent note', '${id(2)}', '2024-05-03'),
  ('${id(53)}', '${id(30)}', 'note', ' pending ', '${id(2)}', '2024-05-04');
 insert into public.event (actor_id, verb, subject_type, subject_id, field, new_value, cause, occurred_at, sponsoring_human_slug) values
  ('${id(2)}', 'add-deal-note', 'deal', '${id(30)}', 'note', '{"note": "Example agent note"}', 'automation_job', '2024-05-03', 'partner_one'),
  ('${id(2)}', 'add-deal-note', 'deal', '${id(30)}', 'note', '{"note": "Example other note"}', 'automation_job', '2024-05-04', 'partner_one');
 commit;`);
});
after(cleanup);

test("copies calls, meetings, tours and notes, and other kinds as notes that keep their word, listing what has no place", async () => {
	const report = await run();
	assert.deepEqual(
		(
			await rows(
				"select id, kind, happened_at::text, summary, changed_by_user_id, changed_by_job, changed_for_user_id, changed_at::text from activity order by id",
			)
		).map(Object.values),
		[
			[
				id(39),
				"note",
				"2024-01-03 00:00:00+00",
				"Links from matched email\n\nhttps://example.com/listing",
				id(1),
				null,
				null,
				"2024-03-01 00:00:00+00",
			],
			[
				id(40),
				"call",
				"2024-01-04 00:00:00+00",
				"Example call\n\nExample call notes from April 9, 2024. Keep 2024-04-09.txt.",
				id(1),
				null,
				null,
				"2024-03-01 00:00:00+00",
			],
			[
				id(41),
				"meeting",
				"2024-01-05 00:00:00+00",
				"Example tour",
				id(1),
				null,
				null,
				"2024-03-01 00:00:00+00",
			],
			[
				id(42),
				"note",
				"2024-01-06 00:00:00+00",
				"Example note",
				null,
				"agent",
				id(1),
				"2024-03-01 00:00:00+00",
			],
			[
				id(45),
				"note",
				"2024-01-01 00:00:00+00",
				"Text\n\nExample text",
				id(1),
				null,
				null,
				"2024-03-01 00:00:00+00",
			],
			[
				id(47),
				"call",
				"2024-01-02 00:00:00+00",
				"Example call\n\nInformation still missing\nExample figure",
				id(1),
				null,
				null,
				"2024-03-01 00:00:00+00",
			],
			[
				id(48),
				"meeting",
				"2024-01-03 00:00:00+00",
				"Example meeting\n\nMet on (April 9, 2024).",
				id(1),
				null,
				null,
				"2024-03-01 00:00:00+00",
			],
			[
				id(50),
				"note",
				"2024-05-01 00:00:00+00",
				"April 9, 2024 phase moved negotiation to Due Diligence. Revisit Site selection. Still pending. Keep due_diligence.pdf, 2024-04-09.txt and 2024-02-31.",
				id(1),
				null,
				null,
				"2024-05-01 00:00:00+00",
			],
			[
				id(51),
				"note",
				"2024-05-02 00:00:00+00",
				"Recorded next step\n\nExample next step",
				id(1),
				null,
				null,
				"2024-05-02 00:00:00+00",
			],
			[
				id(52),
				"note",
				"2024-05-03 00:00:00+00",
				"Example agent note",
				null,
				"agent",
				id(1),
				"2024-05-03 00:00:00+00",
			],
			[
				id(53),
				"note",
				"2024-05-04 00:00:00+00",
				" Pending ",
				null,
				"agent",
				null,
				"2024-05-04 00:00:00+00",
			],
			[
				id(54),
				"note",
				"2024-01-01 00:00:00+00",
				"Analysis\n\nExample analysis\n\nExample analysis detail",
				id(1),
				null,
				null,
				"2024-03-01 00:00:00+00",
			],
			[
				id(55),
				"note",
				"2024-01-01 00:00:00+00",
				"LOI\n\nExample loi",
				id(1),
				null,
				null,
				"2024-03-01 00:00:00+00",
			],
			[
				id(56),
				"note",
				"2024-01-02 00:00:00+00",
				"Counter Sent\n\nExample counter_sent",
				id(1),
				null,
				null,
				"2024-03-01 00:00:00+00",
			],
			[
				id(57),
				"note",
				"2024-01-03 00:00:00+00",
				"Counter Received\n\nExample counter_received",
				id(1),
				null,
				null,
				"2024-03-01 00:00:00+00",
			],
			[
				id(58),
				"note",
				"2024-01-04 00:00:00+00",
				"Lease Signed\n\nExample lease_signed",
				id(1),
				null,
				null,
				"2024-03-01 00:00:00+00",
			],
		],
	);
	const recorded = "2024-02-01 00:00:00+00";
	assert.deepEqual((await about()).map(Object.values), [
		[id(39), id(30), null, recorded],
		[id(40), id(30), null, recorded],
		[id(40), null, id(10), recorded],
		[id(41), null, id(11), recorded],
		[id(42), null, id(14), recorded],
		[id(45), id(30), null, recorded],
		[id(47), id(30), null, recorded],
		[id(48), null, id(10), recorded],
		[id(50), id(30), null, "2024-05-01 00:00:00+00"],
		[id(51), id(30), null, "2024-05-02 00:00:00+00"],
		[id(52), id(30), null, "2024-05-03 00:00:00+00"],
		[id(53), id(30), null, "2024-05-04 00:00:00+00"],
		[id(54), id(30), null, recorded],
		[id(55), id(30), null, recorded],
		[id(56), id(30), null, recorded],
		[id(57), id(30), null, recorded],
		[id(58), null, id(10), recorded],
	]);
	assert.deepEqual(reasons(report), [
		"46 activity about_nothing_copied",
		"46 deal_id deal_not_copied",
		"47 detail structured_detail_not_copied",
		"47 lead_id lead_not_copied",
		"53 changed_for_user_id agent_user_unknown",
		"59 kind kind_has_no_place",
	]);
	assert.deepEqual(
		await rows(
			"select tgname from pg_trigger where tgrelid in ('next.activity'::regclass, 'next.activity_about'::regclass) and tgenabled <> 'O'",
		),
		[],
	);

	const history = await rows(
		"select jsonb_agg(c order by id) as all from change c",
	);
	assert.deepEqual(await run(), report);
	assert.deepEqual(
		await rows("select jsonb_agg(c order by id) as all from change c"),
		history,
	);
});

test("a record copied later gains its activity and link on the next run", async () => {
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
 insert into deal (id, name, owner_user_id) values ('${id(31)}', 'Example Later Deal', '${id(1)}');
 insert into party (id, kind, name) values ('${id(15)}', 'person', 'Example Party');
 insert into outside_id (source, value, deal_id) values ('old_system', '${id(31)}', '${id(31)}');
 insert into outside_id (source, value, party_id) values ('old_system', '${id(15)}', '${id(15)}');
 commit;`);
	const report = await run();
	assert.ok(
		!reasons(report).some(
			(r) => r.startsWith("46 ") || r.includes("lead_not_copied"),
		),
	);
	assert.deepEqual(
		(await about())
			.filter((r) => [id(46), id(47)].includes(r.activity_id))
			.map((r) => [r.activity_id, r.deal_id, r.party_id]),
		[
			[id(46), id(31), null],
			[id(47), id(30), null],
			[id(47), null, id(15)],
		],
	);
});

test("keeps reached, attempt-only and unknown outcomes for calls and texts, without overwriting later edits", async () => {
	await db.query(`insert into public.activity (id, kind, occurred_at, recorded_at, updated_at, actor_id, summary,
 deal_id, client_id, lead_id, vendor_id, party_id, detail, owed, connected, email_context) values
 ${[
		activity(60, "call", { deal: 30 }, "null, null, true, null"),
		activity(61, "call", { deal: 30 }, "null, null, false, null"),
		activity(62, "call", { deal: 30 }),
		activity(63, "text", { deal: 30 }, "null, null, true, null"),
		activity(64, "text", { deal: 30 }, "null, null, false, null"),
		activity(65, "text", { deal: 30 }),
 ].join(",\n")};
 update public.activity set summary = '[connected] Spoke with the person' where id = '${id(62)}';`);
	const outcomes = () =>
		rows(`select id, kind, reached from activity
 where id between '${id(60)}' and '${id(65)}' order by id`);
	const snapshot = () =>
		rows(`select to_jsonb(a) as activity from activity a
 where id between '${id(60)}' and '${id(65)}' order by id`);
	const report = await run();
	assert.ok(!report.some((r) => r.field === "connected"));
	assert.deepEqual((await outcomes()).map(Object.values), [
		[id(60), "call", true],
		[id(61), "call", false],
		[id(62), "call", null],
		[id(63), "note", true],
		[id(64), "note", false],
		[id(65), "note", null],
	]);
	const copied = await snapshot();
	assert.deepEqual(await run(), report);
	assert.deepEqual(await snapshot(), copied);
	await db.query(`begin; select set_config('engine.user_id', '${id(1)}', true);
 update activity set reached = case when reached is null then true when reached then false else null end
 where id between '${id(60)}' and '${id(65)}'; commit;`);
	const edited = await snapshot();
	assert.deepEqual(
		(await outcomes()).map((r) => r.reached),
		[false, null, true, false, null, true],
	);
	const history = await rows(
		"select jsonb_agg(c order by id) as all from change c",
	);
	assert.deepEqual(await run(), report);
	assert.deepEqual(await snapshot(), edited);
	assert.deepEqual(
		await rows("select jsonb_agg(c order by id) as all from change c"),
		history,
	);
});

test("keeps what is still missing under its label after the summary and detail, skipping mail and tasks", async () => {
	await db.query(`insert into public.activity (id, kind, occurred_at, recorded_at, updated_at, actor_id, summary,
 deal_id, client_id, lead_id, vendor_id, party_id, detail, owed, connected, email_context) values
 ${[
		activity(70, "call", { deal: 30 }),
		activity(71, "call", { deal: 30 }, `null, E' \\n\\t', null, null`),
		activity(
			72,
			"analysis",
			{ deal: 30 },
			`'Example analysis detail', E' Example figure\\n  Example name', null, null`,
		),
		activity(
			73,
			"email_in",
			{ deal: 30 },
			"null, 'Example figure', null, null",
		),
		activity(74, "note", { deal: 30 }, "null, 'Example figure', null, null"),
		activity(75, "task", { deal: 30 }, "null, 'Example figure', null, null"),
 ].join(",\n")};
 update public.activity set summary = 'Full text of email: Example subject' where id = '${id(74)}';`);
	const snapshot = () =>
		rows(`select id, summary from activity
 where id between '${id(70)}' and '${id(75)}' order by id`);
	const report = await run();
	assert.deepEqual(
		reasons(report.filter((r) => r.old_id >= id(70) && r.old_id <= id(75))),
		["75 kind kind_has_no_place"],
	);
	const copied = await snapshot();
	assert.deepEqual(copied.map(Object.values), [
		[id(70), "Example call"],
		[id(71), "Example call"],
		[
			id(72),
			"Analysis\n\nExample analysis\n\nExample analysis detail\n\nInformation still missing\n Example figure\n  Example name",
		],
	]);
	const history = await rows(
		"select jsonb_agg(c order by id) as all from change c",
	);
	assert.deepEqual(await run(), report);
	assert.deepEqual(await snapshot(), copied);
	assert.deepEqual(
		await rows("select jsonb_agg(c order by id) as all from change c"),
		history,
	);
});

test("copies dated deal notes in order or preserves the complete stored text", async () => {
	const notes = [
		JSON.stringify([
			{ date: "2025-02-03", text: "We're ready, right?" },
			{ date: "2025-02-01", text: "Sent the survey" },
			{ date: "mid March 2025", text: "Followed up" },
		]),
		'[{"date": "2025-03-04", "text": "Received terms"}]',
		"[{'date': '2025-02-01', 'text': 'Sent on 2025-02-01'}, {'date': '2025-02",
		"[]",
		'[{"date": "2025-02-01", "text": "Sent the survey"}, {"date": "2025-02-30", "text": "Not a real day"}]',
		'[{"date": "2025-02-01", "text": "Sent the survey"}, null]',
		'[{"date": "2025-03-04", "text": "An escaped \\u0000 character"}]',
		'[null, {"date": "2025-02-01", "text": "Example note"}]',
		"[None, {'date': '2025-02-01', 'text': 'Example note'}",
	] as const;
	for (const [index, note] of notes.entries()) {
		await db.query(
			"insert into public.activity (id, kind, occurred_at, actor_id, deal_id, summary) values ($1, 'note', '2025-04-01', $2, $3, $4)",
			[id(100 + index), id(1), id(30), note],
		);
	}
	await db.query(
		"insert into public.deal_note (id, deal_id, kind, text, actor_id) values ($1, $2, 'note', $3, $4)",
		[id(109), id(30), "\t\n", id(1)],
	);
	const copied = async () =>
		(
			await db.query(
				`select a.id, a.summary, b.deal_id, a.happened_at::text, a.changed_by_user_id
				 from activity a join activity_about b on b.activity_id = a.id
				 where a.id between $1 and $2 order by a.id`,
				[id(100), id(109)],
			)
		).rows;
	const expectedNotes: [number, string][] = [
		[
			100,
			"February 3, 2025\nWe're ready, right?\n\nFebruary 1, 2025\nSent the survey\n\nmid March 2025\nFollowed up",
		],
		[101, "March 4, 2025\nReceived terms"],
		[102, notes[2]],
		[104, notes[4]],
		[105, notes[5]],
		[106, notes[6]],
		[107, notes[7]],
		[108, notes[8]],
	];
	const expected = expectedNotes.map(([n, summary]) => ({
		id: id(n),
		summary,
		deal_id: id(30),
		happened_at: "2025-04-01 00:00:00+00",
		changed_by_user_id: id(1),
	}));
	await run(id(102));
	assert.deepEqual(
		await copied(),
		expected.filter((note) => note.id === id(102)),
	);
	for (const _ of [1, 2]) {
		const report = await run();
		assert.deepEqual(
			reasons(
				report.filter(({ old_id }) => old_id >= id(100) && old_id <= id(109)),
			),
			["03 summary empty_deal_note", "09 summary empty_deal_note"],
		);
		assert.deepEqual(await copied(), expected);
	}
});

test("rewrites dated deal-note lists only when every entry decodes", async (t) => {
	const first = '{"date": "2025-02-01", "text": "Example note"}';
	const second = '{"date": "2025-02-02", "text": "Followed up"}';
	const verbatim = [
		`[null, ${first}, ${second}]`,
		`[${first}, [], ${second}]`,
		`[[], ${first}`,
		`[${first}, {"date": "2025-02-30", "text": "Invalid date"}]`,
		`[${first}, {"date": "2025-02-02", "text": "Followed up", "extra": true}]`,
		"[{'date':'2025-02-01','text':'First'}]",
		"\t\n[[], {'date': '2025-02-01', 'text': 'First'}",
		"[{'date':'2025-02-01','text':'First'}, {'date':'2025-02-02','text':'First line\nSecond line'}]",
	];
	const cases = [
		...verbatim.map((source) => ({ source, expected: source })),
		{
			source: `[${first}, ${second}]`,
			expected:
				"February 1, 2025\nExample note\n\nFebruary 2, 2025\nFollowed up",
		},
		{
			source: "[Updated 2025-02-01](https://example.com/notes)",
			expected: "[Updated February 1, 2025](https://example.com/notes)",
		},
		{
			source: "\t\n[Updated 2025-02-02](https://example.com/notes/2025-02-02)",
			expected:
				"\t\n[Updated February 2, 2025](https://example.com/notes/2025-02-02)",
		},
	];
	for (const [index, { source }] of cases.entries()) {
		await db.query(
			"insert into public.activity (id, kind, occurred_at, actor_id, deal_id, summary) values ($1, 'note', '2025-04-01', $2, $3, $4)",
			[id(120 + index), id(1), id(30), source],
		);
	}
	await run();
	const { rows: copied } = await db.query<{ id: string; summary: string }>(
		"select id, summary from activity where id between $1 and $2 order by id",
		[id(120), id(120 + cases.length - 1)],
	);
	assert.equal(copied.length, cases.length);
	for (const [index, { source, expected }] of cases.entries()) {
		await t.test(source, () => {
			assert.deepEqual(copied[index], {
				id: id(120 + index),
				summary: expected,
			});
		});
	}
});

test("keeps every written next step as a recorded note about its deal, making no next step", async () => {
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
 insert into public.deal (id, client_id, name, deal_type, phase, owner, created_by, updated_by)
  values ('${id(32)}', '${id(20)}', 'Example Deal', 'lease', 'loi', 'partner_one', '${id(1)}', '${id(1)}');
 insert into public.deal_note (id, deal_id, kind, text, actor_id, created_at) values
  ('${id(80)}', '${id(30)}', 'next_step', 'Example older step', '${id(1)}', '2024-06-01'),
  ('${id(81)}', '${id(30)}', 'next_step', 'Example superseded step', '${id(2)}', '2024-06-02 00:00:01'),
  ('${id(82)}', '${id(30)}', 'next_step', 'Example current step', '${id(1)}', '2024-06-04'),
  ('${id(83)}', '${id(32)}', 'next_step', 'Example step', '${id(1)}', '2024-06-05'),
  ('${id(84)}', '${id(30)}', 'next_step', 'Example agent step', '${id(2)}', '2024-06-06');
 insert into public.event (actor_id, verb, subject_type, subject_id, field, new_value, cause, occurred_at, recorded_at, sponsoring_human_slug) values
  ('${id(2)}', 'set-next-step', 'deal', '${id(30)}', 'next_step', '{"next_step": "Example superseded step"}', 'automation_job', '2024-06-02', '2024-06-02 00:00:02', 'partner_one'),
  ('${id(1)}', 'update-deal', 'deal', '${id(30)}', 'next_step', '{"next_step": null, "superseded_action_ids": []}', 'human_stated', '2024-06-03', '2024-06-03', null),
  ('${id(2)}', 'set-next-step', 'deal', '${id(30)}', 'next_step', '{"next_step": "Example agent step"}', 'automation_job', '2024-06-05', '2024-06-05', 'partner_one');
 commit;`);
	const snapshot = () =>
		rows(`select id, kind, happened_at::text, summary, changed_by_user_id, changed_by_job, changed_for_user_id
 from activity where id between '${id(80)}' and '${id(84)}' order by id`);
	const report = await run();
	assert.deepEqual(
		reasons(report.filter((r) => r.old_id >= id(80) && r.old_id <= id(84))),
		[
			"83 activity about_nothing_copied",
			"83 deal_id deal_not_copied",
			"84 changed_for_user_id agent_user_unknown",
		],
	);
	const copied = await snapshot();
	assert.deepEqual(copied.map(Object.values), [
		[
			id(80),
			"note",
			"2024-06-01 00:00:00+00",
			"Recorded next step\n\nExample older step",
			id(1),
			null,
			null,
		],
		[
			id(81),
			"note",
			"2024-06-02 00:00:01+00",
			"Recorded next step\n\nExample superseded step",
			null,
			"agent",
			id(1),
		],
		[
			id(82),
			"note",
			"2024-06-04 00:00:00+00",
			"Recorded next step\n\nExample current step",
			id(1),
			null,
			null,
		],
		[
			id(84),
			"note",
			"2024-06-06 00:00:00+00",
			"Recorded next step\n\nExample agent step",
			null,
			"agent",
			null,
		],
	]);
	assert.deepEqual(
		(await about())
			.filter((r) => r.activity_id >= id(80) && r.activity_id <= id(84))
			.map((r) => [r.activity_id, r.deal_id]),
		[id(80), id(81), id(82), id(84)].map((n) => [n, id(30)]),
	);
	assert.deepEqual(await rows("select id from next_step"), []);
	const history = await rows(
		"select jsonb_agg(c order by id) as all from change c",
	);
	assert.deepEqual(await run(), report);
	assert.deepEqual(await snapshot(), copied);
	assert.deepEqual(
		await rows("select jsonb_agg(c order by id) as all from change c"),
		history,
	);
});

test("signs a recorded next step only from the event written with it, even when a waiting write's event overlaps it", async () => {
	const note = (n: number, text: string, at: string) =>
		`('${id(n)}', '${id(30)}', 'next_step', '${text}', '${id(2)}', '${at}')`;
	const event = (text: string, from: string, to: string, sponsor: string) =>
		`('${id(2)}', 'set-next-step', 'deal', '${id(30)}', 'next_step', '{"next_step": "${text}"}', 'automation_job', '${from}', '${to}', ${sponsor})`;
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
 insert into public.deal_note (id, deal_id, kind, text, actor_id, created_at) values
  ${note(85, "Example repeated step", "2024-07-01 00:00:02")}, ${note(86, "Example repeated step", "2024-07-01 00:00:04")},
  ${note(87, "Example reversed step", "2024-07-02 00:00:02")}, ${note(88, "Example reversed step", "2024-07-02 00:00:04")},
  ${note(89, "Example unmatched step", "2024-07-03 00:00:02")}, ${note(90, "Example unmatched step", "2024-07-03 00:00:04")};
 insert into public.event (actor_id, verb, subject_type, subject_id, field, new_value, cause, occurred_at, recorded_at, sponsoring_human_slug) values
  ${event("Example repeated step", "2024-07-01", "2024-07-01 00:00:03", "null")},
  ${event("Example repeated step", "2024-07-01 00:00:01", "2024-07-01 00:00:05", "'partner_one'")},
  ${event("Example reversed step", "2024-07-02", "2024-07-02 00:00:03", "'partner_one'")},
  ${event("Example reversed step", "2024-07-02 00:00:01", "2024-07-02 00:00:05", "null")},
  ${event("Example unmatched step", "2024-07-03 00:00:01", "2024-07-03 00:00:05", "'partner_one'")};
 commit;`);
	const report = await run();
	assert.deepEqual(
		reasons(report.filter((r) => r.old_id >= id(85) && r.old_id <= id(90))),
		["85", "88", "89"].map(
			(n) => `${n} changed_for_user_id agent_user_unknown`,
		),
	);
	const signed =
		await rows(`select id, changed_by_job, changed_for_user_id from activity
 where id between '${id(85)}' and '${id(90)}' order by id`);
	assert.deepEqual(signed.map(Object.values), [
		[id(85), "agent", null],
		[id(86), "agent", id(1)],
		[id(87), "agent", id(1)],
		[id(88), "agent", null],
		[id(89), "agent", null],
		[id(90), "agent", id(1)],
	]);
});

test("formats dates next to Markdown and punctuation in copied analysis notes while keeping filenames intact", async () => {
	const detail = [
		"- 2025-04-01, **2025-04-02**, **2025-04-03.** and **2025-04-04**. Also **2025-04-05**, (2025-04-06)** and **Checked (2025-04-07):**",
		"- *Updated 2025-04-08.* *[2025-04-09]* ~2025-04-10; (2025-04-11), (2025-04-12.) and 2025-04-13.",
		"* [2025-04-14](https://example.com/2025-04-14.pdf) and [Notes 2025-04-15](https://example.com/notes), [**2025-04-16**](https://example.com/notes). [2025-04-17][ref]",
		'Keep `files/report-2025-04-18.md`, ~/notes/summary-2025-04-19.txt, docs/2025-04-20/., "2025-04-21.pdf", [See file](https://example.com/2025-04-22.pdf), [2025-04-23.pdf](https://example.com/2025-04-23.pdf), 2025-04-24T09:00 and **2025-02-30**.',
	].join("\n");
	const expected = [
		"Analysis",
		"",
		"Example analysis",
		"",
		"- April 1, 2025, **April 2, 2025**, **April 3, 2025.** and **April 4, 2025**. Also **April 5, 2025**, (April 6, 2025)** and **Checked (April 7, 2025):**",
		"- *Updated April 8, 2025.* *[April 9, 2025]* ~April 10, 2025; (April 11, 2025), (April 12, 2025.) and April 13, 2025.",
		"* [April 14, 2025](https://example.com/2025-04-14.pdf) and [Notes April 15, 2025](https://example.com/notes), [**April 16, 2025**](https://example.com/notes). [April 17, 2025][ref]",
		'Keep `files/report-2025-04-18.md`, ~/notes/summary-2025-04-19.txt, docs/2025-04-20/., "2025-04-21.pdf", [See file](https://example.com/2025-04-22.pdf), [2025-04-23.pdf](https://example.com/2025-04-23.pdf), 2025-04-24T09:00 and **2025-02-30**.',
	].join("\n");
	await db.query(
		`insert into public.activity (id, kind, occurred_at, recorded_at, updated_at, actor_id, summary, deal_id, detail)
		values ($1, 'analysis', '2025-04-25', '2025-04-25', '2025-04-25', $2, 'Example analysis', $3, $4)`,
		[id(95), id(1), id(30), detail],
	);
	await run();
	assert.deepEqual(
		await rows(`select summary from activity where id = '${id(95)}'`),
		[{ summary: expected }],
	);
});

for (const [offset, name, detail, expected] of [
	[
		200,
		"multiword and multi-backtick inline code spans",
		"Use `run **2025-04-01** now` and ``use `2025-04-02` here`` on 2025-04-03.",
		"Use `run **2025-04-01** now` and ``use `2025-04-02` here`` on April 3, 2025.",
	],
	[
		201,
		"backtick and tilde fenced code blocks",
		"Before 2025-04-01\n```sql\nselect '2025-04-02';\n```\nMiddle 2025-04-03\n~~~\n2025-04-04\n~~~\nAfter 2025-04-05",
		"Before April 1, 2025\n```sql\nselect '2025-04-02';\n```\nMiddle April 3, 2025\n~~~\n2025-04-04\n~~~\nAfter April 5, 2025",
	],
	[
		202,
		"space-separated timestamps",
		"Logged 2025-04-01 09:00:00+00 and (2025-04-02 14:30) before 2025-04-03.",
		"Logged 2025-04-01 09:00:00+00 and (2025-04-02 14:30) before April 3, 2025.",
	],
	[
		203,
		"link destinations and angle-bracketed paths",
		'See [Open]( 2025-04-01 ), [File](<files/2025-04-02 report.pdf> "2025-04-03") and <files/2025-04-04 report.pdf> on 2025-04-05.',
		'See [Open]( 2025-04-01 ), [File](<files/2025-04-02 report.pdf> "2025-04-03") and <files/2025-04-04 report.pdf> on April 5, 2025.',
	],
	[
		204,
		"reference keys and matching reference definitions",
		"[Open][**2025-04-01**] and [2025-04-02][] on 2025-04-03.\n\n[**2025-04-01**]: https://example.com/2025-04-01\n[2025-04-02]: <files/2025-04-02 report.pdf>",
		"[Open][**2025-04-01**] and [2025-04-02][] on April 3, 2025.\n\n[**2025-04-01**]: https://example.com/2025-04-01\n[2025-04-02]: <files/2025-04-02 report.pdf>",
	],
	[
		205,
		"underscore bold dates without touching single-underscore identifiers",
		"__2025-04-01__, __2025-04-02.__ and __2025-04-03__. Keep _2025-04-04_ and 2025-04-05_v2.",
		"__April 1, 2025__, __April 2, 2025.__ and __April 3, 2025__. Keep _2025-04-04_ and 2025-04-05_v2.",
	],
	[
		206,
		"titled inline link labels",
		"[2025-04-01](https://example.com/2025-04-01 \"Updated 2025-04-02\") and [Notes 2025-04-03](<files/2025-04-03 report.pdf> '2025-04-04').",
		"[April 1, 2025](https://example.com/2025-04-01 \"Updated 2025-04-02\") and [Notes April 3, 2025](<files/2025-04-03 report.pdf> '2025-04-04').",
	],
	[
		207,
		"reference labels with spaced keys",
		"[2025-04-01][ref key 2025-04-02]\n\n[ref key 2025-04-02]: https://example.com/2025-04-02",
		"[April 1, 2025][ref key 2025-04-02]\n\n[ref key 2025-04-02]: https://example.com/2025-04-02",
	],
] as const) {
	test(`copy_note_text handles ${name}`, async () => {
		await db.query(
			`insert into public.activity (id, kind, occurred_at, recorded_at, updated_at, actor_id, summary, deal_id, detail)
			values ($1, 'analysis', '2025-04-25', '2025-04-25', '2025-04-25', $2, 'Example analysis', $3, $4)`,
			[id(offset), id(1), id(30), detail],
		);
		await run();
		assert.deepEqual(
			await rows(`select summary from activity where id = '${id(offset)}'`),
			[{ summary: `Analysis\n\nExample analysis\n\n${expected}` }],
		);
	});
}
