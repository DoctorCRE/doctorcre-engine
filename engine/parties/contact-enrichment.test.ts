import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import type { NextSaveEnv } from "../next-door.ts";
import { doorTest } from "../test-door.ts";
import { contactEnrichment } from "./contact-enrichment.ts";

const mailCapture = { job: "mail_capture", for_user: "example" };
const sender = "sender@example.net";
const recipient = "recipient@example.net";
const phone = "+12025550101";

test("the contact enrichment handler refuses a signed-in user stamp", async () => {
	const app = new Hono<NextSaveEnv>()
		.use("*", async (c, next) => {
			c.set("stamp", { user: "example" });
			await next();
		})
		.route("/jobs", contactEnrichment);
	const response = await app.request(
		`/jobs/parties/${randomUUID()}/contact-enrichment`,
		{ method: "POST" },
		{},
	);
	assert.equal(response.status, 403);
});

async function fixture(t: TestContext) {
	const { db, setup, cleanup, save } = doorTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID();
	const party = randomUUID();
	const company = randomUUID();
	const colleague = randomUUID();
	const former = randomUUID();
	const unrelated = randomUUID();
	const directlyLinked = randomUUID();
	const rival = randomUUID();
	const deal = randomUUID();
	const activity_id = randomUUID();
	await db.query(`
		set engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Partner'), ('${party}', 'person', 'Example Contact'),
			('${company}', 'company', 'Example Company'), ('${colleague}', 'person', 'Example Colleague'),
			('${former}', 'person', 'Example Former Colleague'), ('${unrelated}', 'person', 'Example Unrelated'),
			('${directlyLinked}', 'person', 'Example Direct Contact'), ('${rival}', 'person', 'Example Other Partner');
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', 'example', true), ('${rival}', 'rival', true);
		insert into party_email (party_id, address, label) values ('${owner}', 'owner@example.test', 'work');
		insert into party_phone (party_id, number, label) values ('${owner}', '+12025550109', 'work');
		insert into role (slug, label) values ('attorney', 'Attorney');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${owner}');
		insert into deal_party (deal_id, party_id, role) values
			('${deal}', '${party}', 'attorney'), ('${deal}', '${company}', 'attorney');
		insert into party_company (person_id, company_id, ended_on) values
			('${colleague}', '${company}', null), ('${former}', '${company}', '2026-01-01');
		insert into activity (id, kind, happened_at) values ('${activity_id}', 'email', now());
		insert into email (activity_id, sender, subject, body, imported) values
			('${activity_id}', '${sender}', 'Example Deal', 'Mobile (202) 555-0101 ext. 2
			Switchboard +44 1632 960000
			Alternate: BODY@EXAMPLE.NET, staff@example.test, no-reply+alerts@example.net
			Reference 920255501038 and 99-202-555-0104-7
			Internal phone 202.555.0109; second phone (202) 555-0102', true);
		insert into email_recipient (activity_id, position, address, kind) values
			('${activity_id}', 0, '${recipient}', 'to');
		insert into activity_about (activity_id, deal_id) values ('${activity_id}', '${deal}');
		insert into activity_about (activity_id, party_id) values ('${activity_id}', '${directlyLinked}');
		insert into email_mailbox (activity_id, user_id) values ('${activity_id}', '${owner}');
	`);
	const path = (id: string) => `/jobs/parties/${id}/contact-enrichment`;
	const enrich = (contact: object, id = party) =>
		save(mailCapture, path(id), {
			idempotency_key: randomUUID(),
			activity_id,
			...contact,
		});
	const emails = async (id = party) =>
		(
			await db.query(
				"select address, label, is_primary from party_email where party_id = $1 order by address",
				[id],
			)
		).rows;
	const phones = async (id = party) =>
		(
			await db.query(
				"select number, extension, label, is_primary from party_phone where party_id = $1 order by number",
				[id],
			)
		).rows;
	return {
		db,
		activity_id,
		party,
		colleague,
		former,
		unrelated,
		directlyLinked,
		save,
		path,
		enrich,
		emails,
		phones,
	};
}

test("mail capture adds first contacts, preserves primaries and replays the original result", async (t) => {
	const { activity_id, party, save, path, enrich, emails, phones } =
		await fixture(t);
	const request = {
		idempotency_key: randomUUID(),
		activity_id,
		email: " SENDER@EXAMPLE.NET ",
		phone: " (202) 555-0101 ext. 2 ",
		phone_label: "mobile",
	};
	const [status, answer] = await save(mailCapture, path(party), request);
	assert.equal(status, 200, JSON.stringify(answer));
	assert.deepEqual(answer, {
		party_id: party,
		email_status: "added",
		phone_status: "added",
		email: sender,
		phone: { number: phone, extension: "2" },
	});
	assert.deepEqual(await save(mailCapture, path(party), request), [
		200,
		{ ...answer, replayed: true },
	]);
	const [added, secondary] = await enrich({
		email: "body@example.net",
		email_label: "personal",
		phone: "+441632960000",
	});
	assert.equal(added, 200, JSON.stringify(secondary));
	assert.equal(secondary.email_status, "added");
	assert.equal(secondary.phone_status, "added");
	const [repeated, present] = await enrich({
		email: "body@example.net",
		phone: "202.555.0101 x2",
	});
	assert.equal(repeated, 200, JSON.stringify(present));
	assert.equal(present.email_status, "already_present");
	assert.equal(present.phone_status, "already_present");
	assert.deepEqual(await emails(), [
		{ address: "body@example.net", label: "personal", is_primary: false },
		{ address: sender, label: "work", is_primary: true },
	]);
	assert.deepEqual(await phones(), [
		{ number: phone, extension: "2", label: "mobile", is_primary: true },
		{
			number: "+441632960000",
			extension: null,
			label: "work",
			is_primary: false,
		},
	]);
});

test("enrichment is limited to mail capture and contacts grounded in a related email", async (t) => {
	const {
		activity_id,
		party,
		colleague,
		former,
		unrelated,
		directlyLinked,
		save,
		path,
		enrich,
		emails,
		phones,
	} = await fixture(t);
	const request = { idempotency_key: randomUUID(), activity_id, email: sender };
	for (const caller of [
		{ job: "example", for_user: "example" },
		{ job: "mail_capture" },
	]) {
		assert.equal((await save(caller, path(party), request))[0], 403);
	}
	assert.equal((await save({ user: "example" }, path(party), request))[0], 401);
	for (const [contact, id, status, error] of [
		[{}, party, 400, "invalid_field_value"],
		[{ email: sender, extra: true }, party, 400, "invalid_field_value"],
		[{ email: "invalid" }, party, 400, "invalid_field_value"],
		[{ phone: "123" }, party, 400, "invalid_field_value"],
		[{ phone: "+1234" }, party, 400, "invalid_field_value"],
		[{ email: sender }, randomUUID(), 404, "not_found"],
		[{ email: sender, activity_id: randomUUID() }, party, 404, "not_found"],
		[{ email: sender }, unrelated, 422, "party_not_on_activity"],
		[{ email: sender }, former, 422, "party_not_on_activity"],
		[
			{ email: "staff@example.test" },
			party,
			422,
			"internal_or_automated_address",
		],
		[
			{ email: "no-reply+alerts@example.net" },
			party,
			422,
			"internal_or_automated_address",
		],
		[{ phone: "2025550109" }, party, 422, "internal_or_automated_address"],
		[{ email: "other@example.net" }, party, 422, "contact_not_in_email"],
		[{ email: "ody@example.net" }, party, 422, "contact_not_in_email"],
		[{ phone: "2025550103" }, party, 422, "contact_not_in_email"],
		[{ phone: "2025550104" }, party, 422, "contact_not_in_email"],
		[
			{ email: sender, phone: "2025550105" },
			party,
			422,
			"contact_not_in_email",
		],
	] as const) {
		const [actual, body] = await enrich(contact, id);
		assert.equal(actual, status, JSON.stringify({ contact, body }));
		assert.equal(body.error, error);
	}
	assert.deepEqual(await emails(), []);
	assert.deepEqual(await phones(), []);
	const [status, added] = await enrich({ email: recipient }, colleague);
	assert.equal(status, 200, JSON.stringify(added));
	assert.equal(added.email_status, "added");
	assert.equal(added.phone_status, "unchanged");
	assert.equal(added.phone, null);
	assert.equal((await enrich({ phone }, directlyLinked))[0], 200);
});

test("a cross-party conflict rolls back the entire save", async (t) => {
	const { colleague, enrich, emails, phones } = await fixture(t);
	const [first, result] = await enrich({ email: sender, phone }, colleague);
	assert.equal(first, 200, JSON.stringify(result));
	for (const contact of [
		{ email: sender, phone: "2025550102" },
		{ email: recipient, phone: "2025550101 x2" },
	]) {
		const [status, body] = await enrich(contact);
		assert.equal(status, 409, JSON.stringify(body));
		assert.equal(body.error, "contact_belongs_to_other_party");
	}
	assert.deepEqual(await emails(), []);
	assert.deepEqual(await phones(), []);
});

test("concurrent saves for one party choose only one primary of each contact kind", async (t) => {
	const { enrich, emails, phones } = await fixture(t);
	const replies = await Promise.all([
		enrich({ email: sender, phone }),
		enrich({ email: recipient, phone: "(202) 555-0101 x2" }),
	]);
	for (const [status, answer] of replies) {
		assert.equal(status, 200, JSON.stringify(answer));
		assert.equal(answer.email_status, "added");
		assert.equal(answer.phone_status, "added");
	}
	for (const rows of [await emails(), await phones()]) {
		assert.equal(rows.length, 2);
		assert.equal(rows.filter((row) => row.is_primary).length, 1);
	}
});

const partner = { user: "example" };

test("review sets each candidate beside the current channels with its evidence and holder", async (t) => {
	const { db, party, colleague, activity_id, save } = await fixture(t);
	await db.query(`set engine.job = 'old_system';
		insert into party_email (party_id, address, label, is_primary) values
			('${party}', 'old@example.net', 'work', true), ('${party}', 'a-first@example.net', 'personal', false);
		insert into party_phone (party_id, number, label, is_primary) values
			('${colleague}', '+12025550102', 'work', true);`);
	const query = new URLSearchParams({
		activity_id,
		email: "body@example.net",
		phone: "(202) 555-0102",
	});
	const [status, review] = await save(
		partner,
		`parties/${party}/contact-review?${query}`,
		{},
		"GET",
	);
	assert.equal(status, 200, JSON.stringify(review));
	assert.deepEqual(review, {
		party_id: party,
		current: {
			emails: [
				{ address: "old@example.net", label: "work", is_primary: true },
				{
					address: "a-first@example.net",
					label: "personal",
					is_primary: false,
				},
			],
			phones: [],
		},
		candidates: [
			{
				channel: "email",
				value: "body@example.net",
				extension: null,
				evidence: "body",
				status: "new",
				held_by: [],
			},
			{
				channel: "phone",
				value: "+12025550102",
				extension: null,
				evidence: "body",
				status: "held_by_other_party",
				held_by: [{ party_id: colleague, name: "Example Colleague" }],
			},
		],
	});
});

test("review refuses a person the email is not about and a missing email or channel", async (t) => {
	const { unrelated, party, activity_id, save } = await fixture(t);
	const review = (id: string, query: Record<string, string>) =>
		save(
			partner,
			`parties/${id}/contact-review?${new URLSearchParams(query)}`,
			{},
			"GET",
		);
	const email = { email: sender };
	for (const [id, query, status, error] of [
		[unrelated, { activity_id, ...email }, 422, "party_not_on_activity"],
		[party, { activity_id: randomUUID(), ...email }, 404, "not_found"],
		[randomUUID(), { activity_id, ...email }, 404, "not_found"],
		[party, { activity_id }, 400, "missing_required"],
		[party, { activity_id, phone: "123" }, 400, "invalid_field_value"],
		[party, { activity_id: "x", ...email }, 400, "invalid_field_value"],
	] as const) {
		const [actual, body] = await review(id, query);
		assert.equal(actual, status, JSON.stringify({ query, body }));
		assert.equal(body.error, error);
	}
});

test("a new signature never replaces a verified primary until a partner confirms person, label and primary", async (t) => {
	const { db, party, activity_id, save, enrich, emails } = await fixture(t);
	await db.query(`set engine.job = 'old_system';
		insert into party_email (party_id, address, label, is_primary) values ('${party}', 'old@example.net', 'work', true)`);
	const [captured] = await enrich({ email: sender });
	assert.equal(captured, 200);
	assert.deepEqual(await emails(), [
		{ address: "old@example.net", label: "work", is_primary: true },
		{ address: sender, label: "work", is_primary: false },
	]);
	const path = `parties/${party}/contact-channels`;
	const confirm = (fields: object) =>
		save(partner, path, {
			idempotency_key: randomUUID(),
			activity_id,
			person_id: party,
			email: sender,
			label: "work",
			make_primary: true,
			replaces: "old@example.net",
			...fields,
		});
	for (const [fields, status, error] of [
		[{ label: undefined }, 400, "missing_required"],
		[{ make_primary: undefined }, 400, "missing_required"],
		[{ person_id: randomUUID() }, 400, "invalid_field_value"],
		[{ replaces: null }, 409, "primary_changed"],
		[{ replaces: "other@example.net" }, 409, "primary_changed"],
	] as const) {
		const [actual, body] = await confirm(fields);
		assert.equal(actual, status, JSON.stringify({ fields, body }));
		assert.equal(body.error, error);
	}
	assert.deepEqual(await emails(), [
		{ address: "old@example.net", label: "work", is_primary: true },
		{ address: sender, label: "work", is_primary: false },
	]);
	const [status, saved] = await confirm({});
	assert.equal(status, 200, JSON.stringify(saved));
	assert.partialDeepStrictEqual(saved, {
		status: "updated",
		is_primary: true,
		value: sender,
	});
	assert.deepEqual(await emails(), [
		{ address: "old@example.net", label: "work", is_primary: false },
		{ address: sender, label: "work", is_primary: true },
	]);
});

test("a shared office number reaches a second person only on confirmation and never merges them", async (t) => {
	const { db, party, colleague, activity_id, save, enrich, phones } =
		await fixture(t);
	await db.query(`set engine.job = 'old_system';
		insert into party_phone (party_id, number, label, is_primary) values ('${colleague}', '+12025550102', 'work', true)`);
	const [conflict, refusal] = await enrich({ phone: "2025550102" });
	assert.equal(conflict, 409, JSON.stringify(refusal));
	const path = `parties/${party}/contact-channels`;
	const confirm = (label: string) =>
		save(partner, path, {
			idempotency_key: randomUUID(),
			activity_id,
			person_id: party,
			phone: "2025550102",
			label,
			make_primary: false,
			replaces: null,
		});
	for (const label of ["mobile", "home"]) {
		const [status, body] = await confirm(label);
		assert.equal(status, 409, JSON.stringify(body));
		assert.equal(body.error, "contact_belongs_to_other_party");
	}
	assert.deepEqual(await phones(), []);
	const [status, saved] = await confirm("work");
	assert.equal(status, 200, JSON.stringify(saved));
	assert.deepEqual(await phones(), [
		{
			number: "+12025550102",
			extension: null,
			label: "work",
			is_primary: false,
		},
	]);
	assert.deepEqual(await phones(colleague), [
		{
			number: "+12025550102",
			extension: null,
			label: "work",
			is_primary: true,
		},
	]);
	const { rows } = await db.query(
		`select (select count(*)::int from merged_party) as merges,
			(select count(*)::int from party where id in ($1, $2)) as people`,
		[party, colleague],
	);
	assert.deepEqual(rows, [{ merges: 0, people: 2 }]);
});

test("confirming a channel the person already holds relabels or promotes it, even when an office line is shared", async (t) => {
	const { db, party, colleague, activity_id, save, phones } = await fixture(t);
	await db.query(`set engine.job = 'old_system';
		insert into party_phone (party_id, number, label, is_primary) values
			('${colleague}', '+12025550102', 'work', true), ('${party}', '+12025550102', 'work', false),
			('${party}', '+12025550101', 'mobile', true)`);
	const confirm = (fields: object) =>
		save(partner, `parties/${party}/contact-channels`, {
			idempotency_key: randomUUID(),
			activity_id,
			person_id: party,
			phone: "2025550102",
			label: "work",
			make_primary: false,
			replaces: null,
			...fields,
		});
	const [same, unchanged] = await confirm({});
	assert.equal(same, 200, JSON.stringify(unchanged));
	assert.equal(unchanged.status, "unchanged");
	const [stale, refusal] = await confirm({ make_primary: true });
	assert.equal(stale, 409, JSON.stringify(refusal));
	assert.equal(refusal.current, "+12025550101");
	const [promoted, saved] = await confirm({
		make_primary: true,
		replaces: "+12025550101",
		label: "work",
	});
	assert.equal(promoted, 200, JSON.stringify(saved));
	assert.equal(saved.status, "updated");
	assert.deepEqual(await phones(), [
		{
			number: "+12025550101",
			extension: null,
			label: "mobile",
			is_primary: false,
		},
		{
			number: "+12025550102",
			extension: null,
			label: "work",
			is_primary: true,
		},
	]);
	assert.deepEqual(await phones(colleague), [
		{
			number: "+12025550102",
			extension: null,
			label: "work",
			is_primary: true,
		},
	]);
	assert.equal(
		(
			await save(
				mailCapture,
				`/api/engine/parties/${party}/contact-channels`,
				{},
			)
		)[0],
		401,
	);
});

test("a partner reviews and confirms contacts only from mail in their own mailbox", async (t) => {
	const { db, party, activity_id, save, emails } = await fixture(t);
	const other = { user: "rival" };
	const query = new URLSearchParams({ activity_id, email: sender });
	const path = `parties/${party}/contact-channels`;
	const confirm = (caller: { user: string }) =>
		save(caller, path, {
			idempotency_key: randomUUID(),
			activity_id,
			person_id: party,
			email: sender,
			label: "work",
			make_primary: false,
			replaces: null,
		});
	for (const [status] of [
		await save(other, `parties/${party}/contact-review?${query}`, {}, "GET"),
		await confirm(other),
	])
		assert.equal(status, 404);
	assert.deepEqual(await emails(), []);
	await db.query(
		"insert into email_mailbox (activity_id, user_id) select $1, id from app_user where slug = 'rival'",
		[activity_id],
	);
	assert.equal(
		(
			await save(other, `parties/${party}/contact-review?${query}`, {}, "GET")
		)[0],
		200,
	);
	assert.equal((await confirm(other))[0], 200);
});

test("another person's mobile or home number is never shared as a work line", async (t) => {
	const { db, party, colleague, activity_id, save, phones } = await fixture(t);
	for (const label of ["mobile", "home"]) {
		await db.query(`set engine.job = 'old_system';
			delete from party_phone where party_id = '${colleague}';
			insert into party_phone (party_id, number, label, is_primary) values ('${colleague}', '+12025550102', '${label}', true)`);
		const [status, body] = await save(
			partner,
			`parties/${party}/contact-channels`,
			{
				idempotency_key: randomUUID(),
				activity_id,
				person_id: party,
				phone: "2025550102",
				label: "work",
				make_primary: false,
				replaces: null,
			},
		);
		assert.equal(status, 409, JSON.stringify({ label, body }));
		assert.equal(body.error, "contact_belongs_to_other_party");
	}
	assert.deepEqual(await phones(), []);
});
