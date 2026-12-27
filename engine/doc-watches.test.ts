import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { sql } from "kysely";
import pg from "pg";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import {
	allowance,
	changeWatch,
	readWatches,
	watchChoices,
} from "./doc-watches.ts";
import { copyTest, readSchema } from "./test-copy.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const owner = randomUUID(),
	partner = randomUUID(),
	keeper = randomUUID(),
	busy = randomUUID(),
	source = randomUUID(),
	reply = randomUUID();
const now = "2026-12-14T15:10:00.000Z";
const read = (user = owner) =>
	docLinkOwnerTransaction(connectionString, user, (tx) => readWatches(tx, now));
const change = (command: unknown, user = owner) =>
	docLinkOwnerTransaction(connectionString, user, (tx) =>
		changeWatch(tx, command, now),
	);
before(async () => {
	await setup();
	await db.query(await readSchema("add-doc-watches.sql"));
	await db.query(`begin; set local engine.job='old_system';
 insert into party(id,kind,name) values ('${owner}','person','Demo One'),('${partner}','person','Demo Two'),
 ('${keeper}','person','Demo Three'),('${busy}','person','Demo Four');
 insert into app_user(id,slug,is_account_partner) values ('${owner}','joe',true),('${partner}','dell',true),
 ('${keeper}','demo-three',true),('${busy}','demo-four',true);
 insert into activity(id,kind,happened_at) values ('${source}','email','2026-12-11');
 insert into email(activity_id,message_id,conversation_id,sender,subject,body) values ('${source}','one','thread','studio@example.test','Plan review','A file will follow');
 insert into activity_about(activity_id,party_id) values ('${source}','${owner}');
 insert into email_mailbox(activity_id,user_id) values ('${source}','${owner}');
 commit;`);
});
after(cleanup);
test("allowance differences use cents and verified area", () => {
	assert.equal(allowance(5500, 4500, 3200), 3200000);
	assert.equal(allowance(5500, 5000, 3200), 1600000);
	assert.equal(allowance(5511, 5510, 3200), 3200);
});
test("only the mailbox owner can watch, a later reply retires wording and preserves private edits", async () => {
	const choices = await docLinkOwnerTransaction(connectionString, owner, (tx) =>
		watchChoices(tx, now),
	);
	const target = choices.find((c) => c.kind === "thread");
	assert.ok(target);
	const command = {
		action: "create",
		key: target.key,
		detail: "the accessible test fit",
		due: "2026-12-12T05:55:00.000Z",
	};
	assert.equal(await change(command, partner), false);
	assert.equal(await change(command), true);
	assert.equal(await change(command), false);
	const [w] = await read();
	assert.ok(w);
	assert.ok(w?.draft?.includes("accessible test fit"));
	assert.deepEqual(w.comparison, {
		kind: "date",
		label: "Follow-up due",
		previous: "2026-12-11",
		observed: "2026-12-14",
		deltaDays: 3,
	});
	assert.deepEqual(await read(partner), []);
	const save = {
		action: "save",
		id: w.id,
		version: w.version,
		text: "Please confirm the fit.",
	};
	assert.equal(await change(save, partner), false);
	assert.equal(await change(save), true);
	assert.equal(await change(save), false);
	const [saved] = await read();
	assert.ok(saved?.note);
	await db.query(`begin; set local engine.job='old_system';
 insert into activity(id,kind,happened_at) values ('${reply}','email','2026-12-14');
 insert into email(activity_id,message_id,conversation_id,sender,subject,body) values ('${reply}','two','thread','studio@example.test','Re: Plan review','Tomorrow');
 insert into activity_about(activity_id,party_id) values ('${reply}','${owner}');
 insert into email_mailbox(activity_id,user_id) values ('${reply}','${partner}'); commit;`);
	assert.equal((await read())[0]?.state, "ready");
	await db.query(
		`begin; set local engine.job='old_system'; insert into email_mailbox(activity_id,user_id) values ('${reply}','${owner}'); commit;`,
	);
	assert.equal(await change({ ...save, version: saved.version }), false);
	const [held] = await read();
	assert.ok(held);
	assert.equal(held.state, "withdrawn");
	assert.equal(held.draft, null);
	assert.equal(held.comparison, null);
	assert.equal(held.note, save.text);
	assert.equal(held.stale, true);
	assert.equal(
		await change({ action: "pause", id: w.id, version: saved.version }),
		false,
	);
	assert.equal(
		await change({ action: "pause", id: w.id, version: held.version }),
		true,
	);
	const [paused] = await read();
	assert.ok(paused);
	assert.equal(paused.state, "paused");
	assert.equal(paused.choice, null);
	const expanded = () =>
		docLinkOwnerTransaction(connectionString, owner, (tx) =>
			readWatches(tx, now, false, true),
		);
	assert.equal((await expanded())[0]?.choice, null);
	assert.equal(
		await change({ action: "resume", id: w.id, version: paused.version }),
		true,
	);
	const [resumed] = await read();
	assert.equal(resumed?.state, "withdrawn");
	assert.ok(resumed);
	const act = async (action: string) => {
		const [current] = await read();
		assert.ok(current);
		return change({ action, id: w.id, version: current.version });
	};
	assert.equal(await act("snooze"), true);
	assert.equal(
		Date.parse((await read())[0]?.snoozed ?? ""),
		Date.parse(now) + 3600000,
	);
	assert.equal(await act("show"), true);
	assert.equal((await read())[0]?.snoozed, null);
	assert.equal(await act("delivery"), true);
	assert.equal((await read())[0]?.docOnly, true);
	assert.equal(await act("delivery"), true);
	assert.equal((await read())[0]?.docOnly, false);
	assert.equal(await act("pause"), true);
	await db.query(
		`begin; set local engine.job='old_system'; delete from email_mailbox where activity_id = '${source}' and user_id = '${owner}'; commit;`,
	);
	const [revoked] = await expanded();
	assert.equal(revoked?.state, "unavailable");
	assert.equal(revoked.choice, null);
	assert.doesNotMatch(
		JSON.stringify(revoked),
		/Please confirm|Plan review|accessible test fit/,
	);
	assert.equal(await act("resume"), true);
	const [unbound] = await read();
	assert.equal(unbound?.state, "unavailable");
	assert.equal(unbound?.choice, null);
	assert.equal(unbound?.note, null);
	assert.equal(unbound?.draft, null);
	assert.equal(unbound?.comparison, null);
	assert.equal(await act("end"), true);
	const [ended] = await read();
	assert.equal(ended?.state, "ended");
	assert.equal(ended?.comparison, null);
	assert.equal(
		await change({ action: "resume", id: w.id, version: ended?.version }),
		false,
	);
});

test("watch rows stay private to their owner outside the Engine reads", async () => {
	await db.query(`insert into next.doc_watch (owner_user_id, target, settings)
		values ('${keeper}', 'lease:private', '{"key":"lease:private"}')`);
	const count = (user: string, job = false) =>
		docLinkOwnerTransaction(connectionString, user, async (tx) => {
			if (job)
				await sql`select set_config('engine.job', 'doc', true)`.execute(tx);
			const { rows } = await sql<{ n: number }>`select count(*)::int as n
				from doc_watch where owner_user_id = ${keeper}::uuid`.execute(tx);
			return rows[0]?.n;
		});
	assert.equal(await count(keeper), 1);
	assert.equal(await count(owner), 0);
	assert.equal(await count(keeper, true), 0);
});

test("a watch's settings key must be the target as a JSON string", async () => {
	for (const settings of [
		"{}",
		'{"key":null}',
		'{"key":123}',
		'{"key":"lease:other"}',
	])
		await assert.rejects(
			db.query(
				`insert into next.doc_watch (owner_user_id, target, settings) values ('${keeper}', 'lease:bad', '${settings}')`,
			),
			{ constraint: "doc_watch_target" },
		);
});

test("meeting rounds are property bound and amended lease notices require verification", async () => {
	const client = randomUUID(),
		landlord = randomUUID(),
		deal = randomUUID(),
		renewal = randomUUID(),
		property = randomUUID(),
		lease = randomUUID(),
		doc = randomUUID(),
		v1 = randomUUID(),
		v2 = randomUUID(),
		v3 = randomUUID();
	await db.query(`begin; set local engine.job='old_system';
 insert into role(slug,label) values ('client','Client'),('landlord','Landlord');
 insert into phase(slug,label) values ('touring','Touring');
 insert into deal_reason values ('renewal','Renewal');
 insert into how_found(slug,label) values ('referral','Referral');
 insert into party(id,kind,name,how_found) values ('${client}','person','Demo Tenant','referral'),('${landlord}','person','Demo Landlord',null);
 insert into party_email(party_id,address,label) values ('${client}','tenant@example.test','work');
 insert into party_role(party_id,role) values ('${client}','client'),('${landlord}','landlord');
 insert into deal(id,name,owner_user_id) values ('${deal}','Example Practice','${owner}');
 insert into deal_party(deal_id,party_id,role) values ('${deal}','${client}','client'),('${deal}','${landlord}','landlord');
 insert into deal_phase_change(deal_id,happened_at,phase) values ('${deal}','2026-12-01','touring');
 insert into property(id,address) values ('${property}','Example Plaza');
 insert into deal_property(deal_id,property_id) values ('${deal}','${property}');
 insert into offer(deal_id,property_id,round,from_party_id,from_role,offered_at,ti_per_sf) values ('${deal}','${property}',1,'${landlord}','landlord','2026-12-12',45);
 insert into lease(id,party_id,property_id,deal_id) values ('${lease}','${client}','${property}','${deal}');
 insert into deal(id,name,owner_user_id,reason,renews_lease_id) values ('${renewal}','Example Renewal','${owner}','renewal','${lease}');
 insert into document(id,name,r2_key,r2_bucket,content_type) values ('${doc}','Example lease','example-lease','deal_documents','application/pdf');
 insert into lease_version(id,lease_id,version,document_id,expiration_on) values ('${v1}','${lease}',1,'${doc}','2028-01-01');
 insert into lease_option(lease_version_id,number,kind,notice_on,terms) values ('${v1}',1,'renewal','2027-03-31','Original clause');
 set local engine.job='mail_capture';
 insert into calendar_agenda(user_id,observed_at,snapshot) values ('${owner}','${now}','${JSON.stringify(
		{
			schema: "carr-calendar-agenda.v1",
			observed_at: now,
			warnings: [],
			follow_up_reviews: [],
			items: [
				{
					key: "a000000000000001",
					title: "Allowance call",
					start: "2026-12-14T16:00:00.000Z",
					end: "2026-12-14T16:30:00.000Z",
					location: "Example",
					organizer: { name: "Demo", email: "owner@example.test" },
					attendees: [{ name: "Demo Tenant", email: "tenant@example.test" }],
				},
			],
		},
 )}');
 commit;`);
	const choices = await docLinkOwnerTransaction(connectionString, owner, (tx) =>
		watchChoices(tx, now),
	);
	const meeting = choices.find((c) => c.kind === "meeting"),
		option = choices.find((c) => c.kind === "lease");
	assert.ok(meeting && option);
	assert.ok(option.scope.includes(deal) && option.scope.includes(renewal));
	assert.match(meeting.source, / · 10:00 AM · Example Plaza · /);
	assert.ok(
		await change({
			action: "create",
			key: meeting.key,
			area: 3200,
			target: 5500,
		}),
	);
	assert.ok(await change({ action: "create", key: option.key }));
	const initial = await read();
	assert.match(
		initial.find((i) => i.choice?.kind === "meeting")?.summary ?? "",
		/\$32,000/,
	);
	assert.deepEqual(
		initial.find((i) => i.choice?.kind === "meeting")?.comparison,
		{
			kind: "amount",
			label: "Allowance gap",
			expectedCents: 5500,
			observedCents: 4500,
			areaSqft: 3200,
			deltaCents: 3200000,
		},
	);
	assert.equal(
		initial.find((i) => i.choice?.kind === "lease")?.comparison,
		null,
	);
	await db.query(`begin; set local engine.job='old_system';
 insert into offer(deal_id,property_id,round,from_party_id,from_role,offered_at,ti_per_sf) values ('${deal}','${property}',2,'${landlord}','landlord','2026-12-13',50);
 insert into lease_version(id,lease_id,version,document_id,expiration_on) values ('${v2}','${lease}',2,'${doc}','2028-01-01');
 insert into lease_option(lease_version_id,number,kind,notice_on,terms) values ('${v2}',1,'renewal','2027-02-28','Amended clause');
 commit;`);
	const refreshed = await read();
	assert.match(
		refreshed.find((i) => i.choice?.kind === "meeting")?.summary ?? "",
		/\$16,000/,
	);
	const notice = refreshed.find((i) => i.choice?.kind === "lease");
	assert.equal(notice?.state, "verify");
	assert.match(notice?.summary ?? "", /Feb 28, 2027.*Mar 31, 2027/);
	assert.equal(notice?.history.length, 2);
	assert.deepEqual(notice?.comparison, {
		kind: "date",
		label: "Notice date",
		previous: "2027-03-31",
		observed: "2027-02-28",
		deltaDays: -31,
	});
	await db.query(`begin; set local engine.job='old_system';
 insert into lease_version(id,lease_id,version,document_id,expiration_on) values ('${v3}','${lease}',3,'${doc}','2028-01-01');
 insert into lease_option(lease_version_id,number,kind,notice_on,terms) values ('${v3}',1,'renewal','2027-03-14','Amended notice');
 commit;`);
	const amended = (await read()).find((i) => i.choice?.kind === "lease");
	assert.ok(amended);
	assert.deepEqual(amended.comparison, {
		kind: "date",
		label: "Notice date",
		previous: "2027-02-28",
		observed: "2027-03-14",
		deltaDays: 14,
	});
	assert.ok(
		await change({ action: "pause", id: amended.id, version: amended.version }),
	);
	assert.partialDeepStrictEqual(
		(await read()).find((i) => i.id === amended.id),
		{
			state: "paused",
			choice: null,
			comparison: null,
		},
	);
	const later = "2026-12-14T16:45:00.000Z";
	const sweep = () =>
		docLinkOwnerTransaction(connectionString, owner, (tx) =>
			readWatches(tx, later, true),
		);
	const recap = (await sweep()).find((i) => i.choice?.kind === "meeting");
	assert.ok(recap);
	assert.equal(recap.state, "outcome");
	assert.equal(recap.draft, null);
	assert.equal(recap.comparison, null);
	assert.equal(
		(await sweep()).find((i) => i.id === recap.id)?.version,
		recap.version,
	);
	assert.ok(
		await docLinkOwnerTransaction(connectionString, owner, (tx) =>
			changeWatch(
				tx,
				{
					id: recap.id,
					version: recap.version,
					action: "save",
					text: "We agreed to revisit the plans.",
				},
				later,
			),
		),
	);
	const saved = await docLinkOwnerTransaction(connectionString, owner, (tx) =>
		readWatches(tx, later),
	);
	assert.equal(saved.find((i) => i.id === recap.id)?.state, "ended");
	assert.equal(saved.find((i) => i.id === recap.id)?.comparison, null);
	assert.equal(
		saved.find((i) => i.id === recap.id)?.note,
		"We agreed to revisit the plans.",
	);
});

test("each partner keeps at most thirty active watches", async () => {
	await db.query(`insert into next.doc_watch (owner_user_id, target, settings)
		select '${busy}', 'lease:' || n, jsonb_build_object('key', 'lease:' || n)
		from generate_series(1, 30) n`);
	const thread = randomUUID();
	await db.query(`begin; set local engine.job='old_system';
 insert into activity(id,kind,happened_at) values ('${thread}','email','2026-12-12');
 insert into email(activity_id,message_id,conversation_id,sender,subject,body) values ('${thread}','three','cap','studio@example.test','Cap','Later');
 insert into activity_about(activity_id,party_id) values ('${thread}','${busy}');
 insert into email_mailbox(activity_id,user_id) values ('${thread}','${busy}'); commit;`);
	const command = {
		action: "create",
		key: `thread:${thread}`,
		detail: "the signed plan",
		due: now,
	};
	assert.equal(await change(command, busy), false);
	await db.query(
		`update next.doc_watch set ended = true where owner_user_id = '${busy}' and target = 'lease:1'`,
	);
	assert.equal(await change(command, busy), true);
});

test("stalled choices stay keyed while snoozed, Doc only or paused", async () => {
	const deal = randomUUID();
	const key = `stalled:${deal}`;
	await db.query(
		`begin;set local engine.user_id='${partner}';insert into deal(id,owner_user_id,name,created_at) values ('${deal}','${partner}','Quiet fixture','2026-11-01');commit;`,
	);
	const choices = await docLinkOwnerTransaction(
		connectionString,
		partner,
		(tx) => watchChoices(tx, now, true),
	);
	const choice = choices.find((c) => c.key === key);
	assert.match(choice?.basis ?? "", /^[a-f0-9]{64}$/);
	assert.ok(await change({ action: "create", key }, partner));
	const current = async () => {
		const items = await docLinkOwnerTransaction(
			connectionString,
			partner,
			(tx) => readWatches(tx, now, false, true),
		);
		const item = items.find((i) => i.choice?.key === key);
		assert.ok(item);
		assert.deepEqual(item.choice, choice);
		return item;
	};
	let item = await current();
	for (const action of ["snooze", "delivery", "pause"]) {
		assert.ok(
			await change({ action, id: item.id, version: item.version }, partner),
		);
		item = await current();
		if (action === "snooze") assert.ok(item.snoozed);
		if (action === "delivery") assert.ok(item.docOnly);
	}
	assert.equal(item.state, "paused");
});

test("decision watches stay off legacy reads and lose private notes on reassignment", async () => {
	const deal = randomUUID();
	const target = `stalled:${deal}`;
	await db.query(`begin;set local engine.user_id='${partner}';insert into deal(id,owner_user_id,name,created_at) values ('${deal}','${partner}','Fixture','2026-11-01');
 insert into critical_date(deal_id,kind,due_on,source) values ('${deal}','other','2026-12-15','Fixture');commit;`);
	const expanded = () =>
		docLinkOwnerTransaction(connectionString, partner, (tx) =>
			readWatches(tx, now, false, true),
		);
	const choices = await docLinkOwnerTransaction(
		connectionString,
		partner,
		(tx) => watchChoices(tx, now, true),
	);
	assert.match(
		choices.find((c) => c.key === target)?.source ?? "",
		/^Stalled · Deal created · Nov \d{1,2}$/,
	);
	assert.equal(
		choices.find((c) => c.key.startsWith(`deadline:${deal}:`))?.source,
		"Confirm date · Dec 15",
	);
	assert.ok(await change({ action: "create", key: target }, partner));
	const item = (await expanded()).find((i) => i.choice?.key === target);
	assert.ok(item);
	assert.ok(
		await change(
			{
				action: "save",
				id: item.id,
				version: item.version,
				text: "Private reminder",
			},
			partner,
		),
	);
	const saved = (await expanded()).find((i) => i.id === item.id);
	assert.equal(saved?.note, "Private reminder");
	assert.ok(
		await change(
			{ action: "pause", id: item.id, version: saved.version },
			partner,
		),
	);
	await db.query(
		`begin;set local engine.user_id='${partner}'; update deal set owner_user_id='${owner}' where id='${deal}';commit;`,
	);
	assert.ok(!(await read(partner)).some((i) => i.id === item.id));
	const lost = (await expanded()).find((i) => i.id === item.id);
	assert.equal(lost?.state, "unavailable");
	assert.equal(lost.choice, null);
	assert.doesNotMatch(JSON.stringify(lost), /Private reminder|Fixture/);
	assert.equal(lost.note, null);
});

test("an ended decision watch without a note returns only while its nudge is live, without rereading its thread", async (t) => {
	const user = randomUUID();
	const deal = randomUUID();
	const mail = randomUUID();
	const watch = (target: string) =>
		`('${user}','${target}','${JSON.stringify({ action: "create", key: target })}',true)`;
	await db.query(`begin; set local engine.job='old_system';
 insert into party(id,kind,name) values ('${user}','person','Demo Five');
 insert into app_user(id,slug,is_account_partner) values ('${user}','demo-five',true);
 insert into activity(id,kind,happened_at) values ('${mail}','email','2026-12-11');
 insert into email(activity_id,message_id,conversation_id,sender,subject,body) values ('${mail}','five','five','someone@example.test','Example','Body');
 insert into activity_about(activity_id,party_id) values ('${mail}','${user}');
 insert into email_mailbox(activity_id,user_id) values ('${mail}','${user}');
 set local engine.job=''; set local engine.user_id='${user}';
 insert into deal(id,owner_user_id,name,created_at) values ('${deal}','${user}','Ended fixture','2026-11-01');
 commit;`);
	await db.query(
		`insert into next.doc_watch(owner_user_id,target,settings,ended) values ${watch(`stalled:${deal}`)},${watch(`thread:${mail}`)}`,
	);
	const sent: string[] = [];
	const query = pg.Client.prototype.query;
	t.mock.method(
		pg.Client.prototype,
		"query",
		function (this: pg.Client, ...args: unknown[]) {
			sent.push(String(args[0]));
			return Reflect.apply(query, this, args);
		},
	);
	const items = await docLinkOwnerTransaction(connectionString, user, (tx) =>
		readWatches(tx, now, false, true, true),
	);
	assert.deepEqual(
		items.map((i) => [i.state, i.choice?.key]),
		[["ended", `stalled:${deal}`]],
	);
	assert.ok(!sent.some((text) => /with picked as/.test(text)));
	assert.ok(!sent.some((text) => /^select nullif\(current_setting/.test(text)));
});

test("a waiting follow-up names its email day and when Doc checks next", async () => {
	const ask = randomUUID(),
		later = randomUUID();
	await db.query(`begin; set local engine.job='old_system';
 insert into activity(id,kind,happened_at) values ('${ask}','email','2026-12-11T18:00Z'),('${later}','email','2026-12-10T18:00Z');
 insert into email(activity_id,message_id,conversation_id,sender,subject,body) values
 ('${ask}','ask','waiting-soon','studio@example.test','Floor plan','Soon'),
 ('${later}','later','waiting-later','studio@example.test','Survey','Later');
 insert into activity_about(activity_id,party_id) values ('${ask}','${owner}'),('${later}','${owner}');
 insert into email_mailbox(activity_id,user_id) values ('${ask}','${owner}'),('${later}','${owner}'); commit;`);
	const choices = await docLinkOwnerTransaction(connectionString, owner, (tx) =>
		watchChoices(tx, now),
	);
	assert.equal(
		choices.find((c) => c.key === `thread:${ask}`)?.source,
		"studio@example.test · Dec 11",
	);
	for (const [activity, due, detail] of [
		[ask, "2026-12-16T14:00:00.000Z", "the floor plan"],
		[later, "2027-01-20T15:00:00.000Z", "the survey"],
	])
		assert.ok(
			await change({
				action: "create",
				key: `thread:${activity}`,
				detail,
				due,
			}),
		);
	const summaries = (await read()).map((item) => item.summary);
	for (const summary of [
		"Waiting for the floor plan. Next check Wed 8:00 AM.",
		"Waiting for the survey. Next check Jan 20, 2027, 9:00 AM.",
	])
		assert.ok(summaries.includes(summary), summaries.join("\n"));
});
