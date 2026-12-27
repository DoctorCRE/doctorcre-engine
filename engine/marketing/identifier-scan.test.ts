import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { nextTransaction } from "../next-connection.ts";
import { copyTest } from "../test-copy.ts";
import { postTextLinks, scanPostIdentifiers } from "./identifier-scan.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const client = "00000000-0000-4000-8000-000000000021";
const partner = "00000000-0000-4000-8000-000000000022";
const company = "00000000-0000-4000-8000-000000000023";

before(async () => {
	await setup();
	await db.query(`
		set engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${client}', 'company', 'Example Dental'),
			('${partner}', 'person', 'Example Partner'),
			('${company}', 'company', 'Example Brokerage'),
			(gen_random_uuid(), 'company', '架空歯科');
		insert into app_user (id, slug, is_account_partner) values ('${partner}', 'partner_a', true);
		insert into social_account (platform, owner_party_id, handle) values ('facebook', '${company}', 'example-brokerage');
		insert into party_email (party_id, address, label) values
			('${client}', 'contact@example.test', 'work'),
			('${partner}', 'partner@example.test', 'work');
		insert into party_phone (party_id, number, label) values ('${client}', '+12025550121', 'work');
		insert into property (address) values ('48 Example Lane');
	`);
});
after(cleanup);

const scan = (...text: string[]) =>
	nextTransaction(connectionString, "job", (db) =>
		scanPostIdentifiers(db, text),
	);

test("stored client identifiers match normalized text and formatted contact details", async () => {
	assert.deepEqual(
		await scan(
			"Ask EXAMPLE—DENTAL (202) 555-0121 or CONTACT@EXAMPLE.TEST.",
			"48 example lane",
		),
		[
			{ kind: "address" },
			{ kind: "email" },
			{ kind: "name" },
			{ kind: "phone" },
		],
	);
	assert.deepEqual(await scan("See https://example.test/?q=Example%20Dental"), [
		{ kind: "name" },
	]);
});

test("the identifier scan matches names written outside the Latin alphabet", async () => {
	assert.deepEqual(await scan("Practice: 架空歯科."), [{ kind: "name" }]);
});

test("a truncated Unicode character does not prevent identifier matching", async () => {
	assert.deepEqual(await scan("Example Dental\uD83D"), [{ kind: "name" }]);
});

test("partial names, the partners and the brokerage pass the text scan", async () => {
	assert.deepEqual(
		await scan(
			"Example Dentally is unrelated. Example Partner, partner@example.test, Example Brokerage",
		),
		[],
	);
});

test("link detection skips dotted abbreviations and extracts actual links", () => {
	assert.deepEqual(
		postTextLinks(
			"45 sq.ft. with Dr.CRE. See (https://example.test/link), www.example.org and example.com/info.",
		),
		["https://example.test/link", "www.example.org", "example.com/info"],
	);
});

test("an invalid link escape is reported without exposing the link or aborting the scan", async (t) => {
	const log = t.mock.method(console, "warn", () => {});
	assert.deepEqual(
		await scan("Example Dental https://example.test/private-segment%FF"),
		[{ kind: "name" }],
	);
	assert.equal(log.mock.callCount(), 1);
	assert.doesNotMatch(
		JSON.stringify(log.mock.calls[0]?.arguments),
		/private-segment/,
	);
});
