import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { isArguments } from "../save-door.ts";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, request, save } = doorTest();
const joe = { user: "joe" };
const dell = { user: "dell" };
const key = () => ({ idempotency_key: randomUUID() });
const joeId = randomUUID();
const dellId = randomUUID();
const practice = randomUUID();
const unrecorded = randomUUID();
const lender = randomUUID();
const dealClient = randomUUID();

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug, label, category_of) values ('client', 'Client', null), ('vendor', 'Vendor', null),
			('lender', 'Lender', 'vendor'), ('contractor', 'Contractor', 'vendor');
		insert into stage (role, slug, label) values ('vendor', 'prospect', 'Prospect'), ('vendor', 'working', 'Working');
		insert into practice_stage (slug, label) values ('starting', 'Starting'), ('established', 'Established');
		insert into how_found (slug, label) values ('referral', 'Referral'), ('inbound', 'Inbound'), ('not_recorded', 'Not recorded');
		insert into client_type (slug, label) values ('independent', 'Independent'), ('dso', 'DSO');
		insert into party (id, kind, name, how_found) values
			('${joeId}', 'person', 'Example Partner One', null), ('${dellId}', 'person', 'Example Partner Two', null),
			('${practice}', 'company', 'Example Smile Studio', 'referral'),
			('${unrecorded}', 'person', 'Example Doctor', 'not_recorded'),
			('${lender}', 'company', 'Example Community Bank', null),
			('${dealClient}', 'company', 'Example Deal Client', 'referral');
		insert into party_role (party_id, role) values ('${dealClient}', 'client');
		insert into app_user (id, slug, is_account_partner) values ('${joeId}', 'joe', true), ('${dellId}', 'dell', true);
		insert into outside_id (source, value, party_id) values ('old_system', '${randomUUID()}', '${unrecorded}');
		commit;`);
});
after(cleanup);

test("a client is added over a record with its status, type, practice type and owner", async () => {
	const args = {
		...key(),
		party_id: practice,
		status: "engaged",
		client_type: "independent",
		vertical: " Dental ",
		subtype: "Pediatric",
		referred_by_party_id: lender,
	};
	const [status, client] = await save(joe, "clients", args);
	assert.equal(status, 201, JSON.stringify(client));
	assert.deepEqual(client, {
		party_id: practice,
		status: "engaged",
		client_type: "independent",
		how_found: "referral",
		referred_by_party_id: lender,
		referred_by_name: "Example Community Bank",
		vertical: "Dental",
		subtype: "Pediatric",
		practice_type: "dental",
		practice_stage: null,
		owner: "joe",
	});
	assert.deepEqual(await save(joe, "clients", args), [
		201,
		{ ...client, replayed: true },
	]);
	const [read, record] = await save(joe, `parties/${practice}`, {}, "GET");
	assert.equal(read, 200);
	assert.partialDeepStrictEqual(record, {
		name: "Example Smile Studio",
		client,
		vendor: null,
	});
	const [again, refusal] = await save(dell, "clients", {
		...key(),
		party_id: practice,
	});
	assert.equal(again, 409);
	assert.equal(refusal.error, "already_client");
});

test("client detail names its referrer, and editing the source clears the link", async () => {
	const [status, detail] = await save(joe, `clients/${practice}`, {}, "GET");
	assert.equal(status, 200);
	assert.partialDeepStrictEqual(detail, {
		record: {
			referred_by_party_id: lender,
			referred_by_name: "Example Community Bank",
		},
	});
	const change = (fields: object) =>
		save(joe, `clients/${practice}`, { ...key(), ...fields });
	for (const referrer of [practice.toUpperCase(), randomUUID()]) {
		const [status, body] = await change({
			referred_by_party_id: { from: lender, to: referrer },
		});
		assert.equal(status, 400);
		assert.partialDeepStrictEqual(body, {
			error: "invalid_field_value",
			fields: ["referred_by_party_id"],
		});
	}
	const [edited, result] = await change({
		how_found: { from: "referral", to: "inbound" },
	});
	assert.equal(edited, 200);
	assert.partialDeepStrictEqual(result, {
		how_found: "inbound",
		referred_by_party_id: null,
		referred_by_name: null,
	});
	await change({
		how_found: { from: "inbound", to: "referral" },
		referred_by_party_id: { from: null, to: lender },
	});
});

test("a client needs how they were found when the record has none, and known choices", async () => {
	const add = (fields: object) =>
		save(joe, "clients", { ...key(), party_id: unrecorded, ...fields });
	const [missing, refusal] = await add({});
	assert.equal(missing, 400);
	assert.deepEqual(refusal.fields, ["how_found"]);
	const [badReferral, referralRefusal] = await add({
		how_found: "inbound",
		referred_by_party_id: lender,
	});
	assert.equal(badReferral, 400);
	assert.partialDeepStrictEqual(referralRefusal, {
		error: "invalid_field_value",
		fields: ["referred_by_party_id"],
	});
	const [notRecorded, notRecordedRefusal] = await add({
		how_found: "not_recorded",
	});
	assert.equal(notRecorded, 400);
	assert.deepEqual(notRecordedRefusal.fields, ["how_found"]);
	const [unknown, named] = await add({
		how_found: "referral",
		client_type: "spa",
	});
	assert.equal(unknown, 400);
	assert.deepEqual(named.fields, ["client_type"]);
	const [invalidPractice, practiceRefusal] = await add({
		how_found: "referral",
		vertical: "Example unlisted type",
	});
	assert.equal(invalidPractice, 400);
	assert.partialDeepStrictEqual(practiceRefusal, {
		error: "invalid_field_value",
		fields: ["vertical"],
	});
	const [subtypeOnly, subtypeRefusal] = await add({
		how_found: "referral",
		client_type: "spa",
		subtype: "Ortho",
	});
	assert.equal(subtypeOnly, 400);
	assert.deepEqual(subtypeRefusal.fields, ["subtype"]);
	assert.equal(
		(await add({ how_found: "referral", status: "active_deal" }))[0],
		400,
	);
	const [added, client] = await add({ how_found: "referral" });
	assert.equal(added, 201);
	assert.partialDeepStrictEqual(client, {
		status: "roster",
		how_found: "referral",
	});
	assert.equal(
		(await save(joe, "clients", { ...key(), party_id: randomUUID() }))[0],
		404,
	);
});

test("a client edit changes what the partner saw and refuses what changed since", async () => {
	const clientId = randomUUID();
	await db.query(
		`begin; set local engine.job = 'old_system';
			insert into party (id, kind, name, how_found)
				values ('${clientId}', 'company', 'Example Orthodontic Office', 'referral');
			commit;`,
	);
	const [created, client] = await save(joe, "clients", {
		...key(),
		party_id: clientId,
		status: "engaged",
		client_type: "independent",
		vertical: "Dental",
		subtype: "Pediatric",
	});
	assert.equal(created, 201, JSON.stringify(client));
	const edit = (fields: object, caller = joe) =>
		save(caller, `clients/${clientId}`, { ...key(), ...fields });
	const [status, edited] = await edit({
		status: { from: "engaged", to: "paused" },
		client_type: { from: "independent", to: "dso" },
		subtype: { from: "Pediatric", to: null },
	});
	assert.equal(status, 200, JSON.stringify(edited));
	assert.partialDeepStrictEqual(edited, {
		status: "paused",
		client_type: "dso",
		vertical: "Dental",
		subtype: null,
	});
	const [stale, conflict] = await edit(
		{ status: { from: "engaged", to: "cold" } },
		dell,
	);
	assert.equal(stale, 409);
	assert.partialDeepStrictEqual(conflict, {
		error: "version_conflict",
		fields: ["status"],
		current: { status: "paused" },
	});
	const [unsaid, unsaidRefusal] = await edit({
		how_found: { from: "referral", to: "not_recorded" },
	});
	assert.equal(unsaid, 400);
	assert.deepEqual(unsaidRefusal.fields, ["how_found"]);

	const practiceType = async (fields: object) => {
		const [code, client] = await edit(fields);
		assert.equal(code, 200, JSON.stringify(client));
		return [client.vertical, client.subtype, client.practice_type];
	};
	assert.deepEqual(
		await practiceType({ subtype: { from: null, to: "Pediatric" } }),
		["Dental", "Pediatric", "dental"],
	);
	const written = () =>
		db.query("select xmin::text from client_vertical where party_id = $1", [
			clientId,
		]);
	const before = (await written()).rows;
	const [unknownPractice, practiceRefusal] = await edit({
		vertical: { from: "Dental", to: "Dentistry" },
	});
	assert.equal(unknownPractice, 400);
	assert.partialDeepStrictEqual(practiceRefusal, {
		error: "invalid_field_value",
		fields: ["vertical"],
	});
	assert.deepEqual((await written()).rows, before);
	assert.deepEqual(
		await practiceType({ vertical: { from: "Dental", to: " Dental " } }),
		["Dental", "Pediatric", "dental"],
	);
	assert.deepEqual((await written()).rows, before);
	assert.deepEqual(
		await practiceType({ vertical: { from: "Dental", to: "Orthodontics" } }),
		["Orthodontics", null, "orthodontics"],
	);
	assert.deepEqual(
		await practiceType({ subtype: { from: null, to: "Adult" } }),
		["Orthodontics", "Adult", "orthodontics"],
	);
	assert.deepEqual(
		await practiceType({ vertical: { from: "Orthodontics", to: null } }),
		[null, null, null],
	);
	const [stageStatus, stageSaved] = await edit({
		practice_stage: { from: null, to: "starting" },
	});
	assert.equal(stageStatus, 200, JSON.stringify(stageSaved));
	assert.partialDeepStrictEqual(stageSaved, {
		practice_type: null,
		practice_stage: "starting",
	});
	const [unknownStage, stageRefusal] = await edit({
		practice_stage: { from: "starting", to: "unlisted" },
	});
	assert.equal(unknownStage, 400);
	assert.deepEqual(stageRefusal.fields, ["practice_stage"]);
	const [matched, matchedClient] = await edit({
		vertical: { from: null, to: "Dental" },
	});
	assert.equal(matched, 200, JSON.stringify(matchedClient));
	assert.partialDeepStrictEqual(matchedClient, {
		practice_type: "dental",
		practice_stage: "starting",
	});
	const [clearedType, clearedClient] = await edit({
		vertical: { from: "Dental", to: null },
	});
	assert.equal(clearedType, 200, JSON.stringify(clearedClient));
	assert.partialDeepStrictEqual(clearedClient, {
		practice_type: null,
		practice_stage: "starting",
	});
	const [cleared, clearedRefusal] = await edit({
		status: { from: "paused", to: null },
		how_found: { from: "referral", to: "referral" },
	});
	assert.equal(cleared, 400);
	assert.deepEqual(clearedRefusal.fields, ["status"]);
	const [staleCleared, staleClearedRefusal] = await edit({
		how_found: { from: "not what was saved", to: null },
	});
	assert.equal(staleCleared, 400);
	assert.deepEqual(staleClearedRefusal.fields, ["how_found"]);
	assert.equal((await edit({}))[0], 400);
});

test("a vendor is added with its categories, stage, level and relationship partner", async () => {
	const args = {
		...key(),
		party_id: lender,
		categories: ["lender"],
		stage: "prospect",
		relationship_level: 0,
		offers: "SBA loans",
	};
	const [status, vendor] = await save(dell, "vendors", args);
	assert.equal(status, 201, JSON.stringify(vendor));
	assert.deepEqual(vendor, {
		party_id: lender,
		stage: "prospect",
		relationship_level: 0,
		owner: "dell",
		offers: "SBA loans",
		seeking: null,
		is_target: false,
		disposition: null,
		disposition_reason: null,
		categories: ["lender"],
	});
	const [again, already] = await save(dell, "vendors", {
		...key(),
		party_id: lender,
	});
	assert.equal(again, 409);
	assert.partialDeepStrictEqual(already, {
		error: "already_vendor",
		party_id: lender,
	});
	const [unknown, refusal] = await save(joe, "vendors", {
		...key(),
		party_id: practice,
		categories: ["florist"],
		stage: "unknown",
	});
	assert.equal(unknown, 400);
	assert.deepEqual([...(refusal.fields as string[])].sort(), [
		"categories",
		"stage",
	]);
});

test("a vendor edit moves its stage, categories and ruling, and the database keeps a ruling's reason", async () => {
	const edit = (fields: object, caller = joe) =>
		save(caller, `vendors/${lender}`, { ...key(), ...fields });
	const [status, edited] = await edit({
		stage: { from: "prospect", to: "working" },
		relationship_level: { from: 0, to: 1 },
		owner: { from: "dell", to: "joe" },
		categories: { from: ["lender"], to: ["contractor", "lender"] },
		is_target: { from: false, to: true },
	});
	assert.equal(status, 200, JSON.stringify(edited));
	assert.partialDeepStrictEqual(edited, {
		stage: "working",
		relationship_level: 1,
		owner: "joe",
		is_target: true,
		categories: ["contractor", "lender"],
	});
	const [cleared, untargeted] = await edit({
		is_target: { from: true, to: false },
	});
	assert.equal(cleared, 200, JSON.stringify(untargeted));
	assert.equal(untargeted.is_target, false);
	const [noReason, refusal] = await edit({
		disposition: { from: null, to: "parked" },
	});
	assert.equal(noReason, 422);
	assert.equal(refusal.rule, "party_role_ruling_has_a_reason");
	const [ruled, answer] = await edit({
		disposition: { from: null, to: "parked" },
		disposition_reason: { from: null, to: "Example reason" },
		categories: { from: ["lender", "contractor"], to: [] },
	});
	assert.equal(ruled, 200, JSON.stringify(answer));
	assert.partialDeepStrictEqual(answer, {
		disposition: "parked",
		disposition_reason: "Example reason",
		categories: [],
	});
	const [stale] = await edit(
		{ stage: { from: "prospect", to: "working" } },
		dell,
	);
	assert.equal(stale, 409);
	assert.equal(
		(
			await save(joe, `vendors/${practice}`, {
				...key(),
				stage: { from: null, to: "working" },
			})
		)[0],
		404,
	);
});

test("a client role a deal opened gets its profile", async () => {
	const [status, client] = await save(joe, "clients", {
		...key(),
		party_id: dealClient,
	});
	assert.equal(status, 201, JSON.stringify(client));
	assert.partialDeepStrictEqual(client, { status: "roster", owner: "joe" });
});

test("clearing practice type and subtype together saves", async () => {
	const party = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name, how_found) values ('${party}', 'company', 'Example Two', 'referral');
		commit;`);
	const [status, client] = await save(joe, "clients", {
		...key(),
		party_id: party,
		vertical: "Dental",
		subtype: "Pediatric",
	});
	assert.equal(status, 201, JSON.stringify(client));
	const [cleared, answer] = await save(joe, `clients/${party}`, {
		...key(),
		vertical: { from: "Dental", to: null },
		subtype: { from: "Pediatric", to: null },
	});
	assert.equal(cleared, 200, JSON.stringify(answer));
	assert.partialDeepStrictEqual(answer, { vertical: null, subtype: null });
});

async function selectionVendor(
	reason = "  Example prior reason\t",
	target = false,
) {
	const id = randomUUID();
	await db.query("begin");
	try {
		await db.query("set local engine.job = 'old_system'");
		await db.query(
			"insert into party (id, kind, name) values ($1, 'company', 'Example Selection Vendor')",
			[id],
		);
		await db.query(
			"insert into party_role (party_id, role, stage, relationship_level, disposition, disposition_reason, is_target) values ($1, 'vendor', 'working', 1, 'parked', $2, $3)",
			[id, reason, target],
		);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
	return id;
}

async function vendorRevision(id: string) {
	const response = await request(joe, `vendors/${id}`, { method: "GET" }, {});
	assert.equal(response.status, 200);
	const body: unknown = await response.json();
	assert.ok(isArguments(body) && isArguments(body.record));
	const { revision } = body.record;
	assert.equal(typeof revision, "string");
	return revision;
}

async function vendorSelection(intent: object, caller = joe) {
	const [status, result] = await save(caller, "vendors/selection", intent);
	assert.equal(status, 200, JSON.stringify(result));
	return result;
}

async function relationshipIntent(
	id: string,
	relationship = "core",
	reason: string | null = null,
) {
	return {
		kind: "save",
		id,
		revision: await vendorRevision(id),
		key: randomUUID(),
		action: { kind: "set-relationship", relationship, reason },
	};
}

function vendorUndo(
	intent: Awaited<ReturnType<typeof relationshipIntent>>,
	saved: Record<string, unknown>,
) {
	return {
		kind: "undo",
		id: intent.id,
		revision: saved.revision,
		key: randomUUID(),
		saveKey: intent.key,
	};
}

async function vendorState(id: string) {
	const { rows } = await db.query(
		`select v.*, (select array_agg(category.role order by category.role)
			from party_role category join role r on r.slug = category.role
			where category.party_id = v.party_id and r.category_of = 'vendor') as categories
		from party_role v where v.party_id = $1 and v.role = 'vendor'`,
		[id],
	);
	return rows[0];
}

async function vendorWrites(id: string) {
	return (
		await db.query(
			"select id from change where table_name = 'party_role' and record = jsonb_build_object('party_id', $1::uuid, 'role', 'vendor') order by id",
			[id],
		)
	).rows;
}

test("a selected relationship saves once and Undo restores the exact prior fields", async () => {
	const id = await selectionVendor();
	const before = await vendorState(id);
	const initialWrites = (await vendorWrites(id)).length;
	const intent = await relationshipIntent(id);
	const [saved, replay] = await Promise.all([
		vendorSelection(intent),
		vendorSelection(intent),
	]);
	const first = saved.replayed ? replay : saved;
	const fields = {
		relationship_level: 1,
		disposition: "parked",
		disposition_reason: "  Example prior reason\t",
	};
	assert.deepEqual(first, {
		status: "saved",
		id,
		revision: await vendorRevision(id),
		undoable: true,
		prior: fields,
	});
	assert.notEqual(first.revision, intent.revision);
	assert.deepEqual(saved.replayed ? saved : replay, {
		...first,
		replayed: true,
	});
	assert.partialDeepStrictEqual(await vendorState(id), {
		relationship_level: 3,
		disposition: null,
		disposition_reason: null,
	});
	assert.equal((await vendorWrites(id)).length, initialWrites + 1);
	const undo = vendorUndo(intent, first);
	assert.equal(
		(await vendorSelection({ ...undo, key: randomUUID() }, dell)).status,
		"refused",
	);
	assert.equal(
		(
			await vendorSelection({
				...undo,
				key: randomUUID(),
				id: await selectionVendor(),
			})
		).status,
		"refused",
	);
	assert.equal(
		(
			await vendorSelection({
				...undo,
				key: randomUUID(),
				revision: intent.revision,
			})
		).status,
		"changed",
	);
	assert.equal((await vendorWrites(id)).length, initialWrites + 1);
	const undone = await vendorSelection(undo);
	assert.deepEqual(undone, {
		status: "saved",
		id,
		revision: await vendorRevision(id),
		undoable: false,
	});
	assert.notEqual(undone.revision, first.revision);
	assert.partialDeepStrictEqual(await vendorState(id), {
		...fields,
		stage: before.stage,
		is_target: before.is_target,
		categories: before.categories,
	});
	assert.deepEqual(await vendorSelection(undo), { ...undone, replayed: true });
	assert.deepEqual(await vendorSelection(intent), { ...first, replayed: true });
	assert.equal((await vendorWrites(id)).length, initialWrites + 2);
});

test("category add then remove invalidates both Undo and a reviewed relationship save", async () => {
	const id = await selectionVendor();
	const intent = await relationshipIntent(id, "avoid", "  Example reason  ");
	const saved = await vendorSelection(intent);
	assert.equal(saved.status, "saved");
	assert.partialDeepStrictEqual(await vendorState(id), {
		relationship_level: 1,
		disposition: "avoid",
		disposition_reason: "Example reason",
	});
	const reviewed = await relationshipIntent(id);
	const original = await vendorState(id);
	const setCategories = (from: string[], to: string[]) =>
		save(dell, `vendors/${id}`, { ...key(), categories: { from, to } });
	assert.equal((await setCategories([], ["lender"]))[0], 200);
	const added = await vendorRevision(id);
	assert.notEqual(added, reviewed.revision);
	assert.equal((await setCategories(["lender"], []))[0], 200);
	assert.deepEqual(await vendorState(id), original);
	const removed = await vendorRevision(id);
	assert.notEqual(removed, reviewed.revision);
	assert.notEqual(removed, added);
	const writes = await vendorWrites(id);
	const undo = vendorUndo(intent, saved);
	assert.equal((await vendorSelection(undo)).status, "changed");
	const refused = await vendorSelection(reviewed);
	assert.equal(refused.status, "changed");
	assert.deepEqual(await vendorSelection(reviewed), {
		...refused,
		replayed: true,
	});
	assert.deepEqual(await vendorState(id), original);
	assert.deepEqual(await vendorWrites(id), writes);
});

test("unrelated vendor-role edits block Undo, and no-op and import-only values offer no inverse", async () => {
	const id = await selectionVendor();
	const intent = await relationshipIntent(id, "parked", "Example new reason");
	const saved = await vendorSelection(intent);
	assert.equal(saved.status, "saved");
	assert.equal(
		(
			await save(dell, `vendors/${id}`, {
				...key(),
				offers: { from: null, to: "Example offering" },
			})
		)[0],
		200,
	);
	const edited = await vendorState(id);
	assert.equal(
		(await vendorSelection(vendorUndo(intent, saved))).status,
		"changed",
	);
	assert.deepEqual(await vendorState(id), edited);

	const noop = await relationshipIntent(id, "parked", "  Example new reason  ");
	const writes = await vendorWrites(id);
	const result = await vendorSelection(noop);
	assert.deepEqual(result, {
		status: "saved",
		id,
		revision: noop.revision,
		undoable: false,
	});
	assert.equal(
		(await vendorSelection(vendorUndo(noop, result))).status,
		"refused",
	);
	assert.deepEqual(await vendorWrites(id), writes);
	assert.deepEqual(await vendorState(id), edited);

	const imported = await selectionVendor(
		"not recorded, set before the new system",
	);
	const priorImport = await vendorState(imported);
	assert.equal(
		(await vendorSelection(await relationshipIntent(imported))).status,
		"refused",
	);
	assert.deepEqual(await vendorState(imported), priorImport);
	assert.equal(
		(
			await save(joe, `vendors/${imported}`, {
				...key(),
				disposition: { from: "parked", to: null },
				disposition_reason: {
					from: "not recorded, set before the new system",
					to: null,
				},
			})
		)[0],
		200,
	);

	const target = await selectionVendor("Example target reason", true);
	const priorTarget = await vendorState(target);
	assert.equal(
		(
			await vendorSelection(
				await relationshipIntent(target, "avoid", "Example reason"),
			)
		).status,
		"refused",
	);
	assert.deepEqual(await vendorState(target), priorTarget);
});
