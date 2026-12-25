import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Transaction } from "kysely";
import { decisionOf } from "../../shared/relationships-core.ts";
import { originReviewPage } from "../../shared/relationships-coverage.ts";
import type { OriginKind } from "../../shared/relationships-origin.ts";
import { recordBody } from "../../shared/relationships-record.ts";
import { Refusal } from "../answer.ts";
import { nextPartnerRead } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { isArguments } from "../save-door.ts";
import { doorTest } from "../test-door.ts";
import { readOriginReview } from "./coverage.ts";
import { readOriginCounts, readOrigins } from "./origin.ts";

const { db, setup, cleanup, save, request, readerUrl } = doorTest();
const [JOE, DELL] = [randomUUID(), randomUUID()] as const;
let S: string;
let OTHER: string;
let CLIENT: string;
let FORMER: string;
const joe = { user: "joe" };
const dell = { user: "dell" };

const asOldSystem = (statements: string) =>
	db
		.query(`begin; set local engine.job = 'old_system'; ${statements}; commit;`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});

before(async () => {
	await setup();
	await asOldSystem(`
		insert into role (slug, label) values ('client', 'Client'), ('vendor', 'Vendor');
		insert into how_found values ('referral', 'Referral');
		insert into party (id, kind, name) values
			('${JOE}', 'person', 'Example Joe'), ('${DELL}', 'person', 'Example Dell');
		insert into app_user (id, slug, is_account_partner) values ('${JOE}', 'joe', true), ('${DELL}', 'dell', true)`);
});
after(cleanup);

beforeEach(async () => {
	S = randomUUID();
	OTHER = randomUUID();
	CLIENT = randomUUID();
	FORMER = randomUUID();
	await asOldSystem(`
		delete from deal_origin; delete from introduction; delete from deal_party; delete from deal;
		insert into party (id, kind, name, how_found) values
			('${S}', 'company', 'Example Source', 'referral'), ('${OTHER}', 'company', 'Example Other Source', 'referral'),
			('${CLIENT}', 'company', 'Example Client', 'referral'), ('${FORMER}', 'company', 'Example Former Client', 'referral');
		insert into party_role (party_id, role) values
			('${S}', 'vendor'), ('${OTHER}', 'vendor'), ('${CLIENT}', 'client'), ('${FORMER}', 'client')`);
});

let opened = 0;
async function openDeal(client: string | null = CLIENT) {
	const deal = randomUUID();
	opened += 1;
	await asOldSystem(`
		insert into deal (id, name, owner_user_id, created_at)
			values ('${deal}', 'Example Deal ${opened}', '${JOE}', '2026-01-01'::timestamptz + interval '${opened} days');
		${client ? `insert into deal_party (deal_id, party_id, role) values ('${deal}', '${client}', 'client')` : "select"}`);
	return deal;
}
const openDeals = async (count: number) => {
	const deals: string[] = [];
	while (deals.length < count) deals.push(await openDeal());
	return deals;
};

async function introduce(
	deal: string,
	{ source = S, introduced = CLIENT, made_by = "vendor" } = {},
) {
	const introduction = randomUUID();
	await asOldSystem(`insert into introduction
		(id, vendor_id, made_by, introduced_by_user_id, introduced_party_id, introduced_on, deal_id) values
		('${introduction}', '${source}', '${made_by}', ${made_by === "team" ? `'${JOE}'` : "null"},
			'${introduced}', '2026-01-03', '${deal}')`);
	return introduction;
}

const changeClient = (deal: string, client: string) =>
	asOldSystem(`update deal_party set party_id = '${client}'
		where deal_id = '${deal}' and role = 'client'`);
const referClient = () =>
	asOldSystem(
		`update party set referred_by_party_id = '${S}' where id = '${CLIENT}'`,
	);

const read = <T>(run: (tx: Transaction<DB>) => Promise<T>) =>
	nextPartnerRead(readerUrl, "joe", run);
const counts = (source = S) => read((tx) => readOriginCounts(tx, source));
async function originOf(deal: string) {
	const [origin] = await read((tx) => readOrigins(tx, [deal]));
	assert.ok(origin);
	return origin;
}

type Answer = {
	kind: OriginKind;
	source_party_id?: string;
	introduction_id?: string;
};
const referredBy = (source_party_id: string, introduction_id?: string) => ({
	kind: "referred" as const,
	source_party_id,
	...(introduction_id && { introduction_id }),
});
const command = async (deal: string, answer: Answer) => ({
	idempotency_key: randomUUID(),
	version: (await originOf(deal)).version,
	deal_id: deal,
	...answer,
});
const post = (body: object, partner = joe) =>
	save(partner, "relationships/deal-origin", body);
const answer = async (deal: string, given: Answer) =>
	post(await command(deal, given));
async function answered(deal: string, given: Answer) {
	const [status, body] = await answer(deal, given);
	assert.equal(status, 200, JSON.stringify(body));
	return body;
}
async function refused(deal: string, given: Answer) {
	const before = await saved(deal);
	const [status, body] = await answer(deal, given);
	assert.deepEqual(await saved(deal), before);
	return [status, body.error];
}
const saved = async (deal: string) =>
	(
		await db.query(
			`select kind, client_party_id, source_party_id, introduction_id
			from deal_origin where deal_id = $1`,
			[deal],
		)
	).rows;

async function creditByReader(source = S) {
	const [network, vendor, view] = await Promise.all([
		request(joe, "relationships?contract=relationship-network.v1", {
			method: "GET",
		}).then((response) => response.json()),
		request(joe, `vendors/${source}?contract=vendor-directory.v2`, {
			method: "GET",
		}).then((response) => response.json()),
		db.query<{ credit: number }>(
			"select deals_it_introduced::int as credit from vendor_track_record where party_id = $1",
			[source],
		),
	]);
	assert.ok(isArguments(network) && Array.isArray(network.referrals));
	const referral = network.referrals
		.filter(isArguments)
		.find((row) => row.node_id === `party:${source}`);
	assert.ok(isArguments(vendor) && isArguments(vendor.record));
	const { relationship } = vendor.record;
	assert.ok(isArguments(relationship));
	return {
		network: referral?.deals ?? 0,
		vendor: relationship.deals_referred,
		view: view.rows[0]?.credit,
	};
}

test("every saved kind counts as answered, and a former client's answer counts as none", async () => {
	const deals = await openDeals(7);
	const [first, second, third, fourth, fifth, , stale] = deals;
	assert.ok(first && second && third && fourth && fifth && stale);
	await answered(first, referredBy(S));
	await answered(second, referredBy(S));
	await answered(third, { kind: "returning" });
	await answered(fourth, { kind: "direct" });
	await answered(fifth, { kind: "unknown" });
	await answered(stale, referredBy(S));
	await changeClient(stale, FORMER);

	assert.deepEqual(await counts(), {
		total: 7,
		answered: 5,
		resolved: 4,
		credited: 2,
		to_confirm: 0,
	});
	assert.deepEqual(await creditByReader(), { network: 2, vendor: 2, view: 2 });
	assert.partialDeepStrictEqual(await originOf(stale), {
		kind: "unanswered",
		client: { id: FORMER },
		source: null,
	});

	await answered(fourth, { kind: "disputed" });
	assert.partialDeepStrictEqual(await counts(), { answered: 5, resolved: 3 });
});

test("a recorded referrer earns no credit and shows every unanswered deal to confirm", async () => {
	const deals = await openDeals(3);
	await referClient();
	assert.partialDeepStrictEqual(await counts(), { credited: 0, to_confirm: 3 });
	assert.deepEqual(await creditByReader(), { network: 0, vendor: 0, view: 0 });

	const [deal] = deals;
	assert.ok(deal);
	assert.deepEqual((await originOf(deal)).suggestions, [
		{
			source: { id: S, name: "Example Source" },
			introduction_id: null,
			fact: {
				id: `origin:${deal}`,
				text: "The client record names Example Source as the referrer.",
				on: null,
				precision: "unknown",
				trust: "suggested",
				partner: null,
			},
		},
	]);

	await answered(deal, referredBy(S));
	assert.partialDeepStrictEqual(await counts(), { credited: 1, to_confirm: 2 });
	assert.deepEqual((await originOf(deal)).suggestions, []);
});

test("a vendor's introduction on an unanswered deal is one deal to confirm, with a citation when it names the client", async () => {
	const cited = await openDeal();
	const contact = await openDeal();
	const team = await openDeal();
	await referClient();
	const introduction = await introduce(cited);
	await introduce(contact, { source: OTHER, introduced: FORMER });
	await introduce(team, { source: OTHER, made_by: "team" });

	assert.partialDeepStrictEqual(await counts(), { credited: 0, to_confirm: 3 });
	assert.partialDeepStrictEqual(await counts(OTHER), {
		credited: 0,
		to_confirm: 1,
	});
	const { suggestions } = await originOf(cited);
	assert.equal(suggestions.length, 1);
	assert.partialDeepStrictEqual(suggestions[0], {
		source: { id: S },
		introduction_id: introduction,
		fact: {
			text: "Example Source introduced Example Client.",
			on: "2026-01-03",
			precision: "day",
		},
	});
	assert.partialDeepStrictEqual((await originOf(contact)).suggestions, [
		{
			source: { id: OTHER },
			introduction_id: null,
			fact: { text: "Example Other Source introduced Example Former Client." },
		},
		{ source: { id: S } },
	]);
});

test("a party is never suggested as the source of its own deal", async () => {
	const deal = await openDeal(FORMER);
	await asOldSystem(
		`insert into party_role (party_id, role) values ('${FORMER}', 'vendor')`,
	);
	await introduce(deal, { source: FORMER, introduced: CLIENT });
	assert.deepEqual((await originOf(deal)).suggestions, []);
	assert.partialDeepStrictEqual(await counts(FORMER), { to_confirm: 0 });
});

test("a deal without a client has nothing to confirm and takes no answer", async () => {
	const deal = await openDeal(null);
	await introduce(deal);
	assert.partialDeepStrictEqual(await originOf(deal), {
		client: null,
		kind: "unanswered",
		suggestions: [],
		has_earlier_deal: false,
	});
	assert.partialDeepStrictEqual(await counts(), { total: 1, to_confirm: 0 });
	assert.deepEqual(await refused(deal, { kind: "direct" }), [
		422,
		"invalid_field_value",
	]);
});

test("returning needs an earlier deal for the same client", async () => {
	const first = await openDeal();
	const otherClient = await openDeal(FORMER);
	const second = await openDeal();
	assert.deepEqual(
		(await read((tx) => readOrigins(tx, [second, first, otherClient]))).map(
			(origin) => [origin.deal.id, origin.has_earlier_deal],
		),
		[
			[second, true],
			[first, false],
			[otherClient, false],
		],
	);
	assert.deepEqual(await refused(first, { kind: "returning" }), [
		422,
		"returning_needs_earlier_deal",
	]);
	await answered(second, { kind: "returning" });
	assert.equal((await originOf(second)).kind, "returning");
});

test("a referral names an existing source other than the client", async () => {
	const deal = await openDeal();
	assert.deepEqual(await refused(deal, referredBy(CLIENT)), [
		422,
		"invalid_field_value",
	]);
	assert.deepEqual(await refused(deal, referredBy(randomUUID())), [
		404,
		"not_found",
	]);
	assert.deepEqual(await refused(deal, { kind: "referred" }), [
		400,
		"invalid_field_value",
	]);
	const [status, body] = await post({
		idempotency_key: randomUUID(),
		version: "a".repeat(64),
		deal_id: randomUUID(),
		kind: "direct",
	});
	assert.deepEqual([status, body.error], [404, "not_found"]);
});

async function unconfirmedIntroduction(deal: string) {
	const [activity, introduction] = [randomUUID(), randomUUID()];
	await asOldSystem(`
		insert into activity (id, kind, happened_at) values ('${activity}', 'email', '2026-01-03');
		insert into activity_about (activity_id, party_id) values ('${activity}', '${JOE}');
		insert into email (activity_id, message_id, conversation_id, sender, subject, body) values
			('${activity}', '${activity}', 'example-thread', 'example@example.test', 'Example', 'Example introduction.');
		insert into email_mailbox (activity_id, user_id) values ('${activity}', '${JOE}');
		insert into doc_judgment_job (id, owner_user_id, activity_id, idempotency_key, kind)
			values ('${activity}', '${JOE}', '${activity}', '${activity}', 'introduction') on conflict do nothing;
		insert into introduction
			(id, vendor_id, made_by, introduced_party_id, introduced_on, deal_id, confirmed, source_job_id)
			select '${introduction}', '${S}', 'vendor', '${CLIENT}', '2026-01-03', '${deal}', false, id
			from doc_judgment_job where activity_id = '${activity}' and kind = 'introduction'`);
	return introduction;
}

test("a citation must be this source's confirmed introduction of this client on this deal, on the first save and on every change", async () => {
	const deal = await openDeal();
	const elsewhere = await openDeal();
	const good = await introduce(deal);
	const bad = {
		"another deal": await introduce(elsewhere),
		"another source": await introduce(deal, { source: OTHER }),
		"another client": await introduce(deal, { introduced: FORMER }),
		"the team's introduction": await introduce(deal, { made_by: "team" }),
		unconfirmed: await unconfirmedIntroduction(deal),
		missing: randomUUID(),
	};
	const allRefused = async () => {
		for (const [reason, introduction] of Object.entries(bad))
			assert.deepEqual(
				await refused(deal, referredBy(S, introduction)),
				[422, "invalid_introduction_citation"],
				reason,
			);
	};
	await allRefused();
	await answered(deal, referredBy(S, good));
	assert.equal((await originOf(deal)).introduction_id, good);
	await allRefused();
	assert.deepEqual(await refused(deal, referredBy(OTHER, good)), [
		422,
		"invalid_introduction_citation",
	]);
});

test("each new answer replaces the source and the citation, and clearing it keeps the history", async () => {
	await openDeal();
	const deal = await openDeal();
	const introduction = await introduce(deal);
	const row = {
		kind: "referred",
		client_party_id: CLIENT,
		source_party_id: S,
		introduction_id: introduction,
	};
	await answered(deal, referredBy(S, introduction));
	assert.deepEqual(await saved(deal), [row]);
	await answered(deal, referredBy(OTHER));
	assert.deepEqual(await saved(deal), [
		{ ...row, source_party_id: OTHER, introduction_id: null },
	]);
	for (const kind of ["returning", "direct", "unknown", "disputed"] as const) {
		await answered(deal, referredBy(S, introduction));
		await answered(deal, { kind });
		assert.deepEqual(await saved(deal), [
			{ ...row, kind, source_party_id: null, introduction_id: null },
		]);
	}
	const { version } = await answered(deal, { kind: "unanswered" });
	assert.deepEqual(await saved(deal), []);
	assert.equal((await originOf(deal)).version, version);
	const { rows } = await db.query(
		`select action from change where table_name = 'deal_origin'
			and record->>'deal_id' = $1 order by id desc limit 1`,
		[deal],
	);
	assert.deepEqual(rows, [{ action: "delete" }]);
});

test("an answer after the client changes belongs to the new client", async () => {
	const deal = await openDeal();
	const stale = await command(deal, { kind: "direct" });
	await answered(deal, referredBy(S));
	await changeClient(deal, FORMER);
	const { version } = await originOf(deal);
	const [status, body] = await post(stale);
	assert.deepEqual(
		[status, body.error, body.current_version],
		[409, "version_conflict", version],
	);
	await answered(deal, referredBy(CLIENT));
	assert.partialDeepStrictEqual(await saved(deal), [
		{ client_party_id: FORMER, source_party_id: CLIENT },
	]);
});

async function waiting(count: number) {
	const deadline = Date.now() + 5_000;
	while (Date.now() < deadline) {
		await db.query("select pg_stat_clear_snapshot()");
		const { rowCount } = await db.query(
			`select from pg_stat_activity
			where datname = current_database() and wait_event_type = 'Lock' and usename like 'door_%'`,
		);
		if (rowCount === count) return;
	}
	assert.fail(`${count} saves should wait`);
}

test("two partners answering one version save one answer", async () => {
	const deal = await openDeal();
	const mine = await command(deal, referredBy(S));
	const theirs = {
		...mine,
		idempotency_key: randomUUID(),
		source_party_id: OTHER,
	};
	await db.query("begin");
	await db.query("select from deal where id = $1 for no key update", [deal]);
	const posts = Promise.all([post(mine), post(theirs, dell)]);
	try {
		await waiting(2);
	} finally {
		await db.query("commit");
	}
	const outcomes = await posts;
	assert.deepEqual(outcomes.map(([status]) => status).sort(), [200, 409]);
	const winner = outcomes.find(([status]) => status === 200)?.[1];
	const loser = outcomes.find(([status]) => status === 409)?.[1];
	assert.equal(loser?.error, "version_conflict");
	assert.equal(loser?.current_version, winner?.version);
	const origin = await originOf(deal);
	assert.equal(origin.version, winner?.version);
	assert.equal(origin.source?.id, outcomes[0][0] === 200 ? S : OTHER);
});

async function relink(introduction: string, from: string, to: string | null) {
	const [status, body] = await save(joe, `introductions/${introduction}`, {
		idempotency_key: randomUUID(),
		deal_id: { from, to },
	});
	assert.equal(status, 200, JSON.stringify(body));
}
const cited = (introduction_id: string | null) => [
	{
		kind: "referred",
		client_party_id: CLIENT,
		source_party_id: S,
		introduction_id,
	},
];

test("moving a cited introduction to another deal, or off every deal, drops the citation and keeps the referral", async () => {
	const elsewhere = await openDeal();
	for (const to of [elsewhere, null]) {
		const deal = await openDeal();
		const introduction = await introduce(deal);
		await answered(deal, referredBy(S, introduction));
		const { version } = await originOf(deal);
		await relink(introduction, deal, to);
		assert.deepEqual(await saved(deal), cited(null));
		assert.notEqual((await originOf(deal)).version, version);
	}
	assert.partialDeepStrictEqual(await counts(), { credited: 2 });
});

async function recordedOrigin(deal: string) {
	const response = await request(
		joe,
		`relationships/decision?view=team&node=deal:${deal}&context=deal&form=record`,
		{ method: "GET" },
	);
	assert.equal(response.status, 200);
	const { body } = decisionOf(recordBody).parse(await response.json());
	assert.ok(body.context === "deal");
	return body.origin;
}

for (const [change, uncite] of [
	[
		"moving",
		async (introduction: string, deal: string) =>
			relink(introduction, deal, await openDeal()),
	],
	[
		"removing",
		async (introduction: string) => {
			const { rows } = await db.query<{ version: string }>(
				"select xmin::text as version from introduction where id = $1",
				[introduction],
			);
			const [status, body] = await save(
				joe,
				`introductions/${introduction}/remove`,
				{ idempotency_key: randomUUID(), version: rows[0]?.version },
			);
			assert.equal(status, 200, JSON.stringify(body));
		},
	],
] as const)
	test(`${change} a cited introduction keeps the partner and day of the referral answer, and history names who changed it`, async () => {
		const deal = await openDeal();
		const introduction = await introduce(deal);
		const [status] = await post(
			await command(deal, referredBy(S, introduction)),
			dell,
		);
		assert.equal(status, 200);
		await asOldSystem(`
			alter table deal_origin disable trigger stamp_change;
			update deal_origin set changed_at = '2026-02-03 15:04:05Z' where deal_id = '${deal}';
			alter table deal_origin enable trigger stamp_change`);
		const answeredByDell = {
			sentence: "Example Source referred Example Client.",
			on: "2026-02-03",
			partner: "dell",
			provenance: "Dell recorded this answer.",
		};
		assert.partialDeepStrictEqual((await evidenceOf(deal))[1], answeredByDell);

		await uncite(introduction, deal);

		assert.partialDeepStrictEqual((await evidenceOf(deal))[1], answeredByDell);
		assert.partialDeepStrictEqual(await recordedOrigin(deal), {
			kind: "referred",
			source: { id: S },
			introduction_id: null,
		});
		const { rows } = await db.query(
			`select o.changed_at = '2026-02-03 15:04:05Z' as same_time, c.old_value, c.new_value, c.changed_by_user_id
			from deal_origin o join change c on c.table_name = 'deal_origin' and c.record->>'deal_id' = o.deal_id::text
			where o.deal_id = $1 order by c.id desc limit 1`,
			[deal],
		);
		assert.deepEqual(rows, [
			{
				same_time: true,
				old_value: { introduction_id: introduction },
				new_value: { introduction_id: null },
				changed_by_user_id: JOE,
			},
		]);

		await answered(deal, referredBy(OTHER));
		assert.partialDeepStrictEqual((await evidenceOf(deal))[1], {
			partner: "joe",
			provenance: "Joe recorded this answer.",
		});
	});

test("a partner who only adds or drops the citation becomes the one who answered", async () => {
	const deal = await openDeal();
	const introduction = await introduce(deal);
	await answered(deal, referredBy(S));
	for (const [partner, given] of [
		["dell", referredBy(S, introduction)],
		["joe", referredBy(S)],
	] as const) {
		const [status] = await post(await command(deal, given), { user: partner });
		assert.equal(status, 200);
		assert.partialDeepStrictEqual((await evidenceOf(deal))[1], { partner });
	}
});

test("editing a cited introduction's date or note keeps the citation", async () => {
	const deal = await openDeal();
	const introduction = await introduce(deal);
	await answered(deal, referredBy(S, introduction));
	const [status] = await save(joe, `introductions/${introduction}`, {
		idempotency_key: randomUUID(),
		introduced_on: { from: "2026-01-03", to: "2026-01-04" },
		note: { from: null, to: "Example note" },
	});
	assert.equal(status, 200);
	assert.deepEqual(await saved(deal), cited(introduction));
});

for (const first of ["origin", "introduction"] as const)
	test(`an origin saved while its introduction moves never cites the moved one, with the ${first} first`, async () => {
		const deal = await openDeal();
		const introduction = await introduce(deal);
		const elsewhere = await openDeal();
		const body = await command(deal, referredBy(S, introduction));
		await db.query("begin");
		await db.query("select from introduction where id = $1 for update", [
			introduction,
		]);
		let answering: ReturnType<typeof post>;
		let moving: Promise<void>;
		try {
			if (first === "origin") {
				answering = post(body);
				await waiting(1);
				moving = relink(introduction, deal, elsewhere);
			} else {
				moving = relink(introduction, deal, elsewhere);
				await waiting(1);
				answering = post(body);
			}
			await waiting(2);
		} finally {
			await db.query("commit");
		}
		await moving;
		const [status, answer] = await answering;
		if (first === "origin") {
			assert.equal(status, 200);
			assert.deepEqual(await saved(deal), cited(null));
		} else {
			assert.deepEqual(
				[status, answer.error],
				[422, "invalid_introduction_citation"],
			);
			assert.deepEqual(await saved(deal), []);
		}
	});

test("an origin that cites an introduction waits for a merge of its source", async () => {
	const deal = await openDeal();
	const introduction = await introduce(deal);
	const body = await command(deal, referredBy(S, introduction));
	await db.query("begin");
	await db.query("set local engine.job = 'old_system'");
	await db.query("select from party where id = $1 for update", [S]);
	const answering = post(body);
	try {
		await waiting(1);
		await db.query("select merge_party($1, $2)", [S, OTHER]);
	} finally {
		await db.query("commit");
	}
	const [status, answer] = await answering;
	assert.deepEqual(
		[status, answer.error],
		[422, "invalid_introduction_citation"],
	);
});

test("merging a cited source, then its client, keeps the citation", async () => {
	const deal = await openDeal();
	const introduction = await introduce(deal);
	const uncited = await openDeal();
	await answered(deal, referredBy(S, introduction));
	await answered(uncited, referredBy(S));
	await asOldSystem(`select merge_party('${S}', '${OTHER}')`);
	await asOldSystem(`select merge_party('${CLIENT}', '${FORMER}')`);
	const moved = {
		kind: "referred",
		client_party_id: FORMER,
		source_party_id: OTHER,
	};
	assert.deepEqual(await saved(deal), [
		{ ...moved, introduction_id: introduction },
	]);
	assert.deepEqual(await saved(uncited), [{ ...moved, introduction_id: null }]);
});

test("a repeated command returns its first answer and saves nothing more", async () => {
	const deal = await openDeal();
	const body = await command(deal, referredBy(S));
	const [status, receipt] = await post(body);
	assert.equal(status, 200);
	await answered(deal, { kind: "direct" });
	assert.deepEqual(await post(body), [200, { ...receipt, replayed: true }]);
	assert.equal((await originOf(deal)).kind, "direct");
});

test("merging the source into the client leaves a disputed origin without credit", async () => {
	const deal = await openDeal();
	await answered(deal, referredBy(S));
	assert.partialDeepStrictEqual(await counts(), { credited: 1 });
	await asOldSystem(`select merge_party('${S}', '${CLIENT}')`);
	assert.partialDeepStrictEqual(await originOf(deal), {
		kind: "disputed",
		source: null,
		introduction_id: null,
	});
	assert.partialDeepStrictEqual(await counts(CLIENT), {
		answered: 1,
		resolved: 0,
		credited: 0,
		to_confirm: 0,
	});
	assert.deepEqual(await creditByReader(CLIENT), {
		network: 0,
		vendor: 0,
		view: 0,
	});
});

async function evidenceOf(deal: string) {
	const response = await request(joe, `relationships/evidence/origin:${deal}`, {
		method: "GET",
	});
	return [response.status, await response.json()] as const;
}

test("origin evidence says who answered and which records disagree", async () => {
	const deal = await openDeal();
	await referClient();
	const [, unanswered] = await evidenceOf(deal);
	assert.partialDeepStrictEqual(unanswered, {
		id: `origin:${deal}`,
		sentence: "Nobody has said how this deal came in.",
		on: null,
		precision: "unknown",
		trust: "suggested",
		partner: null,
		provenance: "The client record names Example Source as the referrer.",
		disagreement: null,
		corrections: [{ command: "deal-origin", blocked: null }],
	});

	const [status] = await post(await command(deal, referredBy(OTHER)), dell);
	assert.equal(status, 200);
	const {
		rows: [today],
	} = await db.query<{ day: string }>(
		"select (changed_at at time zone 'America/Chicago')::date::text as day from deal_origin",
	);
	assert.partialDeepStrictEqual((await evidenceOf(deal))[1], {
		sentence: "Example Other Source referred Example Client.",
		on: today?.day,
		precision: "day",
		trust: "recorded",
		partner: "dell",
		provenance: "Dell recorded this answer.",
		disagreement: "The client record names Example Source as the referrer.",
	});

	await answered(deal, referredBy(S));
	assert.partialDeepStrictEqual((await evidenceOf(deal))[1], {
		partner: "joe",
		disagreement: null,
	});
	assert.partialDeepStrictEqual((await evidenceOf(await openDeal(null)))[1], {
		corrections: [{ blocked: "Add the deal's client first." }],
	});
	const [missing, body] = await evidenceOf(randomUUID());
	assert.equal(missing, 404);
	assert.partialDeepStrictEqual(body, { error: "not_found" });
});

const readReview = (cursor?: string) =>
	read((tx) => readOriginReview(tx, { mode: "origins", cursor }));
async function review(cursor?: string) {
	const page = await readReview(cursor);
	assert.ok(!(page instanceof Refusal));
	assert.deepEqual(originReviewPage.parse(page), page);
	return page;
}
const placeOf = ({
	item,
	remaining,
	next_cursor,
}: Awaited<ReturnType<typeof review>>) => [
	item?.deal.id,
	remaining,
	next_cursor,
];

test("a skipped deal returns when the review starts again, and an unknown answer is answered but not resolved", async () => {
	const deal = await openDeal();
	const only = await review();
	assert.partialDeepStrictEqual(only, {
		mode: "origins",
		total: 1,
		answered: 0,
		resolved: 0,
	});
	assert.deepEqual(placeOf(only), [deal, 1, null]);

	const newer = await openDeal(FORMER);
	const start = await review();
	assert.deepEqual(placeOf(start), [newer, 2, newer]);
	assert.deepEqual(placeOf(await review(newer.toUpperCase())), [deal, 2, null]);
	assert.deepEqual(await review(), start);

	assert.ok(start.item);
	const [status] = await post({
		idempotency_key: randomUUID(),
		version: start.item.origin.version,
		deal_id: newer,
		kind: "unknown",
	});
	assert.equal(status, 200);
	const after = await review(newer);
	assert.partialDeepStrictEqual(after, { total: 2, answered: 1, resolved: 0 });
	assert.deepEqual(placeOf(after), [deal, 1, null]);

	await answered(deal, { kind: "direct" });
	assert.deepEqual(await review(), {
		mode: "origins",
		total: 2,
		answered: 2,
		resolved: 1,
		item: null,
		remaining: 0,
		next_cursor: null,
	});
});

test("the review takes deals with a recorded source first, then the newest, and goes on from an answered deal", async () => {
	const introduced = await openDeal();
	const older = await openDeal(FORMER);
	const stale = await openDeal(FORMER);
	const clientless = await openDeal(null);
	await introduce(introduced);
	await answered(stale, { kind: "direct" });
	await changeClient(stale, CLIENT);

	const begun = await review();
	assert.deepEqual(placeOf(begun), [introduced, 4, introduced]);
	const { item } = begun;
	assert.ok(item);
	assert.deepEqual(item.origin, await originOf(introduced));
	assert.deepEqual(item.client, { id: CLIENT, name: "Example Client" });
	assert.deepEqual(
		item.facts.map(({ text, trust }) => [text, trust]),
		[["Example Source introduced Example Client.", "suggested"]],
	);

	await answered(introduced, referredBy(S));
	assert.deepEqual(placeOf(await review(introduced)), [
		clientless,
		3,
		clientless,
	]);
	assert.deepEqual(placeOf(await review(clientless)), [stale, 3, stale]);
	await answered(stale, { kind: "disputed" });
	const last = await review(stale);
	assert.deepEqual(placeOf(last), [older, 2, null]);
	assert.deepEqual(last.item?.facts, []);
	assert.deepEqual(placeOf(await review(older)), [clientless, 2, clientless]);
});

test("a party's own introduction does not move its deal up the review", async () => {
	const own = await openDeal(FORMER);
	const newer = await openDeal();
	await asOldSystem(
		`insert into party_role (party_id, role) values ('${FORMER}', 'vendor')`,
	);
	await introduce(own, { source: FORMER });
	assert.deepEqual(placeOf(await review()), [newer, 2, newer]);
});

test("the review refuses a cursor that names no deal", async () => {
	const refusal = await readReview("example");
	assert.ok(refusal instanceof Refusal);
	assert.equal(refusal.status, 400);
});
