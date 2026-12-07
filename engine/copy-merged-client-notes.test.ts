import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, test } from "node:test";
import { readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";
import { id } from "./test-step-completions.ts";

const { db, setup, cleanup, request } = doorTest();
const copy = await readSchema("copy-merged-client-notes.sql");
const keep = id(10);
const other = id(11);
const survivor = id(20);
const canonical = id(21);
const joe = id(1);
const dell = id(2);
const firstJob = id(30);
const secondJob = id(31);
const firstSource = id(32);
const secondSource = id(33);

function activityId(client: string) {
	return createHash("md5")
		.update(`old_system:client:${client}:notes`)
		.digest("hex")
		.replace(/^(........)(....)(....)(....)(............)$/, "$1-$2-$3-$4-$5");
}

before(async () => {
	await setup();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into public.actor (id, slug, kind, display_name) values
			('${joe}', 'joe', 'human', 'Example First Partner'),
			('${dell}', 'dell', 'human', 'Example Second Partner'),
			('${firstJob}', 'example-first-job', 'automation', 'Example First Job'),
			('${secondJob}', 'example-second-job', 'automation', 'Example Second Job');
		insert into public.contact_state (slug, label, contactable, sort) values ('active', 'Active', true, 1);
		insert into public.party (id, kind, name, created_by, updated_by) values
			('${keep}', 'org', 'Example Surviving Client', '${joe}', '${joe}'),
			('${other}', 'org', 'Example Other Client', '${joe}', '${joe}');
		insert into public.client (id, party_id, created_by, updated_by, updated_at, merged_into, notes) values
			('${survivor}', '${keep}', '${joe}', '${joe}', '2025-01-01', null, 'Existing note.'),
			('${canonical}', '${other}', '${joe}', '${joe}', '2025-01-01', null, null),
			('${id(22)}', '${other}', '${joe}', '${joe}', '2025-01-01', '${survivor}', 'Existing note.'),
			('${id(23)}', '${other}', '${joe}', '${joe}', '2025-02-01', '${id(22)}', 'Visited on 2025-01-20.'),
			('${id(24)}', '${other}', '${joe}', '${dell}', '2025-02-01', '${survivor}', 'Visited on 2025-01-20.'),
			('${id(25)}', '${other}', '${joe}', '${joe}', '2025-02-02', '${survivor}', 'Visited on 2025-01-20.'),
			('${id(26)}', '${other}', '${joe}', '${joe}', '2025-02-01', '${survivor}', 'Visited on 2025-01-20.'),
			('${id(27)}', '${other}', '${joe}', '${joe}', '2025-02-02', '${survivor}', E' \\t');
		insert into party (id, kind, name) values
			('${keep}', 'company', 'Example Surviving Client'),
			('${other}', 'company', 'Example Other Client'),
			('${joe}', 'person', 'Example First Partner'),
			('${dell}', 'person', 'Example Second Partner');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into how_found (slug, label) values ('referral', 'Referral');
		update party set how_found = 'referral' where id in ('${keep}', '${other}');
		insert into role (slug, label) values ('client', 'Client');
		insert into party_role (party_id, role) values ('${keep}', 'client'), ('${other}', 'client');
		insert into client (party_id, owner_user_id) values ('${keep}', '${joe}'), ('${other}', '${joe}');
		insert into outside_id (source, value, party_id) values
			('old_system', '${keep}', '${keep}'), ('old_system', '${survivor}', '${keep}'),
			('old_system', '${other}', '${other}'), ('old_system', '${canonical}', '${other}');
		${savedNote(survivor, keep)}
		commit;`);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

const notes = async () =>
	(
		await db.query(`select a.id, l.party_id, a.summary, a.changed_by_user_id as author,
		to_char(a.happened_at, 'YYYY-MM-DD') as happened_on
		from activity a join activity_about l on l.activity_id = a.id
		order by a.happened_at, a.changed_by_user_id, a.id`)
	).rows;

async function copyNotesAdded() {
	const result = await db.query<{ notes_added: string }>(copy);
	assert.ok(Array.isArray(result));
	const report = result.find(
		(statement) => statement.rows[0]?.notes_added !== undefined,
	);
	assert.ok(report);
	return Number(report.rows[0].notes_added);
}

async function runCopy() {
	await db.query("begin");
	try {
		const added = await copyNotesAdded();
		await db.query("commit");
		return added;
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}

test("the surviving client shows each distinct old note with its original author and time", async () => {
	assert.equal(await runCopy(), 5);
	assert.deepEqual(await notes(), [
		{
			id: activityId(survivor),
			party_id: keep,
			summary: "Existing note.",
			author: joe,
			happened_on: "2025-01-01",
		},
		{
			id: activityId(id(22)),
			party_id: keep,
			summary: "Existing note.",
			author: joe,
			happened_on: "2025-01-01",
		},
		{
			id: activityId(id(26)),
			party_id: keep,
			summary: "Visited on January 20, 2025.",
			author: joe,
			happened_on: "2025-02-01",
		},
		{
			id: activityId(id(23)),
			party_id: keep,
			summary: "Visited on January 20, 2025.",
			author: joe,
			happened_on: "2025-02-01",
		},
		{
			id: activityId(id(24)),
			party_id: keep,
			summary: "Visited on January 20, 2025.",
			author: dell,
			happened_on: "2025-02-01",
		},
		{
			id: activityId(id(25)),
			party_id: keep,
			summary: "Visited on January 20, 2025.",
			author: joe,
			happened_on: "2025-02-02",
		},
	]);
	assert.equal((await db.query("select * from client")).rowCount, 2);
	assert.equal((await db.query("select * from outside_id")).rowCount, 4);

	const card = await request(
		{ user: "joe" },
		`clients/${survivor}`,
		{ method: "GET" },
		{ DIRECTORY_READ_SCHEMA: "next" },
	);
	assert.equal(card.status, 200, await card.clone().text());
	assert.partialDeepStrictEqual(await card.json(), {
		record: { party_id: keep, name: "Example Surviving Client" },
	});
	const recent = await request(
		{ user: "joe" },
		`recent-activity?query=${keep}&ref=${keep}`,
		{ method: "GET" },
		{ ACTIVITY_READ_SCHEMA: "next" },
	);
	assert.equal(recent.status, 200, await recent.clone().text());
	assert.partialDeepStrictEqual(await recent.json(), {
		catch_up: {
			timeline: [
				{
					summary: "Visited on January 20, 2025.",
					actor: "joe",
					occurred_at: "2025-02-02T00:00:00.000Z",
				},
				{ summary: "Visited on January 20, 2025." },
				{ summary: "Visited on January 20, 2025." },
				{ summary: "Visited on January 20, 2025." },
				{ summary: "Existing note." },
				{ summary: "Existing note." },
			],
		},
	});

	await db.query(`begin;
		select set_config('engine.user_id', '${joe}', true);
		update activity set summary = 'Edited after import.' where id = '${activityId(id(23))}';
		commit;`);
	const beforeRerun = await notes();
	const history = (await db.query("select count(*) from change")).rows;
	assert.equal(await runCopy(), 0);
	assert.deepEqual(await notes(), beforeRerun);
	assert.deepEqual(
		(await db.query("select count(*) from change")).rows,
		history,
	);
});

function savedNote(oldClient: string, party: string) {
	return `alter table activity disable trigger stamp_change;
		insert into activity (id, kind, summary, happened_at, changed_at, changed_by_user_id, changed_by_job, changed_for_user_id)
		select '${activityId(oldClient)}', 'note', copy_note_text(c.notes), c.updated_at, c.updated_at, attribution.*
		from public.client c cross join lateral copy_attribution('client', c.id, c.updated_by) attribution
		where c.id = '${oldClient}';
		alter table activity enable trigger stamp_change;
		insert into activity_about (activity_id, party_id) values ('${activityId(oldClient)}', '${party}');`;
}

function sourceNotes(
	notes: [client: string, author: string, mergedInto: string | null][],
) {
	const values = notes.map(
		([client, author, mergedInto]) =>
			`('${client}', '${other}', '${author}', '${author}', '2025-03-01',
			${mergedInto ? `'${mergedInto}'` : "null"}, 'Imported note.')`,
	);
	return `insert into public.client (id, party_id, created_by, updated_by, updated_at, merged_into, notes)
		values ${values.join(", ")};`;
}

function survivorNote(author: string) {
	return `alter table public.client disable trigger client_touch;
		update public.client set notes = 'Imported note.', updated_by = '${author}', updated_at = '2025-03-01'
		where id = '${canonical}';
		alter table public.client enable trigger client_touch;
		${savedNote(canonical, other)}`;
}

for (const { scenario, prepare, expected } of [
	{
		scenario: "two merged sources have the same text, author and time",
		prepare: sourceNotes([
			[firstSource, joe, canonical],
			[secondSource, joe, canonical],
		]),
		expected: [
			[firstSource, joe],
			[secondSource, joe],
		],
	},
	{
		scenario: "the survivor has a note with the same text, author and time",
		prepare: survivorNote(joe) + sourceNotes([[firstSource, joe, canonical]]),
		expected: [
			[canonical, joe],
			[firstSource, joe],
		],
	},
	{
		scenario: "the saved and merged notes share an automation job label",
		prepare:
			survivorNote(firstJob) +
			sourceNotes([[firstSource, secondJob, canonical]]),
		expected: [
			[canonical, null],
			[firstSource, null],
		],
	},
	{
		scenario: "a second automation author later edits the survivor",
		prepare: `${survivorNote(firstJob)}
			${sourceNotes([
				[firstSource, firstJob, canonical],
				[secondSource, secondJob, canonical],
			])}
			update public.client set contact_label = 'Edited contact label', updated_by = '${secondJob}'
			where id = '${canonical}';`,
		expected: [
			[canonical, null],
			[firstSource, null],
			[secondSource, null],
		],
	},
	{
		scenario: "one legacy transaction edits a copied source and merges another",
		prepare: `${sourceNotes([
			[firstSource, joe, canonical],
			[secondSource, joe, null],
		])}
			${savedNote(firstSource, other)}
			update public.client set contact_label = 'Edited contact label', updated_by = '${dell}'
			where id = '${firstSource}';
			update public.client set merged_into = '${canonical}', updated_by = '${dell}'
			where id = '${secondSource}';`,
		expected: [
			[firstSource, joe],
			[secondSource, dell],
		],
	},
] satisfies {
	scenario: string;
	prepare: string;
	expected: [client: string, author: string | null][];
}[]) {
	test(`the copy keeps each source note when ${scenario}`, async () => {
		await db.query("begin");
		try {
			await db.query(
				`select set_config('engine.job', 'old_system', true); ${prepare}`,
			);
			await copyNotesAdded();
			const { rows } = await db.query<{ id: string; author: string | null }>(
				`select a.id, a.changed_by_user_id as author
				from activity a join activity_about l on l.activity_id = a.id
				where l.party_id = $1 and a.summary = 'Imported note.'`,
				[other],
			);
			assert.deepEqual(
				new Map(rows.map(({ id, author }) => [id, author])),
				new Map(
					expected.map(([client, author]) => [activityId(client), author]),
				),
			);
			await db.query("discard temp");
			assert.equal(await copyNotesAdded(), 0);
		} finally {
			await db.query("rollback");
		}
	});
}

for (const [scenario, change, message] of [
	[
		"missing",
		`delete from outside_id where value = '${survivor}'`,
		/missing destination/,
	],
	[
		"ambiguous",
		`update outside_id set party_id = '${other}' where value = '${survivor}'`,
		/ambiguous destination/,
	],
	[
		"cyclic",
		`update public.client set merged_into = '${id(23)}' where id = '${id(22)}'`,
		/missing destination/,
	],
] as const) {
	test(`the copy stops as a whole when the survivor is ${scenario}`, async () => {
		await db.query("begin");
		try {
			await db.query(`select set_config('engine.job', 'old_system', true);
				${change};
				insert into public.client (id, party_id, created_by, updated_by, merged_into, notes)
				values ('${id(28)}', '${other}', '${joe}', '${joe}', '${canonical}', 'Another ready note.');
				savepoint before_copy;`);
			await assert.rejects(db.query(copy), message);
			await db.query("rollback to savepoint before_copy");
			assert.equal(
				(
					await db.query("select from activity where id = $1", [
						activityId(id(28)),
					])
				).rowCount,
				0,
			);
		} finally {
			await db.query("rollback");
		}
	});
}
