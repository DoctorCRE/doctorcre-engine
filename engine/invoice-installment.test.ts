import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { isChangeId, isUuid } from "./request-shape.ts";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, save, request } = doorTest();
const user = { user: "alex" };
const owner = randomUUID();
const partner = randomUUID();
const client = randomUUID();
const deal = randomUUID();
const refusalDeal = randomUUID();
const invoiceDay = "2020-04-01";
const path = (id: string) => `deals/${id}/commission-installments`;
const installment = (fields: Record<string, unknown> = {}) => ({
	idempotency_key: randomUUID(),
	base_version: null,
	amount: "12500.00",
	invoiced_on: invoiceDay,
	...fields,
});

before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Alex Example'), ('${partner}', 'person', 'Blair Example'),
			('${client}', 'company', 'Example Cedar Dental');
		insert into app_user (id, slug) values ('${owner}', 'alex'), ('${partner}', 'blair');
		insert into role (slug, label) values ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		update party set how_found = 'referral' where id = '${client}';
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example Cedar', '${owner}'), ('${refusalDeal}', 'Example Birch', '${partner}');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${client}', 'client');
		commit;`);
});

after(async () => {
	await db.query("rollback");
	await cleanup();
});

test("a partner records and receives an installment before the commission total and split exist", async () => {
	const body = installment({ due_on: "2020-04-15" });
	const [status, receipt] = await save(user, path(deal), body);
	assert.equal(status, 200);
	assert.equal(receipt.ok, true);
	assert.ok(isUuid(receipt.id) && isChangeId(receipt.base_version));
	assert.deepEqual(await save(user, path(deal), body), [
		200,
		{ replayed: true, ...receipt },
	]);

	assert.equal(
		(
			await save(user, "invoices/mark-paid", {
				idempotency_key: randomUUID(),
				commission_id: receipt.id,
				base_version: receipt.base_version,
				received_on: "2020-04-03",
			})
		)[0],
		200,
	);

	const tracker = await request(
		user,
		"invoices",
		{ method: "GET" },
		{ INVOICES_READ_SCHEMA: "next" },
	);
	assert.equal(tracker.status, 200);
	assert.partialDeepStrictEqual(await tracker.json(), {
		entries: [
			{
				deal_id: deal,
				commission_id: receipt.id,
				gross_amount: "12500.00",
				due_on: "2020-04-15",
				status: "received",
			},
		],
		invoice_status_by_deal: {
			[deal]: {
				invoiced_on: invoiceDay,
				schedule: "unknown",
				received: "partial",
				allocation: "pending",
				allocation_label: "split pending",
			},
		},
	});
	assert.deepEqual(
		(await db.query(`select gross from commission where deal_id = $1`, [deal]))
			.rows,
		[{ gross: null }],
	);
	assert.equal(
		(
			await db.query(
				`select 1 from deal_step_evidence($1) where todo_key = 'commission_received'`,
				[deal],
			)
		).rowCount,
		0,
	);
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into commission_share (deal_id, party_id, kind, share)
		values ('${deal}', '${client}', 'referral', 0.25); commit;`);
	assert.equal(
		(
			await db.query(`select 1 from commission_split where deal_id = $1`, [
				deal,
			])
		).rowCount,
		0,
	);
});

test("the installment door refuses invalid writes and applies the existing gross cap", async () => {
	for (const amount of ["0", "-1", "1.234", "NaN", "1000000000000", 5]) {
		const [status, result] = await save(
			user,
			path(refusalDeal),
			installment({ amount }),
		);
		assert.deepEqual([status, result.error], [422, "invalid_amount"]);
	}
	const [early, earlyBody] = await save(
		user,
		path(refusalDeal),
		installment({ due_on: "2020-03-31" }),
	);
	assert.deepEqual([early, earlyBody.error], [422, "due_date_before_invoice"]);
	const [future, futureBody] = await save(
		user,
		path(refusalDeal),
		installment({ invoiced_on: "2999-01-01" }),
	);
	assert.deepEqual([future, futureBody.error], [422, "invoice_date_in_future"]);
	const [missing, missingBody] = await save(
		user,
		path(randomUUID()),
		installment(),
	);
	assert.deepEqual([missing, missingBody.error], [404, "deal_not_found"]);
	assert.equal(
		(
			await save(
				{ job: "lead_stage", for_user: user.user },
				path(refusalDeal),
				installment(),
			)
		)[0],
		404,
	);
	assert.equal(
		(
			await db.query("select 1 from commission where deal_id = $1", [
				refusalDeal,
			])
		).rowCount,
		0,
	);

	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into commission_tier (user_id, from_deal, partner_user_id, closing_share)
			values ('${partner}', 1, '${owner}', 0.8);
		insert into commission (deal_id, gross) values ('${refusalDeal}', 100);
		commit;`);
	const [over, overBody] = await save(
		user,
		path(refusalDeal),
		installment({ amount: "100.01" }),
	);
	assert.deepEqual([over, overBody.error], [422, "payments_exceed_gross"]);
	assert.equal(
		(
			await db.query("select 1 from commission_payment where deal_id = $1", [
				refusalDeal,
			])
		).rowCount,
		0,
	);
	const [created, first] = await save(
		user,
		path(refusalDeal),
		installment({ amount: "40", invoiced_on: null, due_on: invoiceDay }),
	);
	assert.equal(created, 200);
	assert.deepEqual(
		(
			await db.query(
				"select invoiced_on, due_on::text from commission_payment where id = $1",
				[first.id],
			)
		).rows,
		[{ invoiced_on: null, due_on: invoiceDay }],
	);
	const [conflict, conflictBody] = await save(
		user,
		path(refusalDeal),
		installment({ amount: "60" }),
	);
	assert.equal(conflict, 409);
	assert.partialDeepStrictEqual(conflictBody, {
		error: "version_conflict",
		current_version: first.base_version,
	});
	assert.equal(
		(
			await save(
				user,
				path(refusalDeal),
				installment({ amount: "60", base_version: first.base_version }),
			)
		)[0],
		200,
	);
});

test("installment versions survive participant removal and conflict after a payment change", async () => {
	const editedDeal = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into deal (id, name, owner_user_id) values ('${editedDeal}', 'Example Pine', '${owner}');
		insert into deal_party (deal_id, party_id, role) values ('${editedDeal}', '${client}', 'client');
		commit;`);
	const [created, first] = await save(user, path(editedDeal), installment());
	assert.equal(created, 200);
	assert.ok(isChangeId(first.base_version));
	assert.deepEqual(
		(
			await db.query("select due_on from commission_payment where id = $1", [
				first.id,
			])
		).rows,
		[{ due_on: null }],
	);

	const [removed] = await save(user, `deals/${editedDeal}/parties/remove`, {
		idempotency_key: randomUUID(),
		party_id: client,
		role: "client",
	});
	assert.equal(removed, 200);

	const [recorded, second] = await save(
		user,
		path(editedDeal),
		installment({ base_version: first.base_version }),
	);
	assert.equal(recorded, 200, JSON.stringify(second));
	assert.ok(isChangeId(second.base_version));

	const [paid, payment] = await save(user, "invoices/mark-paid", {
		idempotency_key: randomUUID(),
		commission_id: second.id,
		base_version: second.base_version,
		received_on: "2020-04-03",
	});
	assert.equal(paid, 200);
	const [conflict, result] = await save(
		user,
		path(editedDeal),
		installment({ base_version: second.base_version }),
	);
	assert.equal(conflict, 409);
	assert.partialDeepStrictEqual(result, {
		error: "version_conflict",
		current_version: payment.base_version,
	});
});

test("a matching installment keeps the import and a different day remains separate", async () => {
	const importedDeal = randomUUID();
	const payment = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into deal (id, name, owner_user_id) values ('${importedDeal}', 'Example Spruce', '${owner}');
		insert into commission (deal_id) values ('${importedDeal}');
		insert into imported_deal_invoiced (deal_id, invoiced_on) values ('${importedDeal}', '2020-03-01');
		insert into commission_payment (id, deal_id, amount, invoiced_on)
			values ('${payment}', '${importedDeal}', 500, '2020-03-01'); commit;`);
	const occurrences = async () =>
		(
			await db.query(
				"select id, source_kind, source_ref, payment_id, invoiced_on::text from deal_invoice where deal_id = $1 order by invoiced_on",
				[importedDeal],
			)
		).rows;
	const evidence = async () =>
		(
			await db.query(
				"select source_id, occurred_on::text from deal_step_evidence($1) where todo_key = 'invoice_recorded'",
				[importedDeal],
			)
		).rows;

	const source_ref = `imported:${importedDeal}`;
	const [imported] = await occurrences();
	assert.partialDeepStrictEqual(imported, {
		source_kind: "imported",
		source_ref,
		payment_id: payment,
		invoiced_on: "2020-03-01",
	});
	assert.deepEqual(await evidence(), [
		{ source_id: payment, occurred_on: "2020-03-01" },
	]);
	assert.deepEqual(
		(
			await db.query(
				`select s.invoiced_on::text, s.cohort, n.name_key
		from deal_state s join deal_open_name n using (deal_id) where deal_id = $1`,
				[importedDeal],
			)
		).rows,
		[{ invoiced_on: "2020-03-01", cohort: "closed_won", name_key: null }],
	);

	await assert.rejects(
		db.query(
			"update deal_invoice set invoiced_on = '2020-03-02' where payment_id = $1",
			[payment],
		),
		{
			constraint: "deal_invoice_payment_day",
		},
	);
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		update commission_payment set invoiced_on = '2020-03-02' where id = '${payment}'; commit;`);
	assert.partialDeepStrictEqual(await occurrences(), [
		{ ...imported, payment_id: null },
		{
			source_kind: "installment",
			source_ref: payment,
			payment_id: payment,
			invoiced_on: "2020-03-02",
		},
	]);
	assert.deepEqual(await evidence(), [
		{ source_id: source_ref, occurred_on: "2020-03-01" },
		{ source_id: payment, occurred_on: "2020-03-02" },
	]);

	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		update commission_payment set invoiced_on = '2020-03-01' where id = '${payment}'; commit;`);
	assert.deepEqual(await occurrences(), [imported]);
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		delete from commission_payment where id = '${payment}'; commit;`);
	assert.deepEqual(await occurrences(), [{ ...imported, payment_id: null }]);
});
