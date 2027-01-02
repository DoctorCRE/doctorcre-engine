import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { sql } from "kysely";
import { fileDealVersion } from "./attachments.ts";
import { sweepDealAttentionAlerts } from "./deals/attention-alerts.ts";
import {
	DAILY_DOC_WORK_CAP,
	DAILY_EMAIL_FILED_CAP,
	type DocEventSetting,
	dealNoteEvent,
	recordDocEvents,
	sweepDocEvents,
	weeklyCallEvent,
	weeklyUpdateEvent,
} from "./doc-events.ts";
import { nextTransaction } from "./next-connection.ts";
import {
	documentXml,
	paragraph,
	run,
	word,
} from "./test-doc-file-templates.ts";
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
	const write = async (body: string) => {
		try {
			await db.query(
				`begin;set local engine.user_id='${owner}';${body};commit;`,
			);
		} catch (error) {
			await db.query("rollback");
			throw error;
		}
	};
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
	const detect = (at: string, setting?: DocEventSetting) =>
		nextTransaction(writerUrl, "save", async (tx) => {
			await sql`set local engine.job = 'doc_work'`.execute(tx);
			return sweepDocEvents(tx, new Date(at), [], setting);
		});
	return {
		db,
		writerUrl,
		owner,
		other,
		deal,
		sweep,
		write,
		detect,
		request: door.request,
	};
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

test("a deal note queues one triage per note and deal and honors switches and pause", async (t) => {
	const { db, owner, deal, writerUrl } = await fixture(t);
	const note = randomUUID();
	const event = dealNoteEvent({
		activity_id: note,
		deal_id: deal,
		owner_user_id: owner,
		source_version: "7",
	});
	assert.deepEqual(event, {
		occurrence_key: `deal_note:${note}:${deal}`,
		kind: "deal_note_added",
		owner_user_id: owner,
		record_kind: "activity",
		record_id: note,
		source_version: "7",
		expires_at: null,
	});
	const record = (setting?: "switched_off" | "kind_paused") =>
		nextTransaction(writerUrl, "save", async (tx) => {
			await sql`set local engine.job='doc_work'`.execute(tx);
			return recordDocEvents(tx, [event], new Date(), (user, kind) =>
				user === owner && kind === "deal_note_added" ? setting : undefined,
			);
		});
	assert.equal((await record("switched_off"))[0]?.result, "switched_off");
	assert.equal((await record("kind_paused"))[0]?.result, "kind_paused");
	assert.equal((await record())[0]?.result, "already_recorded");
	assert.deepEqual(
		(
			await db.query(
				"select kind, job_id from doc_event where occurrence_key = $1",
				[event.occurrence_key],
			)
		).rows,
		[{ kind: "deal_note_added", job_id: null }],
	);
	const second = { ...event, occurrence_key: `deal_note:${note}:${owner}` };
	const queued = await nextTransaction(writerUrl, "save", async (tx) => {
		await sql`set local engine.job='doc_work'`.execute(tx);
		return recordDocEvents(tx, [second], new Date());
	});
	assert.equal(queued[0]?.result, "queued");
	assert.deepEqual(
		(
			await db.query(
				"select w.run_ceiling_seconds, w.expires_at from doc_work w join doc_event e on e.id = w.event_id where e.occurrence_key = $1",
				[second.occurrence_key],
			)
		).rows,
		[{ run_ceiling_seconds: 1200, expires_at: null }],
	);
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

test("dates ahead keep confirmed dates from current documents and manual entry", async (t) => {
	const { deal, write, detect } = await fixture(t);
	const [original, replacement] = [randomUUID(), randomUUID()];
	const [oldDate, currentDate, manualDate] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	await write(`insert into document_kind values ('loi', 'LOI');
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind)
		values ('${original}', '${deal}', 'Example terms.pdf', 'example/terms', 'application/pdf', repeat('a', 64), 42, 'loi');
		insert into critical_date (id, deal_id, document_id, kind, due_on, source)
		values ('${oldDate}', '${deal}', '${original}', 'loi_expiry', '2026-03-16', 'Filed terms');
		update critical_date set status = 'open' where id = '${oldDate}';
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind, version, supersedes_id)
		values ('${replacement}', '${deal}', 'Example revised terms.pdf', 'example/revised', 'application/pdf', repeat('b', 64), 42, 'loi', 2, '${original}');
		insert into critical_date (id, deal_id, document_id, kind, due_on, source) values
			('${currentDate}', '${deal}', '${replacement}', 'loi_expiry', '2026-04-08', 'Revised terms'),
			('${manualDate}', '${deal}', null, 'due_diligence', '2026-03-16', 'Manual entry');
		update critical_date set status = 'open' where id in ('${currentDate}', '${manualDate}');`);

	const events = await detect("2026-03-09T05:00Z");
	assert.deepEqual(
		new Set(
			events
				.map(({ occurrence_key }) => occurrence_key)
				.filter((key) => key.startsWith("date_ahead:")),
		),
		new Set([
			`date_ahead:${currentDate}:2026-04-08:30`,
			`date_ahead:${manualDate}:2026-03-16:7`,
		]),
	);
});

test("dates ahead skip lost and parked deals and keep only lease-lifecycle dates after a win", async (t) => {
	const { write, deal, sweep, db, owner } = await fixture(t);
	const closed = randomUUID(),
		lost = randomUUID(),
		parked = randomUUID();
	await write(`insert into phase (slug, label) values ('closed', 'Closed'), ('dead', 'Dead');
 insert into deal (id, name, owner_user_id) values ('${closed}', 'Example Won', '${owner}'),
  ('${lost}', 'Example Lost', '${owner}'), ('${parked}', 'Example Paused', '${owner}');
 insert into deal_phase_change (deal_id, phase, happened_at) values ('${closed}', 'closed', '2026-03-01T20:00Z');
 insert into deal_phase_change (deal_id, phase, happened_at, reason) values ('${lost}', 'dead', '2026-03-01T20:00Z', 'Example withdrawal');
 update deal set parking_reason = 'client_paused' where id = '${parked}';
 insert into critical_date (deal_id, kind, due_on, source)
 select d.id, k, date '2026-04-08', d.label || ' ' || k
 from (values ('${deal}'::uuid, 'open'), ('${closed}', 'won'), ('${lost}', 'lost'), ('${parked}', 'parked')) d(id, label)
 cross join unnest(array['lease_commencement', 'rent_start', 'option_notice', 'lease_end']) k;
 update critical_date set status = 'open'`);
	await sweep("2026-03-09T05:00Z");
	const { rows } = await db.query(
		`select cd.source from doc_event e join critical_date cd on cd.id = e.record_id
 where e.kind = 'date_ahead' order by cd.source`,
	);
	assert.deepEqual(
		rows.map((r) => r.source),
		[
			"open lease_commencement",
			"open lease_end",
			"open option_notice",
			"open rent_start",
			"won lease_end",
			"won option_notice",
		],
	);
});

test("no next step counts two Central weekdays from closure or creation and ignores dated open steps", async (t) => {
	const { write, deal, sweep, db, owner } = await fixture(t);
	const empty = randomUUID(),
		active = randomUUID();
	await write(`insert into deal (id,name,owner_user_id,created_at) values ('${empty}','Example Empty','${owner}','2026-03-06T18:00Z'),('${active}','Example Active','${owner}','2026-03-01T18:00Z');
 insert into next_step(deal_id,what,owner_party_id,resolution,done_at,due_on) values ('${deal}','Example call','${owner}','done','2026-03-07T05:59Z',null),('${active}','Next step','${owner}',null,null,'2026-03-20')`);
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
	const sharedThread = randomUUID();
	await mail([one, two], owner, sharedThread);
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
			[`email_unanswered:${sharedThread}:${deal}`]: owner,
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

test("signed files, finished calls and portal uploads queue with the correct owner and version", async (t) => {
	const { db, deal, owner, other, write, detect, writerUrl } = await fixture(t);
	const client = randomUUID();
	const request = randomUUID();
	const upload = randomUUID();
	const dealCall = randomUUID();
	const clientCall = randomUUID();
	const signedKinds = [
		"lease",
		"amendment",
		"loi",
		"signed_representation_agreement",
	];
	const kinds = [...signedKinds, "representation_agreement", "other"];
	const files = kinds.map(() => randomUUID());
	await write(`
		insert into role (slug, label) values ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, name, kind, how_found) values ('${client}', 'Example Client', 'company', 'referral');
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into client (party_id, owner_user_id) values ('${client}', '${other}');
		insert into document_kind (slug, label) values ${kinds.map((kind) => `('${kind}', '${kind}')`).join(",")};
		insert into document (id, name, r2_key, deal_id, kind, content_type, sha256, bytes) values
			${files.map((id, index) => `('${id}', 'Example.pdf', '${id}', '${deal}', '${kinds[index]}', 'application/pdf', repeat('a', 64), 1)`).join(",")};
		insert into document_extraction (document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		select id, deal_id, now(), 'pdf_text', 'example', 'example', 'produced', array[
			heading || E'\nExecution date: 2026-03-06\nLandlord: Example landlord\nBy: /s/ Example Lessor\nTenant: Example tenant\nBy: /s/ Example Lessee']
		from document join (values ('lease', 'Lease Agreement'), ('amendment', 'Amendment to the Lease'), ('loi', 'Letter of Intent'))
			as signed(kind, heading) using (kind);
		update document set note = 'Revised filing' where id = '${files[0]}';
		insert into activity (id, kind, happened_at, summary) values
			('${dealCall}', 'call', '2026-03-06T20:00Z', 'Example deal call'),
			('${clientCall}', 'call', '2026-03-06T20:00Z', 'Example client call');
		insert into activity_about (activity_id, party_id) values ('${clientCall}', '${client}'), ('${dealCall}', '${client}');
		insert into activity_about (activity_id, deal_id) values ('${dealCall}', '${deal}');
		with calls as (
			insert into activity (kind, happened_at, summary) values
				('call', '2026-03-06T20:00Z', '   '), ('meeting', '2026-03-06T20:00Z', 'Example meeting')
			returning id
		)
		insert into activity_about (activity_id, deal_id) select id, '${deal}' from calls;
		insert into activity (kind, happened_at, summary) values ('call', '2026-03-06T20:00Z', 'Unfiled call');
		insert into portal_document_request (id, deal_id, party_id, label, requested_by)
			values ('${request}', '${deal}', '${client}', 'Example request', '${owner}');
		insert into portal_upload (id, request_id, deal_id, uploaded_by, attempt, quarantine_key, bytes, sha256, mime, state)
			values ('${upload}', '${request}', '${deal}', '${client}', gen_random_uuid(),
				'portal-quarantine/${upload}', 1, repeat('b', 64), 'application/pdf', 'in_review')
	`);
	const draft = word(
		documentXml(paragraph(run("Letter of Intent [[FILL: Expiration date]]"))),
	);
	await nextTransaction(writerUrl, "save", async (tx) => {
		await sql`set local engine.user_id = ${sql.lit(owner)}`.execute(tx);
		await fileDealVersion(
			tx,
			{
				metadata: {
					bytes: draft.length,
					content_type:
						"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				},
			},
			deal,
			{
				sha256: createHash("sha256").update(draft).digest("hex"),
				kind: "loi",
				name: "Example LOI.docx",
			},
		);
	});
	const sweep = () =>
		detect("2026-03-09T05:00Z", (_owner, kind) =>
			kind === "portal_upload" ? "kind_paused" : undefined,
		);
	await sweep();
	await sweep();
	const { rows } = await db.query(`
		select e.occurrence_key, e.record_kind, e.record_id, e.owner_user_id, w.owner_user_id as job_owner,
			w.run_ceiling_seconds, case when e.kind = 'portal_upload' then e.source_version <> e.record_id::text
				else e.source_version = (select max(id)::text from change
					where table_name = e.record_kind and record = jsonb_build_object('id', e.record_id)) end as current
		from doc_event e left join doc_work w on w.id = e.job_id and w.event_id = e.id
		where e.kind in ('signed_document_filed', 'call_finished', 'portal_upload')
		order by e.occurrence_key
	`);
	const event = (
		kind: string,
		record_kind: string,
		record_id: string,
		owner_user_id: string,
		paused = false,
	) => ({
		occurrence_key: `${kind}:${record_id}`,
		record_kind,
		record_id,
		owner_user_id,
		job_owner: paused ? null : owner_user_id,
		run_ceiling_seconds: paused ? null : 1200,
		current: true,
	});
	assert.deepEqual(
		rows,
		[
			...files
				.slice(0, signedKinds.length)
				.map((id) => event("signed_document_filed", "document", id, owner)),
			event("call_finished", "activity", dealCall, owner),
			event("call_finished", "activity", clientCall, other),
			event("portal_upload", "portal_upload", upload, owner, true),
		].toSorted((a, b) => a.occurrence_key.localeCompare(b.occurrence_key)),
	);
});

test("website inquiries honor switches and route to one account partner", async (t) => {
	const { db, owner, other, write, detect } = await fixture(t);
	const inquiries = [randomUUID(), randomUUID()];
	const company = randomUUID();
	await write(`
		update app_user set created_at = '2026-03-01T00:00Z' where id = '${owner}';
		insert into party (id, kind, name) values ('${company}', 'company', 'Example Brokerage');
		with accounts as (
			insert into social_account (platform, owner_party_id, handle) values
				('facebook', '${other}', 'example-partner'), ('facebook', '${company}', 'example-company') returning *
		), posts as (
			insert into post (social_account_id, platform, format, scheduled_at, status, published_at, platform_post_id)
				select id, platform, 'text', '2026-03-06T00:00Z', 'published', '2026-03-06T00:00Z', 'example-post'
				from accounts returning *
		)
		insert into tracked_link (code, post_id, destination, offer)
			select code, posts.id, 'https://example.test/inquire/' || code, 'lease_timeline_audit'
			from posts join accounts on accounts.id = posts.social_account_id
			cross join lateral (select case when accounts.owner_party_id = '${other}' then 'sample1' else 'sample2' end as code) link;
		insert into marketing_inquiry (id, received_at, link_code, post_id, offer, name, email, outcome)
			select case when code = 'sample1' then '${inquiries[0]}'::uuid else '${inquiries[1]}'::uuid end,
				'2026-03-06T20:00Z', code, post_id, offer, 'Example Prospect', 'site@example.test', 'needs_review'
			from tracked_link
	`);
	const at = "2026-03-09T05:00Z";
	const off = await detect(at, (_owner, kind) =>
		kind === "website_inquiry" ? "switched_off" : undefined,
	);
	assert.deepEqual(
		off
			.filter(({ result }) => result === "switched_off")
			.map(({ occurrence_key }) => occurrence_key)
			.sort(),
		inquiries.map((id) => `website_inquiry:${id}`).sort(),
	);
	await detect(at);
	await detect(at);
	const { rows } = await db.query(`
		select e.occurrence_key, e.record_id, e.owner_user_id, e.source_version
		from doc_event e join doc_work w on w.id = e.job_id and w.owner_user_id = e.owner_user_id
		where e.kind = 'website_inquiry' and e.record_kind = 'marketing_inquiry'
		order by e.occurrence_key
	`);
	assert.deepEqual(
		rows,
		inquiries
			.map((id, index) => ({
				occurrence_key: `website_inquiry:${id}`,
				record_id: id,
				source_version: id,
				owner_user_id: index === 0 ? other : owner,
			}))
			.toSorted((a, b) => a.occurrence_key.localeCompare(b.occurrence_key)),
	);
});

test("overdue research feeds queue once per last good read", async (t) => {
	const { db, owner, write, detect, request } = await fixture(t);
	await write(`
		update app_user set created_at = '2026-03-01T00:00Z' where id = '${owner}';
		insert into lead_radar_source (id, name, adapter, enabled, cadence, last_ok_at) values
			('example-daily', 'Example Daily', 'fixture', true, 'daily', '2026-03-09T05:00Z'),
			('example-disabled', 'Example Disabled', 'fixture', false, 'daily', '2026-02-01T00:00Z'),
			('example-manual', 'Example Manual', 'fixture', true, 'manual', '2026-02-01T00:00Z'),
			('example-pending', 'Example Pending', 'fixture', true, 'daily', null);
		insert into territory_radar_source (id, name, jurisdiction, adapter, url, corridors, signal_tier,
			default_confidence, access, enabled, last_ok_at) values
			('example-weekly', 'Example Weekly', 'Example County', 'rss', 'https://example.test/feed', array['bay'],
				1, 'official', 'open', true, '2026-03-03T05:00Z')
	`);
	await detect("2026-03-10T05:00Z");
	const read = () =>
		db.query(`
		select e.occurrence_key, e.record_kind, e.record_id, e.source_version, e.owner_user_id, w.run_ceiling_seconds
		from doc_event e join doc_work w on w.id = e.job_id and w.owner_user_id = e.owner_user_id
		where e.kind = 'collector_failed' order by e.occurrence_key
	`);
	assert.equal((await read()).rowCount, 0);
	const at = "2026-03-10T05:00:01Z";
	await detect(at);
	await detect(at);
	const first = (await read()).rows;
	assert.deepEqual(
		first.map(
			({
				occurrence_key,
				record_kind,
				owner_user_id,
				run_ceiling_seconds,
			}) => ({
				occurrence_key,
				record_kind,
				owner_user_id,
				run_ceiling_seconds,
			}),
		),
		[
			{
				occurrence_key:
					"collector_failed:example-daily:2026-03-09T05:00:00.000Z",
				record_kind: "lead_radar_source",
				owner_user_id: owner,
				run_ceiling_seconds: 1200,
			},
			{
				occurrence_key:
					"collector_failed:example-weekly:2026-03-03T05:00:00.000Z",
				record_kind: "territory_radar_source",
				owner_user_id: owner,
				run_ceiling_seconds: 1200,
			},
		],
	);
	for (const [user, expected] of [
		["one", 2],
		["two", 0],
	] as const) {
		const response = await request({ user }, "/api/engine/doc/work", {
			method: "GET",
		});
		assert.equal(response.status, 200);
		const list: { items: { kind: string }[] } = await response.json();
		assert.equal(
			list.items.filter((item) => item.kind === "collector_failed").length,
			expected,
		);
	}
	await db.query(
		`
		update doc_work set state = 'rejected', reject_reason = 'already_handled', title = 'Example',
			why_now = 'Source is overdue', finished_at = now(), decided_at = now(), decided_by_user_id = owner_user_id
		where event_id = (select id from doc_event where occurrence_key = $1)
	`,
		[first[0].occurrence_key],
	);
	await write(
		"update lead_radar_source set last_ok_at = '2026-03-10T06:00Z' where id = 'example-daily'",
	);
	await detect("2026-03-11T06:00:01Z");
	const newEvent = (await read()).rows[1];
	assert.equal(
		newEvent.occurrence_key,
		"collector_failed:example-daily:2026-03-10T06:00:00.000Z",
	);
	assert.equal(newEvent.record_id, first[0].record_id);
	assert.notEqual(newEvent.source_version, first[0].source_version);
});

test("daily lead radar sources skip the Sunday off-day across regular and DST weekends", async (t) => {
	const { db, owner, write, detect } = await fixture(t);
	await write(`
		update app_user set created_at = '2026-01-01T00:00Z' where id = '${owner}';
		insert into lead_radar_source (id, name, adapter, enabled, cadence, last_ok_at) values
			('example-sat-winter', 'Example Sat Winter', 'fixture', true, 'daily', '2026-02-07T13:00:00Z'),
			('example-fri-winter', 'Example Fri Winter', 'fixture', true, 'daily', '2026-02-06T13:00:00Z');
	`);
	const keys = async () =>
		(
			await db.query(
				"select occurrence_key from doc_event where kind = 'collector_failed' order by occurrence_key",
			)
		).rows.map((r) => r.occurrence_key);

	await detect("2026-02-07T13:00:01Z");
	assert.deepEqual(await keys(), [
		"collector_failed:example-fri-winter:2026-02-06T13:00:00.000Z",
	]);
	await detect("2026-02-08T14:00:00Z");
	await detect("2026-02-09T12:59:59Z");
	assert.deepEqual(await keys(), [
		"collector_failed:example-fri-winter:2026-02-06T13:00:00.000Z",
	]);
	await detect("2026-02-09T13:00:01Z");
	assert.deepEqual(await keys(), [
		"collector_failed:example-fri-winter:2026-02-06T13:00:00.000Z",
		"collector_failed:example-sat-winter:2026-02-07T13:00:00.000Z",
	]);

	await write(`
		update lead_radar_source set enabled = false where id in ('example-sat-winter', 'example-fri-winter');
		insert into lead_radar_source (id, name, adapter, enabled, cadence, last_ok_at) values
			('example-sat-spring', 'Example Sat Spring', 'fixture', true, 'daily', '2026-03-07T13:00:00Z');
	`);
	await detect("2026-03-09T11:59:59Z");
	assert.equal(
		(await keys()).some((k) => k.includes("example-sat-spring")),
		false,
	);
	await detect("2026-03-09T12:00:01Z");
	assert.equal(
		(await keys()).includes(
			"collector_failed:example-sat-spring:2026-03-07T13:00:00.000Z",
		),
		true,
	);

	await write(`
		update lead_radar_source set enabled = false where id = 'example-sat-spring';
		insert into lead_radar_source (id, name, adapter, enabled, cadence, last_ok_at) values
			('example-sat-fall', 'Example Sat Fall', 'fixture', true, 'daily', '2026-10-31T12:00:00Z');
	`);
	await detect("2026-11-02T12:59:59Z");
	assert.equal(
		(await keys()).some((k) => k.includes("example-sat-fall")),
		false,
	);
	await detect("2026-11-02T13:00:01Z");
	assert.equal(
		(await keys()).includes(
			"collector_failed:example-sat-fall:2026-10-31T12:00:00.000Z",
		),
		true,
	);
});

test("Radar matches route to an open deal or its renewing client and honor source changes", async (t) => {
	const { db, deal, owner, other, write, detect } = await fixture(t);
	const market = randomUUID();
	const client = randomUUID();
	const closed = randomUUID();
	const property = randomUUID();
	const lease = randomUUID();
	const file = randomUUID();
	await write(`
		insert into market (id, name) values ('${market}', 'Example Market');
		update deal set market_id = '${market}' where id = '${deal}';
		insert into space_need (deal_id, name, space_type) values ('${deal}', 'Example search', 'Dental');
		insert into role (slug, label) values ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values ('${client}', 'company', 'Example Client', 'referral');
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into client (party_id, owner_user_id) values ('${client}', '${other}');
		insert into phase (slug, label) values ('closed', 'Closed');
		insert into deal (id, name, owner_user_id, market_id) values ('${closed}', 'Example Closed Deal', '${owner}', '${market}');
		insert into deal_phase_change (deal_id, phase, happened_at) values ('${closed}', 'closed', '2026-03-06T20:00Z');
		insert into property (id, address, building_type) values ('${property}', '1 Example Way', 'Dental');
		insert into deal_party (deal_id, party_id, role) values ('${closed}', '${client}', 'client');
		insert into deal_property (deal_id, property_id) values ('${closed}', '${property}');
		insert into lease (id, deal_id, party_id, property_id) values ('${lease}', '${closed}', '${client}', '${property}');
		insert into document (id, name, r2_key) values ('${file}', 'Example Lease.pdf', 'example-lease');
		insert into lease_version (lease_id, version, document_id, expiration_on) values ('${lease}', 1, '${file}', current_date + 120);
		insert into territory_radar_source (id, name, access, enabled, open_alternative)
			values ('example-radar', 'Example Radar', 'gated', false, 'Example public record');
	`);
	const signal = async (digit: string, title: string, category: string) => {
		const id = randomUUID();
		await write(`
			with run as (
				insert into territory_radar_run (run_key, collector_version, started_at, finished_at, request_hash, items_received)
				values (gen_random_uuid(), 'example', '2026-03-06T20:00Z', '2026-03-06T20:00Z', repeat('a', 64), 1) returning id
			)
			insert into territory_radar_item (id, fingerprint, story_key, source_id, first_run_id, last_run_id,
				external_id, corridor, market_id, jurisdiction, category, stage, signal_tier, confidence, relevance,
				title, summary, source_url, source_name, detected_at, updated_at)
			select '${id}', repeat('${digit}', 64), repeat('${digit}', 64), 'example-radar', run.id, run.id,
				'${digit}', 'bay', '${market}', 'Example County', '${category}', 'permitted', 1, 'official',
				80, '${title}', '', 'https://example.test/permit', 'Example Records', '2026-03-06T20:00Z', '2026-03-06T20:00Z'
			from run
		`);
		return id;
	};
	const first = await signal("a", "Example dental clinic permitted", "medical");
	await signal("b", "Example industrial warehouse permitted", "industrial");
	const at = "2026-03-09T05:00Z";
	await detect(at);
	await detect(at);
	const { rows } = await db.query(`
		select e.occurrence_key, e.record_kind, e.owner_user_id,
			e.source_version = (select max(id)::text from change
				where table_name = e.record_kind and record = jsonb_build_object('id', e.record_id)) as current
		from doc_event e join doc_work w on w.id = e.job_id and w.owner_user_id = e.owner_user_id
		where e.kind = 'development_match' order by e.record_kind
	`);
	assert.deepEqual(rows, [
		{
			occurrence_key: `development_match:${first}:${deal}`,
			record_kind: "deal",
			owner_user_id: owner,
			current: true,
		},
		{
			occurrence_key: `development_match:${first}:${client}`,
			record_kind: "party",
			owner_user_id: other,
			current: true,
		},
	]);
	await db.query(
		`
		update doc_work set state = 'rejected', reject_reason = 'already_handled', title = 'Example',
			why_now = 'New permit', finished_at = now(), decided_at = now(), decided_by_user_id = owner_user_id
		where event_id = (select id from doc_event where occurrence_key = $1)
	`,
		[`development_match:${first}:${deal}`],
	);
	const second = await signal(
		"c",
		"Example second dental clinic permitted",
		"medical",
	);
	const key = `development_match:${second}:${deal}`;
	assert.equal(
		(await detect(at)).find((event) => event.occurrence_key === key)?.result,
		"suppressed",
	);
	await write(
		`update deal set name = 'Example Revised Deal' where id = '${deal}'`,
	);
	assert.equal(
		(await detect(at)).find((event) => event.occurrence_key === key)?.result,
		"queued",
	);
});

test("unanswered mail excludes messages older than 14 Central days across midnight and DST", async (t) => {
	const { db, write, deal, sweep, owner } = await fixture(t);
	const mailAt = async (happenedAt: string) => {
		const id = await quietEmail(db, deal, owner, randomUUID(), {
			to: ["one@example.test"],
		});
		await write(
			`update activity set happened_at = '${happenedAt}' where id = '${id}'`,
		);
		return id;
	};
	// 2026-03-09T05:00Z is Central midnight (CDT) after 2026-03-08 spring-forward;
	// 14 Central days earlier is 2026-02-23 00:00 CST = 2026-02-23T06:00:00Z.
	await mailAt("2026-02-22T12:00:00Z");
	await mailAt("2026-02-23T05:59:59Z");
	const atCutoff = await mailAt("2026-02-23T06:00:00Z");
	const thirteenDays = await mailAt("2026-02-24T18:00:00Z");
	const twoDays = await mailAt("2026-03-07T05:59:00Z");

	await sweep("2026-03-09T05:00:00Z");
	const { rows } = await db.query(
		"select record_id from doc_event where kind = 'email_unanswered' order by record_id",
	);
	assert.deepEqual(
		rows.map((r) => r.record_id),
		[atCutoff, thirteenDays, twoDays].sort(),
	);
});

test("background sweeps enforce a per-partner Central-day cap while keeping interactive events exempt", async (t) => {
	const { db, owner, other, deal, writerUrl } = await fixture(t);
	assert.equal(DAILY_DOC_WORK_CAP, 20);
	const cap = DAILY_DOC_WORK_CAP;
	const dayOne = new Date("2026-03-09T05:00:00Z");
	const dayOneLate = new Date("2026-03-10T04:59:59Z");
	const dayTwo = new Date("2026-03-10T05:00:00Z");
	const bgEvent = (label: string, user = owner) => {
		const id = randomUUID();
		return {
			owner_user_id: user,
			kind: "email_unanswered" as const,
			record_kind: "activity" as const,
			record_id: id,
			occurrence_key: `email_unanswered:${label}:${id}`,
			source_version: "1",
			expires_at: null,
		};
	};
	const record = (
		events: Parameters<typeof recordDocEvents>[1],
		now: Date,
		setting?: DocEventSetting,
	) =>
		nextTransaction(writerUrl, "save", async (tx) => {
			await sql`set local engine.job = 'doc_work'`.execute(tx);
			return recordDocEvents(tx, events, now, setting);
		});

	const batch1 = Array.from({ length: 12 }, (_, i) => bgEvent(`b1-${i}`));
	const paused = {
		owner_user_id: owner,
		kind: "portal_upload" as const,
		record_kind: "portal_upload" as const,
		record_id: randomUUID(),
		occurrence_key: `portal_upload:${randomUUID()}`,
		source_version: "1",
		expires_at: null,
	};
	const res1 = await record(
		[...batch1.slice(0, 5), paused, ...batch1.slice(5)],
		dayOne,
		(_user, kind) => (kind === "portal_upload" ? "kind_paused" : undefined),
	);
	assert.deepEqual(
		res1.map((r) => r.result),
		[...Array(5).fill("queued"), "kind_paused", ...Array(7).fill("queued")],
	);

	const batch2Owner = Array.from({ length: 12 }, (_, i) => bgEvent(`b2-${i}`));
	const batch2Other = [bgEvent("o-0", other), bgEvent("o-1", other)];
	const res2 = await record([...batch2Owner, ...batch2Other], dayOneLate);
	assert.deepEqual(
		res2.map((r) => r.result),
		[
			...Array(cap - 12).fill("queued"),
			...Array(4).fill("daily_cap_reached"),
			"queued",
			"queued",
		],
	);

	const overflow = batch2Owner.slice(cap - 12);
	const { rows: overflowRows } = await db.query(
		"select occurrence_key from doc_event where occurrence_key = any($1::text[])",
		[overflow.map((e) => e.occurrence_key)],
	);
	assert.deepEqual(overflowRows, []);

	const ownerWorkCount = (
		await db.query("select from doc_work where owner_user_id = $1", [owner])
	).rowCount;
	assert.equal(ownerWorkCount, cap);

	const interactiveFor = (user: string) => [
		dealNoteEvent({
			activity_id: randomUUID(),
			deal_id: deal,
			owner_user_id: user,
			source_version: "1",
		}),
		weeklyCallEvent({
			id: randomUUID(),
			consented_by_user_id: user,
			content_sha256: "a".repeat(64),
			expires_at: "2026-03-20T05:00:00Z",
		}),
		weeklyUpdateEvent({
			id: randomUUID(),
			owner_user_id: user,
			deal_id: deal,
			basis_digest: "b".repeat(64),
		}),
	];

	const pausedAfterCap = {
		owner_user_id: owner,
		kind: "portal_upload" as const,
		record_kind: "portal_upload" as const,
		record_id: randomUUID(),
		occurrence_key: `portal_upload:${randomUUID()}`,
		source_version: "1",
		expires_at: null,
	};
	const ownerMixed = await record(
		[bgEvent("over-cap"), pausedAfterCap, ...interactiveFor(owner)],
		dayOneLate,
		(_user, kind) => (kind === "portal_upload" ? "kind_paused" : undefined),
	);
	assert.deepEqual(
		ownerMixed.map((r) => r.result),
		["daily_cap_reached", "kind_paused", "queued", "queued", "queued"],
	);

	const otherInteractive = await record(interactiveFor(other), dayOneLate);
	assert.deepEqual(
		otherInteractive.map((r) => r.result),
		["queued", "queued", "queued"],
	);
	const otherFill = Array.from({ length: cap - 2 + 1 }, (_, i) =>
		bgEvent(`o-fill-${i}`, other),
	);
	const otherFillRes = await record(otherFill, dayOneLate);
	assert.deepEqual(
		otherFillRes.map((r) => r.result),
		[...Array(cap - 2).fill("queued"), "daily_cap_reached"],
	);

	const nextDayRes = await record(overflow, dayTwo);
	assert.deepEqual(
		nextDayRes.map((r) => r.result),
		["queued", "queued", "queued", "queued"],
	);
});

test("a single background batch stops at the daily cap and leaves overflow unrecorded", async (t) => {
	const { db, owner, writerUrl } = await fixture(t);
	const cap = DAILY_DOC_WORK_CAP;
	const events = Array.from({ length: cap + 3 }, (_, i) => {
		const id = randomUUID();
		return {
			owner_user_id: owner,
			kind: "call_finished" as const,
			record_kind: "activity" as const,
			record_id: id,
			occurrence_key: `call_finished:${i}:${id}`,
			source_version: "1",
			expires_at: null,
		};
	});
	const outcomes = await nextTransaction(writerUrl, "save", async (tx) => {
		await sql`set local engine.job = 'doc_work'`.execute(tx);
		return recordDocEvents(tx, events, new Date("2026-03-09T15:00:00Z"));
	});
	assert.deepEqual(
		outcomes.map((r) => r.result),
		[...Array(cap).fill("queued"), ...Array(3).fill("daily_cap_reached")],
	);
	assert.equal(
		(await db.query("select from doc_event where owner_user_id = $1", [owner]))
			.rowCount,
		cap,
	);
	assert.equal(
		(await db.query("select from doc_work where owner_user_id = $1", [owner]))
			.rowCount,
		cap,
	);
});

test("exclusion rules keep matching background work out of only their owner's queue and count each occurrence once", async (t) => {
	const { db, owner, other, deal, writerUrl, write } = await fixture(t);
	const now = new Date("2026-03-09T05:00Z");
	const otherDeal = randomUUID();
	await write(
		`insert into deal(id,name,owner_user_id) values ('${otherDeal}','Example Annex','${owner}')`,
	);
	const sender = await quietEmail(db, otherDeal, owner, null, {
		sender: "casey@vendor.example.test",
	});
	const domain = await quietEmail(db, otherDeal, owner, null, {
		sender: "blair@vendor.example.test",
	});
	const unrelated = await quietEmail(db, otherDeal, owner, null, {
		sender: "drew@client.example.test",
	});
	const rule = async (
		user: string,
		scope: string,
		value: string,
	): Promise<string> =>
		(
			await db.query(
				`insert into doc_exclusion_rule (owner_user_id, scope, match_value, label, reason)
				values ($1, $2, $3, 'Example', 'Not mine') returning id`,
				[user, scope, value],
			)
		).rows[0].id;
	const rules = {
		deal: await rule(owner, "deal", deal),
		email: await rule(owner, "sender_email", "casey@vendor.example.test"),
		domain: await rule(owner, "sender_domain", "vendor.example.test"),
		kind: await rule(owner, "work_kind", "call_finished"),
		otherDeal: await rule(other, "deal", otherDeal),
	};
	const mail = (id: string, user = owner, key = id) => ({
		occurrence_key: `email_unanswered:${key}`,
		kind: "email_unanswered" as const,
		owner_user_id: user,
		record_kind: "activity" as const,
		record_id: id,
		source_version: id,
		expires_at: null,
	});
	const record = (events: Parameters<typeof recordDocEvents>[1]) =>
		nextTransaction(writerUrl, "save", async (tx) => {
			await sql`set local engine.job='doc_work'`.execute(tx);
			return Object.fromEntries(
				(await recordDocEvents(tx, events, now)).map(
					({ occurrence_key, result }) => [occurrence_key, result],
				),
			);
		});
	const missing = {
		occurrence_key: `deal_no_next_step:${deal}:1`,
		kind: "deal_no_next_step" as const,
		owner_user_id: owner,
		record_kind: "deal" as const,
		record_id: deal,
		source_version: deal,
		expires_at: null,
	};
	const call = {
		...mail(unrelated),
		occurrence_key: `call_finished:${unrelated}`,
		kind: "call_finished" as const,
	};
	const note = dealNoteEvent({
		activity_id: await quietEmail(db, deal, owner, null),
		deal_id: deal,
		owner_user_id: owner,
		source_version: "1",
	});
	assert.deepEqual(
		await record([
			missing,
			mail(sender),
			mail(domain),
			call,
			mail(unrelated),
			{ ...missing, owner_user_id: other, occurrence_key: "dell:missing" },
			mail(sender, other, `dell:${sender}`),
			note,
		]),
		{
			[missing.occurrence_key]: "excluded",
			[`email_unanswered:${sender}`]: "excluded",
			[`email_unanswered:${domain}`]: "excluded",
			[call.occurrence_key]: "excluded",
			[`email_unanswered:${unrelated}`]: "queued",
			"dell:missing": "queued",
			[`email_unanswered:dell:${sender}`]: "excluded",
			[note.occurrence_key]: "queued",
		},
	);
	assert.deepEqual(
		await record([missing, mail(sender)]),
		{
			[missing.occurrence_key]: "already_recorded",
			[`email_unanswered:${sender}`]: "already_recorded",
		},
		"a blocked occurrence is not proposed again",
	);
	const counts = async () =>
		Object.fromEntries(
			(
				await db.query<{ id: string; hit_count: number; matched: boolean }>(
					"select id, hit_count, last_matched_at = $1 as matched from doc_exclusion_rule",
					[now.toISOString()],
				)
			).rows.map(({ id, hit_count, matched }) => [id, [hit_count, matched]]),
		);
	assert.deepEqual(await counts(), {
		[rules.deal]: [1, true],
		[rules.email]: [1, true],
		[rules.domain]: [2, true],
		[rules.kind]: [1, true],
		[rules.otherDeal]: [1, true],
	});
	assert.equal(
		(
			await db.query(
				"select from doc_event where job_id is null and owner_user_id = $1",
				[owner],
			)
		).rowCount,
		4,
	);
	await db.query("update doc_exclusion_rule set revoked_at = now()");
	assert.deepEqual(
		await record([
			{ ...missing, occurrence_key: `deal_no_next_step:${deal}:2` },
		]),
		{ [`deal_no_next_step:${deal}:2`]: "queued" },
		"an undone rule lets new occurrences through",
	);
});

test("no next step catches undated open steps after two Central weekdays and skips dated open steps", async (t) => {
	const { write, deal, sweep, db, owner, other } = await fixture(t);
	const undatedOld = randomUUID();
	const undatedClosed = randomUUID();
	const dated = randomUUID();
	await write(`
		insert into deal (id, name, owner_user_id, created_at) values
			('${undatedOld}', 'Example Undated Old', '${owner}', '2026-03-06T18:00Z'),
			('${undatedClosed}', 'Example Undated Closed', '${owner}', '2026-03-01T18:00Z'),
			('${dated}', 'Example Dated', '${owner}', '2026-03-01T18:00Z');
		insert into next_step (deal_id, what, owner_party_id, due_on, created_at) values
			('${deal}', 'Fixture dated step', '${owner}', '2026-03-20', '2026-03-01T18:00Z'),
			('${undatedOld}', 'Follow up with landlord', '${owner}', null, '2026-03-09T18:00Z'),
			('${undatedClosed}', 'Review floor plan', '${owner}', null, '2026-03-09T20:00Z'),
			('${dated}', 'Send counter', '${owner}', '2026-03-20', '2026-03-01T18:00Z'),
			('${dated}', 'Secondary undated step', '${other}', null, '2026-03-01T18:00Z');
		insert into next_step (deal_id, what, owner_party_id, resolution, done_at, created_at) values
			('${undatedClosed}', 'Recent closed step', '${owner}', 'done', '2026-03-09T18:00Z', '2026-03-02T18:00Z');
	`);
	const keys = async () =>
		(
			await db.query<{ occurrence_key: string }>(
				"select occurrence_key from doc_event where kind = 'deal_no_next_step' order by occurrence_key",
			)
		).rows.map((r) => r.occurrence_key);

	await sweep("2026-03-10T04:59Z");
	assert.deepEqual(await keys(), []);

	await sweep("2026-03-10T05:00Z");
	await sweep("2026-03-10T15:00Z");
	assert.deepEqual(await keys(), [
		`deal_no_next_step:${undatedOld}:2026-03-06T18:00:00.000Z`,
	]);

	await sweep("2026-03-11T05:00Z");
	assert.deepEqual(
		await keys(),
		[
			`deal_no_next_step:${undatedOld}:2026-03-06T18:00:00.000Z`,
			`deal_no_next_step:${undatedClosed}:2026-03-09T18:00:00.000Z`,
		].sort(),
	);
});

test("deal_no_next_step prioritizes late active phases ahead of early phases under the daily cap", async (t) => {
	const { write, deal, detect, db, owner } = await fixture(t);
	const earlyDeals = Array.from({ length: DAILY_DOC_WORK_CAP }, (_, i) => ({
		id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
		phase: i % 2 === 0 ? "pending" : "research",
	}));
	const lateDeals = [
		{
			id: "ffffffff-ffff-4fff-bfff-000000000001",
			phase: "negotiation",
		},
		{
			id: "ffffffff-ffff-4fff-bfff-000000000002",
			phase: "legal",
		},
		{
			id: "ffffffff-ffff-4fff-bfff-000000000003",
			phase: "due_diligence",
		},
	];
	const allDeals = [...earlyDeals, ...lateDeals];
	await write(`
		insert into phase (slug, label) values
			('pending', 'Pending'),
			('research', 'Research'),
			('site_selection', 'Site Selection'),
			('negotiation', 'Negotiation'),
			('legal', 'Legal'),
			('due_diligence', 'Due Diligence')
		on conflict do nothing;
		insert into next_step (deal_id, what, owner_party_id, due_on)
			values ('${deal}', 'Fixture dated step', '${owner}', '2026-03-20');
		insert into deal (id, name, owner_user_id, created_at) values
			${allDeals.map((d, i) => `('${d.id}', 'Example Deal ${i}', '${owner}', '2026-03-01T18:00Z')`).join(",")};
		insert into deal_phase_change (deal_id, phase, happened_at) values
			${allDeals.map((d) => `('${d.id}', '${d.phase}', '2026-03-02T18:00Z')`).join(",")};
	`);

	const outcomes = await detect("2026-03-10T05:00Z");
	assert.equal(
		outcomes.filter((o) => o.result === "queued").length,
		DAILY_DOC_WORK_CAP,
	);
	assert.equal(
		outcomes.filter((o) => o.result === "daily_cap_reached").length,
		lateDeals.length,
	);

	const queuedIds = new Set(
		(
			await db.query<{ record_id: string }>(
				"select record_id from doc_event where kind = 'deal_no_next_step'",
			)
		).rows.map((r) => r.record_id),
	);
	for (const late of lateDeals) {
		assert.ok(
			queuedIds.has(late.id),
			`late-stage ${late.phase} deal should be queued before early-stage deals under daily cap`,
		);
	}
});

test("adding an undated ordinary step to an already-queued deal does not queue a duplicate job", async (t) => {
	const { write, deal, detect, db, owner } = await fixture(t);
	const closedDeal = randomUUID();
	await write(`
		insert into deal (id, name, owner_user_id, created_at) values
			('${closedDeal}', 'Example Closed Step', '${owner}', '2026-03-01T18:00Z');
		insert into next_step (deal_id, what, owner_party_id, resolution, done_at, created_at) values
			('${closedDeal}', 'Completed tour', '${owner}', 'done', '2026-03-06T19:00Z', '2026-03-02T18:00Z');
	`);

	const first = await detect("2026-03-10T05:00Z");
	assert.deepEqual(
		first.map((o) => [o.occurrence_key, o.result]).sort(),
		[
			[`deal_no_next_step:${deal}:2026-03-06T18:00:00.000Z`, "queued"],
			[`deal_no_next_step:${closedDeal}:2026-03-06T19:00:00.000Z`, "queued"],
		].sort(),
	);

	await write(`
		insert into next_step (deal_id, what, owner_party_id, due_on, created_at) values
			('${deal}', 'Follow up without date', '${owner}', null, '2026-03-10T16:00Z'),
			('${closedDeal}', 'Check in without date', '${owner}', null, '2026-03-10T16:00Z');
	`);

	const second = await detect("2026-03-13T05:00Z");
	assert.deepEqual(second, []);
	assert.equal(
		(await db.query("select from doc_event where kind = 'deal_no_next_step'"))
			.rowCount,
		2,
	);
	assert.equal((await db.query("select from doc_work")).rowCount, 2);
});

test("deal_no_next_step keeps cross-kind precedence ahead of signed documents while ranking late phases first", async (t) => {
	const { write, deal, detect, db, owner, other } = await fixture(t);
	const negotiationDeal = "ffffffff-ffff-4fff-bfff-000000000010";
	const signedDocs = Array.from({ length: DAILY_DOC_WORK_CAP }, () =>
		randomUUID(),
	);
	const otherEarly = Array.from({ length: DAILY_DOC_WORK_CAP }, (_, i) => ({
		id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
		phase: "pending",
	}));
	const otherLate = {
		id: "ffffffff-ffff-4fff-bfff-000000000020",
		phase: "closing",
	};
	await write(`
		insert into phase (slug, label) values
			('pending', 'Pending'),
			('negotiation', 'Negotiation'),
			('closing', 'Closing')
		on conflict do nothing;
		insert into document_kind (slug, label) values
			('signed_representation_agreement', 'Signed Representation Agreement')
		on conflict do nothing;
		insert into next_step (deal_id, what, owner_party_id, due_on)
			values ('${deal}', 'Fixture dated step', '${owner}', '2026-03-20');
		insert into deal (id, name, owner_user_id, created_at) values
			('${negotiationDeal}', 'Example Negotiation', '${owner}', '2026-03-01T18:00Z'),
			${[...otherEarly, otherLate].map((d, i) => `('${d.id}', 'Other Deal ${i}', '${other}', '2026-03-01T18:00Z')`).join(",")};
		insert into deal_phase_change (deal_id, phase, happened_at) values
			('${negotiationDeal}', 'negotiation', '2026-03-02T18:00Z'),
			${[...otherEarly, otherLate].map((d) => `('${d.id}', '${d.phase}', '2026-03-02T18:00Z')`).join(",")};
		insert into document (id, name, r2_key, deal_id, kind, content_type, sha256, bytes) values
			${signedDocs.map((id, i) => `('${id}', 'Signed ${i}.pdf', '${id}', '${deal}', 'signed_representation_agreement', 'application/pdf', repeat('a', 64), 1)`).join(",")};
	`);

	const outcomes = await detect("2026-03-10T05:00Z");
	assert.equal(
		outcomes.filter((o) => o.result === "queued").length,
		DAILY_DOC_WORK_CAP * 2,
	);
	assert.equal(
		outcomes.filter((o) => o.result === "daily_cap_reached").length,
		2,
	);

	const { rows: ownerQueued } = await db.query<{
		kind: string;
		record_id: string;
	}>("select kind, record_id from doc_event where owner_user_id = $1", [owner]);
	assert.equal(
		ownerQueued.filter((r) => r.kind === "deal_no_next_step").length,
		1,
		"negotiation deal should not be starved behind 20 signed documents",
	);
	assert.equal(
		ownerQueued.find((r) => r.kind === "deal_no_next_step")?.record_id,
		negotiationDeal,
	);
	assert.equal(
		ownerQueued.filter((r) => r.kind === "signed_document_filed").length,
		DAILY_DOC_WORK_CAP - 1,
	);

	const { rows: otherQueued } = await db.query<{ record_id: string }>(
		"select record_id from doc_event where owner_user_id = $1 and kind = 'deal_no_next_step'",
		[other],
	);
	assert.ok(
		otherQueued.some((r) => r.record_id === otherLate.id),
		"late-stage closing deal should beat early-stage pending deals under daily cap",
	);
});

test("twenty morning filings leave room for a late signed document but not a 21st filing", async (t) => {
	const { owner, other, writerUrl } = await fixture(t);
	const mail = (partner = owner) => {
		const id = randomUUID();
		return {
			owner_user_id: partner,
			kind: "email_filed" as const,
			record_kind: "activity" as const,
			record_id: id,
			occurrence_key: `email_filed:${id}`,
			source_version: "1",
			expires_at: null,
		};
	};
	const document = randomUUID();
	const signed = {
		owner_user_id: owner,
		record_id: document,
		source_version: "1",
		expires_at: null,
		kind: "signed_document_filed" as const,
		record_kind: "document" as const,
		occurrence_key: `signed_document_filed:${document}`,
	};
	const record = (at: string, events: Parameters<typeof recordDocEvents>[1]) =>
		nextTransaction(writerUrl, "save", async (tx) => {
			await sql`set local engine.job = 'doc_work'`.execute(tx);
			return (await recordDocEvents(tx, events, new Date(at))).map(
				(r) => r.result,
			);
		});
	assert.deepEqual(
		await record(
			"2026-03-09T14:00Z",
			Array.from({ length: 20 }, () => mail()),
		),
		Array(20).fill("queued"),
	);
	assert.deepEqual(
		await record("2026-03-10T04:59Z", [signed, mail(), mail(other)]),
		["queued", "daily_cap_reached", "queued"],
	);
	assert.deepEqual(await record("2026-03-10T05:00Z", [mail()]), ["queued"]);
});

test("a mixed sweep can queue twenty filings alongside other work", async (t) => {
	const { db, owner, sweep, write, deal: signedDeal } = await fixture(t);
	const deal = await quietDeal(db, owner);
	const upload = randomUUID();
	const request = randomUUID();
	for (let i = 0; i < 24; i++)
		await quietEmail(db, deal, owner, randomUUID(), {
			age: 5,
			to: i < 2 ? ["one@example.test"] : [],
		});
	await write(`update activity set happened_at='2026-03-03T12:00Z';
		update activity_about set created_at='2026-03-09T12:00Z';
		insert into document_kind values ('signed_representation_agreement', 'Agreement');
		insert into document (name, r2_key, deal_id, kind, content_type, sha256, bytes)
			values ('Example.pdf', 'agreement', '${signedDeal}', 'signed_representation_agreement', 'application/pdf', repeat('a',64), 1);
		insert into portal_document_request (id, deal_id, party_id, label, requested_by)
			select '${request}', deal_id, party_id, 'Example request', '${owner}' from deal_party where deal_id='${deal}';
		insert into portal_upload (id, request_id, deal_id, uploaded_by, attempt, quarantine_key, bytes, sha256, mime, state)
			select '${upload}', id, deal_id, party_id, gen_random_uuid(), 'portal-quarantine/${upload}', 1, repeat('b',64), 'application/pdf', 'in_review'
			from portal_document_request;
		with account as (
			insert into social_account (platform, owner_party_id, handle) values ('facebook', '${owner}', 'example') returning id
		), published as (
			insert into post (social_account_id, platform, format, scheduled_at, status, published_at, platform_post_id)
			select id, 'facebook', 'text', now(), 'published', now(), 'example' from account returning id
		), link as (
			insert into tracked_link (code, post_id, destination, offer)
			select 'sample1', id, 'https://example.test/inquire/sample1', 'lease_timeline_audit' from published returning *
		)
		insert into marketing_inquiry (id, received_at, link_code, post_id, offer, name, email, outcome)
			select gen_random_uuid(), now(), code, post_id, offer, 'Example', 'site@example.test', 'needs_review' from link`);
	await sweep("2026-03-09T18:00Z");
	const { rows } = await db.query(
		`select kind from doc_event where owner_user_id=$1 and job_id is not null`,
		[owner],
	);
	assert.equal(
		rows.filter((row) => row.kind === "email_filed").length,
		DAILY_EMAIL_FILED_CAP,
	);
	assert.deepEqual(
		rows
			.map((r) => r.kind)
			.filter((kind) => kind !== "email_filed")
			.sort(),
		[
			"deal_quiet",
			"email_unanswered",
			"email_unanswered",
			"portal_upload",
			"signed_document_filed",
			"website_inquiry",
		],
	);
});

test("a new quiet spell after a reply queues one fresh reminder per deal and unanswered exchange", async (t) => {
	const { db, owner, sweep, write } = await fixture(t);
	const deal = await quietDeal(db, owner);
	const thread = randomUUID();
	const mail = async (day: string, reply = false) => {
		const id = await quietEmail(
			db,
			deal,
			owner,
			thread,
			reply
				? { sender: "one@example.test", to: [`${deal}@example.test`] }
				: { to: ["one@example.test"] },
		);
		await write(
			`update activity set happened_at='2026-03-${day}T12:00Z' where id='${id}'`,
		);
		return id;
	};
	const reminders = async (day: string) => {
		const at = `2026-03-${day}T18:00Z`;
		await Promise.all([sweep(at), sweep(at)]);
		return (
			await db.query(`select e.kind, e.record_id, w.state from doc_event e join doc_work w on w.id=e.job_id
			where e.kind in ('deal_quiet','email_unanswered') order by e.detected_at,e.kind`)
		).rows;
	};
	const pair = (id: string, state: string) => [
		{ kind: "deal_quiet", record_id: deal, state },
		{ kind: "email_unanswered", record_id: id, state },
	];
	await mail("03");
	const first = await mail("04");
	assert.deepEqual(await reminders("09"), pair(first, "queued"));
	await mail("10", true);
	await mail("11");
	const second = await mail("12");
	assert.deepEqual(await reminders("17"), [
		...pair(first, "expired"),
		...pair(second, "queued"),
	]);
	await db.query(`update doc_work set state='rejected', reject_reason='already_handled',
		title='Handled', why_now='Example', finished_at=now(), decided_at=now(), decided_by_user_id=owner_user_id
		where state='queued' and event_id in (select id from doc_event where kind in ('deal_quiet','email_unanswered'))`);
	await mail("18", true);
	const third = await mail("19");
	assert.deepEqual(await reminders("24"), [
		...pair(first, "expired"),
		...pair(second, "rejected"),
		...pair(third, "queued"),
	]);
});

test("parallel sweeps queue just the newest unanswered message per deal conversation", async (t) => {
	const { db, detect, deal, owner, write } = await fixture(t);
	const to = ["one@example.test"];
	const thread = randomUUID();
	const second = await quietDeal(db, owner);
	const older = await quietEmail(db, deal, owner, thread, { age: 5, to });
	const latest = await quietEmail(db, deal, owner, thread, { age: 4, to });
	await write(
		`insert into activity_about(activity_id,deal_id) values ('${older}','${second}')`,
	);
	const now = new Date().toISOString();
	await Promise.all([detect(now), detect(now)]);
	const unanswered = async () =>
		(
			await db.query(
				"select occurrence_key, record_id from doc_event where kind='email_unanswered' order by occurrence_key",
			)
		).rows;
	const expected = [deal, second].sort().map((id) => ({
		occurrence_key: `email_unanswered:${thread}:${id}`,
		record_id: id === deal ? latest : older,
	}));
	assert.deepEqual(await unanswered(), expected);
	await quietEmail(db, deal, owner, thread, { age: 3, to });
	await detect(new Date().toISOString());
	assert.deepEqual(await unanswered(), expected);
});

test("new filings queue once per mailbox-visible email and deal, without replaying historical links", async (t) => {
	const { db, detect, deal, owner, other, write } = await fixture(t);
	const second = await quietDeal(db, owner);
	const mail = await quietEmail(db, deal, owner, randomUUID(), { age: 0 });
	await quietEmail(db, deal, other, randomUUID(), { age: 0 });
	const old = await quietEmail(db, deal, owner, randomUUID());
	await write(`update activity_about set created_at=now()-interval '90 days' where activity_id='${old}';
	insert into activity_about(activity_id,deal_id) values ('${mail}','${second}')`);
	// Round up because JavaScript Date drops PostgreSQL's fractional milliseconds.
	const {
		rows: [clock],
	} = await db.query<{ at: Date }>(
		"select date_trunc('milliseconds', now()) + interval '1 millisecond' as at",
	);
	assert.ok(clock);
	const at = clock.at.toISOString();
	await Promise.all([detect(at), detect(at)]);
	await detect(at);
	assert.deepEqual(
		(
			await db.query(
				"select occurrence_key,record_id,owner_user_id from doc_event where kind='email_filed' and job_id is not null order by occurrence_key",
			)
		).rows,
		[deal, second].sort().map((id) => ({
			occurrence_key: `email_filed:${mail}:${id}`,
			record_id: mail,
			owner_user_id: owner,
		})),
	);
});
