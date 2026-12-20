import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { type TestContext, test } from "node:test";
import { URL } from "node:url";
import { sql } from "kysely";
import { nextTransaction } from "../next-connection.ts";
import { isArguments } from "../save-door.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { quietDeal, quietEmail } from "../test-follow-up.ts";
import { sweepDealAttentionAlerts } from "./attention-alerts.ts";
import { readNextBoard } from "./next-board.ts";
import { readNextDealDetail } from "./next-detail.ts";

const JOB = { job: "attention_alerts" };
const PATH = "deals/attention-alerts";
const JOE = { user: "joe" };
const DELL = { user: "dell" };

const centralToday = () =>
	new Intl.DateTimeFormat("en-CA", {
		timeZone: "America/Chicago",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(new Date());

const addDays = (day: string, count: number) => {
	const [year, month, date] = day.split("-").map(Number);
	return new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, (date ?? 1) + count))
		.toISOString()
		.slice(0, 10);
};

async function setupFixture(t: TestContext) {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const [joeId, dellId, otherId] = [randomUUID(), randomUUID(), randomUUID()];
	const runSql = async (text: string) => {
		try {
			await door.db.query(text);
		} catch (error) {
			await door.db.query("rollback").catch(() => {});
			throw error;
		}
	};
	await runSql(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into phase (slug, label) values ('closed', 'Closed'), ('dead', 'Dead');
		insert into party (id, kind, name) values
			('${joeId}', 'person', 'Joe Example'),
			('${dellId}', 'person', 'Dell Example'),
			('${otherId}', 'person', 'Other User');
		insert into app_user (id, slug, is_account_partner) values
			('${joeId}', 'joe', true), ('${dellId}', 'dell', true), ('${otherId}', 'other', default);
		commit;`);
	const sweep = (key = randomUUID()) =>
		door.save(JOB, PATH, { idempotency_key: key });
	return {
		...door,
		runSql,
		joeId,
		dellId,
		otherId,
		sweep,
		today: centralToday(),
	};
}

test("overdue installments alert each partner owner once and clear after the last payment", async (t) => {
	const { db, runSql, joeId, dellId, otherId, sweep, today } =
		await setupFixture(t);
	const open = randomUUID();
	const won = randomUUID();
	const undated = randomUUID();
	const other = randomUUID();
	const sent = addDays(today, -10);
	const due = addDays(today, -1);
	await runSql(`begin; set local engine.job = 'old_system';
		insert into deal (id, name, owner_user_id) values
			('${open}', 'Example Open', '${joeId}'), ('${won}', 'Example Won', '${joeId}'),
			('${undated}', 'Example Undated', '${joeId}'), ('${other}', 'Example Other', '${otherId}');
		insert into next_step (deal_id, owner_party_id, what, due_on) values
			('${open}', '${joeId}', 'Send survey', '${today}'),
			('${undated}', '${joeId}', 'Send survey', '${due}');
		insert into commission (deal_id) select id from deal;
		insert into commission_payment (deal_id, amount, invoiced_on, due_on) values
			('${open}', 10, '${sent}', '${due}'), ('${won}', 20, '${sent}', '${due}'),
			('${won}', 30, '${sent}', '${due}'), ('${undated}', 40, '${sent}', null),
			('${other}', 50, '${sent}', '${due}');
		delete from deal_invoice where deal_id = '${open}';
		commit;`);
	assert.deepEqual(await sweep(), [
		200,
		{ alerted: 2, unchanged: 0, cleared: 0 },
	]);
	assert.deepEqual(await sweep(), [
		200,
		{ alerted: 0, unchanged: 2, cleared: 0 },
	]);
	assert.deepEqual(
		(
			await db.query(
				"select deal_id, user_id, what from home_update order by deal_id",
			)
		).rows,
		[open, won]
			.sort()
			.map((deal_id) => ({ deal_id, user_id: joeId, what: "Invoice overdue" })),
	);
	await runSql(`begin; set local engine.job = 'old_system';
		update commission_payment set received_on = '${today}' where amount in (10, 20);
		commit;`);
	assert.deepEqual(await sweep(), [
		200,
		{ alerted: 0, unchanged: 1, cleared: 1 },
	]);
	await runSql(`begin; set local engine.job = 'old_system';
		update deal set owner_user_id = '${dellId}' where id = '${won}';
		commit;`);
	assert.deepEqual(await sweep(), [
		200,
		{ alerted: 1, unchanged: 0, cleared: 0 },
	]);
	assert.deepEqual(
		(
			await db.query(
				"select deal_id, owner_user_id, reason from deal_attention_alert",
			)
		).rows,
		[{ deal_id: won, owner_user_id: dellId, reason: "Invoice overdue" }],
	);
	await runSql(`begin; set local engine.job = 'old_system';
		update commission_payment set received_on = '${today}' where deal_id = '${won}';
		commit;`);
	assert.deepEqual(await sweep(), [
		200,
		{ alerted: 0, unchanged: 0, cleared: 1 },
	]);
	assert.equal(
		(await db.query("select from deal_attention_alert")).rowCount,
		0,
	);
});

test("old alert wording does not re-alert until the attention reason changes", async (t) => {
	const { db, runSql, joeId, sweep, today } = await setupFixture(t);
	const dealId = randomUUID();
	await runSql(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into deal (id, name, owner_user_id) values ('${dealId}', 'Example Deal', '${joeId}');
		insert into next_step (deal_id, owner_party_id, what, due_on)
			values ('${dealId}', '${joeId}', 'Send survey', '${addDays(today, -1)}');
		insert into deal_attention_alert (deal_id, owner_user_id, reason)
			values ('${dealId}', '${joeId}', 'A next step is late.');
		commit;`);
	assert.deepEqual(await sweep(), [
		200,
		{ alerted: 0, unchanged: 1, cleared: 0 },
	]);
	assert.equal((await db.query("select from home_update")).rowCount, 0);
	await runSql(`begin;
		select set_config('engine.user_id', '${joeId}', true);
		update next_step set due_on = '${addDays(today, 10)}' where deal_id = '${dealId}';
		insert into critical_date (deal_id, kind, due_on, source)
			values ('${dealId}', 'loi_expiry', '${addDays(today, 3)}', 'Example offer');
		commit;`);
	assert.deepEqual(await sweep(), [
		200,
		{ alerted: 1, unchanged: 0, cleared: 0 },
	]);
	assert.deepEqual(
		(
			await db.query(
				"select reason from deal_attention_alert where deal_id = $1",
				[dealId],
			)
		).rows,
		[{ reason: "Date due within 7d" }],
	);
	assert.equal(
		(await db.query("select from home_update where deal_id = $1", [dealId]))
			.rowCount,
		1,
	);
});

test("new attention reasons alert once on Updates, stay off Home, and re-alert after clearing or owner change", async (t) => {
	const { db, runSql, request, save, joeId, dellId, otherId, sweep, today } =
		await setupFixture(t);
	const [openDeal, parkedDeal, closedDeal, otherOwnerDeal, stepId, dateId] =
		Array.from({ length: 6 }, () => randomUUID());
	await runSql(`begin;
		select set_config('engine.user_id', '${joeId}', true);
		insert into deal (id, name, owner_user_id, parking_reason) values
			('${openDeal}', 'Example Dental', '${joeId}', null),
			('${parkedDeal}', 'Example Parked', '${joeId}', 'client_paused'),
			('${closedDeal}', 'Example Closed', '${joeId}', null),
			('${otherOwnerDeal}', 'Example Nonpartner', '${otherId}', null);
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${closedDeal}', now(), 'closed');
		insert into next_step (id, deal_id, owner_party_id, what, due_on) values
			('${stepId}', '${openDeal}', '${joeId}', 'Send survey', '${addDays(today, -1)}'),
			(gen_random_uuid(), '${parkedDeal}', '${joeId}', 'Send survey', '${addDays(today, -2)}'),
			(gen_random_uuid(), '${closedDeal}', '${joeId}', 'Send survey', '${addDays(today, -2)}'),
			(gen_random_uuid(), '${otherOwnerDeal}', '${otherId}', 'Send survey', '${addDays(today, -2)}');
		commit;`);

	const keys = [randomUUID(), randomUUID()];
	const concurrent = await Promise.all(keys.map(sweep));
	for (const [status] of concurrent) assert.equal(status, 200);
	assert.deepEqual(
		concurrent
			.map(([, body]) => body)
			.sort((a, b) => Number(b.alerted) - Number(a.alerted)),
		[
			{ alerted: 1, unchanged: 0, cleared: 0 },
			{ alerted: 0, unchanged: 1, cleared: 0 },
		],
	);
	const winnerKey = keys[concurrent.findIndex(([, b]) => b.alerted === 1)];
	assert.ok(winnerKey);
	assert.deepEqual(await sweep(winnerKey), [
		200,
		{ replayed: true, alerted: 1, unchanged: 0, cleared: 0 },
	]);

	const [uStatus, joeUpdates] = await save(JOE, "updates", {}, "GET");
	assert.equal(uStatus, 200);
	assert.equal(joeUpdates.unread_count, 1);
	assert.ok(Array.isArray(joeUpdates.updates));
	assert.partialDeepStrictEqual(joeUpdates.updates[0], {
		title: "Late step",
		context_label: "Example Dental",
		open_url: `/deals?deal=${openDeal}`,
		unseen: true,
	});
	const [, dellUpdates] = await save(DELL, "updates", {}, "GET");
	assert.deepEqual(dellUpdates, { unread_count: 0, updates: [] });
	const homeRes = await request(
		JOE,
		"home/inbox?view=dashboard",
		{ method: "GET" },
		{ HOME_INBOX_READ_SCHEMA: "next" },
	);
	const homeBody: unknown = await homeRes.json();
	assert.ok(
		isArguments(homeBody) &&
			isArguments(homeBody.reminders) &&
			Array.isArray(homeBody.reminders.items),
	);
	assert.equal(
		homeBody.reminders.items.some(
			(item) => isArguments(item) && item.source_type === "notification",
		),
		false,
	);

	const firstUpdateId = String(
		isArguments(joeUpdates.updates[0]) ? joeUpdates.updates[0].source_id : "",
	);
	assert.equal(
		(
			await save(JOE, "updates/read", {
				idempotency_key: randomUUID(),
				update_ids: [firstUpdateId],
			})
		)[0],
		200,
	);
	await runSql(`begin; select set_config('engine.user_id', '${dellId}', true);
		insert into next_step (deal_id, owner_party_id, what, due_on)
			values ('${openDeal}', '${dellId}', 'Earlier late step', '${addDays(today, -4)}');
		commit;`);
	assert.deepEqual(await sweep(), [
		200,
		{ alerted: 0, unchanged: 1, cleared: 0 },
	]);

	await runSql(`begin; select set_config('engine.user_id', '${joeId}', true);
		update next_step set due_on = '${addDays(today, 10)}' where deal_id = '${openDeal}';
		insert into critical_date (id, deal_id, kind, due_on, source)
			values ('${dateId}', '${openDeal}', 'loi_expiry', '${addDays(today, 3)}', 'Example offer');
		commit;`);
	assert.deepEqual(await sweep(), [
		200,
		{ alerted: 1, unchanged: 0, cleared: 0 },
	]);

	await runSql(`begin; select set_config('engine.user_id', '${joeId}', true);
		update deal set owner_user_id = '${dellId}' where id = '${openDeal}';
		commit;`);
	assert.deepEqual(await sweep(), [
		200,
		{ alerted: 1, unchanged: 0, cleared: 0 },
	]);
	assert.deepEqual(await sweep(), [
		200,
		{ alerted: 0, unchanged: 1, cleared: 0 },
	]);
	const [, dellAfter] = await save(DELL, "updates", {}, "GET");
	assert.equal(dellAfter.unread_count, 1);

	await runSql(`begin; select set_config('engine.user_id', '${dellId}', true);
		update critical_date set status = 'dropped', resolution_reason = 'Done' where id = '${dateId}';
		commit;`);
	assert.deepEqual(await sweep(), [
		200,
		{ alerted: 0, unchanged: 0, cleared: 1 },
	]);
	assert.equal(
		(await db.query("select from deal_attention_alert")).rowCount,
		0,
	);
	await runSql(`begin; select set_config('engine.user_id', '${dellId}', true);
		update next_step set due_on = '${addDays(today, -1)}' where id = '${stepId}';
		commit;`);
	assert.deepEqual(await sweep(), [
		200,
		{ alerted: 1, unchanged: 0, cleared: 0 },
	]);
	await runSql(`begin; select set_config('engine.user_id', '${dellId}', true);
		update deal set parking_reason = 'client_paused' where id = '${openDeal}';
		commit;`);
	assert.deepEqual(await sweep(), [
		200,
		{ alerted: 0, unchanged: 0, cleared: 1 },
	]);
});

test("the Plan, Board, national account count and nightly Updates share forecast attention", async (t) => {
	const { db, runSql, readerUrl, save, joeId, sweep, today } =
		await setupFixture(t);
	const deal = randomUUID();
	const account = randomUUID();
	const client = randomUUID();
	const entered = addDays(today, -1);
	await runSql(`begin; select set_config('engine.user_id', '${joeId}', true);
		insert into deal_kind (slug, label) values ('lease', 'Lease');
		insert into phase (slug, label) values ('research', 'Research');
		insert into role (slug, label) values ('client', 'Client'), ('national_account', 'National account');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values
			('${account}', 'company', 'Example Account', null), ('${client}', 'company', 'Example Location', 'referral');
		insert into party_role (party_id, role) values ('${account}', 'national_account'), ('${client}', 'client');
		insert into national_account (party_id) values ('${account}');
		insert into client (party_id) values ('${client}');
		insert into client_brand (location_id, brand_id, started_on) values ('${client}', '${account}', '${entered}');
		insert into deal (id, name, kind, owner_user_id) values ('${deal}', 'Example Lease', 'lease', '${joeId}');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${client}', 'client');
		insert into deal_phase_change (deal_id, phase, happened_at) values
			('${deal}', 'research', '${entered} 12:00 America/Chicago');
		insert into next_step (deal_id, owner_party_id, what, due_on) values
			('${deal}', '${joeId}', 'Send survey', '${addDays(today, 2)}');
		insert into critical_date (deal_id, kind, due_on, source) values
			('${deal}', 'lease_commencement', '${addDays(today, 40)}', 'manual');
		commit;`);
	await db.query(await readSchema("seed-typical-lengths.sql"));
	await t.test(
		"a proposed milestone does not send a confirmed forecast alert",
		async () => {
			assert.deepEqual(await sweep(), [
				200,
				{ alerted: 0, unchanged: 0, cleared: 0 },
			]);
		},
	);
	await runSql(`begin; select set_config('engine.user_id', '${joeId}', true);
		update critical_date set status='open', confirmed_by_user_id='${joeId}', confirmed_at=now()
		where deal_id='${deal}' and kind='lease_commencement';
		commit;`);
	const attention = await nextTransaction(readerUrl, "read", async (tx) => {
		const board = await readNextBoard(tx, { partner: "joe" });
		const card = board.deals.find(({ id }) => id === deal);
		const detail = await readNextDealDetail(tx, deal);
		assert.ok("plan" in detail && detail.attention);
		assert.match(detail.attention.reason, /^On pace to miss /);
		assert.equal(detail.attention.since, entered);
		assert.deepEqual(card?.attention, detail.attention);
		assert.ok(detail.plan.expected_signing_on);
		assert.equal(
			card?.timeline?.expected_signing_on,
			detail.plan.expected_signing_on,
		);
		return detail.attention;
	});
	await t.test(
		"the national count includes the deal even on the team board",
		async () => {
			await nextTransaction(readerUrl, "read", async (tx) => {
				const board = await readNextBoard(tx, {
					partner: "joe",
					workspace: "team",
				});
				assert.equal(
					board.accounts.find((row) => row.account_client_id === account)
						?.attention_deals,
					1,
				);
			});
		},
	);
	await t.test(
		"the nightly job sends one update with the same reason",
		async () => {
			assert.deepEqual(await sweep(), [
				200,
				{ alerted: 1, unchanged: 0, cleared: 0 },
			]);
			assert.deepEqual(await sweep(), [
				200,
				{ alerted: 0, unchanged: 1, cleared: 0 },
			]);
			const [status, updates] = await save(JOE, "updates", {}, "GET");
			assert.equal(status, 200);
			assert.ok(Array.isArray(updates.updates));
			assert.partialDeepStrictEqual(updates.updates[0], {
				title: attention.reason,
			});
		},
	);
	await t.test(
		"the local headline counts a deal flagged only by its forecast",
		async () => {
			await runSql(`begin; select set_config('engine.user_id', '${joeId}', true);
			update client_brand set ended_on = '${today}' where location_id = '${client}';
			commit;`);
			const [status, count] = await save(
				JOE,
				"ontology/metrics/open_deals?surface=local_deals&shortcut=flagged",
				{},
				"GET",
			);
			assert.equal(status, 200);
			assert.deepEqual([count.count, count.parked_count], [1, 0]);
		},
	);
	await t.test(
		"a commencement that has passed is never at risk and its alert clears",
		async () => {
			await runSql(`begin; select set_config('engine.user_id', '${joeId}', true);
			update critical_date set due_on = '${addDays(today, -1)}'
			where deal_id = '${deal}' and kind = 'lease_commencement';
			commit;`);
			await nextTransaction(readerUrl, "read", async (tx) => {
				const detail = await readNextDealDetail(tx, deal);
				assert.ok("plan" in detail);
				assert.equal(detail.attention, null);
				assert.deepEqual(
					detail.plan.rows
						.filter((row) => row.kind === "critical_date")
						.map((row) => row.at_risk),
					[false],
				);
			});
			assert.deepEqual(await sweep(), [
				200,
				{ alerted: 0, unchanged: 0, cleared: 1 },
			]);
		},
	);
});

test("quiet hours hold attention alerts until quiet_until across midnight and DST", async (t) => {
	const { db, runSql, save, joeId, sweep, today } = await setupFixture(t);
	const dealId = randomUUID();
	await runSql(`begin;
		select set_config('engine.user_id', '${joeId}', true);
		insert into deal (id, name, owner_user_id) values ('${dealId}', 'Example Quiet', '${joeId}');
		insert into next_step (deal_id, owner_party_id, what, due_on)
			values ('${dealId}', '${joeId}', 'Late step', '${addDays(today, -1)}');
		commit;`);

	await runSql(`begin; select set_config('engine.user_id', '${joeId}', true);
		insert into user_preference (user_id, time_zone, quiet_from, quiet_until)
		select '${joeId}', 'Pacific/Honolulu', (local_now - interval '2 hours')::time,
			(local_now + interval '2 hours')::time
		from (select now() at time zone 'Pacific/Honolulu' as local_now) clock;
		commit;`);
	assert.deepEqual(await sweep(), [
		200,
		{ alerted: 1, unchanged: 0, cleared: 0 },
	]);
	assert.deepEqual(await save(JOE, "updates", {}, "GET"), [
		200,
		{ unread_count: 0, updates: [] },
	]);

	t.mock.timers.enable({ apis: ["Date"], now: 0 });
	for (const [nowIso, quietFrom, quietUntil, expectedHold] of [
		["2026-03-08T05:30:00Z", "22:00", "07:00", "2026-03-08T12:00:00Z"],
		["2026-03-07T06:30:00Z", "22:00", "07:00", "2026-03-07T13:00:00Z"],
		["2026-03-08T12:00:00Z", "22:00", "07:00", null],
		["2026-03-07T18:30:00Z", "12:00", "14:00", "2026-03-07T20:00:00Z"],
		["2026-03-07T20:00:00Z", "12:00", "14:00", null],
	] as const) {
		await runSql(`begin;
			select set_config('engine.user_id', '${joeId}', true);
			update user_preference set time_zone = 'America/Chicago',
				quiet_from = '${quietFrom}', quiet_until = '${quietUntil}'
			where user_id = '${joeId}';
			delete from home_update where deal_id = '${dealId}';
			delete from deal_attention_alert where deal_id = '${dealId}';
			commit;`);
		t.mock.timers.setTime(Date.parse(nowIso));
		assert.deepEqual(await sweep(), [
			200,
			{ alerted: 1, unchanged: 0, cleared: 0 },
		]);
		const {
			rows: [row],
		} = await db.query<{ held_until: Date | null }>(
			"select held_until from home_update where deal_id = $1",
			[dealId],
		);
		assert.deepEqual(row, {
			held_until: expectedHold ? new Date(expectedHold) : null,
		});
	}
});

test("locking acted-on deals prevents alerting a stale owner or newly parked deal", async (t) => {
	const { db, runSql, save, joeId, dellId, sweep, today } =
		await setupFixture(t);
	const [ownerDeal, parkDeal] = [randomUUID(), randomUUID()];
	await runSql(`begin;
		select set_config('engine.user_id', '${joeId}', true);
		insert into deal (id, name, owner_user_id) values
			('${ownerDeal}', 'Example Reassign', '${joeId}'),
			('${parkDeal}', 'Example Park Race', '${joeId}');
		insert into next_step (deal_id, owner_party_id, what, due_on) values
			('${ownerDeal}', '${joeId}', 'Late step', '${addDays(today, -1)}'),
			('${parkDeal}', '${joeId}', 'Late step', '${addDays(today, -1)}');
		commit;`);

	await db.query("begin");
	let sweeping: ReturnType<typeof sweep> | undefined;
	try {
		await db.query(`set local engine.user_id = '${joeId}'`);
		await db.query("update deal set owner_user_id = $1 where id = $2", [
			dellId,
			ownerDeal,
		]);
		await db.query(
			"update deal set parking_reason = 'client_paused' where id = $1",
			[parkDeal],
		);
		sweeping = sweep();
		const deadline = AbortSignal.timeout(5_000);
		let blocked = false;
		while (!deadline.aborted && !blocked) {
			const { rowCount } = await db.query(
				"select pid from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))",
			);
			blocked = (rowCount ?? 0) > 0;
		}
		assert.equal(blocked, true, "expected sweep to wait on deal row locks");
		await db.query("commit");
	} catch (error) {
		await db.query("rollback").catch(() => {});
		await sweeping?.catch(() => {});
		throw error;
	}

	assert.deepEqual(await sweeping, [
		200,
		{ alerted: 1, unchanged: 0, cleared: 0 },
	]);
	assert.deepEqual(await save(JOE, "updates", {}, "GET"), [
		200,
		{ unread_count: 0, updates: [] },
	]);
	const [, dellUpdates] = await save(DELL, "updates", {}, "GET");
	assert.equal(dellUpdates.unread_count, 1);
	assert.ok(Array.isArray(dellUpdates.updates));
	assert.partialDeepStrictEqual(dellUpdates.updates[0], {
		title: "Late step",
		context_label: "Example Reassign",
		open_url: `/deals?deal=${ownerDeal}`,
	});
});

test("a rolled-back sweep leaves nothing and the door refuses wrong jobs or bad bodies", async (t) => {
	const { db, runSql, save, connectionString, joeId, sweep, today } =
		await setupFixture(t);
	const dealId = randomUUID();
	await runSql(`begin;
		select set_config('engine.user_id', '${joeId}', true);
		insert into deal (id, name, owner_user_id) values ('${dealId}', 'Example Crash', '${joeId}');
		insert into next_step (deal_id, owner_party_id, what, due_on)
			values ('${dealId}', '${joeId}', 'Late step', '${addDays(today, -1)}');
		commit;`);

	await assert.rejects(
		nextTransaction(connectionString, "save", async (tx) => {
			await sql`select set_config('engine.job', 'attention_alerts', true)`.execute(
				tx,
			);
			const result = await sweepDealAttentionAlerts(tx);
			assert.deepEqual(result, { alerted: 1, unchanged: 0, cleared: 0 });
			throw new Error("simulated crash");
		}),
		{ message: "simulated crash" },
	);
	assert.equal((await db.query("select from home_update")).rowCount, 0);
	assert.equal(
		(await db.query("select from deal_attention_alert")).rowCount,
		0,
	);
	assert.deepEqual(await sweep(), [
		200,
		{ alerted: 1, unchanged: 0, cleared: 0 },
	]);

	const [wrongJobStatus, wrongJob] = await save(
		{ job: "nightly_checklist" },
		PATH,
		{ idempotency_key: randomUUID() },
	);
	assert.equal(wrongJobStatus, 403);
	assert.equal(wrongJob.error, "unknown_job");
	assert.equal(
		(await save(JOB, PATH, { idempotency_key: "not-a-uuid" }))[0],
		400,
	);
});

for (const migrated of [false, true]) {
	test(
		migrated
			? "the attention alerts migration gives an existing schema the same table, job and grants"
			: "the database enforces attention alert constraints and grants",
		async (t) => {
			const copy = copyTest();
			await copy.setup();
			t.after(copy.cleanup);
			const rules = copy.db;
			if (migrated) {
				const migration = await readFile(
					new URL(
						"../../schema/add-deal-attention-alerts.sql",
						import.meta.url,
					),
					"utf8",
				);
				await rules.query("drop table deal_attention_alert");
				await rules.query("delete from job where slug = 'attention_alerts'");
				await rules.query(migration);
				await rules.query(migration);
			}
			const { rows: columns } = await rules.query<{ attname: string }>(
				`select attname from pg_attribute
				where attrelid = 'next.deal_attention_alert'::regclass
					and attnum > 0 and not attisdropped
				order by attnum`,
			);
			assert.deepEqual(
				columns.map((column) => column.attname),
				["deal_id", "reason", "owner_user_id", "alerted_at"],
			);
			const [joeId, dealId] = [randomUUID(), randomUUID()];
			await rules.query(`begin; set local engine.job = 'old_system';
				insert into party (id, kind, name) values ('${joeId}', 'person', 'Joe Example');
				insert into app_user (id, slug, is_account_partner) values ('${joeId}', 'joe', true);
				insert into deal (id, name, owner_user_id) values ('${dealId}', 'Example Rule Deal', '${joeId}');
				commit;`);
			await rules.query("set role engine; set engine.job = 'attention_alerts'");
			await assert.rejects(
				rules.query(
					`insert into deal_attention_alert (deal_id, reason, owner_user_id)
					values ('${dealId}', '   ', '${joeId}')`,
				),
				{ code: "23514", constraint: "deal_attention_alert_reason_check" },
			);
			await rules.query(
				`insert into deal_attention_alert (deal_id, reason, owner_user_id)
				values ('${dealId}', 'Late step', '${joeId}')`,
			);
			await assert.rejects(
				rules.query(
					`update deal_attention_alert set deal_id = '${randomUUID()}' where deal_id = '${dealId}'`,
				),
				{ code: "42501" },
			);
			await rules.query(
				`update deal_attention_alert set reason = 'Quiet 14d' where deal_id = '${dealId}'`,
			);
			await rules.query(
				`delete from deal_attention_alert where deal_id = '${dealId}'`,
			);
			assert.equal(
				(await rules.query("select from deal_attention_alert")).rowCount,
				0,
			);
		},
	);
}

test("quiet inbound sources queue once per owner and source independently of the board warning", async (t) => {
	const { db, joeId, dellId, sweep } = await setupFixture(t);
	for (const [owner, other] of [
		[joeId, dellId],
		[dellId, joeId],
	] as const) {
		const deal = await quietDeal(db, owner);
		const thread = randomUUID();
		await quietEmail(db, deal, owner, thread, { age: 15 });
		const newest = await quietEmail(db, deal, owner, thread, { age: 14 });
		await quietEmail(db, deal, other, randomUUID());
		await db.query(
			"with stamp as (select set_config('engine.job', 'old_system', true)) insert into party_email (party_id, address, label, is_primary) select $1, $2, 'work', true from stamp",
			[owner, `${owner}@example.test`],
		);
		await quietEmail(db, deal, owner, randomUUID(), {
			sender: `${owner}@example.test`,
		});
		const answered = await quietEmail(db, deal, owner, null, { age: 20 });
		await quietEmail(db, deal, owner, "An unrelated thread", {
			age: 19,
			sender: `${owner}@example.test`,
		});
		const queued = async () =>
			(
				await db.query(
					`select split_part(e.occurrence_key, ':', 3) as activity_id
          from doc_event e join doc_work w on w.id = e.job_id and w.event_id = e.id
          where e.kind = 'deal_quiet' and e.owner_user_id = $1 order by activity_id`,
					[owner],
				)
			).rows.map(({ activity_id }) => activity_id);
		for (const [status] of await Promise.all([sweep(), sweep()]))
			assert.equal(status, 200);
		assert.deepEqual(await queued(), [newest]);
		assert.ok(!(await queued()).includes(answered));
		const exact = await quietEmail(db, deal, owner, null);
		assert.deepEqual((await sweep())[1], {
			alerted: 0,
			unchanged: owner === joeId ? 1 : 2,
			cleared: 0,
		});
		assert.deepEqual(await queued(), [newest, exact].sort());
	}
});

test("an unchanged late-step headline admits only the due broker source after snooze", async (t) => {
	const { db, joeId, runSql, connectionString } = await setupFixture(t);
	const deal = await quietDeal(db, joeId);
	await runSql(`begin; set local engine.job='old_system';
 insert into role(slug,label) values ('listing_agent','Listing agent') on conflict do nothing;
 update deal_party set role='listing_agent' where deal_id='${deal}';
 insert into party_email(party_id,address,label) values ('${joeId}','partner@example.test','work');commit;`);
	const mail = await quietEmail(db, deal, joeId, "Request", {
		sender: "partner@example.test",
		to: [deal + "@example.test"],
	});
	await runSql(`begin;set local engine.job='old_system';update activity set happened_at='2026-12-12T05:50Z' where id='${mail}';
 insert into doc_watch(owner_user_id,target,settings,snoozed_until) values ('${joeId}','thread:${mail}','{"key":"thread:${mail}"}','2026-12-15T07:00Z');commit;`);
	const pass = (at: string) =>
		nextTransaction(connectionString, "save", async (tx) => {
			await sql`set local engine.job='attention_alerts'`.execute(tx);
			return sweepDealAttentionAlerts(tx, new Date(at));
		});
	const count = async () =>
		(await db.query("select from doc_event where kind='deal_quiet'")).rowCount;
	await pass("2026-12-15T05:59Z");
	await pass("2026-12-15T06:59Z");
	assert.equal(await count(), 0);
	for (const _ of [1, 2])
		assert.equal((await pass("2026-12-15T07:00Z")).unchanged, 1);
	assert.equal(await count(), 1);
	assert.equal((await db.query("select from home_update")).rowCount, 1);
});

test("quiet follow-ups convert queued jobs once and never enqueue outside work", async (t) => {
	const { db, joeId, sweep } = await setupFixture(t);
	const deal = await quietDeal(db, joeId);
	const old = await quietEmail(db, deal, joeId, "Legacy");
	const fresh = await quietEmail(db, deal, joeId, "Fresh");
	await db.query(
		`insert into doc_judgment_job(owner_user_id,activity_id,idempotency_key,kind,follow_up_deal_id)
 values ($1,$2,gen_random_uuid(),'follow_up_draft',$3)`,
		[joeId, old, deal],
	);
	for (const [status] of await Promise.all([sweep(), sweep()]))
		assert.equal(status, 200);
	assert.deepEqual(
		(
			await db.query(
				`select occurrence_key from doc_event e join doc_work w on w.event_id=e.id and w.id=e.job_id
 where e.record_id=$1 and w.owner_user_id=$2 and w.state='queued' order by occurrence_key`,
				[deal, joeId],
			)
		).rows.map((r) => r.occurrence_key),
		[old, fresh].map((id) => "deal_quiet:" + deal + ":" + id).sort(),
	);
	assert.deepEqual(
		(
			await db.query(
				"select activity_id,state from doc_judgment_job where kind='follow_up_draft'",
			)
		).rows,
		[{ activity_id: old, state: "answered" }],
	);
});

test("a Quiet 14d headline uses the latest deal activity even without a mail thread", async (t) => {
	const { db, joeId, runSql, sweep } = await setupFixture(t);
	const deal = randomUUID(),
		last = randomUUID();
	await runSql(`begin; set local engine.job='old_system';
 insert into deal(id,name,owner_user_id,created_at) values ('${deal}','Example Quiet','${joeId}',now()-interval '30 days');
 insert into next_step(deal_id,owner_party_id,what,created_at) values ('${deal}','${joeId}','Arrange tour',now()-interval '20 days');
 insert into activity(id,kind,happened_at) values ('${last}','meeting',now()-interval '15 days');
 insert into activity_about(deal_id,activity_id) values ('${deal}','${last}');commit;`);
	assert.deepEqual((await sweep())[1], {
		alerted: 1,
		unchanged: 0,
		cleared: 0,
	});
	await sweep();
	assert.deepEqual(
		(
			await db.query(
				"select occurrence_key from doc_event where kind='deal_quiet'",
			)
		).rows,
		[{ occurrence_key: `deal_quiet:${deal}:${last}` }],
	);
});

test("Quiet 14d includes an answered email only in the deal owner's mailbox", async (t) => {
	const { db, joeId, dellId, runSql, sweep } = await setupFixture(t);
	await runSql(`begin; set local engine.job = 'old_system';
		insert into party_email (party_id, address, label) values ('${joeId}', 'one@example.test', 'work');
		commit;`);
	const visible = randomUUID(),
		hidden = randomUUID();
	const expected = [];
	for (const deal of [visible, hidden]) {
		await runSql(`begin; set local engine.job = 'old_system';
			insert into deal (id, name, owner_user_id, created_at)
				values ('${deal}', 'Example ${deal}', '${joeId}', now() - interval '35 days');
			insert into next_step (deal_id, owner_party_id, what, created_at)
				values ('${deal}', '${joeId}', 'Arrange tour', now() - interval '30 days');
			commit;`);
		const mailbox = deal === visible ? joeId : dellId;
		await quietEmail(db, deal, mailbox, deal, {
			age: 20,
			to: ["one@example.test"],
		});
		const answer = await quietEmail(db, deal, mailbox, deal, {
			age: 15,
			sender: "one@example.test",
			to: [`${deal}@example.test`],
		});
		if (deal === visible)
			expected.push({ occurrence_key: `deal_quiet:${deal}:${answer}` });
	}
	await sweep();
	await sweep();
	assert.equal(
		(
			await db.query(
				"select from deal_attention_alert where reason = 'Quiet 14d'",
			)
		).rowCount,
		2,
	);
	assert.deepEqual(
		(
			await db.query(
				`select occurrence_key from doc_event e
		join doc_work w on w.id = e.job_id and w.event_id = e.id
		where e.kind = 'deal_quiet' and w.owner_user_id = $1`,
				[joeId],
			)
		).rows,
		expected,
	);
});

test("a switched-off quiet follow-up stays queued until Doc can record it", async (t) => {
	const { db, joeId, writerUrl, sweep } = await setupFixture(t);
	const deal = await quietDeal(db, joeId);
	const activity = await quietEmail(db, deal, joeId, "Waiting");
	await db.query(
		`insert into doc_judgment_job (owner_user_id, activity_id, idempotency_key, kind, follow_up_deal_id)
		values ($1, $2, gen_random_uuid(), 'follow_up_draft', $3)`,
		[joeId, activity, deal],
	);
	const legacy = async () =>
		(
			await db.query(
				"select state from doc_judgment_job where kind = 'follow_up_draft'",
			)
		).rows;
	await nextTransaction(writerUrl, "save", async (tx) => {
		await sql`set local engine.job = 'attention_alerts'`.execute(tx);
		await sweepDealAttentionAlerts(tx, new Date(), (owner, kind) =>
			owner === joeId && kind === "deal_quiet" ? "switched_off" : undefined,
		);
	});
	assert.equal(
		(await db.query("select from doc_event where kind = 'deal_quiet'"))
			.rowCount,
		0,
	);
	assert.deepEqual(await legacy(), [{ state: "queued" }]);
	await sweep();
	assert.deepEqual(await legacy(), [{ state: "answered" }]);
	assert.deepEqual(
		(
			await db.query(`select occurrence_key from doc_event e
		join doc_work w on w.id = e.job_id and w.event_id = e.id where e.kind = 'deal_quiet'`)
		).rows,
		[{ occurrence_key: `deal_quiet:${deal}:${activity}` }],
	);
});

test("Quiet 14d defers a paused broker thread until the owner resumes it", async (t) => {
	const { db, joeId, runSql, sweep } = await setupFixture(t);
	const deal = await quietDeal(db, joeId);
	await runSql(`begin; set local engine.job = 'old_system';
		insert into role (slug, label) values ('listing_agent', 'Listing agent') on conflict do nothing;
		update deal_party set role = 'listing_agent' where deal_id = '${deal}';
		update deal set created_at = now() - interval '30 days' where id = '${deal}';
		update next_step set due_on = null, created_at = now() - interval '20 days' where deal_id = '${deal}';
		insert into party_email (party_id, address, label) values ('${joeId}', 'partner@example.test', 'work');
		commit;`);
	const mail = await quietEmail(db, deal, joeId, "Example broker thread", {
		age: 15,
		sender: "partner@example.test",
		to: [`${deal}@example.test`],
	});
	await db.query(
		`
		insert into doc_watch (owner_user_id, target, settings, paused)
		values ($1, $2, jsonb_build_object('key', $2::text), true)
	`,
		[joeId, `thread:${mail}`],
	);
	const events = async () =>
		(
			await db.query(
				"select occurrence_key from doc_event where kind = 'deal_quiet'",
			)
		).rows;
	assert.equal((await sweep())[0], 200);
	assert.deepEqual(
		(await db.query("select reason from deal_attention_alert")).rows,
		[{ reason: "Quiet 14d" }],
	);
	assert.deepEqual(await events(), []);
	await db.query(
		"update doc_watch set paused = false where owner_user_id = $1",
		[joeId],
	);
	assert.equal((await sweep())[0], 200);
	assert.deepEqual(await events(), [
		{ occurrence_key: `deal_quiet:${deal}:${mail}` },
	]);
});

test("a daily-capped quiet follow-up stays queued until the next Central day", async (t) => {
	const { db, joeId, writerUrl } = await setupFixture(t);
	const deal = await quietDeal(db, joeId);
	const activity = await quietEmail(db, deal, joeId, "Waiting");
	const dayOne = new Date("2026-03-09T15:00:00Z");
	const dayTwo = new Date("2026-03-10T05:00:00Z");
	await db.query(
		`insert into doc_judgment_job (owner_user_id, activity_id, idempotency_key, kind, follow_up_deal_id)
		values ($1, $2, gen_random_uuid(), 'follow_up_draft', $3)`,
		[joeId, activity, deal],
	);
	await db.query(
		`with stamp as (select set_config('engine.job', 'doc_work', true)),
		seed as (
			select gen_random_uuid() as event_id, gen_random_uuid() as job_id, gen_random_uuid() as rec_id, g
			from generate_series(1, 20) g
		), ev as (
			insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version, detected_at, job_id)
			select event_id, 'call_finished:seed:' || g, 'call_finished', $1, 'activity', rec_id, '1', $2, job_id
			from seed, stamp
		)
		insert into doc_work (id, event_id, owner_user_id, run_ceiling_seconds, spend_ceiling_cents)
		select job_id, event_id, $1, 1200, 25 from seed`,
		[joeId, dayOne.toISOString()],
	);
	const sweepAt = (at: Date) =>
		nextTransaction(writerUrl, "save", async (tx) => {
			await sql`set local engine.job = 'attention_alerts'`.execute(tx);
			return sweepDealAttentionAlerts(tx, at);
		});
	const legacy = async () =>
		(
			await db.query(
				"select state from doc_judgment_job where kind = 'follow_up_draft'",
			)
		).rows;

	await sweepAt(dayOne);
	assert.equal(
		(await db.query("select from doc_event where kind = 'deal_quiet'"))
			.rowCount,
		0,
	);
	assert.deepEqual(await legacy(), [{ state: "queued" }]);

	await sweepAt(dayTwo);
	assert.deepEqual(await legacy(), [{ state: "answered" }]);
	assert.deepEqual(
		(
			await db.query(
				"select occurrence_key from doc_event where kind = 'deal_quiet'",
			)
		).rows,
		[{ occurrence_key: `deal_quiet:${deal}:${activity}` }],
	);
});
