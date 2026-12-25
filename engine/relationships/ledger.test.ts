import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, mock, test } from "node:test";
import type { Transaction } from "kysely";
import { z } from "zod";
import { decisionOf } from "../../shared/relationships-core.ts";
import {
	type RefBody,
	type RefBookQuery,
	refBody,
	refBook,
	type SourceKind,
} from "../../shared/relationships-ref.ts";
import { Refusal } from "../answer.ts";
import { askers } from "../compare/ask.ts";
import { StopRun } from "../compare/run.ts";
import { nextPartnerRead } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { doorTest } from "../test-door.ts";
import { readRefBook, readRefDecision } from "./ledger.ts";
import { readOriginCounts } from "./origin.ts";

const { db, setup, cleanup, readerUrl, request } = doorTest();
const [joe, dell] = [randomUUID(), randomUUID()];
const version = "0".repeat(64);
type Call = Pick<
	RefBody,
	"brief" | "outcomes" | "outcome_version" | "off_system_version"
>;
const quietCall: Call = {
	brief: { lines: [], off_system: false },
	outcomes: [],
	outcome_version: version,
	off_system_version: version,
};

async function as(setting: string, statements: string) {
	await db.query("begin");
	try {
		await db.query(`set local engine.${setting}; ${statements}`);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}
const seed = (statements: string) => as("job = 'old_system'", statements);

before(async () => {
	await setup();
	await seed(`
		insert into role (slug, label) values ('client', 'Client'), ('vendor', 'Vendor'), ('lead', 'Lead');
		insert into role (slug, label, category_of) values ('lender', 'Lender', 'vendor'), ('attorney', 'Attorney', 'vendor');
		insert into stage values ('lead', 'new', 'New');
		insert into how_found values ('referral', 'Referral');
		insert into phase (slug, label) values ('research', 'Research');
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Joe'), ('${dell}', 'person', 'Example Dell');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true)`);
	// The Central day is still 2026-12-24.
	mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-25T04:00Z") });
});
after(async () => {
	mock.timers.reset();
	await cleanup();
});
beforeEach(() =>
	seed(`
		delete from deal_service_offer; delete from deal_service_answer; delete from deal_origin;
		delete from introduction; delete from deal_phase_change; delete from deal_party; delete from deal;
		delete from activity_about; delete from email_mailbox; delete from email_recipient; delete from email;
		delete from activity; delete from party_email; delete from party_company;
		update party set referred_by_party_id = null;
		delete from client; delete from party_role`),
);

type Role = { role: SourceKind; owner?: string; level?: number; off?: boolean };
async function party(name: string, ...roles: Role[]) {
	const id = randomUUID();
	await seed(`
		insert into party (id, kind, name, how_found) values ('${id}', 'person', '${name}', 'referral');
		${roles
			.map(
				({ role, owner, level, off = false }) => `
			insert into party_role (party_id, role, stage, owner_user_id, relationship_level, off_system)
				values ('${id}', '${role}', ${role === "lead" ? "'new'" : "null"}, ${owner ? `'${owner}'` : "null"}, ${level ?? "null"}, ${off});`,
			)
			.join("")}`);
	return id;
}
const vendor = (name: string, given: Omit<Role, "role"> = {}) =>
	party(name, { role: "vendor", ...given });
const client = (name: string) => party(name, { role: "client" });

async function firmOf(person: string, name: string, ended = false) {
	await seed(`
		with firm as (insert into party (kind, name) values ('company', '${name}') returning id)
		insert into party_company (person_id, company_id, started_on, ended_on)
			select '${person}', id, '2020-01-01', ${ended ? "'2021-01-01'" : "null"} from firm`);
}

let opened = 0;
async function deal(clientId: string, at: string) {
	const id = randomUUID();
	opened += 1;
	await seed(`
		insert into deal (id, name, owner_user_id, created_at) values ('${id}', 'Example Deal ${opened}', '${joe}', '${at}');
		insert into deal_party (deal_id, party_id, role) values ('${id}', '${clientId}', 'client')`);
	return id;
}
async function introduce(
	deal_id: string,
	source: string,
	introduced: string,
	on: string | null,
) {
	const id = randomUUID();
	await seed(`insert into introduction (id, vendor_id, made_by, introduced_party_id, introduced_on, deal_id)
		values ('${id}', '${source}', 'vendor', '${introduced}', ${on ? `'${on}'` : "null"}, '${deal_id}')`);
	return id;
}
const credit = (
	deal_id: string,
	clientId: string,
	source: string,
	introduction?: string,
) =>
	seed(`insert into deal_origin (deal_id, kind, client_party_id, source_party_id, introduction_id)
		values ('${deal_id}', 'referred', '${clientId}', '${source}', ${introduction ? `'${introduction}'` : "null"})`);
async function referred(source: string, clientId: string, at: string) {
	const id = await deal(clientId, at);
	await credit(id, clientId, source);
	return id;
}

const wantsNames = (deal_id: string, clientId: string, service = "lender") =>
	seed(`insert into deal_service_answer (deal_id, service, client_party_id, answer, answered_on)
		values ('${deal_id}', '${service}', '${clientId}', 'wants_names', '2026-01-05')`);
const offer = (
	deal_id: string,
	clientId: string,
	provider: string,
	on: string,
	service = "lender",
) =>
	seed(`with offer as (
			insert into deal_service_offer (deal_id, service, client_party_id, offered_by_user_id, offered_on)
			values ('${deal_id}', '${service}', '${clientId}', '${joe}', '${on}') returning id
		)
		insert into deal_service_offer_name (offer_id, provider_party_id, position) select id, '${provider}', 1 from offer`);
const choose = (
	deal_id: string,
	provider: string,
	{ answer = "wants_names", service = "lender" } = {},
) =>
	seed(`
		insert into deal_party (deal_id, party_id, role) values ('${deal_id}', '${provider}', '${service}');
		update deal_service_answer set provider_party_id = '${provider}', answer = '${answer}'
			where deal_id = '${deal_id}' and service = '${service}'`);

async function met(person: string, happened_at: string) {
	const id = randomUUID();
	await as(
		`user_id = '${dell}'`,
		`
		insert into activity (id, kind, happened_at) values ('${id}', 'meeting', '${happened_at}');
		insert into activity_about (activity_id, party_id) values ('${id}', '${person}')`,
	);
}

const read = <T>(run: (tx: Transaction<DB>) => Promise<T>) =>
	nextPartnerRead(readerUrl, "joe", run);
async function book(query: Omit<RefBookQuery, "view" | "mode"> = {}) {
	const answer = await read((tx) =>
		readRefBook(tx, { view: "ref", mode: "sources", ...query }),
	);
	assert.ok(!(answer instanceof Refusal));
	return refBook.parse(answer);
}
type Book = Awaited<ReturnType<typeof book>>;
const rowsOf = ({ groups }: Book) => groups.flatMap(({ rows }) => rows);
const names = (answer: Book) => rowsOf(answer).map(({ party }) => party.name);
async function rowOf(id: string) {
	const row = rowsOf(await book()).find(({ party }) => party.id === id);
	assert.ok(row);
	return row;
}
async function decide(
	id: string,
	{
		context = "vendor",
		call = quietCall,
	}: { context?: SourceKind; call?: Call } = {},
) {
	const answer = await read((tx) =>
		readRefDecision(tx, { kind: "party", id, context }, async () => call),
	);
	assert.ok(!(answer instanceof Refusal));
	return decisionOf(refBody).parse(answer);
}
const marked = ({ body }: Awaited<ReturnType<typeof decide>>) =>
	Object.fromEntries(
		body.strip
			.filter(({ marks }) => marks.length)
			.map(({ month, marks }) => [month, marks]),
	);

test("the strip covers January 2025 to December 2026 and stays in the Central month", async () => {
	const { body } = await decide(await vendor("Avery"));
	assert.deepEqual(
		[body.strip.length, body.strip[0], body.strip.at(-1)],
		[
			24,
			{
				month: "2025-01",
				marks: [],
				summary: "January 2025: nothing on record.",
			},
			{
				month: "2026-12",
				marks: [],
				summary: "December 2026: nothing on record.",
			},
		],
	);
	mock.timers.setTime(Date.parse("2027-01-01T05:59Z"));
	assert.equal(
		(await decide(body.source.id)).body.strip.at(-1)?.month,
		"2026-12",
	);
	mock.timers.setTime(Date.parse("2027-01-01T06:00Z"));
	assert.equal(
		(await decide(body.source.id)).body.strip.at(-1)?.month,
		"2027-01",
	);
	mock.timers.setTime(Date.parse("2026-12-25T04:00Z"));
});

test("each kind marks a month once, in the month it happened", async () => {
	const avery = await vendor("Avery");
	const practice = await client("Example Practice");
	await referred(avery, practice, "2026-03-02T18:00Z");
	const second = await referred(avery, practice, "2026-03-20T18:00Z");
	// Still March in Central time.
	await met(avery, "2026-04-01T04:30Z");
	await met(avery, "2026-04-01T03:30Z");
	await met(avery, "2024-12-15T18:00Z");
	await wantsNames(second, practice);
	await offer(second, practice, avery, "2026-05-01");
	await offer(second, practice, avery, "2026-05-09");
	await choose(second, avery);
	const outcome = {
		id: randomUUID(),
		happened_on: "2026-06-03",
		partner: null,
	};
	const answer = await decide(avery, {
		call: {
			...quietCall,
			outcomes: [
				{
					...outcome,
					kind: "thanked",
					deal: { id: second, name: "Example Deal" },
					milestone: "opened",
				},
				{
					...outcome,
					kind: "not_now",
					about: { id: practice, name: "Example Practice" },
				},
			],
		},
	});
	assert.deepEqual(marked(answer), {
		"2026-03": ["referral", "contact"],
		"2026-05": ["offer"],
		"2026-06": ["outcome"],
	});
	const summary = (month: string) =>
		answer.body.strip.find((entry) => entry.month === month)?.summary;
	assert.equal(summary("2026-03"), "March 2026: 2 referrals and 2 contacts.");
	assert.equal(summary("2026-05"), "May 2026: 2 offers and 1 choice.");
	assert.equal(summary("2026-06"), "June 2026: 1 thank-you and 1 reply.");
});

test("mail to or from an address only they use counts as contact, as it does on their record", async () => {
	const [avery, blake] = [
		await vendor("Avery", { level: 1 }),
		await vendor("Blake", { level: 1 }),
	];
	const [sent, received, shared] = [randomUUID(), randomUUID(), randomUUID()];
	await seed(`
		insert into party_email (party_id, address, label) values
			('${avery}', 'avery@example.test', 'work'), ('${avery}', 'desk@example.test', 'work'),
			('${blake}', 'desk@example.test', 'work')`);
	await as(
		"job = 'mail_capture'",
		`insert into activity (id, kind, happened_at) values ('${sent}', 'email', '2026-02-03T18:00Z'),
			('${received}', 'email', '2026-04-05T18:00Z'), ('${shared}', 'email', '2026-06-07T18:00Z');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${sent}', '<one@example.test>', 'partner@example.test', 'Example', ''),
			('${received}', '<two@example.test>', 'avery@example.test', 'Example', ''),
			('${shared}', '<three@example.test>', 'desk@example.test', 'Example', '');
		insert into email_recipient (activity_id, position, address, kind) values ('${sent}', 0, 'avery@example.test', 'to');
		insert into email_mailbox (activity_id, user_id) select id, '${dell}' from activity`,
	);
	const answer = await decide(avery);
	assert.deepEqual(marked(answer), {
		"2026-02": ["contact"],
		"2026-04": ["contact"],
	});
	assert.partialDeepStrictEqual(answer.body.contact, {
		on: "2026-04-05",
		count: 2,
	});
	assert.equal((await rowOf(avery)).last_contact_on, "2026-04-05");
	assert.equal((await rowOf(blake)).last_contact_on, null);
});

test("a referral entered today is dated by its introduction, or by the deal's first phase", async () => {
	const avery = await vendor("Avery");
	const practice = await client("Example Practice");
	const cited = await deal(practice, "2026-12-24T18:00Z");
	await credit(
		cited,
		practice,
		avery,
		await introduce(cited, avery, practice, "2026-03-04"),
	);
	const uncited = await referred(avery, practice, "2026-12-24T18:00Z");
	await seed(
		`insert into deal_phase_change (deal_id, phase, happened_at) values ('${uncited}', 'research', '2026-08-01T03:00Z')`,
	);
	assert.deepEqual(marked(await decide(avery)), {
		"2026-03": ["referral"],
		"2026-07": ["referral"],
	});
	assert.equal((await rowOf(avery)).last_referral_on, "2026-07-31");
});

test("a name offered twice on one seat and then chosen is one offer and one choice", async () => {
	const avery = await vendor("Avery");
	const practice = await client("Example Practice");
	const purchase = await deal(practice, "2026-01-01");
	await wantsNames(purchase, practice);
	await offer(purchase, practice, avery, "2026-02-01");
	await offer(purchase, practice, avery, "2026-03-01");
	assert.partialDeepStrictEqual(await rowOf(avery), {
		counts: { offered: 1, chosen: 0 },
	});
	await choose(purchase, avery);
	const counts = { offered: 1, chosen: 1, referred: 0, to_confirm: 0 };
	assert.deepEqual((await rowOf(avery)).counts, counts);
	assert.deepEqual((await decide(avery)).body.source.counts, counts);

	await wantsNames(purchase, practice, "attorney");
	await offer(purchase, practice, avery, "2026-03-01", "attorney");
	assert.deepEqual((await rowOf(avery)).counts, { ...counts, offered: 2 });
});

test("only this client's choice from our names counts as chosen", async () => {
	const [avery, blake] = [await vendor("Avery"), await vendor("Blake")];
	const practice = await client("Example Practice");
	const [own, other, former] = [
		await deal(practice, "2026-01-01"),
		await deal(practice, "2026-01-02"),
		await deal(practice, "2026-01-03"),
	];
	for (const id of [own, other, former]) {
		await wantsNames(id, practice);
		await offer(id, practice, avery, "2026-02-01");
	}
	await choose(own, avery, { answer: "has_own" });
	await choose(other, blake);
	await choose(former, avery);
	await seed(`update deal_service_answer set client_party_id = '${await client("Example Successor")}'
		where deal_id = '${former}'`);
	const counts = { offered: 3, chosen: 0, referred: 0, to_confirm: 0 };
	assert.deepEqual((await rowOf(avery)).counts, counts);
	assert.deepEqual((await decide(avery)).body.source.counts, counts);
	assert.deepEqual(names(await book()), ["Avery"]);
});

test("referred and to confirm match the origin counts and skip a former client's answer", async () => {
	const avery = await vendor("Avery");
	const practice = await client("Example Practice");
	await referred(avery, practice, "2026-01-01");
	const moved = await referred(avery, practice, "2026-01-02");
	const introduced = await deal(practice, "2026-01-03");
	await introduce(introduced, avery, practice, "2026-01-03");
	await introduce(introduced, avery, await client("Example Clinic"), null);
	await seed(`update deal_party set party_id = '${await client("Example Successor")}'
		where deal_id = '${moved}' and role = 'client'`);
	const { counts } = await rowOf(avery);
	assert.deepEqual(counts, {
		offered: 0,
		chosen: 0,
		referred: 1,
		to_confirm: 1,
	});
	const origin = await read((tx) => readOriginCounts(tx, avery));
	assert.deepEqual(
		[counts.referred, counts.to_confirm],
		[origin.credited, origin.to_confirm],
	);
	const answer = await decide(avery);
	assert.deepEqual(answer.body.source.counts, counts);
	assert.equal(answer.headline, "Avery referred 1 deal");
	assert.equal(answer.reason, "1 deal to confirm. No contact on record.");
});

test("a lineage follows clients who refer others and links back to its source", async () => {
	const avery = await party("Avery", { role: "vendor" }, { role: "client" });
	const [x, y] = [await client("Example X"), await client("Example Y")];
	await referred(avery, x, "2026-01-01");
	await referred(x, y, "2026-02-01");
	await referred(y, avery, "2026-03-01");
	const { lineage, source } = (await decide(avery)).body;
	assert.equal(lineage.credited_deals, 3);
	assert.equal(source.counts.referred, 1);
	const [toX] = lineage.root.children;
	const [toY] = toX?.children ?? [];
	assert.deepEqual(
		[toX?.party.id, toY?.party.id, toY?.children],
		[
			x,
			y,
			[
				{
					party: { id: avery, name: "Avery" },
					repeated: true,
					deals: [],
					children: [],
				},
			],
		],
	);
});

test("the book lists people we have worked with or know, once, under one role", async () => {
	const tran = await party(
		"Tran",
		{ role: "lead" },
		{ role: "client" },
		{ role: "vendor" },
	);
	const casey = await party("Casey", { role: "lead" }, { role: "client" });
	const drew = await party("Drew", { role: "lead" });
	const practice = await client("Example Practice");
	for (const source of [tran, casey, drew])
		await referred(source, practice, "2026-01-01");
	await vendor("Building", { level: 1 });
	await vendor("Prospect", { level: 0 });
	await vendor("Stranger");
	await vendor("Texter", { off: true });
	const brought = await deal(practice, "2026-01-02");
	for (const [name, made_by, introducer, on] of [
		["Introducer", "vendor", "null", "null"],
		["Introduced", "team", `'${joe}'`, "null"],
		["Brought by a client", "client", "null", `'${brought}'`],
	])
		await seed(`insert into introduction (vendor_id, made_by, introduced_by_user_id, introduced_party_id, deal_id, maker_client_role)
			values ('${await vendor(name ?? "")}', '${made_by}', ${introducer}, '${practice}', ${on}, ${made_by === "client" ? "'client'" : "null"})`);

	const all = await book();
	assert.deepEqual(
		all.groups.map(({ kind, count, rows }) => [
			kind,
			count,
			rows.map(({ party }) => party.name),
		]),
		[
			["vendor", 5, ["Tran", "Building", "Introduced", "Introducer", "Texter"]],
			["client", 1, ["Casey"]],
			["lead", 1, ["Drew"]],
		],
	);
	assert.equal(all.total, 7);
	for (const [kind, expected] of [
		["client", ["Casey", "Tran"]],
		["lead", ["Casey", "Drew", "Tran"]],
	] as const) {
		const filtered = await book({ kind });
		assert.deepEqual(names(filtered), expected);
		assert.deepEqual(
			filtered.groups.map((group) => [group.kind, group.count]),
			[[kind, expected.length]],
		);
	}
});

test("a referrer who holds no party role is counted and listed under contacts", async () => {
	const avery = await party("Avery");
	const blake = await party("Blake");
	await party("Casey");
	const practice = await client("Example Practice");
	await referred(avery, practice, "2026-01-01");
	await deal(practice, "2026-01-02");
	await seed(
		`update party set referred_by_party_id = '${blake}' where id = '${practice}'`,
	);
	const include_contacts = "1";
	const listed = await book({ include_contacts });
	assert.deepEqual(
		listed.groups.map(({ kind, count, rows }) => [
			kind,
			count,
			rows.map(({ party, counts }) => [
				party.name,
				counts.referred,
				counts.to_confirm,
			]),
		]),
		[
			[
				"contact",
				2,
				[
					["Avery", 1, 0],
					["Blake", 0, 1],
				],
			],
		],
	);
	assert.equal(listed.total, 2);
	assert.deepEqual(await book({ kind: "contact", include_contacts }), listed);
	assert.deepEqual(
		(await book({ kind: "vendor", include_contacts })).groups,
		[],
	);
	const context = "contact";
	const { source, lineage } = (await decide(avery, { context })).body;
	assert.equal(source.counts.referred, 1);
	assert.equal(lineage.credited_deals, 1);
	const suggested = (await decide(blake, { context })).body.source;
	assert.equal(suggested.counts.to_confirm, 1);
});

/** The kinds an App released before contacts can read. It refuses the whole book over any other. */
const earlierKind = z.enum(["client", "vendor", "lead"]);
const earlierBook = refBook.extend({
	groups: z.array(
		z.object({
			kind: earlierKind,
			count: z.int(),
			rows: z.array(z.looseObject({ kind: earlierKind })),
		}),
	),
});

test("contacts are listed and counted only for an App that asks for them", async () => {
	const avery = await party("Avery");
	const blake = await vendor("Blake");
	const practice = await client("Example Practice");
	for (const source of [avery, blake])
		await referred(source, practice, "2026-01-01");
	const sources = async (more: string) => {
		const response = await request(
			{ user: "joe" },
			`relationships/book?view=ref&mode=sources${more}`,
			{ method: "GET" },
		);
		assert.equal(response.status, 200);
		return response.json();
	};
	const counted = ({ groups, total }: z.infer<typeof earlierBook> | Book) => [
		groups.map(({ kind, count, rows }) => [kind, count, rows.length]),
		total,
	];
	assert.deepEqual(counted(earlierBook.parse(await sources(""))), [
		[["vendor", 1, 1]],
		1,
	]);
	assert.deepEqual(
		counted(refBook.parse(await sources("&include_contacts=1"))),
		[
			[
				["vendor", 1, 1],
				["contact", 1, 1],
			],
			2,
		],
	);
});

test("the comparison reads the sources through its own door, and only with its token", async () => {
	const avery = await party("Avery");
	await referred(avery, await client("Example Practice"), "2026-01-01");
	const answers: Response[] = [];
	const comparison = (headers: Record<string, string>) =>
		askers(
			new URL("https://engine.example.test/compare/joe"),
			{ id: "made-up-id", secret: "made-up-secret" },
			async ({ pathname, search }) => {
				const answer = await request(
					{ job: "compare" },
					`${pathname}${search}`,
					{ method: "GET", headers },
					{ ACCESS_AUD: "made-up-jobs-audience" },
				);
				answers.push(answer);
				return answer;
			},
		);
	const listed = refBook.parse(
		await comparison({}).askEngine({ read: "relationships" }),
	);
	assert.deepEqual(names(listed), ["Avery"]);
	await assert.rejects(
		comparison({ "Cf-Access-Jwt-Assertion": "" }).askEngine({
			read: "relationships",
		}),
		StopRun,
	);
	assert.deepEqual(
		answers.map(({ status, headers }) => [
			status,
			headers.get("Cache-Control"),
		]),
		[
			[200, "no-store"],
			[401, "no-store"],
		],
	);
});

test("a vendor nobody has judged is listed once they talk, meet or write back", async () => {
	const [met_us, reached, missed, wrote, mailed] = [
		await vendor("Met"),
		await vendor("Reached"),
		await vendor("Missed"),
		await vendor("Wrote"),
		await vendor("Mailed"),
	];
	await met(met_us, "2026-08-04T18:00Z");
	await met(await party("Lead", { role: "lead" }), "2026-08-04T18:00Z");
	const [talk, attempt, reply, outreach] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	await as(
		`user_id = '${dell}'`,
		`insert into activity (id, kind, happened_at, reached) values
			('${talk}', 'call', '2026-08-04T18:00Z', null), ('${attempt}', 'call', '2026-08-04T18:00Z', false);
		insert into activity_about (activity_id, party_id) values ('${talk}', '${reached}'), ('${attempt}', '${missed}')`,
	);
	await seed(`insert into party_email (party_id, address, label) values
		('${wrote}', 'wrote@example.test', 'work'), ('${mailed}', 'mailed@example.test', 'work')`);
	await as(
		"job = 'mail_capture'",
		`insert into activity (id, kind, happened_at) values
			('${reply}', 'email', '2026-08-04T18:00Z'), ('${outreach}', 'email', '2026-08-04T18:00Z');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${reply}', '<reply@example.test>', 'wrote@example.test', 'Example', ''),
			('${outreach}', '<outreach@example.test>', 'partner@example.test', 'Example', '');
		insert into email_recipient (activity_id, position, address, kind)
			values ('${outreach}', 0, 'mailed@example.test', 'to');
		insert into activity_about (activity_id, party_id) values ('${outreach}', '${mailed}');
		insert into email_mailbox (activity_id, user_id) values ('${reply}', '${dell}'), ('${outreach}', '${dell}')`,
	);
	assert.deepEqual(names(await book()), ["Met", "Reached", "Wrote"]);
});

test("search finds a person or current firm, and the owner narrows with it", async () => {
	const avery = await vendor("Avery", { level: 3, owner: joe });
	const blake = await vendor("Blake", { level: 2, owner: dell });
	await firmOf(avery, "Example Lending");
	await firmOf(blake, "Example Lending");
	await firmOf(blake, "Former Bank", true);
	const casey = await client("Casey");
	await seed(
		`insert into client (party_id, owner_user_id) values ('${casey}', '${dell}')`,
	);
	await referred(casey, await client("Example Practice"), "2026-01-01");

	assert.deepEqual(names(await book({ q: "aVeR" })), ["Avery"]);
	assert.deepEqual(names(await book({ q: "lending" })), ["Avery", "Blake"]);
	assert.deepEqual(names(await book({ q: "former" })), []);
	assert.deepEqual(names(await book({ owner: "dell" })), ["Blake", "Casey"]);
	assert.deepEqual(names(await book({ q: "lending", owner: "joe" })), [
		"Avery",
	]);
	assert.deepEqual(await book({ q: "nobody" }), {
		view: "ref",
		mode: "sources",
		groups: [],
		total: 0,
		next_cursor: null,
	});
	assert.partialDeepStrictEqual(await rowOf(avery), {
		kind: "vendor",
		owner: "joe",
		level: 3,
	});
	assert.partialDeepStrictEqual((await decide(avery)).body.source, {
		owner: "joe",
		level: 3,
		firms: [{ name: "Example Lending" }],
	});
});

test("the latest referral leads, undated sources follow by name, and pages keep the exact counts", async () => {
	const practice = await client("Example Practice");
	const early = await vendor("Early");
	await referred(early, practice, "2026-01-01");
	const late = await vendor("Late");
	await referred(late, practice, "2026-05-01");
	await referred(late, practice, "2025-05-01");
	const last = await client("Last");
	await referred(last, practice, "2026-09-01");
	await seed(`
		with known as (
			insert into party (kind, name, how_found)
			select 'person', 'Known ' || lpad((n / 2)::text, 2, '0'), 'referral' from generate_series(1, 97) n returning id
		) insert into party_role (party_id, role, relationship_level) select id, 'vendor', 1 from known`);

	const first = await book();
	assert.deepEqual(names(first).slice(0, 3), ["Late", "Early", "Known 00"]);
	assert.equal((await rowOf(late)).last_referral_on, "2026-04-30");
	assert.equal(rowsOf(first).length, 50);
	assert.ok(first.next_cursor);
	const second = await book({ cursor: first.next_cursor });
	for (const page of [first, second]) {
		assert.equal(page.total, 100);
		assert.deepEqual(
			page.groups.map(({ kind, count }) => [kind, count]),
			[
				["vendor", 99],
				["client", 1],
			],
		);
	}
	assert.equal(names(second).at(-1), "Last");
	assert.equal(second.next_cursor, null);
	const ids = [first, second].flatMap(rowsOf).map(({ party }) => party.id);
	assert.equal(new Set(ids).size, 100);
	for (const cursor of ["{", "[]"])
		assert.deepEqual(
			await read((tx) =>
				readRefBook(tx, { view: "ref", mode: "sources", cursor }),
			),
			new Refusal(400, "invalid_field_value"),
		);
});

test("off the system replaces the last contact, and clearing it brings the date back", async () => {
	const avery = await party(
		"Avery",
		{ role: "vendor", level: 2, off: true },
		{ role: "client" },
	);
	await met(avery, "2026-08-04T03:00Z");
	await met(avery, "2026-07-04T18:00Z");
	assert.partialDeepStrictEqual(await rowOf(avery), {
		off_system: true,
		sentence: "Off the system",
	});
	for (const context of ["vendor", "client"] as const) {
		const answer = await decide(avery, { context });
		assert.equal(answer.body.source.off_system, true);
		assert.equal(answer.reason, "0 deals to confirm. Off the system.");
		assert.equal(answer.headline, "No referral on record from Avery");
		assert.deepEqual(answer.facts, []);
		assert.deepEqual(
			answer.actions.map(({ command, label }) => [command, label]),
			[
				["outcome", "Record what they said"],
				...(context === "vendor" ? [["off-system", "Back on the system"]] : []),
			],
		);
	}

	await seed(
		`update party_role set off_system = false where party_id = '${avery}'`,
	);
	assert.partialDeepStrictEqual(await rowOf(avery), {
		off_system: false,
		last_contact_on: "2026-08-03",
		sentence: "Last contact Aug 3, 2026",
	});
	const answer = await decide(avery);
	assert.equal(answer.reason, "0 deals to confirm. Last contact Aug 3, 2026.");
	assert.partialDeepStrictEqual(answer.facts, [{ on: "2026-08-03" }]);
	assert.partialDeepStrictEqual(answer.body.contact, {
		on: "2026-08-03",
		count: 2,
	});
	assert.equal(answer.actions.at(-1)?.label, "Mark off the system");
	assert.equal(
		(await rowOf(await vendor("Blake", { level: 1 }))).sentence,
		"No contact on record",
	);
});

test("a refused call brief is the decision's answer", async () => {
	const avery = await vendor("Avery");
	const refusal = new Refusal(404, "not_found");
	assert.equal(
		await read((tx) =>
			readRefDecision(
				tx,
				{ kind: "party", id: avery, context: "vendor" },
				async () => refusal,
			),
		),
		refusal,
	);
});
