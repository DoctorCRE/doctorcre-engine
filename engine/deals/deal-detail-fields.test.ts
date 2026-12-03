import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { useFixturePartners } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, request } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const placeholderDeal = id(30);
const unreviewedMarketDeal = id(31);
const editedMarketDeal = id(32);
const originalDeal = id(33);
const renewalDeal = id(34);
const renewalWithoutTerms = id(35);
const historicalRenewal = id(36);

before(async () => {
	await setup();
	await useFixturePartners(db);
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into how_found (slug, label) values ('inbound', 'Inbound');
		insert into party (id, kind, name, how_found) values
			('${id(1)}', 'person', 'Example Partner', null),
			('${id(2)}', 'company', 'Example Clinic', 'inbound');
		insert into app_user (id, slug) values ('${id(1)}', 'partner_a');
		insert into role (slug, label) values ('client', 'Client');
		insert into party_role (party_id, role) values ('${id(2)}', 'client');
		insert into deal_kind (slug, label) values ('lease', 'Lease');
		insert into deal_reason (slug, label) values ('renewal', 'Renewal');
		insert into market (id, name) values ('${id(3)}', 'Example East');

		insert into deal (id, name, kind, owner_user_id) values
			('${placeholderDeal}', 'Example unspecified market deal', 'lease', '${id(1)}'),
			('${unreviewedMarketDeal}', 'Example unreviewed market deal', 'lease', '${id(1)}'),
			('${editedMarketDeal}', 'Example reassigned market deal', 'lease', '${id(1)}'),
			('${originalDeal}', 'Example original lease deal', 'lease', '${id(1)}'),
			('${historicalRenewal}', 'Example historical renewal', 'lease', '${id(1)}');
		-- Earlier copies kept the market placeholder as the imported city.
		insert into imported_deal_board (deal_id, city) values
			('${placeholderDeal}', 'Market unspecified in source'),
			('${unreviewedMarketDeal}', 'Market unspecified until reviewed'),
			('${editedMarketDeal}', 'Market unspecified in source');
		insert into imported_deal_board (deal_id, closed_on, renewal_lease_unrecorded)
			values ('${historicalRenewal}', '2024-06-30', true);
		commit;`);
	await db.query(`begin;
		select set_config('engine.user_id', '${id(1)}', true);
		update deal set market_id = '${id(3)}' where id = '${editedMarketDeal}';

		insert into document_kind (slug, label) values ('other', 'Other');
		insert into document
			(id, deal_id, kind, name, r2_bucket, r2_key, content_type, sha256, bytes, version, supersedes_id, created_at)
			values
			('${id(101)}', '${placeholderDeal}', 'other', 'Example plan.pdf', 'deal_documents',
			 'example/plan-1', 'application/pdf', repeat('a', 64), 10, 1, null, '2025-01-01'),
			('${id(102)}', '${placeholderDeal}', 'other', 'Example plan.pdf', 'deal_documents',
			 'example/plan-2', 'application/pdf', repeat('b', 64), 11, 2, '${id(101)}', '2025-01-02'),
			('${id(103)}', '${originalDeal}', 'other', 'Example plan.pdf', 'deal_documents',
			 'example/other-plan', 'application/pdf', repeat('c', 64), 12, 1, null, '2025-01-03');

		insert into property (id, address) values
			('${id(81)}', '100 Example Road'),
			('${id(82)}', '200 Example Avenue'),
			('${id(83)}', '300 Example Lane');
		insert into deal_party (deal_id, party_id, role)
			values ('${originalDeal}', '${id(2)}', 'client');
		insert into deal_property (deal_id, property_id)
			values ('${originalDeal}', '${id(81)}');
		insert into lease (id, deal_id, party_id, property_id) values
			('${id(85)}', '${originalDeal}', '${id(2)}', '${id(81)}'),
			('${id(86)}', null, '${id(2)}', '${id(83)}');
		insert into deal (id, name, kind, reason, renews_lease_id, owner_user_id) values
			('${renewalDeal}', 'Example renewal deal', 'lease', 'renewal', '${id(85)}', '${id(1)}'),
			('${renewalWithoutTerms}', 'Example renewal without prior terms', 'lease', 'renewal', '${id(86)}', '${id(1)}');
		insert into deal_party (deal_id, party_id, role)
			values ('${renewalDeal}', '${id(2)}', 'client');
		insert into deal_property (deal_id, property_id)
			values ('${renewalDeal}', '${id(82)}');
		insert into lease (id, deal_id, party_id, property_id)
			values ('${id(87)}', '${renewalDeal}', '${id(2)}', '${id(82)}');

		insert into document (id, name, r2_bucket, r2_key, content_type) values
			('${id(91)}', 'Example signed lease.pdf', 'deal_documents', 'example/signed-lease', 'application/pdf'),
			('${id(92)}', 'Example lease amendment.pdf', 'deal_documents', 'example/lease-amendment', 'application/pdf'),
			('${id(93)}', 'Example signed renewal.pdf', 'deal_documents', 'example/signed-renewal', 'application/pdf');
		insert into lease_version (id, lease_id, version, document_id, expiration_on, created_at) values
			('${id(95)}', '${id(85)}', 1, '${id(91)}', '2030-06-30', '2025-02-01'),
			('${id(96)}', '${id(85)}', 2, '${id(92)}', '2031-06-30', '2025-03-01'),
			('${id(97)}', '${id(87)}', 1, '${id(93)}', '2035-06-30', '2025-04-01');
		commit;`);
});

after(async () => {
	await db.query("rollback");
	await cleanup();
});

async function detail(deal: string) {
	const response = await request(
		{ user: "partner_a" },
		`deals/${deal}`,
		{ method: "GET" },
		{ DEALS_READ_SCHEMA: "next" },
	);
	assert.equal(response.status, 200, `deal ${deal}`);
	const body: unknown = await response.json();
	assert.ok(body && typeof body === "object");
	return body as Record<string, unknown>;
}

test("signed-in deal detail clears only the exact copied market placeholder and honors a later market edit", async () => {
	const placeholder = await detail(placeholderDeal);
	const unreviewed = await detail(unreviewedMarketDeal);
	const edited = await detail(editedMarketDeal);

	assert.deepEqual(
		{
			placeholder: placeholder.market,
			unreviewed: unreviewed.market,
			edited: edited.market,
		},
		{
			placeholder: null,
			unreviewed: "Market unspecified until reviewed",
			edited: "Example East",
		},
	);
});

test("signed-in deal detail lists both document versions with their predecessor IDs in newest-first order", async () => {
	const body = await detail(placeholderDeal);
	assert.ok("documents" in body && Array.isArray(body.documents));
	assert.deepEqual(
		body.documents.map(({ id, name, version, supersedes_id }) => ({
			id,
			name,
			version,
			supersedes_id,
		})),
		[
			{
				id: id(102),
				name: "Example plan.pdf",
				version: 2,
				supersedes_id: id(101),
			},
			{
				id: id(101),
				name: "Example plan.pdf",
				version: 1,
				supersedes_id: null,
			},
		],
	);
});

test("signed-in deal detail shows the renewal source lease separately from the deal's own lease", async () => {
	const renewal = await detail(renewalDeal);
	const withoutTerms = await detail(renewalWithoutTerms);
	const ordinary = await detail(originalDeal);
	const historical = await detail(historicalRenewal);

	assert.partialDeepStrictEqual(renewal.lease, {
		id: id(97),
		expiration_on: "2035-06-30",
	});
	assert.partialDeepStrictEqual(renewal.properties, [
		{ id: id(82), address: "200 Example Avenue" },
	]);
	assert.equal(historical.reason, "renewal");
	assert.equal(historical.renewal_lease_unrecorded, true);

	const source = ({
		renews_lease_id,
		renews_lease,
	}: Record<string, unknown>) => ({
		renews_lease_id,
		renews_lease,
	});
	assert.deepEqual(
		{
			renewal: source(renewal),
			withoutTerms: source(withoutTerms),
			ordinary: source(ordinary),
			historical: source(historical),
		},
		{
			renewal: {
				renews_lease_id: id(85),
				renews_lease: {
					address: "100 Example Road",
					expiration_on: "2031-06-30",
				},
			},
			withoutTerms: {
				renews_lease_id: id(86),
				renews_lease: { address: "300 Example Lane", expiration_on: null },
			},
			ordinary: { renews_lease_id: null, renews_lease: null },
			historical: { renews_lease_id: null, renews_lease: null },
		},
	);
});
