import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { sql } from "kysely";
import replay from "../../docs/deal-capture-plan-linking/replay-starting-state.json" with {
	type: "json",
};
import { nextTransaction } from "../next-connection.ts";
import { stampNextSave } from "../next-save.ts";
import { latestChange } from "../seen-change.ts";
import { doorTest } from "../test-door.ts";
import { readNextCalendarDates } from "./calendar.ts";
import { runContractDateWarnings } from "./date-warnings.ts";
import { groundLeaseReadings, leaseReadingsOf } from "./lease-candidate.ts";
import { storedEvidence } from "./lease-projection.ts";
import { changeDeal } from "./next-change.ts";
import { criticalDatesOf } from "./plan-read.ts";

async function fixture(t: TestContext) {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const { db, save, readerUrl, writerUrl } = door;
	const partner = { user: "example" };
	const owner = randomUUID();
	const party = randomUUID();
	const deal = randomUUID();
	const property = randomUUID();
	const other = randomUUID();
	await db.query(`
		set engine.job = 'old_system';
		insert into phase (slug, label) values ('negotiation', 'Negotiating');
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Partner'), ('${party}', 'company', 'Example Company');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'example', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${owner}');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${deal}', '2026-01-01T12:00:00Z', 'negotiation');
		insert into role (slug, label) values ('landlord_rep', 'Landlord Representative');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${party}', 'landlord_rep');
		insert into property (id, address) values ('${property}', '1 Example Way'), ('${other}', '2 Example Way');
		insert into deal_property (deal_id, property_id) values ('${deal}', '${property}'), ('${deal}', '${other}');
	`);
	const offer = async (round: number, due: string, building = property) => {
		const id = randomUUID();
		await db.query(`
			insert into offer (id, deal_id, property_id, round, from_party_id, from_role, offered_at, expires_on)
			values ('${id}', '${deal}', '${building}', ${round}, '${party}', 'landlord_rep', now(), '${due}');
			select propose_critical_dates('${deal}');
			select propose_critical_dates('${deal}');
		`);
		const { rows } = await db.query<{ id: string }>(
			"select id from critical_date where offer_id = $1",
			[id],
		);
		assert.equal(rows.length, 1);
		assert.ok(rows[0]);
		return rows[0].id;
	};
	const confirm = (id: string, key: string = randomUUID()) =>
		save(partner, `critical-dates/${id}/confirm`, { idempotency_key: key });
	const drop = (id: string, expected_status?: "proposed" | "open") =>
		save(partner, `critical-dates/${id}/resolve`, {
			expected_status,
			idempotency_key: randomUUID(),
			resolution: "dropped",
			reason: "Reviewed new terms",
		});
	const dates = (id = deal) =>
		nextTransaction(readerUrl, "read", (tx) =>
			criticalDatesOf(tx, sql.val(id)).execute(),
		);
	const calendar = () =>
		nextTransaction(readerUrl, "read", (tx) =>
			readNextCalendarDates(tx, owner, "2030-05-08T14:00:00Z"),
		);
	const sweep = () =>
		runContractDateWarnings(
			{ DATABASE_WRITER: { connectionString: writerUrl } },
			new Date("2030-05-08T14:00:00Z"),
		);
	return {
		...door,
		partner,
		owner,
		property,
		deal,
		other,
		offer,
		confirm,
		drop,
		dates,
		calendar,
		sweep,
	};
}

test("the latest offer replaces only an unconfirmed expiry for that property", async (t) => {
	const fx = await fixture(t);
	const old = await fx.offer(1, "2030-05-11");
	const independent = await fx.offer(2, "2001-01-01", fx.other);
	const other = await fx.offer(3, "2030-05-18");
	assert.equal((await fx.confirm(old))[0], 409);
	const dates = await fx.dates();
	assert.partialDeepStrictEqual(
		dates.find((row) => row.id === old),
		{ review_reason: "superseded", source_reference: "Offer round 1" },
	);
	assert.partialDeepStrictEqual(
		dates.find((row) => row.id === independent),
		{ review_reason: "overdue" },
	);
	const calendar = await fx.calendar();
	assert.ok("critical_dates" in calendar);
	assert.deepEqual(
		calendar.critical_dates.map((row) => row.id).sort(),
		[independent, other].sort(),
	);
	assert.equal((await fx.drop(old))[0], 200);
});

test("a newer offer cannot overwrite a confirmed date or replace it without review", async (t) => {
	const fx = await fixture(t);
	const first = await fx.offer(1, "2030-05-10");
	const key = randomUUID();
	const saved = await fx.confirm(first, key);
	assert.equal(saved[0], 200);
	assert.equal((await fx.drop(first, "proposed"))[0], 409);
	const next = await fx.offer(2, "2030-05-11");
	assert.deepEqual(await fx.confirm(first, key), [
		200,
		{ ...saved[1], replayed: true },
	]);
	assert.equal((await fx.confirm(next))[0], 409);
	const dates = await fx.dates();
	assert.partialDeepStrictEqual(
		dates.find((row) => row.id === first),
		{ status: "open", due_on: "2030-05-10", review_reason: "superseded" },
	);
	assert.partialDeepStrictEqual(
		dates.find((row) => row.id === next),
		{ status: "proposed", review_reason: "conflict" },
	);
	assert.equal((await fx.drop(first))[0], 200);
	assert.equal((await fx.confirm(next))[0], 200);
});

test("late confirmation produces one catch-up for the owner and no proposal warning", async (t) => {
	const fx = await fixture(t);
	const id = await fx.offer(1, "2030-05-10");
	await fx.sweep();
	const notices = async () =>
		(await fx.db.query("select checklist_item_ref from home_update")).rows;
	assert.deepEqual(await notices(), []);
	assert.equal(
		(await fx.db.query("select id from contract_date_warning")).rowCount,
		0,
	);
	assert.equal((await fx.confirm(id))[0], 200);
	await fx.sweep();
	await fx.sweep();
	assert.deepEqual(await notices(), [
		{ checklist_item_ref: `contract-date-warning:${id}:3` },
	]);
	assert.deepEqual(
		(
			await fx.db.query(
				"select offset_days::int as offset_days, warning_on::text from contract_date_warning",
			)
		).rows,
		[{ offset_days: 3, warning_on: "2030-05-07" }],
	);
});

async function renewalFixture(t: TestContext) {
	const fx = await fixture(t);
	const { db, owner, property, deal, dates } = fx;
	const tenant = randomUUID();
	const lease = randomUUID();
	const document = randomUUID();
	const renewal = randomUUID();
	await db.query(`
		insert into deal_reason values ('renewal', 'Renewal');
		insert into document_kind values ('lease', 'Lease');
		insert into role values ('client', 'Client');
		insert into how_found values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values ('${tenant}', 'company', 'Example Tenant', 'referral');
		insert into party_role (party_id, role) values ('${tenant}', 'client');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${tenant}', 'client');
		insert into lease (id, party_id, property_id, deal_id) values ('${lease}', '${tenant}', '${property}', '${deal}');
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind)
			values ('${document}', '${deal}', 'Example signed lease.pdf', 'example/lease', 'application/pdf', repeat('a', 64), 42, 'lease');
		insert into lease_version (lease_id, version, document_id, expiration_on)
			values ('${lease}', 1, '${document}', '2035-12-31');
		insert into deal (id, name, owner_user_id) values ('${renewal}', 'Example Renewal', '${owner}');
	`);
	const proposals = async (id = renewal) =>
		(await dates(id)).map(({ kind, due_on, status, review_reason }) => ({
			kind,
			due_on,
			status,
			review_reason,
		}));
	return { ...fx, tenant, lease, document, renewal, proposals };
}

const leaseEnd = (due_on: string) => ({
	kind: "lease_end",
	due_on,
	status: "proposed",
	review_reason: null,
});

test("linking an existing deal proposes the signed lease end", async (t) => {
	const { writerUrl, partner, renewal, lease, proposals } =
		await renewalFixture(t);
	await nextTransaction(writerUrl, "save", async (tx) => {
		await stampNextSave(tx, partner);
		const seen = await latestChange(tx, "deal", renewal);
		assert.ok(seen);
		await changeDeal(tx, renewal, seen, {
			reason: "renewal",
			renews_lease_id: lease,
		});
	});
	assert.deepEqual(await proposals(), [leaseEnd("2035-12-31")]);
});

test("restoring and undoing a lease link proposes each lease end in turn", async (t) => {
	const fx = await renewalFixture(t);
	const { db, renewal, lease, tenant, property, document } = fx;
	const replacement = randomUUID();
	await db.query(`
		insert into lease (id, party_id, property_id) values ('${replacement}', '${tenant}', '${property}');
		insert into lease_version (lease_id, version, document_id, expiration_on)
			values ('${replacement}', 1, '${document}', '2037-12-31');
		update deal set reason = 'renewal', renews_lease_id = '${lease}' where id = '${renewal}';
		update deal set renews_lease_id = '${replacement}' where id = '${renewal}';
	`);
	const version = await nextTransaction(fx.readerUrl, "read", (tx) =>
		latestChange(tx, "deal", renewal),
	);
	assert.ok(version);
	const path = `deals/${renewal}/field-restore`;
	const [status, receipt] = await fx.save(fx.partner, path, {
		idempotency_key: randomUUID(),
		source: { kind: "change", id: String(version), side: "before" },
		fields: [{ field: "renews_lease_id", expected_version: version }],
	});
	assert.equal(status, 200, JSON.stringify(receipt));
	const original = leaseEnd("2035-12-31");
	assert.deepEqual(await fx.proposals(), [original]);
	const [undone, undo] = await fx.save(
		fx.partner,
		`${path}/${receipt.receipt_id}/undo`,
		{ idempotency_key: randomUUID() },
	);
	assert.equal(undone, 200, JSON.stringify(undo));
	assert.deepEqual(await fx.proposals(), [
		{ ...original, review_reason: "superseded" },
		leaseEnd("2037-12-31"),
	]);
});

test("saving a lease amendment proposes the new expiration on every linked renewal", async (t) => {
	const fx = await renewalFixture(t);
	const { db, owner, property, document, deal, renewal, lease } = fx;
	const second = randomUUID();
	await db.query(`
		update deal set reason = 'renewal', renews_lease_id = '${lease}' where id = '${renewal}';
		insert into deal (id, name, owner_user_id, reason, renews_lease_id)
			values ('${second}', 'Example Second Renewal', '${owner}', 'renewal', '${lease}');
	`);
	const pages = replay.lease_pages;
	await db.query(
		`with e as (insert into document_extraction
			(document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
			values ($1, $2, now(), 'pdf_text', 'pdf-v1', 'pages-v1', 'produced', $3) returning id)
		insert into document_extraction_projection (extraction_id, coverage, grounded)
			select id, 'complete', $4 from e`,
		[
			document,
			deal,
			pages,
			storedEvidence(groundLeaseReadings(pages, leaseReadingsOf(pages))),
		],
	);
	const [status, receipt] = await fx.save(fx.partner, `deals/${deal}/leases`, {
		idempotency_key: randomUUID(),
		base_version: 1,
		document_id: document,
		property_id: property,
		suite_ids: [],
		options: [],
		terms: {
			executed_on: "2026-10-15",
			commencement_on: "2027-01-01",
			expiration_on: "2036-12-31",
		},
	});
	assert.equal(status, 201, JSON.stringify(receipt));
	assert.equal(receipt.version, 2);
	for (const id of [renewal, second]) {
		assert.deepEqual(await fx.proposals(id), [leaseEnd("2036-12-31")]);
	}
});

test("a filed deadline stays proposed until a partner decides and only confirmed dates warn", async (t) => {
	const fx = await fixture(t);
	const { db, deal, dates, confirm, drop, calendar, sweep } = fx;
	const file = randomUUID();
	await db.query(`insert into document_kind values ('loi','LOI');
		insert into document (id,deal_id,name,r2_key,content_type,sha256,bytes,kind)
		values ('${file}','${deal}','Example terms.pdf','example/terms','application/pdf',repeat('a',64),42,'loi');`);
	const submit = (version: string) =>
		fx.save(
			{ job: "mail_capture", for_user: "example" },
			`deals/${deal}/documents/${file}/extractions`,
			{
				idempotency_key: randomUUID(),
				method: "pdf_text",
				extractor_version: version,
				model: null,
				text_format_version: "pages-v1",
				pages: [
					"LETTER OF INTENT\nLOI Expiration: 2030-05-11\nInspection Deadline: 2000-01-01\nClosing Date: 2030-06-01",
				],
			},
		);
	const saved = await submit("v1");
	assert.equal(saved[0], 201, JSON.stringify(saved));
	const [late, expiry, closing] = await dates();
	assert.ok(late && expiry && closing);
	assert.equal(late.review_reason, "overdue");
	assert.equal(expiry.source_reference, "Example terms.pdf · Version 1");
	const readCalendar = async () => {
		const result = await calendar();
		assert.ok("critical_dates" in result);
		return result.critical_dates.map(({ id, status }) => [id, status]);
	};
	assert.deepEqual(await readCalendar(), [
		[late.id, "proposed"],
		[expiry.id, "proposed"],
		[closing.id, "proposed"],
	]);
	const warnings = async () =>
		(await db.query("select critical_date_id from contract_date_warning")).rows;
	await sweep();
	assert.deepEqual(await warnings(), []);
	assert.equal((await confirm(expiry.id))[0], 200);
	assert.equal((await drop(late.id, "proposed"))[0], 200);
	assert.equal((await submit("v2"))[0], 201);
	assert.deepEqual(
		(await dates()).map(({ status }) => status),
		["dropped", "open", "proposed"],
	);
	await sweep();
	assert.deepEqual(await warnings(), [{ critical_date_id: expiry.id }]);
	await db.query(`insert into document (deal_id,name,r2_key,content_type,sha256,bytes,kind,version,supersedes_id)
		values ('${deal}','Example revised terms.pdf','example/terms2','application/pdf',repeat('b',64),42,'loi',2,'${file}');`);
	assert.deepEqual(
		(await dates()).map(({ status, review_reason }) => [status, review_reason]),
		[
			["dropped", null],
			["open", "superseded"],
			["proposed", "superseded"],
		],
	);
	assert.equal((await confirm(closing.id))[0], 409);
	const [status, refusal] = await fx.save(
		fx.partner,
		`critical-dates/${closing.id}/confirm`,
		{
			idempotency_key: randomUUID(),
			replace_prior: true,
		},
	);
	assert.deepEqual(
		[status, refusal.error, refusal.review_reason],
		[409, "version_conflict", "superseded"],
	);
	assert.deepEqual(await readCalendar(), [[expiry.id, "confirmed"]]);
	assert.equal((await drop(closing.id, "proposed"))[0], 200);
});

test("a document expiry conflicts with a confirmed offer on the deal", async (t) => {
	const { db, deal, offer, confirm, dates } = await fixture(t);
	assert.equal((await confirm(await offer(1, "2030-05-11")))[0], 200);
	await db.query(`insert into document_kind values ('loi','LOI');
		with filed as (insert into document (deal_id,name,r2_key,content_type,sha256,bytes,kind)
			values ('${deal}','Example offer.pdf','example/offer','application/pdf',repeat('a',64),42,'loi') returning id)
		insert into critical_date (deal_id,document_id,kind,due_on,source)
		select '${deal}',id,'loi_expiry','2030-05-12','Filed document' from filed`);
	const next = (await dates()).find((row) => row.status === "proposed");
	assert.ok(next);
	assert.equal(next.review_reason, "conflict");
	assert.equal((await confirm(next.id))[0], 409);
});

test("replace a conflicting offer expiry and keep the expiry for another property", async (t) => {
	const fx = await fixture(t);
	const prior = await fx.offer(1, "2030-05-10");
	const independent = await fx.offer(2, "2030-05-11", fx.other);
	assert.equal((await fx.confirm(prior))[0], 200);
	assert.equal((await fx.confirm(independent))[0], 200);
	const proposed = await fx.offer(3, "2030-05-12");
	const [status, receipt] = await fx.save(
		fx.partner,
		`critical-dates/${proposed}/confirm`,
		{
			idempotency_key: randomUUID(),
			replace_prior: true,
		},
	);
	assert.equal(status, 200, JSON.stringify(receipt));
	assert.deepEqual(
		(await fx.dates()).map(({ id, status }) => [id, status]),
		[
			[prior, "dropped"],
			[independent, "open"],
			[proposed, "open"],
		],
	);
});
