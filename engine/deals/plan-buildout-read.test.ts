import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { z } from "zod";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, save } = doorTest();
const user = { user: "example-partner" };
const partner = randomUUID();
const tenant = randomUUID();
const landlord = randomUUID();
const builder = randomUUID();
const property = randomUUID();
const suiteA = randomUUID();
const suiteB = randomUUID();
const deal = randomUUID();
const lease = randomUUID();
const leaseFile = randomUUID();
const oldBid = randomUUID();
const newBid = randomUUID();
const otherBid = randomUUID();
const commission = randomUUID();
const invoices = Array.from({ length: 24 }, (_, n) => ({
	id: randomUUID(),
	filed: `2026-11-${String(6 + n).padStart(2, "0")}T15:00Z`,
}));

// Distinct filing times keep the newest-first order independent of random ids.
const file = (
	id: string,
	name: string,
	filed: string,
	version = 1,
	supersedes = "null",
) =>
	`('${id}', '${deal}', 'other', '${name}', 'deal_documents', 'example-${id}', 'application/pdf', '${id.replaceAll("-", "").padEnd(64, "0")}', 12, ${version}, ${supersedes}, '${filed}')`;

before(async () => {
	await setup();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into role (slug, label) values ('client', 'Client'), ('landlord', 'Landlord'), ('contractor', 'Contractor') on conflict do nothing;
		insert into how_found values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name, how_found) values
			('${partner}', 'person', 'Example Partner', null),
			('${tenant}', 'company', 'Example Dental', 'referral'),
			('${landlord}', 'company', 'Example Landlord LLC', null),
			('${builder}', 'company', 'Example Builders', null);
		insert into party_role (party_id, role) values ('${tenant}', 'client'), ('${builder}', 'contractor');
		insert into party_email (party_id, address, label, is_primary) values
			('${landlord}', 'lease@example.test', 'work', true), ('${builder}', 'bids@example.test', 'work', true);
		insert into app_user (id, slug) values ('${partner}', '${user.user}');
		insert into property (id, address) values ('${property}', '1 Example Way');
		insert into suite (id, property_id, label, area_sf, area_basis) values
			('${suiteA}', '${property}', '100', 1500, 'rentable'), ('${suiteB}', '${property}', '110', 1000, 'rentable');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Dental Lease', '${partner}');
		insert into deal_property values ('${deal}', '${property}');
		insert into deal_party (deal_id, party_id, role) values
			('${deal}', '${tenant}', 'client'), ('${deal}', '${landlord}', 'landlord'), ('${deal}', '${builder}', 'contractor');
		insert into document_kind (slug, label) values ('other', 'Other'), ('lease', 'Lease') on conflict do nothing;
		insert into document (id, deal_id, kind, name, r2_bucket, r2_key, content_type, sha256, bytes, version, supersedes_id, created_at) values
			${file(leaseFile, "Example lease.pdf", "2026-11-01T15:00Z")},
			${file(oldBid, "Example Builders bid.pdf", "2026-11-02T15:00Z")},
			${file(otherBid, "Other quote.pdf", "2026-11-03T15:00Z")},
			${file(commission, "Commission invoice.pdf", "2026-11-04T15:00Z")},
			${invoices.map(({ id, filed }, n) => file(id, `Paid invoice ${n + 1}.pdf`, filed)).join(",\n")};
		insert into document (id, deal_id, kind, name, r2_bucket, r2_key, content_type, sha256, bytes, version, supersedes_id, created_at) values
			${file(newBid, "Example Builders bid.pdf", "2026-11-05T15:00Z", 2, `'${oldBid}'`)};
		insert into document_extraction (document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages) values
			('${oldBid}', '${deal}', now(), 'example', '1', '1', 'produced', array['Electrical $99,000']),
			('${newBid}', '${deal}', now(), 'example', '1', '1', 'produced', array['Electrical $30,000', 'Plumbing $12,500']),
			('${otherBid}', '${deal}', now(), 'example', '1', '1', 'produced', array['Electrical $28,000\nHVAC $22,000']);
		insert into lease (id, party_id, property_id, deal_id) values ('${lease}', '${tenant}', '${property}', '${deal}');
		insert into lease_version (id, lease_id, version, document_id, executed_on, commencement_on, expiration_on, ti_per_sf, rent_days_after_delivery, other_terms)
			values ('${lease}', '${lease}', 1, '${leaseFile}', '2026-11-01', '2027-03-01', '2032-02-28', 40, 90,
				'Tenant''s Work: Tenant shall install plumbing at Tenant''s expense.');
		insert into lease_suite (lease_version_id, lease_id, property_id, suite_id) values
			('${lease}', '${lease}', '${property}', '${suiteA}'), ('${lease}', '${lease}', '${property}', '${suiteB}');
		commit;`);
});
after(cleanup);

const read = async (path: string) => save(user, path, {}, "GET");

test("reads the deal's current bids, leased area and parties without changing a record, past newer paid invoices", async () => {
	const changes = async () =>
		Number(
			(await db.query("select count(*) as n from change")).rows[0]?.n ?? 0,
		);
	const before = await changes();
	const [status, body] = await read(`buildout/${deal}`);
	assert.equal(status, 200, JSON.stringify(body));
	const buildout = z
		.looseObject({
			bids: z.array(
				z.object({
					file: z.object({ id: z.string() }),
					total_cents: z.number().nullable(),
					open_trades: z.array(z.string()),
					contractor: z.string().nullable(),
				}),
			),
			drafts: z.array(
				z.object({
					kind: z.string(),
					to: z.string(),
					emails: z.array(z.string()),
				}),
			),
			proof: z.array(z.object({ files: z.array(z.unknown()) })),
		})
		.parse(body);
	assert.deepEqual(
		buildout.bids.map(({ file, total_cents, open_trades, contractor }) => [
			file.id,
			total_cents,
			open_trades,
			contractor,
		]),
		[
			[newBid, 4_250_000, ["HVAC"], "Example Builders"],
			[otherBid, 5_000_000, ["Plumbing"], null],
		],
	);
	assert.deepEqual(buildout.allowance, {
		unit: "per_sf",
		per_sf_cents: 4000,
		area_sf: 2500,
		area_basis: "rentable",
		total_cents: 10_000_000,
		source: "Lease version 1",
	});
	assert.deepEqual(buildout.rent_start, {
		basis: "after_delivery",
		days: 90,
		source: "Lease version 1",
	});
	assert.deepEqual(
		buildout.drafts.map(({ kind, to, emails }) => [kind, to, emails]),
		[
			["missing_bid", "Example Builders", ["bids@example.test"]],
			["missing_bid", "Contractor", []],
			["estoppel", "Example Landlord LLC", ["lease@example.test"]],
		],
	);
	assert.equal(buildout.proof[0]?.files.length, invoices.length);
	assert.equal(await changes(), before, "reading the build-out writes nothing");
});

test("an unknown deal is not found and a malformed one never reaches the database", async () => {
	assert.equal((await read(`buildout/${randomUUID()}`))[0], 404);
	assert.equal((await read("buildout/not-a-deal"))[0], 404);
	assert.equal((await read(`buildout/${deal}?extra=1`))[0], 400);
});
