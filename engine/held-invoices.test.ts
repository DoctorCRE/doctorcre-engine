import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { isChangeId } from "./request-shape.ts";
import { isArguments } from "./save-door.ts";
import { doorTest } from "./test-door.ts";

const joe = { user: "joe" };
const dell = { user: "dell" };
const owner = "00000000-0000-4000-8000-000000002050";
const partner = "00000000-0000-4000-8000-000000002051";
const client = "00000000-0000-4000-8000-000000002052";
const deal = "00000000-0000-4000-8000-000000002054";
const invoice = "00000000-0000-4000-8000-000000002055";
const smaller = "00000000-0000-4000-8000-000000002056";
const larger = "00000000-0000-4000-8000-00000000205a";
const purchase = "00000000-0000-4000-8000-000000002058";
const purchasePayment = "00000000-0000-4000-8000-00000000205b";
const purchaseInvoice = "00000000-0000-4000-8000-000000002060";
const dealName = "Juniper Dental Lease";
const mailName = " JUNIPER  DENTAL LEASE ";
const emailDay = "2020-04-01";
const occurredAt = "2020-04-01T23:30:00-05:00";
const firstDueOn = "2020-04-30";
const heldPath = `deals/${deal}/held-invoices`;
const applyPath = (email = invoice) => `${heldPath}/${email}/apply`;
const key = () => ({ idempotency_key: randomUUID() });

const applied = {
	invoice_id: invoice,
	deal_id: deal,
	payment_id: larger,
	status: "applied",
	application_id: null,
};
const directStamp = {
	changed_by_user_id: partner,
	changed_by_job: null,
	changed_for_user_id: null,
};

async function fixture(
	t: TestContext,
	installments = true,
	closingAt = "2020-03-01",
) {
	const { db, setup, cleanup, request, save } = doorTest();
	await setup();
	t.after(async () => {
		await db.query("rollback");
		await cleanup();
	});
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Joe'), ('${partner}', 'person', 'Example Dell'),
			('${client}', 'company', 'Juniper Dental');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'joe', true), ('${partner}', 'dell', true);
		insert into commission_tier (user_id, from_deal, partner_user_id, closing_share)
			values ('${owner}', 1, '${partner}', 0.8);
		insert into role (slug, label) values ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		update party set how_found = 'referral' where id = '${client}';
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into phase (slug, label) values ('closing', 'Closing'), ('closed', 'Closed');
		insert into deal (id, name, owner_user_id) values
			('${deal}', '${dealName}', '${owner}'), ('${purchase}', 'Juniper Dental Purchase', '${owner}');
		insert into deal_party (deal_id, party_id, role) values
			('${deal}', '${client}', 'client'), ('${purchase}', '${client}', 'client');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${deal}', '${closingAt}', 'closing'), ('${purchase}', '2020-03-01', 'closing');
		insert into commission (deal_id, gross) values ('${deal}', 1000), ('${purchase}', 1000);
		insert into invoice_mailbox values ('invoices@example.test');`);
	if (installments) {
		// Give the clean fixture the versions used in the App boundary recording.
		await db.query(
			"select setval(pg_get_serial_sequence('change', 'id'), 4000)",
		);
		await db.query(
			"insert into commission_payment (id, deal_id, amount, due_on) values ($1, $2, 400, $3)",
			[smaller, deal, firstDueOn],
		);
		await db.query(
			"select setval(pg_get_serial_sequence('change', 'id'), 6000)",
		);
		await db.query(
			"insert into commission_payment (id, deal_id, amount, due_on) values ($1, $2, 600, $3)",
			[larger, deal, firstDueOn],
		);
	}
	await db.query(
		"insert into commission_payment (id, deal_id, amount) values ($1, $2, 1000)",
		[purchasePayment, purchase],
	);

	const capture = (id: string, name = mailName) =>
		db.query(
			`insert into invoice_email (id, evidence_ref, sender, deal_name, occurred_at, email_date)
			values ($1, 'local-mail:' || $1::uuid::text, 'invoices@example.test', $2, $3, $4)`,
			[id, name, occurredAt, emailDay],
		);
	await capture(invoice);
	await capture(purchaseInvoice, "Juniper Dental Purchase");
	await db.query("commit");

	async function read(path: string, caller = dell) {
		const response = await request(caller, path, { method: "GET" }, {});
		assert.equal(response.status, 200, `GET /api/engine/${path}`);
		const result: unknown = await response.json();
		assert.ok(isArguments(result));
		return result;
	}

	async function version(payment: string) {
		const {
			rows: [row],
		} = await db.query<{ version: number | null }>(
			`select max(id)::int as version from change
			where table_name = 'commission_payment' and record = jsonb_build_object('id', $1::uuid)`,
			[payment],
		);
		assert.ok(row && isChangeId(row.version));
		return row.version;
	}

	async function phaseHistory() {
		return (
			await db.query(
				`select deal_id, phase, happened_at::text, changed_by_user_id, changed_by_job, changed_for_user_id
			from deal_phase_change where deal_id in ($1, $2) order by deal_id, happened_at`,
				[deal, purchase],
			)
		).rows;
	}

	async function invoices() {
		return (
			await db.query(
				`select id, status, deal_id, payment_id from invoice_email order by id`,
			)
		).rows;
	}

	async function payments() {
		return (
			await db.query(
				`select id, invoiced_on::text, received_on::text, due_on::text
			from commission_payment where deal_id in ($1, $2) order by id`,
				[deal, purchase],
			)
		).rows;
	}

	async function snapshot() {
		return {
			invoices: await invoices(),
			payments: await payments(),
			phases: await phaseHistory(),
		};
	}

	const requestBody = async () => ({
		...key(),
		payment_id: larger,
		base_version: await version(larger),
	});
	const apply = async () => {
		const body = await requestBody();
		const result = await save(dell, applyPath(), body);
		assert.deepEqual(
			result,
			[200, applied],
			"Dell applies the held $600 installment",
		);
		return body;
	};
	const undo = () => save(dell, `invoice-emails/${invoice}/undo`, key());

	async function asActor(actor: string, statements: () => Promise<unknown>) {
		await db.query("begin");
		await db.query("select set_config('engine.user_id', $1, true)", [actor]);
		await statements();
		await db.query("commit");
	}

	return {
		db,
		read,
		request,
		save,
		version,
		capture,
		asActor,
		snapshot,
		payments,
		phaseHistory,
		requestBody,
		apply,
		undo,
	};
}

const captured = {
	invoice_id: invoice,
	email_date: emailDay,
};

async function assertActive(read: Awaited<ReturnType<typeof fixture>>["read"]) {
	assert.partialDeepStrictEqual(await read(`deals/${deal}`), {
		phase: "closing",
	});
	const board = await read("deals?include=all");
	assert.ok(
		Array.isArray(board.deals) &&
			board.deals.some((row) => isArguments(row) && row.id === deal),
	);
	assert.ok(
		Array.isArray(board.closed_deals) &&
			!board.closed_deals.some((row) => isArguments(row) && row.id === deal),
	);
}

async function assertClosed(read: Awaited<ReturnType<typeof fixture>>["read"]) {
	assert.partialDeepStrictEqual(await read(`deals/${deal}`), {
		phase: "closed",
		phase_change: null,
	});
	const board = await read("deals?include=all");
	assert.ok(
		Array.isArray(board.closed_deals) &&
			board.closed_deals.some((row) => isArguments(row) && row.id === deal),
	);
	for (const cohort of [board.deals, board.lost_deals]) {
		assert.ok(
			Array.isArray(cohort) &&
				!cohort.some((row) => isArguments(row) && row.id === deal),
		);
	}
}

const undated = (id: string) => ({
	id,
	invoiced_on: null,
	received_on: null,
	due_on: firstDueOn,
});
const dated = (sent: string, paid: string | null = null) => ({
	...undated(larger),
	invoiced_on: sent,
	received_on: paid,
});

test("a held-invoice read requires a provisioned partner", async (t) => {
	const { request } = await fixture(t);
	const response = await request({ user: "unprovisioned" }, heldPath, {
		method: "GET",
	});
	assert.equal(response.status, 422);
	assert.partialDeepStrictEqual(await response.json(), {
		error: "unauthenticated",
	});
});

test("a held-invoice read rejects undeclared query parameters", async (t) => {
	const { request } = await fixture(t);
	const response = await request(dell, `${heldPath}?limit=1`, {
		method: "GET",
	});
	assert.equal(response.status, 400);
	assert.partialDeepStrictEqual(await response.json(), {
		error: "unregistered_operation_fields",
		fields: ["limit"],
	});
});

test("both partners see only captured matching mail and current deal installments", async (t) => {
	const f = await fixture(t);
	const historicalDeal = randomUUID();
	const historicalPayment = randomUUID();
	const handled = {
		applied: randomUUID(),
		attached: randomUUID(),
		undone: randomUUID(),
	};

	// A previous same-name deal can have handled the same-looking mail.
	await f.asActor(owner, async () => {
		await f.db.query(
			`insert into deal (id, name, owner_user_id) values ($1, $2, $3)`,
			[historicalDeal, dealName, owner],
		);
		await f.db.query(
			"insert into deal_phase_change (deal_id, happened_at, phase) values ($1, '2020-03-01', 'closed')",
			[historicalDeal],
		);
		await f.db.query(
			"insert into commission (deal_id, gross) values ($1, 1000)",
			[historicalDeal],
		);
		await f.db.query(
			"insert into commission_payment (id, deal_id, amount) values ($1, $2, 1000)",
			[historicalPayment, historicalDeal],
		);
		for (const id of [handled.applied, handled.attached]) {
			await f.capture(id);
			await f.db.query(
				"update invoice_email set status = 'applied', deal_id = $2, payment_id = $3 where id = $1",
				[id, historicalDeal, historicalPayment],
			);
		}
		await f.capture(handled.undone);
		await f.db.query(
			"update invoice_email set status = 'applied', deal_id = $2, payment_id = $3 where id = $1",
			[handled.undone, deal, smaller],
		);
		await f.db.query(
			"update invoice_email set status = 'undone' where id = $1",
			[handled.undone],
		);
	});

	const before = await f.snapshot();
	for (const [status, id] of Object.entries(handled)) {
		assert.ok(
			before.invoices.some((row) => row.id === id && row.status === status),
		);
	}
	assert.ok(
		before.invoices.some(
			(row) =>
				row.id === invoice &&
				row.status === "captured" &&
				row.deal_id === null &&
				row.payment_id === null,
		),
	);
	assert.deepEqual(before.payments.slice(0, 2), [
		undated(smaller),
		undated(larger),
	]);
	await assertActive(f.read);

	const expectedPayments = [
		{
			payment_id: smaller,
			amount: "400.00",
			base_version: await f.version(smaller),
		},
		{
			payment_id: larger,
			amount: "600.00",
			base_version: await f.version(larger),
		},
	];
	for (const caller of [joe, dell, joe, dell]) {
		const answer = await f.read(heldPath, caller);
		assert.partialDeepStrictEqual(answer.invoices, [captured]);
		assert.ok(Array.isArray(answer.invoices));
		assert.equal(answer.invoices.length, 1);
		assert.ok(Array.isArray(answer.payments));
		assert.equal(answer.payments.length, 2);
		assert.partialDeepStrictEqual(
			answer.payments.toSorted((a, b) =>
				String(isArguments(a) && a.payment_id).localeCompare(
					String(isArguments(b) && b.payment_id),
				),
			),
			expectedPayments,
		);
	}
	assert.deepEqual(await f.snapshot(), before);
	await assertActive(f.read);
});

test("a captured email remains visible when there is no installment to select", async (t) => {
	const f = await fixture(t, false);
	const before = await f.snapshot();
	const answer = await f.read(heldPath);
	assert.ok(Array.isArray(answer.invoices));
	assert.equal(answer.invoices.length, 1);
	assert.partialDeepStrictEqual(answer.invoices, [captured]);
	assert.deepEqual(answer.payments, []);
	assert.deepEqual(await f.snapshot(), before);
	await assertActive(f.read);
});

test("prefixed held invoice mail is visible and can be applied by a partner", async (t) => {
	const f = await fixture(t);
	const branded = randomUUID();
	const legacy = randomUUID();
	await f.asActor(owner, async () => {
		await f.capture(branded, `Example Brokerage - ${mailName.trim()}`);
		await f.capture(legacy, `Invoice 12345 – ${dealName} (Example Client)`);
		await f.capture(randomUUID(), `Example Brokerage - Another ${dealName}`);
		await f.capture(randomUUID(), `Example Brokerage - ${dealName} Extension`);
	});
	const { invoices } = await f.read(heldPath);
	assert.ok(Array.isArray(invoices));
	const ids = invoices.map((row) => {
		assert.ok(isArguments(row) && typeof row.invoice_id === "string");
		return row.invoice_id;
	});
	assert.deepEqual(ids.sort(), [invoice, branded, legacy].sort());
	assert.deepEqual(
		await f.save(dell, applyPath(legacy), await f.requestBody()),
		[200, { ...applied, invoice_id: legacy }],
	);
});

test("a partner applies the saved email day to the selected installment with direct attribution", async (t) => {
	const f = await fixture(t);
	await assertActive(f.read);
	assert.deepEqual((await f.payments()).slice(0, 2), [
		undated(smaller),
		undated(larger),
	]);
	assert.equal(await f.version(smaller), 4001);
	assert.equal(await f.version(larger), 6001);
	await f.apply();
	await assertClosed(f.read);
	const tracker = await f.read("invoices");
	assert.ok(Array.isArray(tracker.entries));
	assert.partialDeepStrictEqual(
		tracker.entries.filter(
			(row) => isArguments(row) && row.commission_id === larger,
		),
		[
			{
				deal_id: deal,
				commission_id: larger,
				gross_amount: "600.00",
				status: "invoiced",
				commission_invoiced_on: emailDay,
				received_on: null,
			},
		],
	);
	assert.deepEqual((await f.payments()).slice(0, 2), [
		undated(smaller),
		dated(emailDay),
	]);

	const { rows } = await f.db.query(
		`select i.status, i.deal_id, i.payment_id, i.prior_invoiced_on::text,
			i.changed_by_user_id, i.changed_by_job, i.changed_for_user_id,
			prior.phase as prior_phase, closed.phase as applied_phase, c.action,
			c.record, c.table_name, c.old_value, c.new_value,
			c.changed_by_user_id as history_actor, c.changed_by_job as history_job,
			c.changed_for_user_id as history_for
		from invoice_email i
		join deal_phase_change prior on (prior.deal_id, prior.happened_at) = (i.deal_id, i.prior_phase_at)
		join deal_phase_change closed on (closed.deal_id, closed.happened_at) = (i.deal_id, i.applied_phase_at)
		join change c on c.id = i.payment_change_id
		where i.id = $1`,
		[invoice],
	);
	assert.deepEqual(rows, [
		{
			status: "applied",
			deal_id: deal,
			payment_id: larger,
			...directStamp,
			prior_phase: "closing",
			applied_phase: "closed",
			prior_invoiced_on: null,
			action: "update",
			record: { id: larger },
			table_name: "commission_payment",
			old_value: { invoiced_on: null },
			new_value: { invoiced_on: emailDay },
			history_actor: partner,
			history_job: null,
			history_for: null,
		},
	]);
	assert.deepEqual(
		(
			await f.db.query(
				`select changed_by_user_id, changed_by_job, changed_for_user_id
		from change where table_name = 'invoice_email' and record = jsonb_build_object('id', $1::uuid)
			and action = 'update' and new_value->>'status' = 'applied'`,
				[invoice],
			)
		).rows,
		[directStamp],
	);
	assert.partialDeepStrictEqual(
		(await f.phaseHistory()).filter((row) => row.deal_id === deal),
		[{ phase: "closing" }, { phase: "closed", ...directStamp }],
	);
	assert.deepEqual(
		(
			await f.db.query(
				`select changed_by_user_id, changed_by_job, changed_for_user_id
		from commission_payment where id = $1`,
				[larger],
			)
		).rows,
		[directStamp],
	);
});

test("missing, foreign and stale installment selections and unrelated mail leave the deal unchanged", async (t) => {
	const f = await fixture(t);
	const original = await f.requestBody();
	for (const [label, path, body] of [
		[
			"missing payment",
			applyPath(),
			{ ...key(), base_version: original.base_version },
		],
		[
			"unknown payment",
			applyPath(),
			{
				...key(),
				payment_id: randomUUID(),
				base_version: original.base_version,
			},
		],
		[
			"foreign payment",
			applyPath(),
			{
				...key(),
				payment_id: purchasePayment,
				base_version: await f.version(purchasePayment),
			},
		],
		["unrelated mail", applyPath(purchaseInvoice), original],
	] as const) {
		const before = await f.snapshot();
		const [status] = await f.save(dell, path, body);
		assert.ok(status >= 400 && status < 500, `${label}: got ${status}`);
		assert.deepEqual(await f.snapshot(), before, label);
	}

	await f.asActor(owner, () =>
		f.db.query(
			"update commission_payment set due_on = '2020-05-01' where id = $1",
			[larger],
		),
	);
	assert.notEqual(await f.version(larger), original.base_version);
	const before = await f.snapshot();
	assert.deepEqual(before.payments[1], {
		...undated(larger),
		due_on: "2020-05-01",
	});
	const [status, refusal] = await f.save(dell, applyPath(), {
		...original,
		...key(),
	});
	assert.deepEqual([status, refusal.error], [409, "version_conflict"]);
	assert.deepEqual(await f.snapshot(), before);
	await assertActive(f.read);
});

test("uppercase payment IDs require the current installment version", async (t) => {
	const f = await fixture(t);
	const { base_version: current } = await f.requestBody();
	const payment_id = larger.toUpperCase();
	assert.notEqual(payment_id, larger);
	const before = await f.snapshot();
	for (const base_version of [null, current - 1]) {
		const [status, refusal] = await f.save(dell, applyPath(), {
			...key(),
			payment_id,
			base_version,
		});
		assert.deepEqual(
			[status, refusal.error, refusal.current_version],
			[409, "version_conflict", current],
		);
		assert.deepEqual(await f.snapshot(), before);
	}
	assert.deepEqual(
		await f.save(dell, applyPath(), {
			...key(),
			payment_id,
			base_version: current,
		}),
		[200, applied],
	);
});

test("a replay and a second email for the same installment and day record only one close", async (t) => {
	const f = await fixture(t);
	const copy = randomUUID();
	await f.asActor(owner, () => f.capture(copy));
	const body = await f.apply();
	assert.deepEqual(await f.save(dell, applyPath(), body), [
		200,
		{ ...applied, replayed: true },
	]);
	const [status, refusal] = await f.save(dell, applyPath(), {
		...body,
		payment_id: smaller,
		base_version: await f.version(smaller),
	});
	assert.deepEqual([status, refusal.error], [409, "key_reuse"]);
	assert.deepEqual(await f.save(dell, applyPath(copy), await f.requestBody()), [
		200,
		{
			...applied,
			invoice_id: copy,
			status: "attached",
			application_id: invoice,
		},
	]);
	assert.equal(
		(await f.phaseHistory()).filter(
			(row) => row.deal_id === deal && row.phase === "closed",
		).length,
		1,
	);
	assert.deepEqual(
		(
			await f.db.query(
				`select record, old_value, new_value from change where table_name = 'commission_payment'
			and record->>'id' in ($1, $2) and action = 'update' and new_value ? 'invoiced_on'`,
				[smaller, larger],
			)
		).rows,
		[
			{
				record: { id: larger },
				old_value: { invoiced_on: null },
				new_value: { invoiced_on: emailDay },
			},
		],
	);
	assert.deepEqual((await f.read(heldPath)).invoices, []);
});

test("undo restores closing and the prior null invoice date after a partner application", async (t) => {
	const f = await fixture(t);
	await f.apply();
	assert.deepEqual(await f.undo(), [200, { ...applied, status: "undone" }]);
	await assertActive(f.read);
	assert.deepEqual((await f.payments()).slice(0, 2), [
		undated(smaller),
		undated(larger),
	]);
	assert.deepEqual((await f.read(heldPath)).invoices, []);
});

test("applying and undoing a later installment keeps the deal's close day", async (t) => {
	const f = await fixture(t);
	await f.asActor(owner, async () => {
		await f.db.query(
			"insert into deal_phase_change (deal_id, happened_at, phase) values ($1, '2020-03-22T04:00Z', 'closed')",
			[deal],
		);
		await f.db.query(
			"update commission_payment set invoiced_on = '2020-03-23' where id = $1",
			[smaller],
		);
	});
	const detail = () => f.read(`deals/${deal}`);
	const close = { phase: "closed", closed_on: "2020-03-21" };
	assert.partialDeepStrictEqual(await detail(), close);

	await f.apply();
	const appliedDetail = await detail();
	const appliedPayments = (await f.payments()).slice(0, 2);
	assert.deepEqual(await f.undo(), [200, { ...applied, status: "undone" }]);
	const undoneDetail = await detail();
	assert.deepEqual(
		[appliedDetail.closed_on, undoneDetail.closed_on],
		[close.closed_on, close.closed_on],
	);
	const earlier = { ...undated(smaller), invoiced_on: "2020-03-23" };
	assert.deepEqual(appliedPayments, [earlier, dated(emailDay)]);
	assert.deepEqual((await f.payments()).slice(0, 2), [
		earlier,
		undated(larger),
	]);
});

test("a later invoice and undo preserve an imported close day that predates its phase record", async (t) => {
	const f = await fixture(t);
	await f.db.query(`begin;
		set local engine.job = 'old_system';
		insert into deal_phase_change (deal_id, phase, happened_at)
			values ('${deal}', 'closed', '2020-03-25T12:00Z');
		insert into imported_deal_board (deal_id, phase, phase_at, outcome, closed_on)
			values ('${deal}', 'closed', '2020-03-25T12:00Z', 'won', '2020-03-21');
		update commission_payment set invoiced_on = '2020-03-23' where id = '${smaller}';
		commit;`);
	const closeDay = async () => (await f.read(`deals/${deal}`)).closed_on;
	assert.equal(await closeDay(), "2020-03-21");
	await f.apply();
	const afterApply = await closeDay();
	assert.deepEqual(await f.undo(), [200, { ...applied, status: "undone" }]);
	assert.deepEqual(
		[afterApply, await closeDay()],
		["2020-03-21", "2020-03-21"],
	);
});

test("a later invoice and undo keep the close day of an imported Invoiced deal", async (t) => {
	const f = await fixture(t, true, "2019-03-01");
	await f.db.query(`begin;
		set local engine.job = 'old_system';
		insert into phase (slug, label) values ('invoiced', 'Invoiced');
		insert into deal_phase_change (deal_id, phase, happened_at) values
			('${deal}', 'closed', '2019-04-03T12:00Z'),
			('${deal}', 'invoiced', '2019-04-05T12:00Z');
		insert into imported_deal_board (deal_id, phase, phase_at, outcome, closed_on)
			values ('${deal}', 'invoiced', '2019-04-05T12:00Z', 'won', '2019-04-02');
		update commission_payment set invoiced_on = '2019-04-05' where id = '${smaller}';
		commit;`);
	const state = async () => {
		const { phase, closed_on, invoiced_on } = await f.read(`deals/${deal}`);
		return { phase, closed_on, invoiced_on };
	};
	const invoiced = {
		phase: "invoiced",
		closed_on: "2019-04-02",
		invoiced_on: "2019-04-05",
	};
	assert.deepEqual(await state(), invoiced);

	await f.apply();
	const afterApply = await state();
	const earlier = { ...undated(smaller), invoiced_on: "2019-04-05" };
	assert.deepEqual((await f.payments()).slice(0, 2), [
		earlier,
		dated(emailDay),
	]);
	assert.deepEqual(await f.undo(), [200, { ...applied, status: "undone" }]);
	assert.deepEqual((await f.payments()).slice(0, 2), [
		earlier,
		undated(larger),
	]);
	assert.deepEqual(
		(await f.phaseHistory())
			.filter((row) => row.deal_id === deal)
			.map((row) => row.phase),
		["closing", "closed", "invoiced", "closed", "invoiced"],
	);
	assert.deepEqual(
		[afterApply, await state()],
		[{ ...invoiced, phase: "closed" }, invoiced],
	);
});

test("mark paid records the received day and prevents undo of the partner application", async (t) => {
	const f = await fixture(t);
	await f.apply();
	const receivedOn = "2020-04-02";
	const [paidStatus, receipt] = await f.save(dell, "invoices/mark-paid", {
		...key(),
		commission_id: larger,
		base_version: await f.version(larger),
		received_on: receivedOn,
	});
	assert.equal(paidStatus, 200);
	assert.partialDeepStrictEqual(receipt, {
		id: larger,
		received_on: receivedOn,
	});
	const before = await f.snapshot();
	assert.deepEqual(before.payments.slice(0, 2), [
		undated(smaller),
		dated(emailDay, receivedOn),
	]);
	const [status, refusal] = await f.undo();
	assert.deepEqual([status, refusal.error], [422, "invoice_already_paid"]);
	assert.deepEqual(await f.snapshot(), before);
	await assertClosed(f.read);
});

test("undo preserves a newer invoice-date change and the partner close", async (t) => {
	const f = await fixture(t);
	await f.apply();
	const newerDay = "2020-04-03";
	await f.asActor(owner, () =>
		f.db.query("update commission_payment set invoiced_on = $2 where id = $1", [
			larger,
			newerDay,
		]),
	);
	const before = await f.snapshot();
	assert.deepEqual(before.payments.slice(0, 2), [
		undated(smaller),
		dated(newerDay),
	]);
	const [status, refusal] = await f.undo();
	assert.deepEqual([status, refusal.rule], [422, "invoice_email_undo_current"]);
	assert.deepEqual(await f.snapshot(), before);
	await assertClosed(f.read);
});
