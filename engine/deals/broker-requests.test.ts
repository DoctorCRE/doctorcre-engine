import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type {
	BrokerClaimReview,
	BrokerRequests,
} from "../../shared/broker-requests.ts";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, request } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const deal = id(1);
const outside = id(2);
const first = id(3);
const second = id(4);
const third = id(5);
const unknown = id(6);
const agentA = id(7);
const agentB = id(8);
const market = id(9);
const former = id(10);
const client = id(11);
const user = id(12);
const reply = id(13);
const file = id(14);
const foreignFile = id(15);
const actor = { user: "example-partner" };
const path = `broker-requests/${deal}`;

before(async () => {
	await setup();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into role (slug, label) values ('market_agent', 'Market agent'), ('listing_agent', 'Listing agent'), ('client', 'Client') on conflict do nothing;
		insert into party (id, kind, name) values
			('${agentA}', 'person', 'Example Listing A'), ('${agentB}', 'person', 'Example Listing B'),
			('${market}', 'person', 'Example Market Contact'), ('${former}', 'person', 'Example Former Listing'),
			('${client}', 'person', 'Example Confidential Client'), ('${user}', 'person', 'Example Partner');
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		update party set how_found = 'referral' where id = '${client}';
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into app_user (id, slug) values ('${user}', '${actor.user}');
		insert into party_email (party_id, address, label, is_primary) values
			('${agentA}', 'a@example.test', 'work', true), ('${agentB}', 'b@example.test', 'work', true);
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example Confidential Deal', '${user}'), ('${outside}', 'Example Outside Deal', '${user}');
		insert into deal_party (deal_id, party_id, role) values
			('${deal}', '${agentA}', 'listing_agent'), ('${deal}', '${market}', 'market_agent'), ('${deal}', '${client}', 'client');
		insert into property (id, address) values
			('${first}', '1 Sample A Road'), ('${second}', '2 Sample B Road'), ('${third}', '3 Sample C Road'), ('${unknown}', '4 Sample D Road');
		insert into deal_property (deal_id, property_id) values
			('${deal}', '${first}'), ('${deal}', '${second}'), ('${deal}', '${third}'), ('${outside}', '${unknown}');
		insert into building_ownership (property_id, party_id, kind, source, ended_on) values
			('${first}', '${agentA}', 'listing_agent', 'Example sign', null),
			('${second}', '${agentB}', 'listing_agent', 'Example flyer', null),
			('${third}', '${former}', 'listing_agent', 'Example old listing', '2000-01-01');
		insert into suite (property_id, label, condition) values ('${first}', 'Suite A', 'Warm shell');
		insert into offer (deal_id, property_id, from_party_id, from_role, round, offered_at, rent_per_sf_yr, other_terms)
			values ('${deal}', '${first}', '${agentA}', 'listing_agent', 1, '2026-10-05', 32, 'Example quote A 99'),
			('${deal}', '${first}', '${client}', 'client', 2, '2026-10-06', 15, 'Confidential ceiling');
		insert into activity (id, kind, happened_at, from_party_id) values ('${reply}', 'email', '2026-10-07', '${agentA}');
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${reply}', '<example-reply@example.test>', 'a@example.test', 'Example reply', 'Delivery is a cold shell. Asking $38. Monthly utility reimbursement $4. Asking $38. Utilities are $4 per month. Asking $38/sf. Parking $75/mo. Annual rent: $38. Parking $75/mo.');
		insert into activity_about (activity_id, deal_id) values ('${reply}', '${deal}');
		insert into email_mailbox (activity_id, user_id) values ('${reply}', '${user}');
		insert into document_kind (slug, label) values ('other', 'Other') on conflict do nothing;
		insert into document (id, deal_id, kind, name, r2_bucket, r2_key, content_type, sha256, bytes) values
			('${file}', '${deal}', 'other', 'Example flyer.pdf', 'deal_documents', 'example-flyer', 'application/pdf', repeat('a', 64), 12),
			('${foreignFile}', '${outside}', 'other', 'Example outside.pdf', 'deal_documents', 'example-outside', 'application/pdf', repeat('b', 64), 12);
		insert into document_extraction (document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
			values ('${file}', '${deal}', now(), 'example', '1', '1', 'produced', array['The suite will be delivered as-is. Asking $42.75 per SF per year NNN.']),
			('${foreignFile}', '${outside}', now(), 'example', '1', '1', 'produced', array['Delivery is a cold shell.']);
		commit;`);
});
after(cleanup);

async function review(input: object) {
	return request(actor, `${path}/compare`, {
		method: "POST",
		body: JSON.stringify(input),
	});
}

const answer = (kind: "reply" | "document", id: string, quote: string) => ({
	kind,
	id,
	quote,
});

test("resolves listing and market contacts and drafts only that property's open questions", async () => {
	const response = await request(actor, path, {});
	assert.equal(response.status, 200);
	const result: BrokerRequests = await response.json();
	assert.deepEqual(
		result.groups.map(({ contact }) => contact),
		[
			{
				kind: "listing_agent",
				id: agentA,
				name: "Example Listing A",
				email: "a@example.test",
			},
			{
				kind: "listing_agent",
				id: agentB,
				name: "Example Listing B",
				email: "b@example.test",
			},
			{
				kind: "market_contact",
				id: market,
				name: "Example Market Contact",
				email: null,
			},
		],
	);
	assert.deepEqual(result.groups[1]?.open_questions, [
		"dimensions",
		"utilities",
		"restrictions",
		"parking",
		"delivery",
		"availability",
		"rate",
		"economic_terms",
		"documents",
	]);
	assert.equal(result.groups[0]?.open_questions.includes("delivery"), false);
	assert.equal(result.groups[0]?.open_questions.includes("rate"), false);
	for (const [index, own, other, recipient] of [
		[0, "1 Sample A Road", "2 Sample B Road", "a"],
		[1, "2 Sample B Road", "1 Sample A Road", "b"],
	] as const) {
		const draft = result.groups[index]?.draft;
		assert.ok(draft);
		assert.equal(draft.to, `${recipient}@example.test`);
		const copy = `${draft.subject}\n${draft.body}`;
		assert.ok(copy.includes(own));
		assert.ok(!copy.includes(other));
		assert.doesNotMatch(
			copy,
			/3 Sample C Road|99|Confidential|\$32|\$15|Example Market Contact/,
		);
	}
});

test("keeps a naked amount unpriced and recognizes explicitly stated pricing without normalization", async () => {
	for (const [source, quote, state] of [
		[answer("reply", reply, "$38"), "$38", "unpriced"],
		[
			answer("reply", reply, "$38. Monthly utility reimbursement $4."),
			"$38. Monthly utility reimbursement $4.",
			"unpriced",
		],
		[
			answer("document", file, "$42.75 per SF per year NNN"),
			"$42.75 per SF per year NNN",
			"quoted",
		],
	] as const) {
		const response = await review({
			property_id: first,
			question: "rate",
			incoming: source,
		});
		assert.equal(response.status, 200);
		const result: BrokerClaimReview = await response.json();
		assert.equal(result.incoming.quote, quote);
		assert.equal(result.pricing, state);
	}
});

for (const quote of [
	"Asking $38. Utilities are $4 per month.",
	"Asking $38/sf. Parking $75/mo",
]) {
	test(`keeps the rate unpriced in ${quote}`, async () => {
		const response = await review({
			property_id: first,
			question: "rate",
			incoming: answer("reply", reply, quote),
		});
		assert.equal(response.status, 200);
		const result: BrokerClaimReview = await response.json();
		assert.equal(result.pricing, "unpriced");
	});
}

test("prices several dollar amounts when each has a stated basis", async () => {
	const quote = "Annual rent: $38. Parking $75/mo.";
	const response = await review({
		property_id: first,
		question: "rate",
		incoming: answer("reply", reply, quote),
	});
	assert.equal(response.status, 200);
	const result: BrokerClaimReview = await response.json();
	assert.equal(result.pricing, "quoted");
});

test("files and replies surface contradictory evidence while preserving the prior claim", async () => {
	for (const source of [
		answer("reply", reply, "cold shell"),
		answer("document", file, "as-is"),
	]) {
		const response = await review({
			property_id: first,
			question: "delivery",
			incoming: source,
		});
		assert.equal(response.status, 200);
		const result: BrokerClaimReview = await response.json();
		assert.equal(result.state, "disputed");
		assert.equal(result.recorded?.quote, "Warm shell");
		assert.equal(result.incoming.quote, source.quote);
		assert.deepEqual(result.incoming.source, {
			kind: source.kind,
			id: source.id,
		});
	}
	const { rows } = await db.query(
		"select condition from suite where property_id = $1",
		[first],
	);
	assert.deepEqual(rows, [{ condition: "Warm shell" }]);
});

test("rejects unfiled evidence, another property and wording absent from the source", async () => {
	const input = {
		property_id: first,
		question: "delivery",
		incoming: answer("document", foreignFile, "cold shell"),
	};
	assert.equal((await review(input)).status, 404);
	assert.equal(
		(
			await review({
				...input,
				property_id: unknown,
				incoming: answer("reply", reply, "cold shell"),
			})
		).status,
		404,
	);
	assert.equal(
		(
			await review({
				...input,
				incoming: answer("reply", reply, "fabricated condition"),
			})
		).status,
		422,
	);
});

test("uses an earlier filed claim when a question has no recorded answer", async () => {
	const response = await review({
		property_id: second,
		question: "delivery",
		earlier: answer("document", file, "as-is"),
		incoming: answer("reply", reply, "cold shell"),
	});
	assert.equal(response.status, 200);
	const result: BrokerClaimReview = await response.json();
	assert.equal(result.state, "disputed");
	assert.deepEqual(result.recorded, {
		quote: "as-is",
		source: { kind: "document", id: file },
	});
});
