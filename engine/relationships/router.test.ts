import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { partnerApp } from "../worker.ts";
// The check runs only the test files under engine/, so the wire contract runs with its router.
import "../../shared/relationships-contract.test.ts";

const { db, setup, cleanup, request, writerUrl, readerUrl } = doorTest();
const joe = { user: "joe" };
const [joeId, party, deal, provider, friend] = [
	randomUUID(),
	randomUUID(),
	randomUUID(),
	randomUUID(),
	randomUUID(),
] as const;

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client'), ('vendor', 'Vendor');
		insert into how_found values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values
			('${joeId}', 'person', 'Example Partner', null), ('${party}', 'person', 'Example Tran', 'referral'),
			('${friend}', 'person', 'Example Avery', null);
		insert into app_user (id, slug, is_account_partner) values ('${joeId}', 'joe', true);
		insert into party_role (party_id, role) values ('${party}', 'client'), ('${party}', 'vendor');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${joeId}');
		commit;`);
});
after(cleanup);

async function outcome(response: Response) {
	assert.equal(response.headers.get("Cache-Control"), "private, no-store");
	const body = await response.json<{ error?: string }>();
	return [response.status, body.error];
}
const get = async (path: string) =>
	outcome(await request(joe, `relationships/${path}`, { method: "GET" }));
const post = async (path: string, body: object) =>
	outcome(
		await request(joe, `relationships/${path}`, {
			method: "POST",
			body: JSON.stringify(body),
		}),
	);

const invalid = [400, "invalid_field_value"];
const mismatched = [400, "context_mismatch"];
const missing = [404, "not_found"] as const;
const answered = [200, undefined];

// Each command names a version that was never current.
const stale = [409, "version_conflict"] as const;

const command = {
	idempotency_key: randomUUID(),
	version: "a".repeat(64),
	deal_id: deal,
};
const seat = { ...command, service: "lender" };
const introduction = {
	idempotency_key: randomUUID(),
	version: "a".repeat(64),
};
const reply = {
	...introduction,
	party_id: party,
	about_party_id: provider,
	happened_on: "2026-12-24",
};
type Refused = readonly [status: number, error: string];
const writes: [path: string, body: object, refused: Refused][] = [
	["seat-answer", { ...seat, answer: "wants_names" }, stale],
	["seat-offer", { ...seat, provider_party_ids: [provider] }, stale],
	["seat-choice", { ...seat, provider_party_id: provider }, stale],
	["deal-origin", { ...command, kind: "direct" }, stale],
	[
		"ask",
		{
			...introduction,
			connector_party_id: provider,
			target_party_id: party,
			assigned_to_user_id: joeId,
			basis: "roster",
		},
		missing,
	],
	[
		`ask/${provider}/response`,
		{ ...introduction, response: "not_now" },
		missing,
	],
	[`name-permission/${provider}/end`, { ...introduction, as: "used" }, missing],
	[`review/${provider}`, { ...introduction, decision: "confirm" }, missing],
	["outcome", { ...reply, kind: "interested" }, missing],
	["off-system", { ...introduction, party_id: party, off_system: true }, stale],
];

test("a book read names a known view and mode, and one value for each filter", async () => {
	for (const [query, expected] of [
		["view=team&mode=seats", answered],
		["view=team&mode=seats&q=Example&kind=lender&owner=dell", answered],
		["view=team&mode=coverage", answered],
		[
			`view=team&mode=coverage&q=Example&kind=lender&owner=joe&exclude_people=${party}&exclude_firms=${provider}&exclude_firms=${party}`,
			answered,
		],
		["view=team&mode=coverage&kind=vendor", invalid],
		["view=team&mode=coverage&exclude_firms=example", invalid],
		["view=team&mode=coverage&example=1", invalid],
		[`view=team&mode=seats&exclude_firms=${provider}`, invalid],
		["view=intro&mode=targets", answered],
		["view=intro&mode=targets&q=Example&kind=lead&owner=joe", answered],
		["view=intro&mode=targets&kind=deal", invalid],
		["view=intro&mode=targets&kind=lender", invalid],
		["view=intro&mode=targets&owner=example", invalid],
		["view=intro&mode=targets&example=1", invalid],
		["view=intro&mode=seats", invalid],
		["view=ref&mode=sources", answered],
		["view=ref&mode=sources&q=Example&kind=vendor&owner=dell", answered],
		["view=ref&mode=sources&kind=contact&include_contacts=1", answered],
		["view=ref&mode=sources&include_contacts=example", invalid],
		["view=intro&mode=targets&include_contacts=1", invalid],
		["view=intro&mode=targets&kind=contact", invalid],
		["view=ref&mode=sources&kind=lender", invalid],
		["view=ref&mode=sources&kind=deal", invalid],
		["view=ref&mode=sources&example=1", invalid],
		["view=ref&mode=coverage", invalid],
		["", invalid],
		["view=team", invalid],
		["view=team&mode=targets", invalid],
		["view=example&mode=seats", invalid],
		["view=team&mode=seats&kind=architect", invalid],
		["view=team&mode=seats&owner=example", invalid],
		["view=team&mode=seats&owner=joe&owner=dell", invalid],
		["view=team&mode=seats&example=1", invalid],
	] as const)
		assert.deepEqual(await get(`book?${query}`), expected, query);
});

test("a decision read needs a subject that exists and holds the role it names", async () => {
	const person = `node=party:${party}`;
	const onDeal = `node=deal:${deal}&context=deal`;
	const exclusions = `exclude_people=${provider}&exclude_people=${party}&exclude_firms=${provider}`;
	for (const [query, expected] of [
		[`view=team&${onDeal}`, answered],
		[`view=team&${onDeal}&service=lender&${exclusions}`, answered],
		[`view=team&${person}&context=client`, answered],
		[`view=intro&${person}&context=client`, answered],
		[`view=ref&${person}&context=vendor`, answered],
		[`view=ref&${person}&context=client`, answered],
		[`view=ref&${person}&context=lead`, mismatched],
		[`view=ref&${onDeal}`, mismatched],
		[`view=ref&node=party:${friend}&context=contact`, answered],
		[`view=ref&node=party:${friend}&context=vendor`, mismatched],
		[`view=ref&${person}&context=contact`, mismatched],
		[`view=intro&node=party:${friend}&context=contact`, mismatched],
		[`view=intro&node=party:${friend}&context=contact&form=record`, mismatched],
		[`view=team&node=party:${friend}&context=contact`, mismatched],
		[`view=ref&node=party:${randomUUID()}&context=contact`, missing],
		[`view=ref&node=party:${randomUUID()}&context=vendor`, missing],
		[`view=intro&${person}&context=client&form=record`, answered],
		[`view=ref&${person}&context=vendor&form=record`, answered],
		[`view=intro&${person}&context=client&${exclusions}`, answered],
		[`view=intro&${onDeal}`, mismatched],
		[`view=intro&${person}&context=lead`, mismatched],
		[`view=intro&node=party:${randomUUID()}&context=client`, missing],
		[`view=team&${person}&context=lead`, mismatched],
		[`view=intro&${person}&context=lead&form=record`, mismatched],
		[`view=team&${person}&context=deal`, mismatched],
		[`view=team&${person}&context=client&service=lender`, mismatched],
		[`view=team&node=deal:${deal}&context=client`, mismatched],
		[`view=team&node=deal:${randomUUID()}&context=deal`, missing],
		[`view=team&node=party:${randomUUID()}&context=client`, missing],
		[`view=team&${person}`, invalid],
		[`view=team&context=client`, invalid],
		[`view=team&node=party:example&context=client`, invalid],
		[`view=team&node=${party}&context=client`, invalid],
		[`view=team&${onDeal}&service=architect`, invalid],
		[`view=team&${onDeal}&exclude_people=example`, invalid],
		[`view=team&${onDeal}&form=example`, invalid],
		[`view=team&${onDeal}&view=team`, invalid],
		[`view=team&${onDeal}&example=1`, invalid],
	] as const)
		assert.deepEqual(await get(`decision?${query}`), expected, query);
});

test("an evidence read takes a record id or a deal and service", async () => {
	for (const [id, expected] of [
		[`origin:${deal}`, answered],
		[`offer:${provider}`, missing],
		[`contact:${provider}`, missing],
		[`seat:${deal}:lender`, missing],
		[encodeURIComponent(`seat:${deal}:lender`), missing],
		[`link:${provider}`, missing],
		[`introduction:${provider}`, missing],
		[`ask:${provider}`, missing],
		[`permission:${provider}`, missing],
		[`outcome:${provider}`, missing],
		["introduction:example", invalid],
		["outcome:example", invalid],
		[`seat:${deal}`, invalid],
		[`seat:${deal}:architect`, invalid],
		[`origin:${deal}:lender`, invalid],
		[`example:${deal}`, invalid],
		["origin:example", invalid],
	] as const)
		assert.deepEqual(await get(`evidence/${id}`), expected, id);
});

test("a review read names what to review", async () => {
	for (const [query, expected] of [
		["mode=claims", answered],
		[`mode=claims&cursor=${provider}`, answered],
		["mode=claims&cursor=example", invalid],
		["mode=origins", answered],
		["mode=origins&cursor=example", invalid],
		["mode=origins&cursor=", invalid],
		["mode=origins&example=1", invalid],
		["", invalid],
		["mode=example", invalid],
		["mode=claims&cursor=", invalid],
		["mode=claims&mode=claims", invalid],
		["mode=claims&example=1", invalid],
	] as const)
		assert.deepEqual(await get(`review?${query}`), expected, query);
});

test("each command checks its own body and leaves no receipt when it is refused", async () => {
	for (const [path, body, refused] of writes) {
		assert.deepEqual(await post(path, body), refused, path);
		assert.deepEqual(await post(path, { ...body, example: 1 }), invalid, path);
	}
	assert.equal((await db.query("select from save_receipt")).rowCount, 0);
});

test("a reply is about someone else, and a thank-you names a deal's milestone", async () => {
	const { about_party_id: _about, ...thanks } = reply;
	for (const [body, expected] of [
		[{ ...reply, kind: "not_now" }, missing],
		[{ ...reply, kind: "not_now", about_party_id: party }, invalid],
		[{ ...thanks, kind: "thanked", deal_id: deal, milestone: "opened" }, stale],
		[{ ...thanks, kind: "thanked", deal_id: deal }, invalid],
	] as const)
		assert.deepEqual(
			await post("outcome", body),
			expected,
			JSON.stringify(body),
		);
});

test("a command on one row needs that row's id in its path, and only there", async () => {
	for (const [path, body] of writes.filter(([path]) => path.includes("/"))) {
		const at = (id: string) => path.replace(provider, id);
		assert.deepEqual(await post(at("example"), body), invalid, path);
		assert.deepEqual(await post(path, { ...body, id: provider }), invalid);
	}
});

test("a read-only session is refused before a command's body is read", async () => {
	await db.query(await readSchema("partner-auth.sql"));
	const appOrigin = "https://app.example.test";
	const secret = "test-secret-for-relationships-router-0001";
	const [token, csrf] = [randomUUID(), randomUUID()];
	await db.query(`insert into doctorcre_auth."user"
			(id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
		values ('joe', '${joeId}', 'Example Partner', 'joe@example.test', true, now(), now());
		insert into doctorcre_auth.account
			(id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
		values ('joe', 'joe', 'google', 'joe', now(), now())`);
	await db.query(
		`insert into doctorcre_auth.session
			(id, "userId", token, origin, "csrfToken", "googleAuthenticatedAt", "createdAt", "expiresAt", "updatedAt", read_only)
		values ($1, 'joe', $1, $2, $3, now(), now(), now() + interval '15 minutes', now(), true)`,
		[token, appOrigin, csrf],
	);
	const signature = createHmac("sha256", secret).update(token).digest("base64");
	const adminUrl = new URL(writerUrl);
	adminUrl.username = "postgres";
	const env = {
		PARTNER_APP_ORIGIN: appOrigin,
		PARTNER_AUTH_SECRET: secret,
		PARTNER_AUTH_DATABASE: { connectionString: adminUrl.href },
		DATABASE: { connectionString: readerUrl },
		DATABASE_WRITER: { connectionString: writerUrl },
	};
	const headers = {
		cookie: `__Host-doctorcre_session=${encodeURIComponent(`${token}.${signature}`)}`,
		origin: appOrigin,
		"sec-fetch-site": "same-origin",
		"x-carr-csrf": csrf,
	};
	const url = `${appOrigin}/api/engine/relationships`;
	for (const [path] of writes) {
		const response = await partnerApp.request(
			`${url}/${path}`,
			{ method: "POST", headers, body: "{}" },
			env,
		);
		assert.equal(response.status, 403, path);
		assert.deepEqual(await response.json(), { error: "read_only_session" });
	}
	assert.deepEqual(
		await outcome(
			await partnerApp.request(
				`${url}/book?view=team&mode=seats`,
				{ headers },
				env,
			),
		),
		answered,
	);
});
