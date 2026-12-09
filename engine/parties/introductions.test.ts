import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, save } = doorTest();
const joe = { user: "joe" };
const key = () => ({ idempotency_key: randomUUID() });
const joeId = randomUUID();
const dellId = randomUUID();
const vendor = randomUUID();
const avery = randomUUID();
const notVendor = randomUUID();
const deal = randomUUID();
const freshDeal = randomUUID();

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${joeId}', 'person', 'Example Partner One'), ('${dellId}', 'person', 'Example Partner Two'),
			('${vendor}', 'company', 'Example Lending'),
			('${avery}', 'person', 'Avery Example'), ('${notVendor}', 'person', 'Blake Example');
		insert into app_user (id, slug, is_account_partner) values ('${joeId}', 'joe', true), ('${dellId}', 'dell', true);
		insert into role (slug, label) values ('vendor', 'Vendor'), ('client', 'Client') on conflict do nothing;
		insert into how_found values ('referral', 'Referral') on conflict do nothing;
		update party set how_found = 'referral' where id = '${avery}';
		insert into party_role (party_id, role) values ('${vendor}', 'vendor'), ('${avery}', 'client');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${joeId}'), ('${freshDeal}', 'Example Fresh Deal', '${dellId}');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${avery}', 'client'), ('${deal}', '${vendor}', 'vendor');
		commit;`);
});
after(cleanup);

const introductionArgs = (fields: object) => ({
	...key(),
	vendor_id: vendor,
	made_by: "vendor",
	introduced_party_id: avery,
	introduced_on: "2026-01-05",
	note: "Example referral",
	...fields,
});

const introduce = (fields: object) =>
	save(joe, "introductions", introductionArgs(fields));

test("an introduction the team made names the signed-in partner, and one the vendor made names none", async () => {
	const args = {
		...key(),
		vendor_id: vendor,
		made_by: "team",
		introduced_party_id: avery,
		introduced_on: "2026-01-05",
		note: " Met over an example lunch ",
		deal_id: deal,
	};
	const [status, added] = await save(joe, "introductions", args);
	assert.equal(status, 201, JSON.stringify(added));
	assert.match(String(added.version), /^\d+$/);
	const { change_id: _changeId, ...introduction } = added;
	assert.deepEqual(introduction, {
		version: added.version,
		introduction_id: added.introduction_id,
		vendor_id: vendor,
		made_by: "team",
		introduced_by: "joe",
		introduced_party_id: avery,
		introduced_on: "2026-01-05",
		deal_id: deal,
		note: "Met over an example lunch",
	});
	assert.deepEqual(await save(joe, "introductions", args), [
		201,
		{ ...added, replayed: true },
	]);
	const [, referral] = await introduce({});
	assert.partialDeepStrictEqual(referral, {
		made_by: "vendor",
		introduced_by: null,
		deal_id: null,
	});
	const { rows } = await db.query(
		`select c.action, u.slug from change c join app_user u on u.id = c.changed_by_user_id
		where c.table_name = 'introduction' and c.record ->> 'id' = $1`,
		[added.introduction_id],
	);
	assert.deepEqual(rows, [{ action: "insert", slug: "joe" }]);
});

test("an introduction is with a vendor, of someone else, about a deal that exists, with a note", async () => {
	for (const [fields, status, rule] of [
		[{ vendor_id: notVendor }, 422, "introduction_vendor_id_vendor_role_fkey"],
		[{ introduced_party_id: vendor.toUpperCase() }, 400],
		[{ vendor_id: randomUUID() }, 404],
		[{ introduced_party_id: randomUUID() }, 404],
		[{ deal_id: randomUUID() }, 404],
		[{ note: "   " }, 400],
		[{ introduced_by: "dell" }, 400],
		[{ made_by: "team", introduced_by: "avery" }, 400],
		[{ introduced_on: undefined }, 400],
		[{ made_by: "requested" }, 400],
	] as const) {
		const [actual, refusal] = await introduce(fields);
		assert.equal(actual, status, JSON.stringify(fields));
		if (rule) assert.equal(refusal.rule, rule);
	}
});

test("a partner records the other partner's introduction, with no note", async () => {
	const [status, added] = await introduce({
		made_by: "team",
		introduced_by: "dell",
		note: undefined,
		deal_id: deal,
	});
	assert.equal(status, 201, JSON.stringify(added));
	assert.partialDeepStrictEqual(added, {
		made_by: "team",
		introduced_by: "dell",
		note: null,
	});
	const { rows } = await db.query(
		`select u.slug from change c join app_user u on u.id = c.changed_by_user_id
		where c.table_name = 'introduction' and c.record ->> 'id' = $1`,
		[added.introduction_id],
	);
	assert.deepEqual(rows, [{ slug: "joe" }]);
});

test("an introduction's date, deal and note change from what the partner saw", async () => {
	const [, added] = await introduce({});
	const edit = (fields: object) =>
		save(joe, `introductions/${added.introduction_id}`, {
			...key(),
			...fields,
		});
	const [status, edited] = await edit({
		deal_id: { from: null, to: deal },
		introduced_on: { from: "2026-01-05", to: "2026-01-07" },
		note: { from: "Example referral", to: " Became a client " },
	});
	assert.equal(status, 200, JSON.stringify(edited));
	assert.partialDeepStrictEqual(edited, {
		deal_id: deal,
		introduced_on: "2026-01-07",
		note: "Became a client",
	});
	const [stale, conflict] = await edit({
		note: { from: "Example referral", to: "Other" },
	});
	assert.equal(stale, 409);
	assert.partialDeepStrictEqual(conflict, {
		error: "version_conflict",
		fields: ["note"],
	});
	assert.equal(
		(await edit({ deal_id: { from: deal, to: randomUUID() } }))[0],
		404,
	);
	const [cleared, unlinked] = await edit({ deal_id: { from: deal, to: null } });
	assert.equal(cleared, 200);
	assert.equal(unlinked.deal_id, null);
	for (const fields of [
		{ vendor_id: { from: vendor, to: avery } },
		{ note: { from: "Became a client", to: " " } },
		{ note: { from: "Became a client", to: null } },
		{ introduced_on: { from: "2026-01-07", to: null } },
		{},
	])
		assert.equal((await edit(fields))[0], 400, JSON.stringify(fields));
	const missing = await save(joe, `introductions/${randomUUID()}`, {
		...key(),
		note: { from: null, to: "Example" },
	});
	assert.equal(missing[0], 404);
	const { rows } = await db.query(
		`select count(*)::int as edits from change where table_name = 'introduction' and action = 'update' and record ->> 'id' = $1`,
		[added.introduction_id],
	);
	assert.deepEqual(rows, [{ edits: 2 }]);
});

test("a client-made introduction names the actual client on its deal", async () => {
	const clientFields = { made_by: "client", introduced_party_id: avery };
	assert.equal((await introduce(clientFields))[0], 400);
	const [wrongStatus, wrong] = await introduce({
		...clientFields,
		introduced_party_id: notVendor,
		deal_id: deal,
	});
	assert.equal(wrongStatus, 422);
	assert.equal(wrong.rule, "introduction_maker_is_deal_client");
	const [status, added] = await introduce({ ...clientFields, deal_id: deal });
	assert.equal(status, 201, JSON.stringify(added));
	assert.partialDeepStrictEqual(added, {
		made_by: "client",
		introduced_by: null,
		deal_id: deal,
	});
	const unlinked = await save(joe, `introductions/${added.introduction_id}`, {
		...key(),
		deal_id: { from: deal, to: null },
	});
	assert.equal(unlinked[0], 422);
});

test("setting the source twice keeps the recorded introduction", async () => {
	const fields = { made_by: "team", deal_id: freshDeal, unrecorded_only: true };
	const [first, second] = await Promise.all([
		introduce({ ...fields, introduced_by: "dell" }),
		introduce({ ...fields, introduced_by: "joe" }),
	]);
	assert.deepEqual([first[0], second[0]].sort(), [201, 409]);
	const { rows } = await db.query(
		"select id from introduction where deal_id = $1",
		[freshDeal],
	);
	assert.equal(rows.length, 1);
});

test("removing an introduction is replayable and keeps deal participation", async () => {
	const [, added] = await introduce({ deal_id: deal });
	const args = { ...key(), version: added.version };
	const path = `introductions/${added.introduction_id}/remove`;
	const [status, removed] = await save(joe, path, args);
	const { change_id: _changeId, ...removal } = removed;
	assert.deepEqual(
		[status, removal],
		[200, { introduction_id: added.introduction_id }],
	);
	assert.deepEqual(await save(joe, path, args), [
		200,
		{ ...removed, replayed: true },
	]);
	assert.equal(
		(await save(joe, path, { ...key(), version: added.version }))[0],
		404,
	);
	const { rows } = await db.query(
		`select exists (select from deal_party where deal_id = $1 and party_id = $2) as on_deal,
			exists (select from change where table_name = 'introduction' and action = 'delete' and record ->> 'id' = $3) as in_history`,
		[deal, vendor, added.introduction_id],
	);
	assert.deepEqual(rows, [{ on_deal: true, in_history: true }]);
});

test("a changed choice replaces only the named introduction, in the same save", async () => {
	const replacementDeal = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal (id, name, owner_user_id) values ('${replacementDeal}', 'Example Replacement Deal', '${joeId}');
		commit;`);
	const fields = {
		made_by: "team",
		deal_id: replacementDeal,
		unrecorded_only: true,
	};
	const [, original] = await introduce({ ...fields, introduced_by: "joe" });
	const conflict = await introduce({
		...fields,
		replaces: randomUUID(),
		replace_version: original.version,
		introduced_by: "dell",
	});
	assert.equal(conflict[0], 409);
	const refused = await introduce({
		...fields,
		replaces: original.introduction_id,
		replace_version: original.version,
		made_by: "client",
	});
	assert.equal(refused[0], 422);
	const [status, replaced] = await introduce({
		...fields,
		replaces: original.introduction_id,
		replace_version: original.version,
		introduced_by: "dell",
	});
	assert.equal(status, 201);
	const { rows } = await db.query(
		"select id from introduction where deal_id = $1",
		[replacementDeal],
	);
	assert.deepEqual(rows, [{ id: replaced.introduction_id }]);
});

test("a stale removal leaves an introduction that moved to another deal", async () => {
	const otherDeal = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal (id, name, owner_user_id) values ('${otherDeal}', 'Example Destination Deal', '${joeId}');
		commit;`);
	const [, added] = await introduce({ deal_id: deal });
	const path = `introductions/${added.introduction_id}`;
	const [moved] = await save(joe, path, {
		...key(),
		deal_id: { from: deal, to: otherDeal },
	});
	assert.equal(moved, 200);
	const [status, refused] = await save(joe, `${path}/remove`, {
		...key(),
		version: added.version,
	});
	assert.equal(status, 409);
	assert.equal(refused.error, "version_conflict");
	const { rows } = await db.query(
		"select deal_id from introduction where id = $1",
		[added.introduction_id],
	);
	assert.deepEqual(rows, [{ deal_id: otherDeal }]);
});

test("a replacement using an earlier receipt preserves the newer note", async () => {
	const replacementDeal = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal (id, name, owner_user_id) values ('${replacementDeal}', 'Example Revised Introduction', '${joeId}');
		commit;`);
	const fields = {
		made_by: "team",
		deal_id: replacementDeal,
		unrecorded_only: true,
	};
	const [, original] = await introduce({ ...fields, introduced_by: "joe" });
	const [edited] = await save(
		joe,
		`introductions/${original.introduction_id}`,
		{
			...key(),
			note: { from: "Example referral", to: "Example revised note" },
		},
	);
	assert.equal(edited, 200);
	const [status, refused] = await introduce({
		...fields,
		replaces: original.introduction_id,
		replace_version: original.version,
		introduced_by: "dell",
	});
	assert.equal(status, 409);
	assert.equal(refused.error, "version_conflict");
	const { rows } = await db.query(
		"select note from introduction where deal_id = $1",
		[replacementDeal],
	);
	assert.deepEqual(rows, [{ note: "Example revised note" }]);
});

async function seedRevisionDeal(name: string) {
	const id = randomUUID();
	await db.query("begin");
	await db.query("set local engine.job = 'old_system'");
	await db.query(
		"insert into deal (id, name, owner_user_id) values ($1, $2, $3)",
		[id, name, joeId],
	);
	await db.query("commit");
	return id;
}

async function introductionHistory(id: string) {
	const { rows } = await db.query<{ change_id: number; action: string }>(
		`select id::int as change_id, action from change
		where table_name = 'introduction' and record ->> 'id' = $1
		order by id`,
		[id],
	);
	return rows;
}

const revisedNote = "Example revised referral";

function assertIntroductionSave(
	body: Record<string, unknown>,
	id: string,
	dealId: string,
	note: string,
) {
	const { version } = body;
	assert.ok(typeof version === "string");
	assert.match(version, /^\d+$/);
	assert.partialDeepStrictEqual(body, {
		introduction_id: id,
		vendor_id: vendor,
		made_by: "team",
		introduced_by: "joe",
		introduced_party_id: avery,
		introduced_on: "2026-01-05",
		deal_id: dealId,
		note,
	});
}

test("introduction saves return their history revisions and a padded note adds no revision", async () => {
	const dealId = await seedRevisionDeal("Example Introduction Revision Deal");
	const [addStatus, added] = await introduce({
		made_by: "team",
		deal_id: dealId,
	});
	assert.equal(addStatus, 201, JSON.stringify(added));
	const id = added.introduction_id;
	assert.ok(typeof id === "string");
	assertIntroductionSave(added, id, dealId, "Example referral");

	const [editStatus, edited] = await save(joe, `introductions/${id}`, {
		...key(),
		note: { from: "Example referral", to: revisedNote },
	});
	assert.equal(editStatus, 200, JSON.stringify(edited));
	assertIntroductionSave(edited, id, dealId, revisedNote);

	const [removeStatus, removed] = await save(
		joe,
		`introductions/${id}/remove`,
		{
			...key(),
			version: edited.version,
		},
	);
	assert.equal(removeStatus, 200, JSON.stringify(removed));
	assert.equal(removed.introduction_id, id);

	const [addUnchangedStatus, unchanged] = await introduce({
		made_by: "team",
		deal_id: dealId,
		note: revisedNote,
	});
	assert.equal(addUnchangedStatus, 201, JSON.stringify(unchanged));
	const unchangedId = unchanged.introduction_id;
	assert.ok(typeof unchangedId === "string");
	const before = await introductionHistory(unchangedId);
	assert.deepEqual(
		before.map(({ action }) => action),
		["insert"],
	);
	const [noOpStatus, noOp] = await save(joe, `introductions/${unchangedId}`, {
		...key(),
		note: { from: revisedNote, to: `  ${revisedNote}  ` },
	});
	assert.equal(noOpStatus, 200, JSON.stringify(noOp));
	assertIntroductionSave(noOp, unchangedId, dealId, revisedNote);
	assert.equal(Object.hasOwn(noOp, "change_id"), false);
	const { rows } = await db.query(
		"select note from introduction where id = $1",
		[unchangedId],
	);
	assert.deepEqual(rows, [{ note: revisedNote }]);
	assert.deepEqual(await introductionHistory(unchangedId), before);

	const history = await introductionHistory(id);
	assert.deepEqual(
		history.map(({ action }) => action),
		["insert", "update", "delete"],
	);
	assert.deepEqual(
		[added.change_id, edited.change_id, removed.change_id],
		history.map(({ change_id }) => change_id),
	);
	const [insert, update, deletion] = history;
	assert.ok(insert && update && deletion);
	assert.ok(
		Number.isInteger(insert.change_id) &&
			insert.change_id > 0 &&
			insert.change_id < update.change_id &&
			update.change_id < deletion.change_id,
	);
});

test("introduction save receipts replay their original revisions after removal", async () => {
	const dealId = await seedRevisionDeal("Example Introduction Replay Deal");
	const addArgs = introductionArgs({ made_by: "team", deal_id: dealId });
	const add = await save(joe, "introductions", addArgs);
	assert.equal(add[0], 201, JSON.stringify(add[1]));
	const id = add[1].introduction_id;
	assert.ok(typeof id === "string");

	const editPath = `introductions/${id}`;
	const editArgs = {
		...key(),
		note: { from: "Example referral", to: revisedNote },
	};
	const edit = await save(joe, editPath, editArgs);
	assert.equal(edit[0], 200, JSON.stringify(edit[1]));

	const removePath = `${editPath}/remove`;
	const removeArgs = { ...key(), version: edit[1].version };
	const remove = await save(joe, removePath, removeArgs);
	assert.equal(remove[0], 200, JSON.stringify(remove[1]));

	for (const [path, args, [status, answer]] of [
		["introductions", addArgs, add],
		[editPath, editArgs, edit],
		[removePath, removeArgs, remove],
	] as const) {
		assert.deepEqual(await save(joe, path, args), [
			status,
			{ ...answer, replayed: true },
		]);
	}

	const legacyAnswer = { introduction_id: id };
	await db.query(
		"update save_receipt set answer = $2 where idempotency_key = $1",
		[removeArgs.idempotency_key, legacyAnswer],
	);
	assert.deepEqual(await save(joe, removePath, removeArgs), [
		200,
		{ ...legacyAnswer, replayed: true },
	]);
	const history = await introductionHistory(id);
	assert.deepEqual(
		history.map(({ action }) => action),
		["insert", "update", "delete"],
	);
	assert.deepEqual(
		[add[1].change_id, edit[1].change_id, remove[1].change_id],
		history.map(({ change_id }) => change_id),
	);
});

test("a replacement returns the new introduction's insert revision from the shared transaction", async () => {
	const dealId = await seedRevisionDeal("Example Revision Replacement Suite");
	const fields = { made_by: "team", deal_id: dealId };
	const [addStatus, original] = await introduce({
		...fields,
		introduced_by: "joe",
	});
	assert.equal(addStatus, 201, JSON.stringify(original));
	const { introduction_id: originalId, version } = original;
	assert.ok(typeof originalId === "string");
	assert.ok(typeof version === "string");
	assert.match(version, /^\d+$/);

	const [status, replacement] = await introduce({
		...fields,
		unrecorded_only: true,
		replaces: originalId,
		replace_version: version,
		introduced_by: "dell",
	});
	assert.equal(status, 201, JSON.stringify(replacement));
	const replacementId = replacement.introduction_id;
	assert.ok(typeof replacementId === "string");
	assert.notEqual(replacementId, originalId);
	assert.equal(replacement.introduced_by, "dell");

	const {
		rows: [removed, inserted, ...extra],
	} = await db.query<{
		introduction_id: string;
		action: string;
		change_id: number;
		saved_in: string | null;
	}>(
		`select record ->> 'id' as introduction_id, action, id::int as change_id, saved_in::text
		from change where table_name = 'introduction'
		and ((record ->> 'id' = $1 and action = 'delete') or record ->> 'id' = $2)
		order by id`,
		[originalId, replacementId],
	);
	assert.ok(removed && inserted);
	assert.deepEqual(extra, []);
	assert.partialDeepStrictEqual(removed, {
		introduction_id: originalId,
		action: "delete",
	});
	assert.partialDeepStrictEqual(inserted, {
		introduction_id: replacementId,
		action: "insert",
	});
	assert.ok(removed.saved_in);
	assert.equal(inserted.saved_in, removed.saved_in);
	assert.equal(replacement.change_id, inserted.change_id);
});
