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
			('${dell}', 'dell', 'human', 'Example Second Partner');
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
		insert into app_user (id, slug) values ('${joe}', 'joe'), ('${dell}', 'dell');
		insert into how_found (slug, label) values ('referral', 'Referral');
		update party set how_found = 'referral' where id in ('${keep}', '${other}');
		insert into role (slug, label) values ('client', 'Client');
		insert into party_role (party_id, role) values ('${keep}', 'client'), ('${other}', 'client');
		insert into client (party_id, owner_user_id) values ('${keep}', '${joe}'), ('${other}', '${joe}');
		insert into outside_id (source, value, party_id) values
			('old_system', '${keep}', '${keep}'), ('old_system', '${survivor}', '${keep}'),
			('old_system', '${other}', '${other}'), ('old_system', '${canonical}', '${other}');
		select set_config('engine.job', '', true), set_config('engine.user_id', '${joe}', true);
		insert into activity (id, kind, summary, happened_at) values
			('${activityId(survivor)}', 'note', 'Existing note.', '2025-01-01');
		insert into activity_about (activity_id, party_id) values ('${activityId(survivor)}', '${keep}');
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

async function runCopy() {
	await db.query("begin");
	try {
		await db.query(copy);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}

test("the surviving client shows each distinct old note with its original author and time", async () => {
	await runCopy();
	assert.deepEqual(await notes(), [
		{
			id: activityId(survivor),
			party_id: keep,
			summary: "Existing note.",
			author: joe,
			happened_on: "2025-01-01",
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
	assert.equal((await db.query("select * from activity")).rowCount, 4);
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
	await runCopy();
	assert.deepEqual(await notes(), beforeRerun);
	assert.deepEqual(
		(await db.query("select count(*) from change")).rows,
		history,
	);
});

test("a survivor note only replaces a matching note from the same legacy automation author", async () => {
	const firstAuthor = id(30);
	const secondAuthor = id(31);
	const sameAuthorSource = id(32);
	const differentAuthorSource = id(33);
	await db.query("begin");
	try {
		await db.query(`select set_config('engine.job', 'old_system', true);
			insert into public.actor (id, slug, kind, display_name) values
				('${firstAuthor}', 'example-first-job', 'automation', 'Example First Job'),
				('${secondAuthor}', 'example-second-job', 'automation', 'Example Second Job');
			update public.client set notes = 'Imported note.', updated_by = '${firstAuthor}'
			where id = '${canonical}';
			insert into public.client (id, party_id, created_by, updated_by, updated_at, merged_into, notes)
			select source.id, c.party_id, source.author, source.author, c.updated_at, c.id, c.notes
			from public.client c cross join (values
				('${sameAuthorSource}'::uuid, '${firstAuthor}'::uuid),
				('${differentAuthorSource}'::uuid, '${secondAuthor}'::uuid)
			) source(id, author) where c.id = '${canonical}';
			insert into activity (id, kind, summary, happened_at)
			select '${activityId(canonical)}', 'note', notes, updated_at from public.client where id = '${canonical}';
			insert into activity_about (activity_id, party_id) values ('${activityId(canonical)}', '${other}');`);
		await db.query(copy);
		const { rows } = await db.query<{ id: string }>(
			`select a.id from activity a
			join activity_about l on l.activity_id = a.id
			where l.party_id = $1 and a.summary = 'Imported note.' and a.changed_by_job = 'old_system'`,
			[other],
		);
		assert.deepEqual(
			rows.map(({ id: noteId }) => noteId).sort(),
			[activityId(canonical), activityId(differentAuthorSource)].sort(),
		);
	} finally {
		await db.query("rollback");
	}
});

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
