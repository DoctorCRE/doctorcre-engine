import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { InvoiceTracker } from "../shared/invoices.ts";
import { doorTest } from "./test-door.ts";

const { setup, cleanup, db, save, request } = doorTest();
const [owner, other, client, signed, purchase, property, lease, doc, payment] =
	Array.from({ length: 9 }, () => randomUUID());
const imported = randomUUID();
const billed = randomUUID();
const sender = "billing@example.test";

before(async () => {
	await setup();
	await db.query(`begin; set engine.job = 'old_system';
	insert into party (id,kind,name) values
	('${owner}','person','Alex Example'), ('${other}','person','Jo Example'), ('${client}','company','Example Dental');
	insert into app_user (id, slug, is_account_partner) values ('${owner}','alex',true), ('${other}','jo',true);
	insert into role (slug,label) values ('client','Client');
	insert into how_found (slug,label) values ('referral','Referral');
	update party set how_found='referral' where id='${client}';
	insert into party_role(party_id,role) values ('${client}','client');
	insert into phase (slug,label) values ('closed','Closed');
	insert into deal_kind (slug,label) values ('lease','Lease'), ('purchase','Purchase') on conflict do nothing;
	insert into deal (id, name, kind,owner_user_id) values
		('${signed}','Example Signed','lease','${owner}'), ('${purchase}','Example Purchase','purchase','${owner}'),
		('${imported}','Example Imported','purchase','${owner}'), ('${billed}','Example Billed','purchase','${owner}');
	insert into deal_party(deal_id,party_id,role) select id,'${client}','client' from deal;
	insert into property(id,address) values ('${property}','100 Example Ave');
	insert into deal_property(deal_id,property_id) values ('${signed}','${property}');
	insert into document(id,name,r2_key) values ('${doc}','Example lease','sample-file');
	insert into lease(id,party_id,property_id,deal_id) values ('${lease}','${client}','${property}','${signed}');
	insert into lease_version(lease_id,version,document_id,executed_on,expiration_on)
	values ('${lease}',1,'${doc}','2020-03-01','2030-03-01');
	insert into deal_phase_change (deal_id,phase,happened_at) select id,'closed','2020-03-04T12:00:00Z' from deal where kind='purchase';
	insert into imported_deal_invoiced(deal_id,invoiced_on) values ('${imported}','2020-03-15');
	insert into commission_tier(user_id,from_deal,partner_user_id,closing_share) values ('${owner}',1,'${other}',0.8);
	insert into commission(deal_id,gross) values ('${signed}',500), ('${purchase}',300), ('${imported}',300), ('${billed}',200);
	insert into commission_payment (id,deal_id,amount,invoiced_on,received_on) values
		(gen_random_uuid(),'${billed}',200,'2020-03-15',null),
		('${payment}','${purchase}',100.13,'2020-03-15',null),
		(gen_random_uuid(),'${purchase}',125,'2020-03-10','2020-03-12');
	insert into payment_receipt_mailbox (address) values ('${sender}');
	commit;`);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

async function tracker(user = "alex") {
	const result = await request({ user }, "invoices", { method: "GET" }, {});
	assert.equal(result.status, 200);
	return (await result.json()) as InvoiceTracker;
}

async function capture(name: string, amount: string, date = "2020-04-01") {
	const [status] = await save(
		{ job: "mail_capture", for_user: "alex" },
		"payment-receipt-emails",
		{
			idempotency_key: randomUUID(),
			evidence_ref: `sample:${randomUUID()}`,
			sender,
			deal_or_client_name: name,
			amount,
			occurred_at: `${date}T23:30:00-05:00`,
		},
	);
	assert.equal(status, 200);
}

test("a signed open lease and a partially billed closing each show only their unbilled amount", async () => {
	const result = await tracker();
	assert.deepEqual(result.billing_review?.earned, [
		{
			deal_id: signed,
			name: "Example Signed",
			trigger: "lease_signed",
			triggered_on: "2020-03-01",
			unbilled: "500.00",
		},
		{
			deal_id: purchase,
			name: "Example Purchase",
			trigger: "purchase_closed",
			triggered_on: "2020-03-04",
			unbilled: "74.87",
		},
	]);
	assert.deepEqual(
		result.entries
			.filter((row) => row.deal_id === purchase)
			.map((row) => row.closed_on),
		["2020-03-04", "2020-03-04"],
	);
	assert.deepEqual((await tracker("jo")).billing_review?.earned, []);
});

test("receipt review stays private, groups copies and withdraws the invoice link on disagreement", async () => {
	const before = await tracker();
	await capture("Example Purchase", "100.13");
	await capture("Example Purchase", "100.13");
	await capture("Example Purchase", "50");
	await capture("Unmatched Example", "91");
	await capture("Example Purchase", "125", "2020-03-12");
	const result = await tracker();
	assert.deepEqual(result.billing_review?.receipts, [
		{
			name: "Example Purchase",
			amount: "100.13",
			email_date: "2020-04-01",
			copies: 2,
			status: "candidate",
			payment_id: payment,
		},
		{
			name: "Example Purchase",
			amount: "50.00",
			email_date: "2020-04-01",
			copies: 1,
			status: "unmatched",
			payment_id: null,
		},
		{
			name: "Unmatched Example",
			amount: "91.00",
			email_date: "2020-04-01",
			copies: 1,
			status: "unmatched",
			payment_id: null,
		},
		{
			name: "Example Purchase",
			amount: "125.00",
			email_date: "2020-03-12",
			copies: 1,
			status: "recorded",
			payment_id: null,
		},
	]);
	assert.deepEqual((await tracker("jo")).billing_review?.receipts, []);
	await capture("Example Purchase", "100.13", "2020-04-02");
	const after = await tracker();
	const conflict = after.billing_review?.receipts.filter(
		(row) => row.amount === "100.13",
	);
	assert.equal(conflict?.length, 2);
	assert.ok(
		conflict?.every((row) => row.status === "conflict" && !row.payment_id),
	);
	assert.deepEqual(after.entries, before.entries);
	await db.query("delete from payment_receipt_mailbox where address=$1", [
		sender,
	]);
	assert.ok(
		(await tracker()).billing_review?.receipts.every(
			(row) => row.status === "unmatched" && row.payment_id === null,
		),
	);
	assert.deepEqual(after.billing_review?.earned, before.billing_review?.earned);
});

test("invoice review distinguishes recorded invoices from candidates and unmatched emails", async () => {
	const otherDeal = randomUUID();
	const otherPayment = randomUUID();
	await db.query(`begin; set engine.job = 'old_system';
		insert into invoice_mailbox (address) values ('${sender}');
		insert into deal (id, name, kind, owner_user_id) values ('${otherDeal}', 'Example Other Deal', 'purchase', '${other}');
		insert into deal_party (deal_id, party_id, role) values ('${otherDeal}', '${client}', 'client');
		insert into deal_property (deal_id, property_id) values ('${imported}', '${property}');
		insert into deal_phase_change (deal_id, phase, happened_at) values ('${otherDeal}', 'closed', '2020-03-04T12:00:00Z');
		insert into commission_tier (user_id, from_deal, partner_user_id, closing_share) values ('${other}', 1, '${owner}', 0.8);
		insert into commission (deal_id, gross) values ('${otherDeal}', 300);
		insert into commission_payment (id, deal_id, amount) values ('${otherPayment}', '${otherDeal}', 200);
		commit;`);
	const before = await tracker();
	async function captureInvoice(
		deal_name: string,
		email_date: string,
		client_name?: string,
		property_address?: string,
	) {
		const [status, body] = await save(
			{ job: "mail_capture", for_user: "alex" },
			"invoice-emails",
			{
				idempotency_key: randomUUID(),
				evidence_ref: `sample:${randomUUID()}`,
				sender,
				deal_name,
				client_name,
				property_address,
				occurred_at: `${email_date}T23:30:00-05:00`,
			},
		);
		assert.equal(status, 200);
		return {
			invoice_id: body.invoice_id,
			deal_name,
			email_date,
			sender,
			client_name: client_name ?? null,
			property_address: property_address ?? null,
		};
	}
	const unresolved = await captureInvoice(
		"Example Unknown Deal",
		"2020-03-18",
		undefined,
		"200 Example Ave",
	);
	const covered = await captureInvoice(
		"Example Purchase",
		"2020-03-10",
		"Example Dental",
	);
	const laterEmail = await captureInvoice(
		"example  purchase",
		"2020-03-16",
		"example dental",
	);
	const otherCapture = await captureInvoice(
		"Example Other Deal",
		"2020-03-14",
		"Example Dental",
	);
	const importedCapture = await captureInvoice(
		"Example Imported",
		"2020-03-15",
		undefined,
		"100 example  ave",
	);
	const beforeImport = await captureInvoice(
		"Example Imported",
		"2020-03-13",
		"Example Dental",
	);
	const wrongProperty = await captureInvoice(
		"Example Imported",
		"2020-03-17",
		undefined,
		"200 Example Ave",
	);
	const unmatched = { status: "unmatched", deal_id: null, payment_id: null };
	const recorded = { status: "recorded", payment_id: null };
	const result = await tracker();
	assert.deepEqual(result.billing_review?.invoice_emails, [
		{ ...unresolved, ...unmatched },
		{ ...wrongProperty, ...unmatched },
		{ ...laterEmail, ...recorded, deal_id: purchase },
		{ ...importedCapture, ...recorded, deal_id: imported },
		{ ...beforeImport, ...unmatched },
		{ ...covered, ...recorded, deal_id: purchase },
	]);
	assert.deepEqual((await tracker("jo")).billing_review?.invoice_emails, [
		{ ...unresolved, ...unmatched },
		{ ...wrongProperty, ...unmatched },
		{
			...otherCapture,
			status: "candidate",
			deal_id: otherDeal,
			payment_id: otherPayment,
		},
		{ ...beforeImport, ...unmatched },
	]);
	assert.deepEqual(result.entries, before.entries);
	assert.deepEqual(
		result.billing_review?.earned,
		before.billing_review?.earned,
	);
	const [applied] = await save(
		{ job: "lead_stage", for_user: "jo" },
		`invoice-emails/${otherCapture.invoice_id}/apply`,
		{
			idempotency_key: randomUUID(),
			deal_id: otherDeal,
			payment_id: otherPayment,
		},
	);
	assert.equal(applied, 200);
	assert.deepEqual((await tracker("jo")).billing_review?.invoice_emails, [
		{ ...unresolved, ...unmatched },
		{ ...wrongProperty, ...unmatched },
		{ ...beforeImport, ...unmatched },
	]);
	await db.query(`begin; set engine.job = 'old_system';
		insert into commission_payment (deal_id, amount) values ('${otherDeal}', 20), ('${otherDeal}', 30);
		commit;`);
	const ambiguous = await captureInvoice(
		"Example Other Deal",
		"2020-03-19",
		"Example Dental",
	);
	assert.deepEqual((await tracker("jo")).billing_review?.invoice_emails, [
		{ ...ambiguous, ...unmatched },
		{ ...unresolved, ...unmatched },
		{ ...wrongProperty, ...unmatched },
		{ ...beforeImport, ...unmatched },
	]);
});
