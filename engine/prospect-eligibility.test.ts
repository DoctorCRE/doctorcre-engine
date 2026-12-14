import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "kysely";
import { refusedPhone } from "./contact-holds.ts";
import {
	candidateQuery,
	candidates,
	categories,
} from "./lead-management/hub.ts";
import { nextTransaction } from "./next-connection.ts";
import { candidateIdentity, prospectBlock } from "./prospect-eligibility.ts";
import { copyTest } from "./test-copy.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const partner = id(1);
const held = id(2);
const client = id(3);
const archived = id(4);
const recent = id(5);
const plain = id(6);
const company = id(9);

const cases = [
	["held email", null, { email: "held@example.test" }, "do_not_contact"],
	["company hold", null, { email: "employee@example.test" }, "do_not_contact"],
	["held NPI", null, { npi: "1245319599" }, "do_not_contact"],
	["refused phone", null, { phone: "850-555-0109" }, "do_not_contact"],
	["saved email", null, { email: "plain@example.test" }, "existing_party"],
	["saved NPI", null, { npi: "1234567893" }, "existing_party"],
	["one owner phone", null, { phone: "(850) 555-0101" }, "existing_party"],
	["shared phone", null, { phone: "850.555.0102" }, "shared_phone"],
	["fresh", null, { email: "fresh@example.test" }, null],
	["trimmed", null, { email: "  PLAIN@example.test　" }, "existing_party"],
	[
		"top level first",
		null,
		{ email: "fresh@example.test", pool: { email: "held@example.test" } },
		null,
	],
	[
		"blank skipped",
		null,
		{ email: " ", pool: { email: "held@example.test" } },
		"do_not_contact",
	],
	[
		"text only",
		null,
		{ email: 7, row: { email: "plain@example.test" } },
		"existing_party",
	],
	[
		"key order",
		null,
		{ address: "fresh@example.test", email_address: "held@example.test" },
		"do_not_contact",
	],
	[
		"pool before row",
		null,
		{
			pool: { address: "fresh@example.test" },
			row: { email: "held@example.test" },
		},
		null,
	],
	["held party", held, { email: "fresh@example.test" }, "do_not_contact"],
	["client", client, {}, "existing_client"],
	[
		"client address",
		plain,
		{ email: "client@example.test" },
		"existing_client",
	],
	["archived lead", archived, {}, "archived_lead"],
	["recent contact", recent, {}, "recently_contacted"],
	["held address", plain, { email: "held@example.test" }, "do_not_contact"],
	[
		"own party refused phone",
		plain,
		{ email: "fresh@example.test", phone: "850-555-0109" },
		null,
	],
	["own party", plain, { email: "fresh@example.test" }, null],
] as const;

const fixture = JSON.stringify(
	cases.map(([label, party, source_row]) => ({ label, party, source_row })),
);

test("each prospect is held back by the rule its email, phone, NPI or party names", async (t) => {
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	await database.db.query(`
		set engine.job = 'lead_radar';
		insert into role (slug, label) values ('lead', 'Lead'), ('client', 'Client') on conflict do nothing;
		insert into stage (role, slug, label) values ('lead', 'new', 'New'), ('lead', 'archived', 'Archived') on conflict do nothing;
		insert into how_found (slug, label) values ('public_records', 'Public records') on conflict do nothing;
		insert into party (id, name, kind) values ('${partner}', 'Example Partner', 'person'), ('${company}', 'Example Practice', 'company');
		insert into app_user (id, slug, is_account_partner) values ('${partner}', 'example_partner', true);
		insert into party (id, name, kind, how_found, npi)
		select id, 'Example ' || n, 'person', 'public_records', case n when 6 then '1234567893' when 2 then '1245319599' end
		from generate_series(2, 8) n, lateral (select ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid id) i;
		insert into party (id, name, kind, how_found) values ('${id(10)}', 'Example Employee', 'person', 'public_records');
		insert into party_role (party_id, role, stage) select id, 'lead', 'new' from party where kind = 'person' and id <> '${partner}';
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into client (party_id) values ('${client}');
		insert into party_email (party_id, address, label) values ('${held}', 'held@example.test', 'work'),
			('${client}', 'client@example.test', 'work'), ('${plain}', 'plain@example.test', 'work'),
			('${id(10)}', 'employee@example.test', 'work');
		insert into party_phone (party_id, number, label) values ('${plain}', '+18505550101', 'work'),
			('${id(7)}', '+18505550102', 'work'), ('${id(8)}', '+18505550102', 'work');
		insert into do_not_contact (party_id, reason) values ('${held}', 'Example opt-out'), ('${company}', 'Example opt-out');
		insert into party_company (person_id, company_id) values ('${id(10)}', '${company}');
		with call as (insert into activity (kind, happened_at, from_party_id, summary)
			values ('call', now() - interval '2 days', '${partner}', 'Example call') returning id)
		insert into activity_about (activity_id, party_id) select id, '${recent}' from call;
		with account as (
			insert into social_account (platform, owner_party_id, handle) values ('facebook', '${partner}', 'example-account') returning id
		), idea as (
			insert into idea (angle, hook, pillar, is_exploration) values ('Example angle', 'Example hook', 'Example pillar', true) returning id
		), published as (
			insert into post (social_account_id, platform, format, scheduled_at, status, published_at, platform_post_id, idea_id)
			select account.id, 'facebook', 'text', now(), 'published', now(), 'example-post', idea.id from account, idea returning id
		), tracked as (
			insert into tracked_link (code, post_id, destination, offer)
			select 'exmprsp', id, 'https://example.test/inquire/exmprsp', 'lease_timeline_audit' from published
			returning code, post_id, offer
		), inquiry as (
			insert into marketing_inquiry (id, link_code, post_id, offer, name, phone, email, outcome)
			select gen_random_uuid(), code, post_id, offer, 'Example Refusal', phone, email, 'needs_review'
			from tracked, (values ('+18505550109', null), (null, 'refused@example.test')) refusal(phone, email) returning id
		)
		insert into marketing_inquiry_response (inquiry_id, revision, responder_id, action)
		select id, revision, '${partner}', action from inquiry, (values (1, 'claim'), (2, 'opt_out')) r(revision, action);
		insert into candidate (source, source_key, source_row, name, qualification)
		select 'fixture', label, source_row, label, 'Example'
		from jsonb_to_recordset('${fixture}'::jsonb) as v(label text, party uuid, source_row jsonb) where party is null;
		reset engine.job;
		set engine.user_id = '${partner}';
		insert into lead_stage_move (party_id, from_stage, to_stage, strength, reason, changed_at)
		values ('${archived}', 'new', 'archived', 'weak', 'Example archive', now());
	`);

	await nextTransaction(database.connectionString, "read", async (tx) => {
		const row = sql.ref("v.source_row");
		const { rows } = await sql<{ label: string; block: string | null }>`
			select v.label, ${prospectBlock({ party: sql.ref("v.party"), ...candidateIdentity(row) })} as block
			from jsonb_to_recordset(${fixture}::jsonb)
				as v(label text, party uuid, source_row jsonb)
		`.execute(tx);
		assert.deepEqual(
			Object.fromEntries(rows.map(({ label, block }) => [label, block])),
			Object.fromEntries(cases.map(([label, , , block]) => [label, block])),
		);

		const cleared = cases
			.filter(([, party, , block]) => party === null && block === null)
			.map(([label]) => label)
			.sort();
		const { categories: tiles } = await categories(tx);
		assert.equal(
			tiles.reduce((total, tile) => total + tile.total, 0),
			cleared.length,
		);
		const page = await candidates(tx, candidateQuery.parse({}));
		assert.deepEqual(page.candidates.map(({ name }) => name).sort(), cleared);

		const phone = (number: string | null) => refusedPhone(sql`${number}::text`);
		const { rows: refusals } = await sql<Record<string, boolean>>`
			select ${phone("+18505550109")} as refused, ${phone("+18505550101")} as other, ${phone(null)} as missing
		`.execute(tx);
		assert.deepEqual(refusals, [
			{ refused: true, other: false, missing: false },
		]);
	});
});
