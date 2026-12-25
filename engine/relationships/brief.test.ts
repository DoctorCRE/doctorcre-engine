import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Refusal } from "../answer.ts";
import { briefScenario, partners } from "./brief.test-support.ts";

const tomorrow = "(now() at time zone 'America/Chicago')::date + 1";

test("five things to say become three lines, one of each kind", async (t) => {
	const s = await briefScenario(t);
	const avery = await s.party("Avery", "vendor");
	const earlier = await s.referral(avery, { name: "Earlier Office" });
	const closed = await s.referral(avery, {
		name: "Closed Office",
		ended: { phase: "closed", on: "2026-11-20" },
	});
	const [blake, casey] = [await s.party("Blake"), await s.party("Casey")];
	await s.introduction(avery, blake, { on: "2026-05-01" });
	const offered = await s.offer(avery, casey, "2026-10-01");
	await s.call(avery, "2026-08-02 18:00Z");
	const contact = await s.call(avery, "2026-12-04 03:00Z");

	const { brief } = await s.brief(avery);
	assert.equal(brief.off_system, false);
	assert.deepEqual(
		brief.lines.map(({ kind, text, chips }) => ({ kind, text, chips })),
		[
			{
				kind: "thank",
				text: "Thank Avery for Closed Office. It closed on Nov 20, 2026.",
				chips: [
					{
						label: "Thanked",
						outcome: {
							kind: "thanked",
							deal_id: closed.deal,
							milestone: "closed",
						},
					},
				],
			},
			{
				kind: "reply",
				text: "Avery offered to introduce us to Casey. Ask where things stand.",
				chips: [
					{
						label: "Interested",
						outcome: { kind: "interested", about_party_id: casey },
					},
					{
						label: "Not now",
						outcome: { kind: "not_now", about_party_id: casey },
					},
				],
			},
			{
				kind: "check_in",
				text: "Check in with Avery. Last shared contact was Dec 3, 2026.",
				chips: [],
			},
		],
	);
	assert.partialDeepStrictEqual(
		brief.lines.map(({ fact }) => fact),
		[
			{
				id: `origin:${closed.deal}`,
				text: "Avery referred Dr. Tran.",
				trust: "recorded",
				partner: "joe",
			},
			{ id: `link:${offered}`, on: "2026-10-01", trust: "offered" },
			{ id: `contact:${contact}`, on: "2026-12-03", trust: "observed" },
		],
	);
	assert.deepEqual(await s.brief(avery, "dell"), await s.brief(avery, "joe"));

	const said = [];
	for (let left = 3; left > 0; left--) {
		const [thank] = (await s.brief(avery)).brief.lines;
		assert.equal(thank?.kind, "thank");
		const outcome = thank.chips[0]?.outcome;
		assert.equal(outcome?.kind, "thanked");
		said.push([outcome.deal_id, outcome.milestone]);
		assert.equal((await s.outcome(avery, outcome))[0], 200);
	}
	const tied = [
		[closed.deal, "opened"],
		[earlier.deal, "opened"],
	].sort();
	assert.deepEqual(said, [[closed.deal, "closed"], ...tied]);
	assert.deepEqual(await s.saying(avery), ["reply", "check_in"]);
});

test("only a current, dated, credited milestone earns thanks", async (t) => {
	const s = await briefScenario(t);
	const avery = await s.party("Avery", "vendor");
	const { deal, client } = await s.referral(avery, {
		ended: { phase: "dead", on: "2026-11-20" },
	});
	const thanksFor = async () =>
		(await s.brief(avery)).brief.lines
			.filter(({ kind }) => kind === "thank")
			.map(({ text }) => text);
	await s.referral(avery, {
		name: "Future Office",
		opened: "2026-03-01",
		ended: { phase: "closed", on: "2999-01-01" },
	});
	assert.deepEqual(await thanksFor(), [
		"Thank Avery for Example Office. It opened on Mar 2, 2026.",
	]);

	await s.seed(
		`update deal_origin set kind = 'direct', source_party_id = null where deal_id = '${deal}'`,
	);
	const other = ["Thank Avery for Future Office. It opened on Mar 1, 2026."];
	assert.deepEqual(await thanksFor(), other);
	await s.seed(
		`update deal_origin set kind = 'referred', source_party_id = '${avery}' where deal_id = '${deal}'`,
	);
	assert.notDeepEqual(await thanksFor(), other);
	const next = await s.party("Next Client", "client");
	await s.seed(`update deal_party set party_id = '${next}'
		where deal_id = '${deal}' and party_id = '${client}' and role = 'client'`);
	assert.deepEqual(await thanksFor(), other);
});

test("a reply waits on the newest introduction or offer without an answer", async (t) => {
	const s = await briefScenario(t);
	const avery = await s.party("Avery", "vendor");
	const parties = async (...names: string[]) =>
		Promise.all(names.map((name) => s.party(name, "vendor")));
	const [
		blake = "",
		casey = "",
		drew = "",
		emery = "",
		finley = "",
		gray = "",
	] = await parties("Blake", "Casey", "Drew", "Emery", "Finley", "Gray");
	const undated = await s.introduction(avery, blake);
	await s.introduction(casey, avery, { on: "2026-06-01", by: "team" });
	await s.introduction(avery, drew, { on: "2026-07-01" });

	await s.introduction(emery, avery, { on: "2026-08-01" });
	const ended = await s.offer(avery, finley, "2026-08-02");
	const early = await s.offer(avery, gray, null);
	await s.introduction(avery, gray, { on: "2999-01-01" });
	await s.outcome(casey, { kind: "interested", about_party_id: drew });
	await s.seed(`update party_link set ended_on = '2026-08-03' where id = '${ended}';
		update party_link set started_on = ${tomorrow} where id = '${early}'`);

	const asked: string[] = [];
	for (;;) {
		const line = (await s.brief(avery)).brief.lines.find(
			({ kind }) => kind === "reply",
		);
		if (!line) break;
		asked.push(line.text);
		const outcome = line.chips.at(asked.length % 2)?.outcome;
		assert.ok(outcome);
		assert.equal((await s.outcome(avery, outcome))[0], 200);
		if (asked.length === 3)
			assert.partialDeepStrictEqual(line.fact, {
				id: `introduction:${undated}`,
				on: null,
				precision: "unknown",
				trust: "recorded",
				partner: "joe",
			});
	}
	assert.deepEqual(asked, [
		"Avery introduced Drew to us. Ask where things stand.",
		"Dell introduced Avery and Casey. Ask where things stand.",
		"Avery introduced Blake to us. Ask where things stand.",
	]);
});

test("an offer already asked about waits for the ask, not the brief", async (t) => {
	const s = await briefScenario(t);
	const [avery, blake] = [
		await s.party("Avery", "vendor"),
		await s.party("Blake"),
	];
	await s.offer(avery, blake, "2026-10-01");
	await s.offer(avery, await s.party("Casey"), "2026-09-01");
	const about = async () =>
		(await s.brief(avery)).brief.lines.map(({ text }) => text)[0];
	assert.match((await about()) ?? "", /Blake/);
	const step = randomUUID();
	await s.seed(`insert into next_step (id, party_id, owner_party_id, what, due_on)
			values ('${step}', '${avery}', '${partners.joe}', 'Example ask', '2026-12-24');
		insert into connector_ask (connector_party_id, target_party_id, requested_by_user_id, assigned_to_user_id, basis, next_step_id)
			values ('${avery}', '${blake}', '${partners.joe}', '${partners.joe}', 'offer', '${step}')`);
	assert.match((await about()) ?? "", /Casey/);
	await s.seed(
		"update connector_ask set response = 'step_closed', answered_at = now()",
	);
	assert.match((await about()) ?? "", /Blake/);
});

test("a check-in without a contact says so and never guesses from silence", async (t) => {
	const s = await briefScenario(t);
	const avery = await s.party("Avery", "vendor");
	assert.deepEqual(await s.saying(avery), []);
	const { deal } = await s.referral(avery);
	const checkIn = (await s.brief(avery)).brief.lines.at(-1);
	assert.equal(
		checkIn?.text,
		"Check in with Avery. No shared contact on record.",
	);
	assert.equal(checkIn.fact.id, `origin:${deal}`);
});

test("saved outcomes read newest first, and a missing party is not found", async (t) => {
	const s = await briefScenario(t);
	const avery = await s.party("Avery", "vendor");
	const blake = await s.party("Blake");
	const { deal } = await s.referral(avery);
	const thanked = { kind: "thanked", deal_id: deal, milestone: "opened" };
	const reply = { kind: "interested", about_party_id: blake };
	await s.outcome(avery, thanked, { happened_on: "2026-12-20" });
	await s.outcome(avery, reply, { happened_on: "2026-12-22" }, "dell");
	const { outcomes } = await s.brief(avery);
	assert.deepEqual(
		outcomes.map(({ id: _, ...outcome }) => outcome),
		[
			{
				kind: "interested",
				about: { id: blake, name: "Blake" },
				happened_on: "2026-12-22",
				partner: "dell",
			},
			{
				kind: "thanked",
				deal: { id: deal, name: "Example Office" },
				milestone: "opened",
				happened_on: "2026-12-20",
				partner: "joe",
			},
		],
	);
	const missing = await s.read(randomUUID());
	assert.ok(missing instanceof Refusal);
	assert.deepEqual([missing.status, missing.error], [404, "not_found"]);
});
