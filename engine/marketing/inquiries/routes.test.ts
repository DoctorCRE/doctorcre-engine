import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import type { NextSaveEnv } from "../../next-door.ts";
import type { WriterEnv } from "../../save.ts";
import { copyTest } from "../../test-copy.ts";
import { partnerApi } from "../../worker.ts";
import { marketingInquiries } from "./routes.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const id = (n: number) =>
	`23261000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const bindings = {
	DATABASE: { connectionString },
	DATABASE_WRITER: { connectionString },
};
const [newLead, knownContact, needsReview] = [id(701), id(702), id(703)];
const [prospect, oak, pine] = [id(801), id(802), id(803)];
const path = "/api/engine/marketing/inquiries";

function asPartner(slug: string) {
	const partner = new Hono<WriterEnv>();
	partner.use("*", async (c, next) => {
		c.set("partner", { slug, display: "Example Partner" });
		await next();
	});
	partner.route("/", partnerApi);
	return partner;
}
const partnerA = asPartner("partner_a");
const partnerB = asPartner("partner_b");
const signedOut = new Hono<NextSaveEnv>().route(
	"/api/engine",
	marketingInquiries,
);

const markSeen = (key: number, inquiry = needsReview, partner = partnerA) =>
	partner.request(
		`${path}/${inquiry}/seen`,
		{ method: "POST", body: JSON.stringify({ idempotency_key: id(key) }) },
		bindings,
	);

before(async () => {
	await setup();
	await db.query(`
		begin;
		set local engine.job = 'intake';
		insert into role (slug, label) values ('lead', 'Lead') on conflict do nothing;
		insert into stage (role, slug, label) values ('lead', 'new', 'New') on conflict do nothing;
		insert into party (id, kind, name, how_found) values
			('${id(1)}', 'person', 'Example Partner A', null),
			('${id(2)}', 'person', 'Example Partner B', null),
			('${prospect}', 'person', 'Dr. Example Prospect', 'marketing_post'),
			('${oak}', 'company', 'Oak Dental', null),
			('${pine}', 'company', 'Pine Family Dental', null);
		insert into app_user (id, slug, is_account_partner) values ('${id(1)}', 'partner_a', true), ('${id(2)}', 'partner_b', true);
		insert into party_role (party_id, role, stage) values ('${prospect}', 'lead', 'new');
		insert into party_email (party_id, address, label) values
			('${prospect}', 'prospect@example.test', 'work'), ('${pine}', 'office@pine.example.test', 'work');
		insert into party_phone (party_id, number, label) values ('${oak}', '+12025550143', 'work');
		insert into social_account (id, platform, owner_party_id, handle)
		values ('${id(1)}', 'facebook', '${id(1)}', 'example-facebook');
		insert into idea (id, angle, hook, pillar, is_exploration)
		values ('${id(101)}', 'Lease renewal timing', 'Example hook', 'Example pillar', true);
		insert into post (id, social_account_id, platform, format, scheduled_at, status, published_at, platform_post_id, idea_id)
		values ('${id(201)}', '${id(1)}', 'facebook', 'text', '2025-01-01', 'published', '2025-01-01', '201', '${id(101)}');
		insert into ad (id, created_by_user_id, post_id, name)
		values ('${id(301)}', '${id(1)}', '${id(201)}', 'Harbor City dental suites');
		insert into tracked_link (code, post_id, destination, offer, ad_id) values
			('aud0001', '${id(201)}', 'https://go.example.test/inquire/aud0001', 'lease_timeline_audit', null),
			('aud0003', '${id(201)}', 'https://go.example.test/inquire/aud0003', 'lease_timeline_audit', '${id(301)}');
		commit;
		begin;
		set local engine.job = 'marketing_inquiry';
		insert into marketing_attribution (party_id, post_id, how, link_code)
		values ('${prospect}', '${id(201)}', 'tracked_link', 'aud0001');
		insert into marketing_inquiry (id, received_at, link_code, post_id, offer, name, email, phone,
			practice_name, practice_type, city, timing, note, heard_about, brief_opt_in,
			sms_opt_in, sms_opt_in_at, sms_opt_in_route, sms_consent_version, outcome, party_id) values
			('${newLead}', '2027-01-10T15:00:00Z', 'aud0001', '${id(201)}', 'lease_timeline_audit',
				'Dr. Example Prospect', 'prospect@example.test', null, null, null, null, null, null, null,
				default, default, null, null, null, 'new_lead', '${prospect}'),
			('${knownContact}', '2027-01-11T15:00:00Z', 'aud0003', '${id(201)}', 'lease_timeline_audit',
				'Dr. Example Prospect', 'prospect@example.test', null, null, null, null, 'not_sure', null, null,
				true, default, null, null, null, 'known_contact', '${prospect}'),
			('${needsReview}', '2027-01-12T15:04:00Z', 'aud0003', '${id(201)}', 'lease_timeline_audit',
				'Dr. Example Prospect', 'office@pine.example.test', '+12025550143', 'Oak Dental', 'dental', 'Harbor City',
				'one_to_three_years', 'Renewal is next spring.', 'A colleague shared it in a group chat.',
				default, true, '2027-01-12T15:04:00Z', '/inquire/aud0003', 'v1', 'needs_review', null);
		commit;
	`);
});
after(cleanup);

const listed = async () => {
	const response = await partnerA.request(path, {}, bindings);
	assert.equal(response.status, 200);
	const body = (await response.json()) as {
		inquiries: Record<string, unknown>[];
	};
	return body.inquiries;
};

test("partners list unseen inquiries newest first with their source and matches", async () => {
	const inquiries = await listed();
	assert.deepEqual(
		inquiries.map((inquiry) => inquiry.id),
		[needsReview, knownContact, newLead],
	);
	const source = {
		post_id: id(201),
		platform: "facebook",
		post_name: "Lease renewal timing",
	};
	const paid = {
		...source,
		ad_id: id(301),
		ad_name: "Harbor City dental suites",
	};
	assert.deepEqual(inquiries[0], {
		id: needsReview,
		received_at: "2027-01-12T15:04:00+00:00",
		offer: { slug: "lease_timeline_audit", label: "Lease timeline audit" },
		source: paid,
		outcome: "needs_review",
		party: null,
		matches: [
			{ party_id: oak, name: "Oak Dental", matched_on: "phone" },
			{ party_id: pine, name: "Pine Family Dental", matched_on: "email" },
		],
		name: "Dr. Example Prospect",
		email: "office@pine.example.test",
		phone: "+12025550143",
		practice_name: "Oak Dental",
		practice_type: "dental",
		city: "Harbor City",
		timing: "one_to_three_years",
		note: "Renewal is next spring.",
		heard_about: "A colleague shared it in a group chat.",
		brief_opt_in: false,
		sms_opt_in: true,
	});
	const party = { party_id: prospect, name: "Dr. Example Prospect" };
	assert.deepEqual(
		[
			inquiries[1]?.party,
			inquiries[1]?.matches,
			inquiries[1]?.source,
			inquiries[1]?.brief_opt_in,
			inquiries[1]?.sms_opt_in,
		],
		[party, [], paid, true, false],
	);
	assert.deepEqual(
		[
			inquiries[2]?.party,
			inquiries[2]?.matches,
			inquiries[2]?.source,
			inquiries[2]?.practice_type,
			inquiries[2]?.heard_about,
			inquiries[2]?.brief_opt_in,
			inquiries[2]?.sms_opt_in,
		],
		[
			party,
			[],
			{ ...source, ad_id: null, ad_name: null },
			null,
			null,
			false,
			false,
		],
	);
});

test("the inquiry list refuses without a reader or a partner", async () => {
	const down = await partnerA.request(path, {}, {});
	assert.equal(down.status, 503);
	assert.deepEqual(await down.json(), { error: "database_unavailable" });
	for (const response of [
		await signedOut.request(path, {}, bindings),
		await asPartner("partner_unknown").request(path, {}, bindings),
	]) {
		assert.equal(response.status, 422);
		assert.deepEqual(await response.json(), { error: "unauthenticated" });
	}
});

test("marking seen refuses in the drawn order", async () => {
	const refusals = [
		[
			partnerA.request(`${path}/not-a-uuid/seen`, { method: "POST" }, {}),
			404,
			"not_found",
		],
		[
			partnerA.request(`${path}/${needsReview}/seen`, { method: "POST" }, {}),
			503,
			"database_unavailable",
		],
		[
			signedOut.request(
				`${path}/${needsReview}/seen`,
				{ method: "POST" },
				bindings,
			),
			422,
			"unauthenticated",
		],
		[
			partnerA.request(
				`${path}/${needsReview}/seen`,
				{ method: "POST", body: JSON.stringify({ idempotency_key: "x" }) },
				bindings,
			),
			400,
			"invalid_request",
		],
		[markSeen(10, id(799)), 404, "not_found"],
		[
			markSeen(11, id(799), asPartner("partner_unknown")),
			422,
			"unauthenticated",
		],
	] as const;
	for (const [pending, status, error] of refusals) {
		const response = await pending;
		assert.equal(response.status, status, error);
		assert.deepEqual(await response.json(), { error });
	}
	assert.deepEqual(
		(await db.query("select * from marketing_inquiry_seen")).rows,
		[],
	);
});

test("R-20 marking seen saves once, replays its key and keeps the first mark", async () => {
	const first = await markSeen(20);
	assert.equal(first.status, 200);
	const seen = (await first.json()) as Record<string, unknown>;
	assert.deepEqual(Object.keys(seen).sort(), [
		"inquiry_id",
		"seen_at",
		"seen_by",
	]);
	assert.equal(seen.inquiry_id, needsReview);
	assert.equal(seen.seen_by, "partner_a");
	for (const response of [
		await markSeen(20),
		await markSeen(21),
		await markSeen(22, needsReview, partnerB),
	]) {
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), seen);
	}
	const reused = await markSeen(20, knownContact);
	assert.equal(reused.status, 409);
	assert.deepEqual(await reused.json(), { error: "key_reuse" });
	assert.equal(
		(await db.query("select count(*)::int as n from marketing_inquiry_seen"))
			.rows[0]?.n,
		1,
	);
	assert.deepEqual(
		(await listed()).map((inquiry) => inquiry.id),
		[knownContact, newLead],
	);
});
