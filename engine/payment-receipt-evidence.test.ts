import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { isArguments } from "./save-door.ts";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, save } = doorTest();
const path = "payment-receipt-emails";
const mail = { job: "mail_capture", for_user: "alex" };
const nightly = { job: "lead_stage" };
const applyJob = { ...nightly, for_user: "alex" };
const owner = randomUUID();
const client = randomUUID();
const sender = "receipts@example.test";
const invoicedOn = "2020-03-15";
const emailDate = "2020-04-01";
const amount = "127.42";
const request = (deal_or_client_name: string, fields = {}) => ({
	idempotency_key: randomUUID(),
	evidence_ref: `receipt:${randomUUID()}`,
	sender: sender.toUpperCase(),
	deal_or_client_name,
	amount,
	occurred_at: "2020-04-01T23:30:00-05:00",
	...fields,
});

before(async () => {
	await setup();
	await db.query(`begin; set engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Alex Example'), ('${client}', 'company', 'Example Dental');
		insert into app_user (id, slug) values ('${owner}', 'alex');
		insert into role (slug, label) values ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		update party set how_found = 'referral' where id = '${client}';
		insert into party_role (party_id, role) values ('${client}', 'client');
		commit;`);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

async function allowSender() {
	await db.query(
		"insert into payment_receipt_mailbox (address) values ($1) on conflict do nothing",
		[sender],
	);
}

async function deal(name: string) {
	const id = randomUUID();
	await db.query(
		"insert into deal (id, name, owner_user_id) values ($1, $2, $3)",
		[id, name, owner],
	);
	return id;
}

async function payment(
	dealId: string,
	paidOn: string | null = null,
	paymentAmount = amount,
) {
	await db.query(
		"insert into commission (deal_id) values ($1) on conflict do nothing",
		[dealId],
	);
	const id = randomUUID();
	await db.query(
		`insert into commission_payment (id, deal_id, amount, invoiced_on, received_on)
		 values ($1, $2, $3, $4, $5)`,
		[id, dealId, paymentAmount, invoicedOn, paidOn],
	);
	return id;
}

async function capture(evidence: ReturnType<typeof request>) {
	const [status, body] = await save(mail, path, evidence);
	assert.equal(status, 200, JSON.stringify(body));
	assert.equal(body.evidence_ref, evidence.evidence_ref);
	assert.ok(typeof body.receipt_id === "string");
	return body.receipt_id;
}

async function listed(id: string) {
	const [status, body] = await save(nightly, path, {}, "GET");
	assert.equal(status, 200, JSON.stringify(body));
	assert.ok(Array.isArray(body.receipts));
	const receipts: unknown[] = body.receipts;
	return receipts.find((row) => isArguments(row) && row.receipt_id === id);
}

const selection = (deal_id: string, payment_id: string | null) => ({
	idempotency_key: randomUUID(),
	deal_id,
	payment_id,
});
const apply = (id: string, target: ReturnType<typeof selection>) =>
	save(applyJob, `${path}/${id}/apply`, target);

test("only a mailbox-scoped mail job reads trusted receipt senders and captures evidence", async () => {
	const senders = `${path}/senders`;
	assert.equal((await save(nightly, senders, {}, "GET"))[0], 403);
	assert.equal(
		(await save({ job: "mail_capture" }, senders, {}, "GET"))[0],
		422,
	);

	await allowSender();
	assert.deepEqual(await save(mail, senders, {}, "GET"), [
		200,
		{ senders: [sender] },
	]);
	const evidence = request("Missing Example Deal");
	assert.equal((await save(nightly, path, evidence))[0], 403);
	assert.equal((await save({ job: "mail_capture" }, path, evidence))[0], 422);
	assert.equal(
		(await save({ ...mail, for_user: "missing" }, path, evidence))[0],
		422,
	);
	assert.equal((await save(mail, path, {}, "GET"))[0], 403);

	for (const fields of [
		{ amount: "0" },
		{ amount: "1.001" },
		{ amount: "1000000000000" },
		{ amount: 100 },
		{ sender: " " },
		{ evidence_ref: " " },
		{ deal_or_client_name: " " },
		{ occurred_at: "2020-02-31T12:00:00Z" },
	]) {
		assert.equal((await save(mail, path, request("Example", fields)))[0], 400);
	}
	const receipt_id = await capture(evidence);
	assert.equal(
		await capture({ ...evidence, idempotency_key: randomUUID() }),
		receipt_id,
	);
	assert.deepEqual(await save(mail, path, evidence), [
		200,
		{ receipt_id, evidence_ref: evidence.evidence_ref, replayed: true },
	]);
	assert.deepEqual(await listed(receipt_id), {
		receipt_id,
		evidence_ref: evidence.evidence_ref,
		sender,
		deal_or_client_name: evidence.deal_or_client_name,
		amount,
		occurred_at: "2020-04-02T04:30:00.000Z",
		email_date: emailDate,
		target: null,
	});
});

test("matches exact, dash-variant, suffix and client names at their specified priority", async () => {
	await allowSender();
	const exact = await deal("Example — Exact");
	const suffix = await deal("Example Location - Example — Exact");
	const clientDeal = await deal("Example Relocation");
	await db.query(
		"insert into deal_party (deal_id, party_id, role) values ($1, $2, 'client')",
		[clientDeal, client],
	);
	const exactPayment = await payment(exact);
	const suffixPayment = await payment(suffix);
	const clientPayment = await payment(clientDeal);

	for (const [name, deal_id, payment_id] of [
		["example   — exact", exact, exactPayment],
		["example - exact", exact, exactPayment],
		["example location - example - exact", suffix, suffixPayment],
		["example dental", clientDeal, clientPayment],
	] as const) {
		const receipt = await listed(await capture(request(name)));
		assert.partialDeepStrictEqual(receipt, {
			target: { deal_id, payment_id, for_user: "alex" },
		});
	}
	const uniqueSuffix = await deal("Example New Site – Example Tenant");
	const uniquePayment = await payment(uniqueSuffix);
	assert.partialDeepStrictEqual(
		await listed(await capture(request("example tenant"))),
		{
			target: {
				deal_id: uniqueSuffix,
				payment_id: uniquePayment,
				for_user: "alex",
			},
		},
	);
});

test("leaves ambiguous, untrusted, future, wrong-amount and pre-invoice receipts for review", async () => {
	await allowSender();
	const match = await deal("Example Pending");
	const matchPayment = await payment(match);
	const exactOne = await deal("Example–Twin");
	await payment(exactOne);
	await payment(await deal("Example-Twin"));
	await payment(await deal("Example East - Example Tenant Twin"));
	await payment(await deal("Example West - Example Tenant Twin"));
	const unpaid = await deal("Example Ambiguous Installments");
	await payment(unpaid, emailDate);
	await payment(unpaid);
	await payment(unpaid);

	for (const [name, fields] of [
		["Example Pending", { amount: "127.43" }],
		["Example Pending", { occurred_at: "2020-03-14T12:00:00Z" }],
		["Example Pending", { occurred_at: "2999-01-01T12:00:00Z" }],
		["Example Pending", { sender: "unknown@example.test" }],
		["Example-Twin", {}],
		["Example Tenant Twin", {}],
		["Example Ambiguous Installments", {}],
	] as const) {
		const id = await capture(request(name, fields));
		assert.partialDeepStrictEqual(await listed(id), { target: null });
		const [status, body] = await apply(id, selection(match, matchPayment));
		assert.deepEqual([status, body.error], [422, "receipt_needs_review"]);
	}
});

test("holds a receipt after the first of two equal installments is marked paid on the receipt date", async () => {
	await allowSender();
	const name = "Example Two Halves";
	const dealId = await deal(name);
	const splitAmount = "5000.00";
	const first = await payment(dealId, null, splitAmount);
	const second = await payment(dealId, null, splitAmount);
	const id = await capture(request(name, { amount: splitAmount }));
	assert.partialDeepStrictEqual(await listed(id), { target: null });
	await db.query(
		"update commission_payment set received_on = $1 where id = $2",
		[emailDate, first],
	);

	const receipt = await listed(id);
	const [status, body] = await apply(id, selection(dealId, second));
	const { rows } = await db.query(
		"select received_on from commission_payment where id = $1",
		[second],
	);
	assert.partialDeepStrictEqual(
		{ receipt, status, error: body.error, rows },
		{
			receipt: { target: null },
			status: 422,
			error: "receipt_needs_review",
			rows: [{ received_on: null }],
		},
	);
});

test("applies one unpaid installment, rejects stale selection, and attaches a manually paid receipt", async () => {
	await allowSender();
	const deal_id = await deal("Example To Be Paid");
	const alreadyPaid = await payment(deal_id, "2020-03-31");
	const payment_id = await payment(deal_id);
	const id = await capture(
		request("Example To Be Paid", { amount: "000127.42" }),
	);
	const target = selection(deal_id, payment_id);
	const [wrongScope, refusal] = await save(
		nightly,
		`${path}/${id}/apply`,
		target,
	);
	assert.deepEqual([wrongScope, refusal.error], [422, "actor_not_provisioned"]);
	const [changed, changedBody] = await apply(
		id,
		selection(deal_id, alreadyPaid),
	);
	assert.deepEqual(
		[changed, changedBody.error],
		[422, "receipt_target_changed"],
	);
	const expected = {
		receipt_id: id,
		deal_id,
		payment_id,
		status: "applied",
		application_id: null,
	};
	assert.deepEqual(await apply(id, target), [200, expected]);
	assert.deepEqual(await apply(id, target), [
		200,
		{ ...expected, replayed: true },
	]);
	assert.deepEqual(await apply(id, selection(deal_id, payment_id)), [
		200,
		expected,
	]);
	const [retargeted, retargetedBody] = await apply(
		id,
		selection(deal_id, alreadyPaid),
	);
	assert.deepEqual(
		[retargeted, retargetedBody.error],
		[422, "receipt_target_changed"],
	);
	assert.equal(await listed(id), undefined);
	assert.deepEqual(
		(
			await db.query(
				"select received_on::text from commission_payment where id = $1",
				[payment_id],
			)
		).rows,
		[{ received_on: emailDate }],
	);

	const dup = await capture(request("Example To Be Paid"));
	assert.partialDeepStrictEqual(await listed(dup), {
		target: { deal_id, payment_id, for_user: "alex" },
	});
	const manualDeal = await deal("Example Manually Paid");
	const manualPayment = await payment(manualDeal, emailDate);
	const manual = await capture(request("Example Manually Paid"));
	assert.deepEqual(await apply(manual, selection(manualDeal, manualPayment)), [
		200,
		{
			receipt_id: manual,
			deal_id: manualDeal,
			payment_id: manualPayment,
			status: "attached",
			application_id: null,
		},
	]);
});

test("an imported invoice creates and pairs one installment and a second receipt attaches to it", async () => {
	await allowSender();
	const deal_id = await deal("Example Imported Invoice");
	await db.query(
		"insert into imported_deal_invoiced (deal_id, invoiced_on) values ($1, $2)",
		[deal_id, invoicedOn],
	);
	const id = await capture(request("Example Imported Invoice"));
	assert.partialDeepStrictEqual(await listed(id), {
		target: { deal_id, payment_id: null, for_user: "alex" },
	});
	const duplicate = await capture(request("Example Imported Invoice"));
	const target = selection(deal_id, null);
	const secondTarget = selection(deal_id, null);
	const [first, second] = await Promise.all([
		apply(id, target),
		apply(duplicate, secondTarget),
	]);
	const [applied, stale] = first[0] === 200 ? [first, second] : [second, first];
	const [status, result] = applied;
	assert.equal(status, 200, JSON.stringify(result));
	assert.deepEqual([stale[0], stale[1].error], [422, "receipt_target_changed"]);
	const [appliedId, attachedId, appliedTarget] =
		first[0] === 200 ? [id, duplicate, target] : [duplicate, id, secondTarget];
	const { payment_id } = result;
	assert.ok(typeof payment_id === "string");
	const expected = {
		receipt_id: appliedId,
		deal_id,
		payment_id,
		status: "applied",
		application_id: null,
	};
	assert.deepEqual(result, expected);
	assert.deepEqual(await apply(appliedId, appliedTarget), [
		200,
		{ ...expected, replayed: true },
	]);

	assert.deepEqual(await apply(attachedId, selection(deal_id, payment_id)), [
		200,
		{
			...expected,
			receipt_id: attachedId,
			status: "attached",
			application_id: appliedId,
		},
	]);
	assert.deepEqual(
		(
			await db.query(
				`select p.id, p.amount, p.invoiced_on::text, p.received_on::text, c.gross, i.source_kind
		 from commission c join commission_payment p using (deal_id)
		 join deal_invoice i on (i.deal_id, i.payment_id) = (p.deal_id, p.id)
		 where c.deal_id = $1`,
				[deal_id],
			)
		).rows,
		[
			{
				id: payment_id,
				amount,
				invoiced_on: invoicedOn,
				received_on: emailDate,
				gross: null,
				source_kind: "imported",
			},
		],
	);
});
