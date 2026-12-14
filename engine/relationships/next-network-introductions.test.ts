import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { sql } from "kysely";
import { mailRevision } from "../activity/mail-task.ts";
import { nextTransaction } from "../next-connection.ts";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, save, request, writerUrl } = doorTest();
const [joe, dell, client] = Array.from({ length: 3 }, randomUUID);
const lender = "12345678-1234-c123-1234-123456789001";
const deal = "12345678-1234-c123-1234-123456789002";
const address = {
	joe: "joe@example.test",
	dell: "dell@example.test",
	client: "norah@example.test",
	lender: "avery@example.test",
};
const quote = "Looping in my lender  Avery Reed.";
const beforeQuote = "Hello 👋\n";
const body = `${beforeQuote}${quote}\nPlease compare notes.`;
const officeDay = "2026-11-02";
const reviews = "relationships/mail-introductions";
const job = (for_user: string) => ({ job: "mail_capture", for_user });

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug, label) values ('vendor', 'Vendor'), ('client', 'Client');
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Joe Example'), ('${dell}', 'person', 'Dell Example'),
			('${lender}', 'person', 'Avery Reed'), ('${client}', 'person', 'Norah Example');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into party_email (party_id, address, label) values
			('${joe}', '${address.joe}', 'work'), ('${dell}', '${address.dell}', 'work'),
			('${lender}', '${address.lender}', 'work'), ('${client}', '${address.client}', 'work');
		insert into how_found (slug, label) values ('inbound', 'Inbound') on conflict do nothing;
		update party set how_found = 'inbound' where id = '${client}';
		insert into party_role (party_id, role) values ('${lender}', 'vendor'), ('${client}', 'client');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Suite', '${joe}');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${client}', 'client');
		commit;`);
});
after(cleanup);

async function file(
	owner: "joe" | "dell",
	text: string,
	options: {
		sentBy?: keyof typeof address;
		filed?: boolean;
		history?: string;
		recipients?: (keyof typeof address)[];
		day?: string;
		phrase?: string;
	} = {},
) {
	const {
		sentBy = "joe",
		filed = true,
		history,
		recipients = ["client", "lender"],
		day = officeDay,
		phrase = quote,
	} = options;
	const [status, answer] = await save(job(owner), "activities", {
		idempotency_key: randomUUID(),
		kind: "email",
		happened_at: `${day}T19:00:00.000Z`,
		about: [filed ? { deal_id: deal } : { party_id: client }],
		email: {
			message_id: randomUUID(),
			conversation_id: "example-suite-thread",
			sender: address[sentBy],
			subject: "Example financing",
			body: history === undefined ? text : `${text}\n\n${history}`,
			...(history !== undefined && { authored: text, history }),
			recipients: recipients.map((who, i) => ({
				address: address[who],
				kind: i === 0 ? "to" : "cc",
			})),
		},
	});
	assert.equal(status, 201, JSON.stringify(answer));
	assert.ok(typeof answer.activity_id === "string");
	const activity = answer.activity_id;
	if (!filed) {
		await db.query("begin");
		await db.query("select set_config('engine.user_id', $1, true)", [joe]);
		await db.query(
			"delete from activity_about where activity_id = $1 and deal_id is not null",
			[activity],
		);
		await db.query("commit");
	}
	const revision = await nextTransaction(
		writerUrl,
		"job",
		async (tx) =>
			(
				await sql<{
					revision: string;
				}>`select ${mailRevision(sql.val(activity), sql.val(owner === "joe" ? joe : dell))} as revision`.execute(
					tx,
				)
			).rows[0]?.revision,
	);
	assert.ok(revision);
	const start = beforeQuote.length + (history === undefined ? 0 : 1);
	return {
		activity_id: activity,
		revision,
		start,
		end: start + phrase.length,
	};
}

test("only the mailbox holder can review a filed introduction and concurrent copies confirm it once", async () => {
	const first = await file("joe", body);
	const secondQuote = "Connecting you with Avery Reed.";
	const second = await file(
		"dell",
		`${beforeQuote}${secondQuote}\nA second mailbox copy.`,
		{ day: "2026-11-03", phrase: secondQuote },
	);
	const read = (user: "joe" | "dell", record = `party:${lender}`) =>
		save({ user }, `${reviews}?record=${record}`, {}, "GET");
	const queue = (
		owner: "joe" | "dell",
		proof: Awaited<ReturnType<typeof file>>,
	) =>
		save(job(owner), "mail-introductions", {
			...proof,
			idempotency_key: randomUUID(),
		});
	const [foreignStatus, foreignAnswer] = await queue("dell", first);
	assert.equal(foreignStatus, 404);
	assert.equal(foreignAnswer.error, "not_found");
	assert.deepEqual(await queue("joe", first), [200, { found: true }]);
	assert.deepEqual(await read("dell"), [200, { suggestions: [] }]);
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
	const confirm = (
		user: "joe" | "dell",
		row: { id: string; version: string },
		key = randomUUID(),
	) =>
		save({ user }, `${reviews}/${row.id}/confirm`, {
			version: row.version,
			idempotency_key: key,
		});
	assert.equal((await confirm("dell", suggestion))[0], 404);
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
	assert.deepEqual(await queue("dell", second), [200, { found: true }]);
	const [, dellAnswer] = await read("dell");
	assert.ok(Array.isArray(dellAnswer.suggestions));
	assert.equal(dellAnswer.suggestions.length, 1);
	assert.notEqual(dellAnswer.suggestions[0].id, suggestion.id);
	assert.equal(dellAnswer.suggestions[0].quote, secondQuote);
	const key = randomUUID();
	const [[joeStatus, accepted], [dellStatus, alsoAccepted]] = await Promise.all(
		[
			confirm("joe", suggestion, key),
			confirm("dell", dellAnswer.suggestions[0]),
		],
	);
	assert.equal(joeStatus, 200);
	assert.equal(dellStatus, 200);
	assert.equal(accepted.introduction_id, alsoAccepted.introduction_id);
	assert.deepEqual(await confirm("joe", suggestion, key), [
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
	const network = await request(
		{ user: "dell" },
		"relationships?contract=relationship-network.v1",
		{},
		{ RELATIONSHIPS_READ_SCHEMA: "next" },
	);
	assert.equal(network.status, 200);
	const graph = await network.json();
	assert.ok(
		graph &&
			typeof graph === "object" &&
			"edges" in graph &&
			Array.isArray(graph.edges),
	);
	assert.ok(
		graph.edges.some(
			(edge: { id: string; kind: string }) =>
				edge.id === `introduction:${accepted.introduction_id}` &&
				edge.kind === "introduced",
		),
	);
	assert.ok(!JSON.stringify(graph).includes(quote));
	assert.ok(!JSON.stringify(graph).includes(secondQuote));
});

test("co-recipients, forward history, unfiled mail, and names absent from the recipients add nothing", async () => {
	const cases = {
		copied: await file("joe", `${beforeQuote}Avery Reed.`, {
			phrase: "Avery Reed.",
		}),
		history: await file("joe", "Hello 👋", { history: quote }),
		unfiled: await file("joe", `${body}\nUnfiled example.`, { filed: false }),
		absent: await file("joe", `${body}\nMissing recipient example.`, {
			recipients: ["client", "dell"],
		}),
	};
	for (const [scenario, proof] of Object.entries(cases)) {
		assert.deepEqual(
			await save(job("joe"), "mail-introductions", {
				...proof,
				idempotency_key: randomUUID(),
			}),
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
		assert.deepEqual(
			await save(job("joe"), "mail-introductions", {
				...source,
				idempotency_key: randomUUID(),
			}),
			[200, { found: true }],
		);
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
