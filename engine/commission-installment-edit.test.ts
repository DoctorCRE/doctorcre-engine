import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { isChangeId } from "./request-shape.ts";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, save, request } = doorTest();
const user = { user: "alex" };
const owner = randomUUID();
const partner = randomUUID();
const client = randomUUID();
const invoiceDay = "2020-04-01";
const installmentsPath = (deal: string) =>
	`deals/${deal}/commission-installments`;
const editPath = (deal: string, payment: string) =>
	`${installmentsPath(deal)}/${payment}`;
const removePath = (deal: string, payment: string) =>
	`${editPath(deal, payment)}/remove`;

const centralDay = (shift = 0) =>
	new Date(
		Date.parse(
			new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(
				new Date(),
			),
		) +
			shift * 86_400_000,
	)
		.toISOString()
		.slice(0, 10);

before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Alex Example'), ('${partner}', 'person', 'Blair Example'),
			('${client}', 'company', 'Example Cedar Dental');
		insert into app_user (id, slug) values ('${owner}', 'alex'), ('${partner}', 'blair');
		insert into commission_tier (user_id, from_deal, partner_user_id, closing_share)
			values ('${owner}', 1, '${partner}', 0.8);
		insert into role (slug, label) values ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		update party set how_found = 'referral' where id = '${client}';
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into phase (slug, label) values ('closing', 'Closing'), ('closed', 'Closed');
		commit;`);
});

after(async () => {
	await db.query("rollback");
	await cleanup();
});

async function deal(gross: number | null = null) {
	const id = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into deal (id, name, owner_user_id) values ('${id}', 'Example ${id}', '${owner}');
		insert into deal_party (deal_id, party_id, role) values ('${id}', '${client}', 'client');
		insert into commission (deal_id, gross) values ('${id}', ${gross ?? "null"});
		commit;`);
	return id;
}

async function installment(dealId: string, fields: Record<string, unknown>) {
	const [status, receipt] = await save(user, installmentsPath(dealId), {
		idempotency_key: randomUUID(),
		base_version: await dealVersion(dealId),
		amount: "1000.00",
		invoiced_on: invoiceDay,
		...fields,
	});
	assert.equal(status, 200, JSON.stringify(receipt));
	return { id: String(receipt.id), base_version: Number(receipt.base_version) };
}

async function dealVersion(dealId: string) {
	const { rows } = await db.query<{ version: number | null }>(
		`select max(c.id)::float8 as version from change c
		where c.table_name = 'commission_payment' and (c.new_value ->> 'deal_id' = $1
			or c.old_value ->> 'deal_id' = $1
			or c.record in (select jsonb_build_object('id', id) from commission_payment where deal_id = $1::uuid))`,
		[dealId],
	);
	return rows[0]?.version ?? null;
}

const edit = (
	dealId: string,
	payment: { id: string; base_version: number },
	fields: Record<string, unknown> = {},
) =>
	save(user, editPath(dealId, payment.id), {
		idempotency_key: randomUUID(),
		base_version: payment.base_version,
		amount: "1000.00",
		invoiced_on: invoiceDay,
		due_on: null,
		received_on: null,
		...fields,
	});

const remove = (
	dealId: string,
	payment: { id: string; base_version: number },
) =>
	save(user, removePath(dealId, payment.id), {
		idempotency_key: randomUUID(),
		base_version: payment.base_version,
	});

async function stored(id: string) {
	const { rows } = await db.query(
		`select amount, invoiced_on::text, due_on::text, received_on::text
		from commission_payment where id = $1`,
		[id],
	);
	return rows[0];
}

test("a partner corrects an installment's amount and dates, then clears its payment", async () => {
	const dealId = await deal(5000);
	const payment = await installment(dealId, {});
	const [paid, paidReceipt] = await save(user, "invoices/mark-paid", {
		idempotency_key: randomUUID(),
		commission_id: payment.id,
		base_version: payment.base_version,
		received_on: "2020-04-03",
	});
	assert.equal(paid, 200);

	const [stale, staleBody] = await edit(dealId, payment, { amount: "900.00" });
	assert.equal(stale, 409);
	assert.partialDeepStrictEqual(staleBody, {
		error: "version_conflict",
		current_version: paidReceipt.base_version,
	});

	const current = {
		id: payment.id,
		base_version: Number(paidReceipt.base_version),
	};
	const correction = {
		idempotency_key: randomUUID(),
		base_version: current.base_version,
		amount: "1200.50",
		invoiced_on: "2020-04-02",
		due_on: "2020-04-30",
		received_on: "2020-04-05",
	};
	const [edited, receipt] = await save(
		user,
		editPath(dealId, payment.id),
		correction,
	);
	assert.equal(edited, 200, JSON.stringify(receipt));
	assert.partialDeepStrictEqual(receipt, { ok: true, id: payment.id });
	assert.ok(
		isChangeId(receipt.base_version) &&
			receipt.base_version > current.base_version,
	);
	assert.deepEqual(await save(user, editPath(dealId, payment.id), correction), [
		200,
		{ replayed: true, ...receipt },
	]);
	assert.deepEqual(await stored(payment.id), {
		amount: "1200.50",
		invoiced_on: "2020-04-02",
		due_on: "2020-04-30",
		received_on: "2020-04-05",
	});

	const [cleared, clearedReceipt] = await edit(
		dealId,
		{ id: payment.id, base_version: Number(receipt.base_version) },
		{ amount: "1200.50", invoiced_on: "2020-04-02", due_on: "2020-04-30" },
	);
	assert.equal(cleared, 200, JSON.stringify(clearedReceipt));
	assert.equal((await stored(payment.id))?.received_on, null);
	const tracker = await request(user, "invoices", { method: "GET" });
	assert.partialDeepStrictEqual(await tracker.json(), {
		entries: [
			{
				commission_id: payment.id,
				status: "invoiced",
				received_on: null,
				base_version: clearedReceipt.base_version,
			},
		],
	});
});

test("the edit door refuses invalid amounts, misordered dates, a total over gross and another deal's installment", async () => {
	const dealId = await deal(1500);
	const payment = await installment(dealId, {});
	await installment(dealId, { amount: "400.00" });
	const refusals: [Record<string, unknown>, string][] = [
		[{ amount: "0" }, "invalid_amount"],
		[{ amount: "1.234" }, "invalid_amount"],
		[{ due_on: "2020-03-31" }, "due_date_before_invoice"],
		[{ received_on: "2020-03-31" }, "payment_date_out_of_range"],
		[
			{ invoiced_on: null, received_on: invoiceDay },
			"payment_date_out_of_range",
		],
		[{ invoiced_on: centralDay(1) }, "invoice_date_in_future"],
		[{ received_on: centralDay(1) }, "payment_date_out_of_range"],
		[{ amount: "1100.01" }, "payments_exceed_gross"],
	];
	for (const [fields, error] of refusals) {
		const [status, body] = await edit(dealId, payment, fields);
		assert.deepEqual(
			[status, body.error],
			[422, error],
			JSON.stringify(fields),
		);
	}
	assert.deepEqual(await stored(payment.id), {
		amount: "1000.00",
		invoiced_on: invoiceDay,
		due_on: null,
		received_on: null,
	});

	const otherDeal = await deal();
	for (const path of [
		editPath(otherDeal, payment.id),
		editPath(dealId, randomUUID()),
	]) {
		const [status, body] = await save(user, path, {
			idempotency_key: randomUUID(),
			base_version: payment.base_version,
			amount: "1000.00",
			invoiced_on: invoiceDay,
			due_on: null,
			received_on: null,
		});
		assert.deepEqual([status, body.error], [404, "invoice_not_found"]);
	}
	const [unscheduled, unscheduledBody] = await edit(dealId, payment, {
		invoiced_on: null,
		due_on: "2020-05-01",
	});
	assert.equal(unscheduled, 200, JSON.stringify(unscheduledBody));
	assert.deepEqual(await stored(payment.id), {
		amount: "1000.00",
		invoiced_on: null,
		due_on: "2020-05-01",
		received_on: null,
	});
});

test("installment saves judge today by the Central calendar day", async () => {
	const dealId = await deal();
	const [future, futureBody] = await save(user, installmentsPath(dealId), {
		idempotency_key: randomUUID(),
		base_version: null,
		amount: "100.00",
		invoiced_on: centralDay(1),
	});
	assert.deepEqual([future, futureBody.error], [422, "invoice_date_in_future"]);
	const payment = await installment(dealId, { invoiced_on: centralDay() });

	const [early, earlyBody] = await edit(dealId, payment, {
		invoiced_on: centralDay(),
		received_on: centralDay(1),
	});
	assert.deepEqual(
		[early, earlyBody.error],
		[422, "payment_date_out_of_range"],
	);
	const [tomorrow, tomorrowBody] = await save(user, "invoices/mark-paid", {
		idempotency_key: randomUUID(),
		commission_id: payment.id,
		base_version: payment.base_version,
		received_on: centralDay(1),
	});
	assert.deepEqual(
		[tomorrow, tomorrowBody.error],
		[422, "payment_date_out_of_range"],
	);
	const [today, todayBody] = await save(user, "invoices/mark-paid", {
		idempotency_key: randomUUID(),
		commission_id: payment.id,
		base_version: payment.base_version,
		received_on: centralDay(),
	});
	assert.equal(today, 200, JSON.stringify(todayBody));
});

test("a partner removes an installment, and a stale or foreign removal is refused", async () => {
	const dealId = await deal();
	const kept = await installment(dealId, { amount: "300.00" });
	const removed = await installment(dealId, { invoiced_on: "2020-04-10" });

	const [stale, staleBody] = await remove(dealId, {
		...removed,
		base_version: removed.base_version - 1,
	});
	assert.partialDeepStrictEqual(
		[stale, staleBody],
		[409, { error: "version_conflict", current_version: removed.base_version }],
	);
	const [foreign, foreignBody] = await remove(await deal(), removed);
	assert.deepEqual([foreign, foreignBody.error], [404, "invoice_not_found"]);

	const body = {
		idempotency_key: randomUUID(),
		base_version: removed.base_version,
	};
	const [status, receipt] = await save(
		user,
		removePath(dealId, removed.id),
		body,
	);
	assert.deepEqual([status, receipt], [200, { ok: true, id: removed.id }]);
	assert.deepEqual(await save(user, removePath(dealId, removed.id), body), [
		200,
		{ ok: true, id: removed.id, replayed: true },
	]);
	const [again, againBody] = await remove(dealId, removed);
	assert.deepEqual([again, againBody.error], [404, "invoice_not_found"]);
	assert.deepEqual(
		(
			await db.query(
				"select id, invoiced_on::text from deal_invoice where deal_id = $1",
				[dealId],
			)
		).rows.map((row) => row.invoiced_on),
		[invoiceDay],
	);
	assert.ok(await stored(kept.id));
	assert.equal(await stored(removed.id), undefined);
});

test("editing and removing a later installment keep the deal's recorded close day", async () => {
	const dealId = await deal();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${dealId}', '2020-03-01T12:00Z', 'closing'), ('${dealId}', '2020-03-22T04:00Z', 'closed');
		commit;`);
	await installment(dealId, { invoiced_on: "2020-03-23" });
	const later = await installment(dealId, { invoiced_on: invoiceDay });
	const state = async () =>
		(
			await db.query(
				"select phase, closed_on::text, invoiced_on::text from deal_state where deal_id = $1",
				[dealId],
			)
		).rows[0];
	const closed = {
		phase: "closed",
		closed_on: "2020-03-21",
		invoiced_on: "2020-03-23",
	};
	assert.deepEqual(await state(), closed);

	const [edited, receipt] = await edit(dealId, later, {
		invoiced_on: "2020-04-02",
		received_on: "2020-04-03",
	});
	assert.equal(edited, 200, JSON.stringify(receipt));
	assert.deepEqual(await state(), closed);
	const [removed] = await remove(dealId, {
		id: later.id,
		base_version: Number(receipt.base_version),
	});
	assert.equal(removed, 200);
	assert.deepEqual(await state(), closed);
});

test("removal waits for an applied invoice email to be undone and then detaches its evidence", async () => {
	const dealId = await deal();
	const payment = await installment(dealId, { invoiced_on: null });
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${dealId}', '2020-03-01T12:00Z', 'closing');
		insert into invoice_mailbox values ('invoices@example.test');
		commit;`);
	const invoice = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into invoice_email (id, evidence_ref, sender, deal_name, occurred_at, email_date)
		values ('${invoice}', 'invoice:${invoice}', 'invoices@example.test', 'Example', '2020-04-01T12:00Z', '2020-04-01');
		commit;`);
	await db.query(`begin; select set_config('engine.user_id', '${owner}', true);
		update invoice_email set status = 'applied', deal_id = '${dealId}', payment_id = '${payment.id}'
		where id = '${invoice}'; commit;`);
	const [refused, body] = await remove(dealId, {
		id: payment.id,
		base_version: Number(await dealVersion(dealId)),
	});
	assert.deepEqual(
		[refused, body.error],
		[422, "installment_has_invoice_email"],
	);
	assert.ok(await stored(payment.id));

	const duplicate = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into invoice_email (id, evidence_ref, sender, deal_name, occurred_at, email_date)
		values ('${duplicate}', 'invoice:${duplicate}', 'invoices@example.test', 'Example', '2020-04-01T12:00Z', '2020-04-01');
		commit;`);
	await db.query(`begin; select set_config('engine.user_id', '${owner}', true);
		update invoice_email set status = 'applied', deal_id = '${dealId}', payment_id = '${payment.id}'
		where id = '${duplicate}'; commit;`);
	const [undone, undoneBody] = await save(
		user,
		`invoice-emails/${invoice}/undo`,
		{ idempotency_key: randomUUID() },
	);
	assert.equal(undone, 200, JSON.stringify(undoneBody));
	const [removed, removedBody] = await remove(dealId, {
		id: payment.id,
		base_version: Number(await dealVersion(dealId)),
	});
	assert.equal(removed, 200, JSON.stringify(removedBody));
	assert.equal(await stored(payment.id), undefined);
	const { rows: evidence } = await db.query(
		`select id, status, deal_id, payment_id, application_id,
			prior_phase_at is not null and applied_phase_at is not null and payment_change_id is not null as undoable
		from invoice_email where id = any($1) order by status desc`,
		[[invoice, duplicate]],
	);
	assert.deepEqual(evidence, [
		{
			id: invoice,
			status: "undone",
			deal_id: dealId,
			payment_id: null,
			application_id: null,
			undoable: true,
		},
		{
			id: duplicate,
			status: "attached",
			deal_id: dealId,
			payment_id: null,
			application_id: invoice,
			undoable: false,
		},
	]);
});
