import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import pg from "pg";
import { copyTest, readSchema } from "../test-copy.ts";
import { type Caller, doorTest } from "../test-door.ts";

const EXPECTED_LEASE = [
	["before_research", "pending", 7],
	["representation", "research", 7],
	["requirements", "research", 7],
	["market_survey", "site_selection", 7],
	["tour_notes", "site_selection", 12],
	["loi_submission", "negotiation", 14],
	["loi_grid", "negotiation", 21],
	["business_terms", "negotiation", 20],
	["contract_draft", "legal", 10],
	["attorney_comments", "legal", 21],
	["legal_review", "legal", 10],
	["ti_scope", "legal", 14],
	["executed_lease", "closing", 14],
	["commencement_letter", "closing", 10],
	["executed_comp", "closing", 7],
	["expiration_recorded", "closing", 6],
	["check_in_90_day", "closing", 90],
	["invoice_recorded", "closed", 3],
	["commission_received", "closed", 30],
] as const;

const alex = randomUUID();
const blair = randomUUID();
const alexCaller: Caller = { user: "alex" };
const blairCaller: Caller = { user: "blair" };

type Item = {
	phase: string | null;
	todo: string;
	label: string;
	days: number;
	changed_by: string | null;
	changed_at: string;
	base_version: number;
	measured_days: number | null;
	measured_count: number;
};
type ListBody = { deal_kind: string; items: Item[] };

// Each test gets its own database, so none depends on rows another left behind.
async function freshDoor(t: TestContext) {
	const { db, setup, cleanup, save, request, connectionString } = doorTest();
	await setup();
	t.after(cleanup);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase');
		insert into phase (slug, label) values ('pending', 'Prospective Client'), ('research', 'Research'),
			('closing', 'Closing'), ('closed', 'Closed');
		insert into party (id, kind, name) values ('${alex}', 'person', 'Alex Example'), ('${blair}', 'person', 'Blair Example');
		insert into app_user (id, slug) values ('${alex}', 'alex'), ('${blair}', 'blair');
		insert into commission_tier (user_id, from_deal, partner_user_id, closing_share) values ('${alex}', 1, '${blair}', 0.5);
		commit;`);
	await db.query(await readSchema("seed-typical-lengths.sql"));
	const readLengths = async (query = "") => {
		const res = await request(alexCaller, `typical-lengths${query}`, {
			method: "GET",
		});
		return [res.status, (await res.json()) as ListBody] as const;
	};
	const post = (caller: Caller, body: object) =>
		save(caller, "typical-lengths", body);
	return { db, readLengths, post, save, request, connectionString };
}

test("the read returns seeded lease lengths in workflow order and handles other kinds", async (t) => {
	const { readLengths } = await freshDoor(t);
	const [status, body] = await readLengths();
	assert.equal(status, 200);
	assert.equal(body.deal_kind, "lease");
	assert.deepEqual(
		body.items.map((i) => [i.todo, i.phase, i.days]),
		EXPECTED_LEASE,
	);
	assert.ok(
		body.items.every(
			(i) =>
				i.changed_by === null &&
				i.measured_days === null &&
				i.measured_count === 0 &&
				i.base_version > 0,
		),
	);
	assert.deepEqual(await readLengths("?deal_kind=purchase"), [
		200,
		{ deal_kind: "purchase", items: [] },
	]);
	for (const bad of [
		"?deal_kind=unknown",
		"?deal_kind=",
		"?deal_kind=lease&deal_kind=purchase",
		"?extra=1",
	])
		assert.equal((await readLengths(bad))[0], 400);
});

test("partners edit a typical length with version checks, idempotency and validation", async (t) => {
	const { readLengths, post } = await freshDoor(t);
	const [, beforeEdit] = await readLengths();
	const target = beforeEdit.items.find((i) => i.todo === "loi_grid");
	assert.ok(target);
	const first = {
		idempotency_key: randomUUID(),
		deal_kind: "lease",
		todo: "loi_grid",
		days: 18,
		base_version: target.base_version,
	};
	const [status, saved] = await post(alexCaller, first);
	assert.equal(status, 200);
	assert.deepEqual([saved.days, saved.changed_by], [18, "alex"]);
	assert.ok(Number(saved.base_version) > target.base_version);
	assert.deepEqual(await post(alexCaller, first), [
		200,
		{ replayed: true, ...saved },
	]);
	assert.equal((await post(alexCaller, { ...first, days: 19 }))[0], 409);

	const [conflictStatus, conflict] = await post(blairCaller, {
		...first,
		idempotency_key: randomUUID(),
		days: 25,
	});
	assert.equal(conflictStatus, 409);
	assert.deepEqual(
		[conflict.error, conflict.current_version],
		["version_conflict", saved.base_version],
	);
	const updated = (await readLengths())[1].items.find(
		(i) => i.todo === "loi_grid",
	);
	assert.deepEqual([updated?.days, updated?.changed_by], [18, "alex"]);

	for (const patch of [
		{ days: 0 },
		{ days: -4 },
		{ days: 2.5 },
		{ todo: "unknown_step" },
		{ deal_kind: "unknown" },
	])
		assert.equal(
			(
				await post(alexCaller, {
					...first,
					idempotency_key: randomUUID(),
					...patch,
				})
			)[0],
			400,
		);
	assert.equal(
		(await post(alexCaller, { idempotency_key: randomUUID() }))[0],
		400,
	);
	assert.equal((await post({ job: "agent" }, first))[0], 404);
});

test("measured median appears only once five positive finished examples exist", async (t) => {
	const { db, readLengths } = await freshDoor(t);
	const add = async (pendingDays: number, commissionDays: number) => {
		const deal = randomUUID();
		await db.query(`begin; set local engine.user_id = '${alex}';
			insert into deal (id, name, kind, owner_user_id) values ('${deal}', 'Example ${deal.slice(0, 6)}', 'lease', '${alex}');
			insert into deal_phase_change (deal_id, happened_at, phase, reason) values
				('${deal}', '2026-01-01T16:00:00Z', 'pending', 'opened'),
				('${deal}', ('2026-01-01'::date + ${pendingDays})::timestamp at time zone 'America/Chicago', 'research', 'started');
			insert into commission (deal_id, gross) values ('${deal}', 10000);
			insert into commission_payment (deal_id, amount, invoiced_on, received_on)
				values ('${deal}', 10000, '2026-03-01', '2026-03-01'::date + ${commissionDays});
			commit;`);
	};
	const find = (items: Item[], todo: string) => {
		const item = items.find((i) => i.todo === todo);
		assert.ok(item);
		return item;
	};
	for (const [p, c] of [
		[4, 20],
		[6, 25],
		[8, 30],
		[10, 35],
		[0, 0],
	] as const)
		await add(p, c);
	const four = (await readLengths())[1].items;
	assert.deepEqual(
		[
			find(four, "before_research").measured_count,
			find(four, "before_research").measured_days,
		],
		[4, null],
	);
	assert.equal(find(four, "commission_received").measured_days, null);

	await add(12, 40);
	const five = (await readLengths())[1].items;
	const pending = find(five, "before_research");
	const comm = find(five, "commission_received");
	assert.deepEqual(
		[pending.days, pending.measured_count, pending.measured_days],
		[7, 5, 8],
	);
	assert.deepEqual([comm.measured_count, comm.measured_days], [5, 30]);
});

test("measured days before Research count copied Prospective Client moves and exclude seeds", async (t) => {
	const { db, readLengths } = await freshDoor(t);
	const [first, second, seed] = [randomUUID(), randomUUID(), randomUUID()];
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal (id, name, kind, owner_user_id) values
			('${first}', 'Example copied prospect one', 'lease', '${alex}'),
			('${second}', 'Example copied prospect two', 'lease', '${alex}'),
			('${seed}', 'Example seeded prospect', 'lease', '${alex}');
		alter table deal_phase_change disable trigger stamp_change;
		insert into deal_phase_change (deal_id, phase, happened_at, changed_at, changed_by_job, source_event_id) values
			('${first}', 'pending', '2026-01-01T16:00Z', '2026-01-01T16:00Z', 'old_system', '${randomUUID()}'),
			('${second}', 'pending', '2026-01-02T16:00Z', '2026-01-02T16:00Z', 'old_system', '${randomUUID()}'),
			('${seed}', 'pending', '2026-01-03T16:00Z', '2026-01-03T16:00Z', 'old_system', null);
		alter table deal_phase_change enable trigger stamp_change;
		insert into deal_phase_change (deal_id, phase, happened_at) values
			('${first}', 'research', '2026-01-06T16:00Z'),
			('${second}', 'research', '2026-01-06T16:00Z'),
			('${seed}', 'research', '2026-01-06T16:00Z');
		commit;`);
	const [status, body] = await readLengths();
	assert.equal(status, 200);
	assert.partialDeepStrictEqual(
		body.items.find((item) => item.todo === "before_research"),
		{ measured_count: 2, measured_days: null },
	);
});

test("invoice days run from the day Closed began, and executed lease is never measured", async (t) => {
	const { db, readLengths } = await freshDoor(t);
	const property = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into property (id, address) values ('${property}', '1 Example Way');
		insert into role (slug, label) values ('client', 'Client') on conflict do nothing;
		insert into how_found (slug, label) values ('inbound', 'Inbound');
		commit;`);
	// Each deal closes on 2026-02-01 (Central), is invoiced `days` later, and signed its lease three days after Closing began.
	const add = async (days: number) => {
		const [deal, lease, file, client] = [
			randomUUID(),
			randomUUID(),
			randomUUID(),
			randomUUID(),
		];
		await db.query(`begin; set local engine.user_id = '${alex}';
			insert into deal (id, name, kind, owner_user_id) values ('${deal}', 'Example ${deal.slice(0, 6)}', 'lease', '${alex}');
			insert into deal_phase_change (deal_id, happened_at, phase, reason) values
				('${deal}', '2026-01-01T16:00:00Z', 'pending', 'opened'),
				('${deal}', '2026-01-10T16:00:00Z', 'closing', 'signed'),
				('${deal}', '2026-02-01T16:00:00Z', 'closed', 'invoiced');
			insert into party (id, kind, name, how_found) values ('${client}', 'company', 'Example Client ${client.slice(0, 6)}', 'inbound');
			insert into party_role (party_id, role) values ('${client}', 'client');
			insert into deal_party (deal_id, party_id, role) values ('${deal}', '${client}', 'client');
			insert into deal_property (deal_id, property_id) values ('${deal}', '${property}');
			insert into document (id, name, r2_key) values ('${file}', 'Example lease', 'example/${file}');
			insert into lease (id, party_id, property_id, deal_id) values ('${lease}', '${client}', '${property}', '${deal}');
			insert into lease_version (lease_id, version, document_id, executed_on, expiration_on)
				values ('${lease}', 1, '${file}', '2026-01-13', '2031-01-31');
			commit;
			begin; set local engine.job = 'old_system';
			insert into imported_deal_invoiced (deal_id, invoiced_on) values ('${deal}', '2026-02-01'::date + ${days});
			commit;`);
	};
	for (const days of [1, 2, 3, 4]) await add(days);
	const find = (items: Item[], todo: string) => {
		const item = items.find((i) => i.todo === todo);
		assert.ok(item);
		return item;
	};
	const four = (await readLengths())[1].items;
	assert.deepEqual(
		[
			find(four, "invoice_recorded").measured_count,
			find(four, "invoice_recorded").measured_days,
		],
		[4, null],
	);

	await add(5);
	const five = (await readLengths())[1].items;
	const invoice = find(five, "invoice_recorded");
	assert.deepEqual(
		[invoice.days, invoice.measured_count, invoice.measured_days],
		[3, 5, 3],
	);
	const signed = find(five, "executed_lease");
	assert.deepEqual([signed.measured_count, signed.measured_days], [0, null]);
});

for (const migrated of [false, true]) {
	test(
		migrated
			? "the typical-lengths migration and seed are idempotent and keep edits"
			: "the database enforces one positive length per deal kind and to-do",
		async (t) => {
			const copy = copyTest();
			await copy.setup();
			t.after(copy.cleanup);
			const rules = copy.db;
			const seed = await readSchema("seed-typical-lengths.sql");
			if (migrated) {
				const migration = await readSchema("add-typical-lengths.sql");
				await rules.query("drop table typical_length");
				await rules.query(migration);
				await rules.query(migration);
			}
			await rules.query(seed);
			assert.equal(
				(await rules.query("select from typical_length")).rowCount,
				0,
			);
			await rules.query(`begin; set local engine.job = 'old_system';
				insert into deal_kind (slug, label) values ('lease', 'Lease');
				insert into party (id, kind, name) values ('${alex}', 'person', 'Alex Example');
				insert into app_user (id, slug) values ('${alex}', 'alex');
				commit;`);
			await rules.query(seed);
			await rules.query(seed);
			assert.equal(
				(await rules.query("select from typical_length")).rowCount,
				EXPECTED_LEASE.length,
			);

			await rules.query(`set role engine; set engine.user_id = '${alex}'`);
			await rules.query(
				"update typical_length set days = 16 where deal_kind = 'lease' and todo = 'loi_grid'",
			);
			const refused: [string, object][] = [
				[
					"insert into typical_length (deal_kind, todo, days) values ('lease', 'loi_grid', 10)",
					{ code: "23505", constraint: "typical_length_pkey" },
				],
				[
					"update typical_length set days = 0 where deal_kind = 'lease' and todo = 'loi_grid'",
					{ code: "23514", constraint: "typical_length_days_check" },
				],
				[
					"insert into typical_length (deal_kind, todo, days) values ('lease', 'extra_step', -1)",
					{ code: "23514", constraint: "typical_length_days_check" },
				],
				[
					"insert into typical_length (deal_kind, todo, days) values ('purchase', 'representation', 5)",
					{ code: "23503", constraint: "typical_length_deal_kind_fkey" },
				],
				[
					"insert into typical_length (deal_kind, todo, days) values ('lease', ' Bad', 5)",
					{ code: "23514", constraint: "typical_length_todo_check" },
				],
				[
					"update typical_length set todo = 'renamed' where deal_kind = 'lease' and todo = 'loi_grid'",
					{ code: "42501" },
				],
				["delete from typical_length", { code: "42501" }],
			];
			for (const [sqlText, expected] of refused)
				await assert.rejects(rules.query(sqlText), expected);

			await rules.query("reset role");
			await rules.query(seed);
			await rules.query("set role engine_reader");
			const {
				rows: [kept],
			} = await rules.query(
				"select days, changed_by_user_id from typical_length where deal_kind = 'lease' and todo = 'loi_grid'",
			);
			assert.deepEqual(kept, { days: 16, changed_by_user_id: alex });
		},
	);
}

async function planDateFixture(t: TestContext) {
	const { db, save, request, connectionString } = await freshDoor(t);
	const deal = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal (id, name, kind, owner_user_id) values ('${deal}', 'Example lease', 'lease', '${alex}');
		insert into deal_phase_change (deal_id, phase, happened_at) values ('${deal}', 'pending', now() - interval '1 day'); commit;`);
	const read = async () => {
		const res = await request(
			alexCaller,
			`deals/${deal}`,
			{ method: "GET" },
			{ DEALS_READ_SCHEMA: "next" },
		);
		assert.equal(res.status, 200);
		const body = (await res.json()) as {
			plan: {
				base_version: number;
				own_dates: Record<string, string>;
				expected_signing_on: string | null;
			};
		};
		return body.plan;
	};
	const submit = (base_version: number, fields: object) =>
		save(blairCaller, `deals/${deal}/plan-dates`, {
			idempotency_key: randomUUID(),
			base_version,
			...fields,
		});
	const day = async (offset: number) => {
		const {
			rows: [date],
		} = await db.query<{ target: string }>(
			`select ((now() at time zone 'America/Chicago')::date + $1::int)::text as target`,
			[offset],
		);
		assert.ok(date);
		return date.target;
	};
	return { db, deal, read, submit, day, connectionString };
}

test("partners save, undo and reset their own to-do dates from the plan they saw", async (t) => {
	const { read, submit, day } = await planDateFixture(t);
	const target = await day(40);
	const before = await read();
	const [status, updated] = await submit(before.base_version, {
		todo: "representation",
		target_on: target,
	});
	assert.equal(status, 200);
	assert.equal(updated.previous_on, null);
	const after = await read();
	assert.deepEqual(after.own_dates, { representation: target });
	assert.notEqual(after.expected_signing_on, before.expected_signing_on);
	assert.equal(
		(
			await submit(before.base_version, {
				todo: "representation",
				target_on: null,
			})
		)[0],
		409,
	);
	assert.equal(
		(
			await submit(after.base_version, {
				todo: "representation",
				target_on: null,
			})
		)[0],
		200,
	);
	assert.deepEqual((await read()).own_dates, {});
	const next = await read();
	assert.equal(
		(
			await submit(next.base_version, {
				todo: "representation",
				target_on: target,
			})
		)[0],
		200,
	);
	assert.equal((await submit((await read()).base_version, {}))[0], 200);
	assert.equal((await read()).expected_signing_on, before.expected_signing_on);
});

test("Undo restores the saved date after an upstream override moves the bar start", async (t) => {
	const { read, submit, day } = await planDateFixture(t);
	const original = await day(40);
	const upstream = await day(50);
	const later = await day(60);
	const edit = async (todo: string, target_on: string) =>
		submit((await read()).base_version, { todo, target_on });

	assert.equal((await edit("requirements", original))[0], 200);
	assert.equal((await edit("representation", upstream))[0], 200);
	const [status, saved] = await edit("requirements", later);
	assert.equal(status, 200);
	assert.equal(saved.previous_on, original);
	assert.equal((await edit("requirements", await day(41)))[0], 400);
	assert.ok(typeof saved.base_version === "number");
	assert.equal(
		(
			await submit(saved.base_version, {
				todo: "requirements",
				target_on: saved.previous_on,
			})
		)[0],
		200,
	);
	assert.deepEqual((await read()).own_dates, {
		requirements: original,
		representation: upstream,
	});
});

test("concurrent plan edits accept one writer per base version", async (t) => {
	const { read, submit, day } = await planDateFixture(t);
	const { base_version } = await read();
	const first = await day(40);
	const second = await day(50);
	const results = await Promise.all([
		submit(base_version, { todo: "representation", target_on: first }),
		submit(base_version, { todo: "representation", target_on: second }),
	]);
	assert.deepEqual(results.map(([status]) => status).sort(), [200, 409]);
	const winner = results[0]?.[0] === 200 ? 0 : 1;
	const saved = await read();
	assert.equal(saved.base_version, results[winner]?.[1].base_version);
	assert.equal(saved.own_dates.representation, winner === 0 ? first : second);
});

test("direct table writes cannot deadlock the Worker on an existing plan date", async (t) => {
	const { db, deal, day, read, submit } = await planDateFixture(t);
	const [seeded] = await submit((await read()).base_version, {
		todo: "representation",
		target_on: await day(40),
	});
	assert.equal(seeded, 200);
	const gate = 1496;
	await db.query(`create function pause_plan_date_for_test() returns trigger language plpgsql as $$
		begin
			if current_setting('engine.user_id', true) = '${blair}' then
				perform pg_advisory_xact_lock(${gate});
			end if;
			return new;
		end $$;
		create trigger pause_plan_date_for_test before insert on deal_plan_date
		for each row execute function pause_plan_date_for_test()`);
	async function waitForWorker(lockTypes: string[]) {
		const deadline = AbortSignal.timeout(15_000);
		while (!deadline.aborted) {
			const { rowCount } = await db.query(
				`select from pg_locks where not granted and locktype = any($1::text[])
				and pg_backend_pid() = any(pg_blocking_pids(pid))`,
				[lockTypes],
			);
			if (rowCount) return;
		}
		assert.fail(`the Worker did not wait for ${lockTypes.join(" or ")}`);
	}
	for (const workerFirst of [false, true]) {
		await t.test(
			workerFirst
				? "the Worker takes the deal lock first"
				: "the date row is held first",
			async () => {
				const { base_version } = await read();
				const target_on = await day(workerFirst ? 55 : 50);
				const save = () =>
					submit(base_version, { todo: "representation", target_on });
				let saving: ReturnType<typeof save> | undefined;
				let directCode: string | undefined;
				let gateHeld = false;
				await db.query("begin; set local deadlock_timeout = '25ms'");
				try {
					if (workerFirst) {
						await db.query("select pg_advisory_lock($1)", [gate]);
						gateHeld = true;
						saving = save();
						await waitForWorker(["advisory"]);
					}
					await db.query(
						"select from deal_plan_date where deal_id = $1 for update",
						[deal],
					);
					if (gateHeld) {
						await db.query("select pg_advisory_unlock($1)", [gate]);
						gateHeld = false;
					}
					saving ??= save();
					await waitForWorker(["transactionid", "tuple"]);
					await db.query(
						`set local role engine; set local engine.user_id = '${alex}'`,
					);
					await db
						.query(
							`insert into deal_plan_date (deal_id, todo, target_on) values ($1, 'representation', current_date + 80)
					on conflict (deal_id, todo) do update set target_on = excluded.target_on`,
							[deal],
						)
						.catch((error: unknown) => {
							if (!(error instanceof pg.DatabaseError)) throw error;
							directCode = error.code;
						});
				} finally {
					await db.query("rollback");
					if (gateHeld) await db.query("select pg_advisory_unlock($1)", [gate]);
					await saving;
				}
				assert.deepEqual([directCode, (await saving)?.[0]], ["42501", 200]);
			},
		);
	}
});

test("a date that leaves no room for the forecast is rejected before saving", async (t) => {
	const { read, submit } = await planDateFixture(t);
	const before = await read();
	const [status, refusal] = await submit(before.base_version, {
		todo: "representation",
		target_on: "9999-12-31",
	});
	assert.equal(status, 400);
	assert.deepEqual(refusal.fields, ["target_on"]);
	assert.deepEqual(await read(), before);
	const [accepted] = await submit(before.base_version, {
		todo: "representation",
		target_on: "9998-12-31",
	});
	assert.equal(accepted, 200);
	assert.match((await read()).expected_signing_on ?? "", /^9999-\d{2}-\d{2}$/);
});

test("workflow changes and incompatible plan dates cannot both commit across snapshots", async (t) => {
	let writer: pg.Client | undefined;
	t.after(async () => writer?.end());
	const { connectionString, db, deal } = await planDateFixture(t);
	await db.query(
		"alter table proposal drop constraint workflow_proposal_requires_key",
	);
	writer = new pg.Client({
		connectionString,
		options: "-c search_path=next",
	});
	await writer.connect();
	const changeWorkflow = "update deal set kind = 'purchase' where id = $1";
	const saveDate =
		"select write_deal_plan_date($1, 'commencement_letter', current_date + 40)";
	const reset = "select write_deal_plan_date($1, null, null)";
	const begin = (client: pg.Client, isolation: string) =>
		client.query(
			`begin isolation level ${isolation}; set local role engine; set local engine.user_id = '${alex}'`,
		);
	const stamp = (client: pg.Client) =>
		client.query(
			"select extract(epoch from changed_at) as changed_at_epoch, changed_by_user_id, changed_by_job from deal where id = $1",
			[deal],
		);
	for (const isolation of [
		"repeatable read",
		"serializable",
		"read committed",
	]) {
		for (const [first, second] of [
			[saveDate, changeWorkflow],
			[changeWorkflow, saveDate],
		] as const) {
			await begin(db, isolation);
			try {
				const before = await stamp(db);
				await begin(writer, isolation);
				await writer.query(first, [deal]);
				await writer.query("commit");
				if (first === saveDate)
					assert.deepEqual((await stamp(writer)).rows, before.rows);
				await assert.rejects(db.query(second, [deal]), {
					code: /^(23514|23503|40001)$/,
				});
			} finally {
				await db.query("rollback");
			}
			await begin(writer, isolation);
			await writer.query(reset, [deal]);
			await writer.query("update deal set kind = 'lease' where id = $1", [
				deal,
			]);
			await writer.query("commit");
		}
	}
});

test("the database accepts only to-dos from the deal's workflow", async (t) => {
	const { db, deal } = await planDateFixture(t);
	await db.query(
		"alter table proposal drop constraint workflow_proposal_requires_key",
	);
	for (const ddl of [null, await readSchema("add-deal-plan-dates.sql")]) {
		if (ddl) {
			await db.query("drop table deal_plan_date");
			await db.query(ddl);
			await db.query(ddl);
		}
		await db.query("begin");
		try {
			const { rows } = await db.query(
				"select has_function_privilege('engine_reader', 'write_deal_plan_date(uuid,text,date)', 'execute') as can_write",
			);
			assert.deepEqual(rows, [{ can_write: false }]);
			await db.query("set local role engine");
			await db.query("select set_config('engine.user_id', $1, true)", [alex]);
			const insert = (todo: string) =>
				db.query("select write_deal_plan_date($1, $2, current_date + 40)", [
					deal,
					todo,
				]);
			await insert("commencement_letter");
			await db.query("savepoint invalid_date");
			await assert.rejects(
				db.query(
					"select write_deal_plan_date($1, 'commencement_letter', '9999-12-31')",
					[deal],
				),
				{ code: "23514" },
			);
			await db.query("rollback to savepoint invalid_date");
			for (const todo of ["invented_todo", "purchase_close"]) {
				await db.query("savepoint invalid_todo");
				await assert.rejects(insert(todo), { code: "23514" });
				await db.query("rollback to savepoint invalid_todo");
			}
			const reclassify = () =>
				db.query("update deal set kind = 'purchase' where id = $1", [deal]);
			await db.query("savepoint change_workflow");
			await assert.rejects(reclassify(), { code: "23514" });
			await db.query("rollback to savepoint change_workflow");
			await db.query("select write_deal_plan_date($1, null, null)", [deal]);
			await reclassify();
		} finally {
			await db.query("rollback");
		}
	}
});
