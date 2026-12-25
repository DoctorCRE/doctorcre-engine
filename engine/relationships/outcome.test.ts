import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { evidence } from "../../shared/relationships-core.ts";
import { briefScenario } from "./brief.test-support.ts";

async function scenario(t: TestContext) {
	const s = await briefScenario(t);
	const avery = await s.party("Avery", "vendor");
	const { deal } = await s.referral(avery);
	const thanked = { kind: "thanked", deal_id: deal, milestone: "opened" };
	const saved = () =>
		s.rows(`select kind, milestone, about_party_id, happened_on::text
			from referral_outcome where party_id = '${avery}' order by happened_on`);
	const told = async (id: unknown) => {
		const response = await s.request(
			{ user: "joe" },
			`relationships/evidence/outcome:${id}`,
			{ method: "GET" },
		);
		const body: unknown = await response.json();
		return [response.status, body] as const;
	};
	return { ...s, avery, deal, thanked, saved, told };
}

test("thanking twice for one milestone keeps the first thanks and drops the line", async (t) => {
	const { avery, thanked, brief, saying, outcome, saved } = await scenario(t);
	assert.deepEqual(await saying(avery), ["thank", "check_in"]);
	const before = (await brief(avery)).outcome_version;
	const [status, body] = await outcome(avery, thanked, {
		happened_on: "2026-12-20",
	});
	assert.equal(status, 200, JSON.stringify(body));
	assert.notEqual(body.version, before);
	assert.equal(body.version, (await brief(avery)).outcome_version);
	assert.deepEqual(await saying(avery), []);

	const again = await outcome(avery, thanked, {}, "dell");
	assert.deepEqual(again, [200, { version: body.version }]);
	assert.deepEqual(await saved(), [
		{
			kind: "thanked",
			milestone: "opened",
			about_party_id: null,
			happened_on: "2026-12-20",
		},
	]);
});

test("a source keeps one answer about each party", async (t) => {
	const { avery, party, outcome, saved } = await scenario(t);
	const [blake, casey] = [await party("Blake"), await party("Casey")];
	for (const [kind, about_party_id, happened_on] of [
		["interested", blake, "2026-12-20"],
		["interested", casey, "2026-12-21"],
		["not_now", blake, "2026-12-22"],
	])
		assert.equal(
			(await outcome(avery, { kind, about_party_id }, { happened_on }))[0],
			200,
		);
	assert.deepEqual(await saved(), [
		{
			kind: "interested",
			milestone: null,
			about_party_id: casey,
			happened_on: "2026-12-21",
		},
		{
			kind: "not_now",
			milestone: null,
			about_party_id: blake,
			happened_on: "2026-12-22",
		},
	]);
});

test("a stale version conflicts, and a repeated key replays the saved answer", async (t) => {
	const { avery, party, thanked, brief, outcome, offSystem, saved } =
		await scenario(t);
	const { outcome_version, off_system_version } = await brief(avery);
	const key = { idempotency_key: randomUUID(), version: outcome_version };
	const first = await outcome(avery, thanked, key);
	assert.equal(first[0], 200);
	assert.deepEqual(await outcome(avery, thanked, key), [
		200,
		{ ...first[1], replayed: true },
	]);

	const reply = { kind: "interested", about_party_id: await party("Blake") };
	const [status, conflict] = await outcome(avery, reply, {
		version: outcome_version,
	});
	assert.deepEqual(
		[status, conflict.error, conflict.current_version],
		[409, "version_conflict", first[1].version],
	);
	assert.equal((await saved()).length, 1);

	const off = await offSystem(avery, true);
	assert.equal(off[0], 200);
	const [stale, changed] = await offSystem(avery, false, {
		version: off_system_version,
	});
	assert.deepEqual(
		[stale, changed.error, changed.current_version],
		[409, "version_conflict", off[1].version],
	);
	assert.equal((await brief(avery)).brief.off_system, true);
});

test("a version moves with this source's answers and no one else's", async (t) => {
	const { avery, party, thanked, brief, outcome } = await scenario(t);
	const [blake, casey] = [await party("Blake"), await party("Casey")];
	const versions = [(await brief(avery)).outcome_version];
	await outcome(blake, { kind: "interested", about_party_id: casey });
	assert.deepEqual([(await brief(avery)).outcome_version], versions);
	for (const answer of [
		thanked,
		{ kind: "interested", about_party_id: blake },
		{ kind: "not_now", about_party_id: blake },
	])
		versions.push(String((await outcome(avery, answer))[1].version));
	assert.equal(new Set(versions).size, 4);
});

test("two partners answering at once save one answer", async (t) => {
	const { avery, party, brief, outcome, saved } = await scenario(t);
	const about_party_id = await party("Blake");
	const version = { version: (await brief(avery)).outcome_version };
	const results = await Promise.all([
		outcome(avery, { kind: "interested", about_party_id }, version, "joe"),
		outcome(avery, { kind: "not_now", about_party_id }, version, "dell"),
	]);
	assert.deepEqual(results.map(([status]) => status).sort(), [200, 409]);
	assert.equal((await saved()).length, 1);
});

test("an outcome needs its source, its deal and the party it is about", async (t) => {
	const { avery, thanked, brief, outcome, offSystem, saved } =
		await scenario(t);
	const { outcome_version: version } = await brief(avery);
	const missing = randomUUID();
	for (const [status, body] of [
		await outcome(avery, thanked, { party_id: missing, version }),
		await outcome(avery, { ...thanked, deal_id: missing }),
		await outcome(avery, { kind: "not_now", about_party_id: missing }),
		await offSystem(avery, true, { party_id: missing }),
	])
		assert.deepEqual([status, body.error], [404, "not_found"]);
	assert.deepEqual(await saved(), []);
});

test("off the system replaces the check-in and makes no Home step", async (t) => {
	const { avery, seed, call, brief, saying, offSystem, rows } =
		await scenario(t);
	await seed(
		`insert into party_role (party_id, role) values ('${avery}', 'client')`,
	);
	await call(avery, "2026-12-03 18:00Z");
	assert.deepEqual(await saying(avery), ["thank", "check_in"]);
	const [status, body] = await offSystem(avery, true);
	assert.equal(status, 200, JSON.stringify(body));
	const off = await brief(avery);
	assert.equal(off.brief.off_system, true);
	assert.deepEqual(await saying(avery), ["thank"]);
	assert.doesNotMatch(JSON.stringify(off.brief), /contact/i);
	assert.equal(off.off_system_version, body.version);
	assert.deepEqual(await rows("select id from next_step"), []);

	assert.equal((await offSystem(avery, false))[0], 200);
	assert.deepEqual(await saying(avery), ["thank", "check_in"]);
	assert.deepEqual(await rows("select id from next_step"), []);
});

test("only a vendor can be off the system", async (t) => {
	const { party, brief, offSystem, rows } = await scenario(t);
	const client = await party("Dr. Vega", "client");
	assert.equal((await brief(client)).off_system_version, null);
	const [status, body] = await offSystem(client, true);
	assert.deepEqual([status, body.error], [400, "context_mismatch"]);
	assert.deepEqual(
		await rows("select party_id from party_role where off_system"),
		[],
	);
});

test("outcome evidence says who recorded what, and when", async (t) => {
	const { avery, party, seed, thanked, outcome, brief, told } =
		await scenario(t);
	const [blake, casey] = [await party("Blake"), await party("Casey")];
	await outcome(avery, thanked, { happened_on: "2026-12-20" });
	await outcome(
		avery,
		{ kind: "interested", about_party_id: blake },
		{ happened_on: "2026-12-21" },
		"dell",
	);
	await seed(`begin; set local engine.user_id = ''; set local engine.job = 'old_system';
		insert into referral_outcome (party_id, kind, about_party_id, happened_on)
			values ('${avery}', 'not_now', '${casey}', '2026-12-22'); commit`);
	const { outcomes } = await brief(avery);
	const shown = [];
	for (const { id } of outcomes) {
		const [status, body] = await told(id);
		assert.equal(status, 200);
		const { id: evidenceId, ...rest } = evidence.parse(body);
		assert.equal(evidenceId, `outcome:${id}`);
		shown.push(rest);
	}
	const recorded = {
		precision: "day",
		trust: "recorded",
		disagreement: null,
		corrections: [],
	};
	assert.deepEqual(shown, [
		{
			...recorded,
			sentence: "Avery answered “Not now” about Casey.",
			on: "2026-12-22",
			partner: null,
			provenance: "A system job recorded this answer.",
		},
		{
			...recorded,
			sentence: "Avery answered “Interested” about Blake.",
			on: "2026-12-21",
			partner: "dell",
			provenance: "Dell recorded this answer.",
		},
		{
			...recorded,
			sentence: "Avery was thanked when Example Office opened.",
			on: "2026-12-20",
			partner: "joe",
			provenance: "Joe recorded this answer.",
		},
	]);
	assert.equal((await told(randomUUID()))[0], 404);
});
