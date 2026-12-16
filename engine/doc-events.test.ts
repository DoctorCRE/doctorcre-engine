import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { sql } from "kysely";
import { sweepDealAttentionAlerts } from "./deals/attention-alerts.ts";
import { recordDocEvents } from "./doc-events.ts";
import { nextTransaction } from "./next-connection.ts";
import { doorTest } from "./test-door.ts";
import { quietDeal, quietEmail } from "./test-follow-up.ts";

async function fixture(t: TestContext) {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const { db, writerUrl } = door;
	const owner = randomUUID(),
		other = randomUUID(),
		deal = randomUUID();
	const write = (body: string) =>
		db.query(`begin;set local engine.user_id='${owner}';${body};commit;`);
	await db.query(`begin;set local engine.job='old_system';
 insert into party(id,kind,name) values ('${owner}','person','Example One'),('${other}','person','Example Two');
 insert into app_user(id,slug,is_account_partner) values ('${owner}','one',true),('${other}','two',true);
 insert into party_email(party_id,address,label) values ('${owner}','one@example.test','work'),('${other}','two@example.test','work');
 insert into deal(id,name,owner_user_id,created_at) values ('${deal}','Example Site','${owner}','2026-03-06T18:00Z');commit`);
	const sweep = (at: string) =>
		nextTransaction(writerUrl, "save", async (tx) => {
			await sql`set local engine.job='attention_alerts'`.execute(tx);
			return sweepDealAttentionAlerts(tx, new Date(at));
		});
	return { db, writerUrl, owner, other, deal, sweep, write };
}

test("recording is atomic and respects owner switches, pause, expiry and rejection scope", async (t) => {
	const { db, owner, other, writerUrl } = await fixture(t);
	const now = new Date("2026-03-09T05:00Z");
	const date = randomUUID();
	const event = (days: number, version = "1", user = owner) => ({
		owner_user_id: user,
		kind: "date_ahead" as const,
		record_kind: "critical_date" as const,
		record_id: date,
		occurrence_key: `date_ahead:${date}:2026-09-05:${days}`,
		source_version: version,
		expires_at: "2026-09-05T05:00Z",
	});
	const record = (
		source: ReturnType<typeof event>,
		setting?: "switched_off" | "kind_paused",
	) =>
		nextTransaction(writerUrl, "save", async (tx) => {
			await sql`set local engine.job='doc_work'`.execute(tx);
			return (
				await recordDocEvents(tx, [source], now, (user, kind) =>
					user === owner && kind === "date_ahead" ? setting : undefined,
				)
			)[0]?.result;
		});
	const reject = async (days: number, reason: string) =>
		db.query(
			`update doc_work set state='rejected',title='Example',why_now='Due soon',finished_at=now(),decided_at=now(),decided_by_user_id=owner_user_id,reject_reason=$1 where id=(select job_id from doc_event where occurrence_key=$2)`,
			[reason, event(days).occurrence_key],
		);
	assert.equal(await record(event(180), "switched_off"), "switched_off");
	assert.equal(
		await record({ ...event(180), expires_at: now.toISOString() }),
		"moment_passed",
	);
	assert.deepEqual(
		(await Promise.all([record(event(180)), record(event(180))])).sort(),
		["already_recorded", "queued"],
	);
	await reject(180, "already_handled");
	assert.equal(await record(event(90)), "suppressed");
	assert.equal(await record(event(90, "2")), "queued");
	await reject(90, "too_early");
	assert.equal(
		await record({
			...event(180, "2"),
			occurrence_key: `date_ahead:${date}:2026-09-06:180`,
		}),
		"suppressed",
	);
	assert.equal(await record(event(30, "2")), "queued");
	await reject(30, "not_needed");
	assert.equal(await record(event(30, "2")), "already_recorded");
	assert.equal(await record(event(7, "2"), "kind_paused"), "kind_paused");
	assert.equal(await record(event(7, "2")), "already_recorded");
	assert.equal(
		await record(
			{
				...event(90, "1", other),
				occurrence_key: `date_ahead:${date}:2026-09-06:90`,
			},
			"switched_off",
		),
		"queued",
	);
	assert.equal(
		(await db.query("select from doc_event where job_id is null")).rowCount,
		1,
	);
	assert.equal((await db.query("select from doc_work")).rowCount, 4);
});

test("only confirmed open dates enter their Central windows and carry the deadline and ceilings", async (t) => {
	const { write, deal, sweep, db, owner } = await fixture(t);
	await write(`insert into critical_date(deal_id,kind,due_on,source)
 select '${deal}',k,date '2026-03-09'+n,k||n from unnest(array['option_notice','lease_end']) k cross join unnest(array[180,90,30,7]) n;
 insert into critical_date(deal_id,kind,due_on,source) values ('${deal}','other','2026-03-16','proposed'),('${deal}','other','2026-03-16','done');
 update critical_date set status='open' where source<>'proposed';
 update critical_date set status='done',resolution_reason='Finished' where source='done'`);
	await sweep("2026-03-09T04:59:59Z");
	assert.equal(
		(await db.query("select from doc_event where kind='date_ahead'")).rowCount,
		0,
	);
	for (const _ of [1, 2]) await sweep("2026-03-09T05:00Z");
	const { rows } = await db.query(
		`select cd.source from doc_event e join critical_date cd on cd.id=e.record_id
 join doc_work w on w.event_id=e.id and w.id=e.job_id where e.occurrence_key='date_ahead:'||cd.id||':'||cd.due_on||':'||(cd.due_on-date '2026-03-09')
 and e.owner_user_id=$1 and w.owner_user_id=$1 and w.lane='background' and w.state='queued' and w.attempts=0
 and w.run_ceiling_seconds=1200 and w.spend_ceiling_cents=25 and w.expires_at=e.expires_at
 and e.expires_at=cd.due_on::timestamp at time zone 'America/Chicago' order by cd.source`,
		[owner],
	);
	assert.deepEqual(
		rows.map((r) => r.source),
		[
			"lease_end30",
			"lease_end7",
			"option_notice180",
			"option_notice30",
			"option_notice7",
			"option_notice90",
		],
	);
	assert.equal(
		(await db.query("select from doc_event where kind='date_ahead'")).rowCount,
		6,
	);
});

test("no next step counts two Central weekdays from closure or creation and ignores open steps", async (t) => {
	const { write, deal, sweep, db, owner } = await fixture(t);
	const empty = randomUUID(),
		active = randomUUID();
	await write(`insert into deal (id,name,owner_user_id,created_at) values ('${empty}','Example Empty','${owner}','2026-03-06T18:00Z'),('${active}','Example Active','${owner}','2026-03-01T18:00Z');
 insert into next_step(deal_id,what,owner_party_id,resolution,done_at) values ('${deal}','Example call','${owner}','done','2026-03-07T05:59Z'),('${active}','Next step','${owner}',null,null)`);
	await sweep("2026-03-10T04:59Z");
	assert.equal(
		(await db.query("select from doc_event where kind='deal_no_next_step'"))
			.rowCount,
		0,
	);
	await sweep("2026-03-10T05:00Z");
	assert.deepEqual(
		(
			await db.query(
				"select occurrence_key from doc_event where kind='deal_no_next_step' order by occurrence_key",
			)
		).rows.map((r) => r.occurrence_key),
		[
			`deal_no_next_step:${deal}:2026-03-07T05:59:00.000Z`,
			`deal_no_next_step:${empty}:2026-03-06T18:00:00.000Z`,
		].sort(),
	);
});

test("unanswered mail needs one Central business day, a filing, a partner addressee and mailbox access", async (t) => {
	const { db, write, deal, sweep, owner, other } = await fixture(t);
	const client = randomUUID();
	await write(`insert into role(slug,label) values ('client','Client');
 insert into how_found(slug,label) values('referral','Referral');
 insert into party(id,name,kind,how_found) values ('${client}','Example Office','company','referral');
 insert into party_role(party_id,role) values ('${client}','client');
 insert into client(party_id,owner_user_id) values ('${client}','${owner}')`);
	const one = "one@example.test",
		two = "two@example.test";
	const mail = async (to: string[], mailbox = owner, thread = randomUUID()) => {
		const id = await quietEmail(db, deal, mailbox, thread, { to });
		await write(
			`update activity set happened_at='2026-03-07T05:59Z' where id='${id}'`,
		);
		return id;
	};
	const shared = await mail([one, two]);
	const sole = await mail([two], other);
	const fallback = await mail([two, one]);
	await write(
		`update activity_about set deal_id=null,party_id='${client}' where activity_id in ('${sole}','${fallback}')`,
	);
	await mail([one], other);
	await mail([]);
	const unfiled = await mail([one]);
	await write(
		`update activity_about set deal_id=null,party_id='${owner}' where activity_id='${unfiled}'`,
	);
	const thread = randomUUID();
	await mail([one], owner, thread);
	const reply = await quietEmail(db, deal, owner, thread, {
		sender: one,
		to: [deal + "@example.test"],
	});
	await write(
		`update activity set happened_at='2026-03-07T06:01Z' where id='${reply}'`,
	);
	await sweep("2026-03-09T04:59Z");
	assert.equal(
		(await db.query("select from doc_event where kind='email_unanswered'"))
			.rowCount,
		0,
	);
	await sweep("2026-03-09T05:00Z");
	const { rows } = await db.query(
		"select occurrence_key,owner_user_id from doc_event where kind='email_unanswered'",
	);
	assert.deepEqual(
		Object.fromEntries(rows.map((r) => [r.occurrence_key, r.owner_user_id])),
		{
			["email_unanswered:" + shared]: owner,
			["email_unanswered:" + sole]: other,
			["email_unanswered:" + fallback]: owner,
		},
	);
});

test("duplicate inputs share one job and Wrong record only dismisses that occurrence", async (t) => {
	const { db, owner, deal, writerUrl } = await fixture(t);
	const source = {
		owner_user_id: owner,
		kind: "deal_quiet" as const,
		record_kind: "deal" as const,
		record_id: deal,
		occurrence_key: `deal_quiet:${deal}:${randomUUID()}`,
		source_version: "12",
		expires_at: null,
	};
	const record = (...events: (typeof source)[]) =>
		nextTransaction(writerUrl, "save", async (tx) => {
			await sql`set local engine.job='doc_work'`.execute(tx);
			const results = await recordDocEvents(
				tx,
				events,
				new Date("2026-03-09T05:00Z"),
			);
			return results.map((row) => row.result);
		});
	assert.deepEqual(await record(source, source), [
		"queued",
		"already_recorded",
	]);
	assert.equal((await db.query("select from doc_work")).rowCount, 1);
	await db.query(`update doc_work set state='rejected', reject_reason='wrong_record',
  title='Example', why_now='Quiet', finished_at=now(), decided_at=now(), decided_by_user_id=owner_user_id`);
	assert.deepEqual(
		await record(source, {
			...source,
			occurrence_key: `deal_quiet:${deal}:${randomUUID()}`,
		}),
		["already_recorded", "queued"],
	);
});

test("quiet deals and closed steps use the latest change to the deal as their source version", async (t) => {
	const { db, owner, deal, write, sweep } = await fixture(t);
	const quiet = await quietDeal(db, owner);
	await quietEmail(db, quiet, owner, "Tour");
	await write(`insert into next_step (deal_id, owner_party_id, what, resolution, done_at)
		values ('${deal}', '${owner}', 'Call back', 'done', '2026-03-06T19:00Z');
		update deal set name = name || ' revised' where id in ('${deal}', '${quiet}')`);
	await sweep(new Date().toISOString());
	const { rows } = await db.query(`
		select e.kind, e.source_version = (select max(id)::text from change
			where table_name = 'deal' and record = jsonb_build_object('id', e.record_id)) as current
		from doc_event e where e.record_kind = 'deal' order by e.kind
	`);
	assert.deepEqual(rows, [
		{ kind: "deal_no_next_step", current: true },
		{ kind: "deal_quiet", current: true },
	]);
});

test("mail without a conversation ID only counts a reply on the same subject", async (t) => {
	const { db, owner, deal, sweep } = await fixture(t);
	const to = ["one@example.test"];
	const waiting = await quietEmail(db, deal, owner, null, {
		to,
		subject: "Lease renewal question",
	});
	await quietEmail(db, deal, owner, null, { to, subject: "Tour schedule" });
	for (const subject of ["Parking pass update", " Re: FWD: TOUR  Schedule "]) {
		await quietEmail(db, deal, owner, null, {
			age: 5,
			sender: "one@example.test",
			to: [`${deal}@example.test`],
			subject,
		});
	}
	await sweep(new Date().toISOString());
	assert.deepEqual(
		(
			await db.query(
				"select record_id from doc_event where kind = 'email_unanswered'",
			)
		).rows,
		[{ record_id: waiting }],
	);
});
