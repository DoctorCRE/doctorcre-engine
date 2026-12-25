import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { nextPartnerRead } from "../next-connection.ts";
import { readSharedNextNetwork } from "./next-network.ts";
import {
	beforeQuote,
	body,
	client,
	deal,
	introductionMail,
	joe,
	lender,
	officeDay,
	quote,
} from "./review.test-support.ts";

const { db, setup, cleanup, save, file, judge, readerUrl } = introductionMail();
const reviews = "relationships/mail-introductions";

before(setup);
after(cleanup);

test("either partner reviews an introduction filed from either mailbox and concurrent copies confirm it once", async () => {
	const first = await file("joe", body);
	const secondQuote = "Connecting you with Avery Reed.";
	const second = await file(
		"dell",
		`${beforeQuote}${secondQuote}\nA second mailbox copy.`,
		{ day: "2026-11-03", phrase: secondQuote },
	);
	const read = (user: "joe" | "dell", record = `party:${lender}`) =>
		save({ user }, `${reviews}?record=${record}`, {}, "GET");
	const [foreignStatus, foreignAnswer] = await judge("dell", first);
	assert.equal(foreignStatus, 404);
	assert.equal(foreignAnswer.error, "not_found");
	assert.deepEqual(await judge("joe", first), [200, { found: true }]);
	const [status, answer] = await read("joe", `deal:${deal}`);
	assert.equal(status, 200);
	assert.ok(Array.isArray(answer.suggestions));
	assert.equal(answer.suggestions.length, 1);
	const suggestion = answer.suggestions[0];
	assert.deepEqual(suggestion, {
		id: suggestion.id,
		version: suggestion.version,
		maker: "Joe",
		direction: "team",
		date: officeDay,
		deal: "Example Suite",
		quote,
		from: "Norah Example",
		to: "Avery Reed",
		recipients: ["Norah Example", "Avery Reed"],
	});
	assert.deepEqual(await read("dell"), [200, answer]);
	const confirm = (
		user: "joe" | "dell",
		row: { id: string; version: string },
		key = randomUUID(),
	) =>
		save({ user }, `${reviews}/${row.id}/confirm`, {
			version: row.version,
			idempotency_key: key,
		});
	assert.equal((await confirm("dell", { ...suggestion, id: joe }))[0], 404);
	assert.equal(
		(await confirm("joe", { ...suggestion, version: "0".repeat(64) }))[0],
		409,
	);
	assert.equal(
		(
			await db.query(
				"select 1 from introduction where confirmed and made_by = 'team'",
			)
		).rowCount,
		0,
	);
	assert.deepEqual(await judge("dell", second), [200, { found: true }]);
	const [, both] = await read("dell");
	assert.deepEqual(await read("joe"), [200, both]);
	assert.ok(Array.isArray(both.suggestions));
	assert.deepEqual(
		both.suggestions.map((found) => found.quote),
		[secondQuote, quote],
	);
	const [fromDell] = both.suggestions;
	const key = randomUUID();
	const [[joeStatus, accepted], [dellStatus, alsoAccepted]] = await Promise.all(
		[confirm("joe", fromDell, key), confirm("dell", suggestion)],
	);
	assert.equal(joeStatus, 200);
	assert.equal(dellStatus, 200);
	assert.equal(accepted.introduction_id, alsoAccepted.introduction_id);
	assert.deepEqual(await confirm("joe", fromDell, key), [
		200,
		{ ...accepted, replayed: true },
	]);
	assert.equal(
		(
			await db.query(
				"select 1 from introduction where confirmed and made_by = 'team' and note is null and source_job_id is not null",
			)
		).rowCount,
		1,
	);
	assert.deepEqual(await read("joe"), [200, { suggestions: [] }]);
	assert.deepEqual(await read("dell"), [200, { suggestions: [] }]);
	const graph = await nextPartnerRead(readerUrl, "dell", readSharedNextNetwork);
	assert.ok(
		graph.edges.some(
			(edge) =>
				edge.id === `introduction:${accepted.introduction_id}` &&
				edge.kind === "introduced",
		),
	);
	assert.ok(!JSON.stringify(graph).includes(quote));
	assert.ok(!JSON.stringify(graph).includes(secondQuote));
});

test("co-recipients, forward history, unfiled mail, and names absent from the recipients add nothing", async () => {
	const reply = `Thanks, both.\n\n-----Original Message-----\n${quote}`;
	const cases = {
		copied: await file("joe", `${beforeQuote}Avery Reed.`, {
			phrase: "Avery Reed.",
		}),
		history: await file("joe", "Hello 👋", { history: quote }),
		"below the reply marker": {
			...(await file("joe", reply, { history: "" })),
			start: reply.indexOf(quote),
			end: reply.length,
		},
		unfiled: await file("joe", `${body}\nUnfiled example.`, { filed: false }),
		absent: await file("joe", `${body}\nMissing recipient example.`, {
			recipients: ["client", "dell"],
		}),
	};
	for (const [scenario, proof] of Object.entries(cases)) {
		assert.deepEqual(
			await judge("joe", proof),
			[200, { found: false }],
			scenario,
		);
	}
	assert.equal(
		(
			await db.query(
				"select 1 from doc_judgment_job where kind = 'introduction' and state = 'answered' and activity_id = any($1)",
				[Object.values(cases).map(({ activity_id }) => activity_id)],
			)
		).rowCount,
		0,
	);
});

test("a client introduces their lender to a partner and a lender can send the introduction the other way", async () => {
	const vendorQuote = "I’m connecting you with Norah Example.";
	const sources = [
		await file("joe", body, {
			sentBy: "client",
			recipients: ["joe", "lender"],
			day: "2026-11-04",
		}),
		await file("joe", beforeQuote + vendorQuote, {
			sentBy: "lender",
			recipients: ["joe", "client"],
			phrase: vendorQuote,
			day: "2026-11-05",
		}),
	];
	for (const source of sources) {
		assert.deepEqual(await judge("joe", source), [200, { found: true }]);
	}
	const [status, answer] = await save(
		{ user: "joe" },
		`${reviews}?record=deal:${deal}`,
		{},
		"GET",
	);
	assert.equal(status, 200);
	assert.ok(Array.isArray(answer.suggestions));
	const directions = answer.suggestions.filter(
		({ direction }) => direction !== "team",
	);
	assert.deepEqual(
		directions.map(({ direction, maker, from, to }) => [
			direction,
			maker,
			from,
			to,
		]),
		[
			["vendor", "Avery Reed", "Avery Reed", "Norah Example"],
			["client", "Norah Example", "Norah Example", "Avery Reed"],
		],
	);
	for (const { id, version } of directions)
		assert.equal(
			(
				await save({ user: "joe" }, `${reviews}/${id}/confirm`, {
					version,
					idempotency_key: randomUUID(),
				})
			)[0],
			200,
		);
	const recorded = await db.query(
		"select made_by, maker_client_role from introduction where confirmed and made_by in ('client', 'vendor') order by made_by",
	);
	assert.deepEqual(recorded.rows, [
		{ made_by: "client", maker_client_role: "client" },
		{ made_by: "vendor", maker_client_role: null },
	]);
});

test("a dismissed introduction is no longer offered on a record or confirmed there", async () => {
	const path = `${reviews}?record=deal:${deal}`;
	// Another thread, so no introduction recorded above answers this one.
	const source = await file("dell", body, {
		day: "2026-11-09",
		conversation: "another-example-thread",
	});
	assert.deepEqual(await judge("dell", source), [200, { found: true }]);
	const [, answer] = await save({ user: "joe" }, path, {}, "GET");
	assert.ok(Array.isArray(answer.suggestions));
	assert.equal(answer.suggestions.length, 1);
	const [{ id, version }] = answer.suggestions;
	await db.query(
		`with partner as (select set_config('engine.user_id', '${joe}', false))
		insert into introduction_dismissal (activity_id, vendor_id, introduced_party_id, made_by)
		select $1, $2, $3, 'team' from partner`,
		[source.activity_id, lender, client],
	);
	assert.deepEqual(await save({ user: "joe" }, path, {}, "GET"), [
		200,
		{ suggestions: [] },
	]);
	const [status, refusal] = await save(
		{ user: "joe" },
		`${reviews}/${id}/confirm`,
		{ version, idempotency_key: randomUUID() },
	);
	assert.deepEqual([status, refusal.error], [409, "version_conflict"]);
});
