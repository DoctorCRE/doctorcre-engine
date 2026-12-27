import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { approveDocWork, listReadyDocWork } from "../doc-work-decisions.ts";
import { officeVisitPlan } from "../lead-management/walkin.ts";
import { nextTransaction } from "../next-connection.ts";
import { stampNextSave } from "../next-save.ts";
import { buildWeeklyDocList } from "./doc-weekly.ts";
import { weeklyFixture as f, opportunityDatabase } from "./fixture.ts";
import { readOpportunityWeek } from "./week.ts";

const monday = new Date("2026-12-14T11:30:00Z");

test("eight eligible practices survive overlapping runs and a changed ranking without shrinking Leads", async (t) => {
	const { db, connectionString } = await opportunityDatabase(t);
	await db.query(`
		set engine.user_id = '${f.avery}';
		insert into candidate (source, source_key, source_row, name, qualification)
		select 'fixture', n::text, jsonb_build_object('email', 'office' || n || '@example.test'),
			'Example office ' || n, 'Example signal' from generate_series(1, 11) n;
		insert into candidate_email_check (email, status, provider, checked_at)
		select source_row->>'email', 'verified', 'fixture', '2026-12-01' from candidate where source = 'fixture';
		insert into candidate (source, source_key, source_row, name, qualification)
		values ('fixture', 'research', '{"phone":"+12025550111"}', 'Example research', 'Example signal');
		insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, source_url, payload)
		select id, 'fixture-lead', 'registry_update', case when source_key = 'research' then date '2026-12-13' else date '2026-12-12' end, 'New office', 'https://example.test/registry', '{}'
		from candidate where source = 'fixture';
	`);
	const read = () =>
		nextTransaction(connectionString, "job", (tx) =>
			readOpportunityWeek(tx, f.avery, f.week, monday.toISOString()),
		);
	const practices = (await read()).practices;
	const pool = practices.map((p) => p.id);
	const research = practices.find((p) => p.name === "Example research");
	assert.ok(research && pool.indexOf(research.id) < 8);
	const run = () => buildWeeklyDocList(connectionString, "avery", monday);
	const lists = await Promise.all([run(), run()]);
	assert.equal(lists.flatMap((list) => list.queued).length, 8);
	assert.ok(
		lists.some((list) =>
			list.refused.some(
				(item) => item.id === research.id && item.reason === "no_channel",
			),
		),
	);
	assert.deepEqual(
		(await read()).practices.map((p) => p.id),
		pool,
	);
	await db.query(
		`insert into do_not_contact (party_id, reason) values ('${f.harbor}', 'Hold')`,
	);
	assert.deepEqual((await run()).queued, []);
	const { rows } = await db.query(`
		select e.record_id, e.record_kind, e.occurrence_key, w.title,
			e.source_version = (select max(id)::text from change
				where table_name = e.record_kind and record = jsonb_build_object('id',e.record_id)) as current_version
		from doc_event e join doc_work w on w.id = e.job_id and w.event_id = e.id
		where e.kind = 'weekly_practice_list' and e.owner_user_id = '${f.avery}' and w.owner_user_id = e.owner_user_id
			and w.lane = 'background' and w.state = 'queued' and w.run_ceiling_seconds >= 1200
	`);
	assert.equal(rows.length, 8);
	assert.deepEqual(
		new Set(rows.map((r) => r.record_id)),
		new Set(
			pool.filter((id) => id !== f.bayou && id !== research.id).slice(0, 8),
		),
	);
	for (const row of rows) {
		assert.equal(row.current_version, true);
		assert.equal(
			row.occurrence_key,
			`weekly_practice_list:${f.week}:${row.record_id}`,
		);
		assert.equal(
			row.record_kind,
			row.record_id === f.harbor ? "party" : "candidate",
		);
		assert.match(row.title, /Email/);
	}
});

for (const [written, unit, line] of [
	["3 Example Way,DESTIN", "", "3 Example Way"],
	["3 Example Way,  DESTIN", "", "3 Example Way"],
	["3 Example Way, DESTIN", "Suite 4", "3 Example Way, Suite 4"],
	["9 Example Way, Destin Commons", "", "9 Example Way, Destin Commons"],
] as const)
	test(`letters and walk-ins name the city once for ${written}`, async (t) => {
		const { db, connectionString } = await opportunityDatabase(t);
		const source = (street_address: string) =>
			JSON.stringify({
				street_address,
				suite: unit,
				practice_state: "Florida",
			});
		await db.query(`
			set engine.user_id = '${f.avery}';
			insert into candidate (source, source_key, source_row, name, qualification, status, promoted_party_id) values
				('fixture', 'letter', '${source(written)}'::jsonb || '{"zip":"00001"}', 'Example office', 'Matched', 'promoted', '${f.emerald}'),
				('fixture', 'visit', '${source(written.replace(/destin/i, (city) => (city === "DESTIN" ? "PACE" : "Pace")))}', 'Example visit', 'Matched', 'promoted', '${f.coastal}');
		`);
		const list = await buildWeeklyDocList(connectionString, "avery", monday);
		const touch = (id: string) => list.queued.find((item) => item.id === id);
		assert.equal(touch(f.emerald)?.channel, "mail");
		assert.equal(
			touch(f.emerald)?.why_now.split("\n")[1],
			`${line}, Destin, FL 00001`,
		);
		assert.equal(touch(f.coastal)?.channel, "walk_in");
		assert.equal(
			touch(f.coastal)?.why_now.split("\n")[1],
			`• ${line.replace("Destin Commons", "Pace Commons")}, Pace, FL`,
		);
	});

test("a complete address with practice_state qualifies for mail before a walk-in", async (t) => {
	const { db, connectionString } = await opportunityDatabase(t);
	await db.query(`
		set engine.user_id = '${f.avery}';
		insert into candidate (source, source_key, source_row, name, qualification, status, promoted_party_id)
		values ('fixture', 'postal', '{"street_address":"3 Example Way","practice_state":"Florida","zip":"00001"}',
			'Example office', 'Matched', 'promoted', '${f.emerald}');
	`);
	const list = await buildWeeklyDocList(connectionString, "avery", monday);
	const touch = list.queued.find((item) => item.id === f.emerald);
	assert.equal(touch?.channel, "mail");
	assert.match(touch.why_now, /3 Example Way, Destin, FL 00001/);
});

test("channel order, research refusal and short Field Notes progress with the partner's visits", async (t) => {
	const { db, connectionString } = await opportunityDatabase(t);
	await db.query(`
		set engine.user_id = '${f.avery}';
		insert into candidate (source, source_key, source_row, name, qualification, status, promoted_party_id) values
			('fixture','email','{"mailing_address":"Box 8, Example City","street_address":"8 Example Lane"}','Example','Matched','promoted','${f.harbor}'),
			('fixture','letter','{"mailing_address":"Box 1, Example City","street_address":"1 Example Way"}','Example A','Matched','promoted','${f.emerald}'),
			('fixture','visit','{"street_address":"2 Example Way","practice_name":"Example Group"}','Example B','Matched','promoted','${f.coastal}'),
			('fixture','research','{"address":"missing@example.test"}','Example C','Matched','promoted','${f.sound}');
		with note as (
			insert into activity(kind,happened_at,summary)
			values ('note','2026-11-03','Front desk · Example Lee prefers morning visits') returning id
		) insert into activity_about(activity_id,party_id) select id,'${f.coastal}' from note;
		insert into party_link(party_id,other_party_id,kind) values ('${f.supply}','${f.coastal}','can_introduce');
		insert into lead_walkin_log(party_id,owner_user_id,visited_at,outcome,staff_contact_name,notes)
		values ('${f.coastal}','${f.blake}','2026-11-04','spoke_staff','Private staff','Private notes');
	`);
	const list = await buildWeeklyDocList(
		connectionString,
		"avery",
		new Date(f.at),
	);
	assert.deepEqual(
		list.queued.map((item) => [item.id, item.channel]),
		[
			[f.harbor, "email"],
			[f.coastal, "walk_in"],
			[f.emerald, "mail"],
		],
	);
	assert.ok(
		list.refused.some(
			(item) => item.id === f.sound && item.reason === "no_channel",
		),
	);
	const notes = async (week: string) => {
		const {
			rows: [work],
		} = await db.query(
			`select title,why_now from doc_work w join doc_event e on w.id=e.job_id where e.occurrence_key=$1`,
			[`weekly_practice_list:${week}:${f.coastal}`],
		);
		assert.match(work.title, /Field Notes/);
		const bullets: string[] = work.why_now.split("\n");
		assert.ok(
			bullets.length >= 4 &&
				bullets.every((line) => line.startsWith("• ") && line.length <= 150),
		);
		assert.doesNotMatch(work.why_now, /script|cold.call|phone|private/i);
		return work.why_now;
	};
	const first = await notes(f.week);
	for (const fact of [
		/^• First visit$/m,
		/front desk/i,
		/Dental/,
		/Example Group/,
		/2 Example Way/,
		/Reply recorded/,
		/Example Lee prefers morning visits/,
	])
		assert.match(first, fact);
	assert.doesNotMatch(
		first,
		/Pine Lantern|rapport|office manager|lease timing|relocation/i,
	);
	assert.deepEqual(
		(
			await db.query(`select (select count(*)::int from lead_sequence_enrollment) as enrollments,
		(select count(*)::int from lead_walkin_log) as visits,(select count(*)::int from lead_outreach_send) as sends,
		(select count(*)::int from doc_work) as jobs`)
		).rows,
		[{ enrollments: 1, visits: 1, sends: 0, jobs: 3 }],
	);
	await db.query(`
		insert into lead_walkin_log(party_id,owner_user_id,visited_at,outcome,next_visit_on)
		values ('${f.emerald}','${f.avery}','2026-12-17','met_doctor','2026-12-24');
		insert into lead_walkin_log(party_id,owner_user_id,visited_at,outcome,staff_contact_name,notes,next_visit_on)
		values ('${f.coastal}','${f.avery}','2026-12-17','spoke_staff','Example Pat',E'Expansion in spring.\\n' || repeat('Extra ',100),'2026-12-23');
	`);
	const followUp = await buildWeeklyDocList(
		connectionString,
		"avery",
		new Date("2026-12-21T11:30Z"),
	);
	assert.equal(
		followUp.queued.find((item) => item.id === f.emerald)?.channel,
		"walk_in",
	);
	const second = await notes("2026-12-21");
	for (const fact of [
		/Visit 2/,
		/Example Pat/,
		/Expansion in spring/,
		/Pine Lantern Dental Supply/,
		/introduction/i,
	])
		assert.match(second, fact);
	assert.doesNotMatch(second, /First visit/);
});

test("holds, opt-outs and other partners' claims never become alternative touches", async (t) => {
	const { db, connectionString } = await opportunityDatabase(t);
	await db.query(`
		set engine.user_id = '${f.avery}';
		insert into candidate(source,source_key,source_row,name,qualification,status,promoted_party_id)
		select 'fixture',party_id::text,'{"mailing_address":"Box 3, Example City"}','Example','Matched','promoted',party_id
		from party_role where role='lead';
		update party_role set owner_user_id = '${f.blake}' where party_id = '${f.sound}';
		insert into lead_sequence_enrollment(sequence_id,party_id,owner_user_id,recipient_email,status,batch_id)
		select id,'${f.coastal}','${f.avery}','other@example.test','stopped_dnc',gen_random_uuid() from lead_sequence where slug='fixture-weekly';
		insert into lead_sequence_enrollment(sequence_id,party_id,owner_user_id,recipient_email,batch_id)
		select id,'${f.emerald}','${f.blake}','draft@example.test',gen_random_uuid() from lead_sequence where slug='fixture-weekly';
		insert into weekly_review(week_of,party_id) values ('${f.week}','${f.sound}');
		insert into do_not_contact (party_id,reason) values ('${f.seaside}','Hold');
	`);
	const run = (slug: string) =>
		buildWeeklyDocList(connectionString, slug, monday);
	assert.deepEqual(
		(await run("avery")).queued.map((item) => item.id),
		[f.harbor],
	);
	assert.deepEqual((await run("blake")).queued, []);
	await db.query(`delete from weekly_review where party_id='${f.sound}'`);
	assert.deepEqual(
		(await run("blake")).queued.map((item) => item.id),
		[f.sound],
	);
	for (const [slug, id] of [
		["avery", f.harbor],
		["blake", f.sound],
	] as const) {
		await nextTransaction(connectionString, "job", async (tx) => {
			await stampNextSave(tx, { user: slug });
			assert.deepEqual(
				await tx.selectFrom("doc_event").select("record_id").execute(),
				[{ record_id: id }],
			);
		});
	}
});

test("Monday lists and daily briefs catch up after a missed 05:30 tick and never repeat", async (t) => {
	const { db, connectionString } = await opportunityDatabase(t);
	const hook = registerHooks({
		resolve(specifier, context, nextResolve) {
			return specifier === "cloudflare:workers"
				? {
						url: "data:text/javascript,export class WorkerEntrypoint {}",
						shortCircuit: true,
					}
				: nextResolve(specifier, context);
		},
	});
	t.after(() => hook.deregister());
	const { default: worker } = await import("../worker-entry.ts");
	const env = new Proxy(
		{ DATABASE_WRITER: { connectionString } },
		{
			get(target, key) {
				assert.equal(key, "DATABASE_WRITER");
				return target.DATABASE_WRITER;
			},
		},
	);
	const tick = (time: string) =>
		worker.scheduled(
			{ scheduledTime: Date.parse(time), cron: "*/15 * * * *", noRetry() {} },
			env,
		);
	const events = async () =>
		(
			await db.query(
				"select record_id from doc_event order by detected_at,record_id",
			)
		).rows.map(({ record_id }) => record_id);
	const briefs = async () => (await db.query("select from doc_brief")).rowCount;
	for (const hour of ["07:00", "08:30", "09:00", "10:30", "11:15"])
		await tick(`2026-12-14T${hour}Z`);
	assert.deepEqual(await events(), []);
	assert.equal(await briefs(), 0);
	await tick("2026-12-14T11:45Z");
	assert.equal(await briefs(), 2);
	assert.deepEqual(await events(), [f.harbor]);
	await db.query(`set engine.user_id = '${f.avery}';
		insert into party_email(party_id,address,label,is_primary) values ('${f.emerald}','summer@example.test','work',true);
		insert into candidate_email_check(email,status,provider,checked_at) values ('summer@example.test','verified','fixture','2026-01-01');`);
	await tick("2026-12-14T11:30Z");
	await tick("2026-12-14T11:45Z");
	assert.equal(await briefs(), 2);
	assert.deepEqual(await events(), [f.harbor]);
	for (let day = 15; day <= 20; day++) await tick(`2026-12-${day}T11:45Z`);
	assert.equal(await briefs(), 14);
	assert.deepEqual(await events(), [f.harbor]);
	await tick("2026-12-21T11:30Z");
	assert.deepEqual(await events(), [f.harbor, f.harbor, f.emerald]);
});

async function approvePractice(
	{
		db,
		connectionString,
	}: Pick<
		Awaited<ReturnType<typeof opportunityDatabase>>,
		"db" | "connectionString"
	>,
	party: string,
) {
	await db.query(
		"update doc_work set state='ready', finished_at=now() where state='queued'",
	);
	await nextTransaction(connectionString, "save", async (tx) => {
		await stampNextSave(tx, { user: "avery" });
		const item = (await listReadyDocWork(tx)).items.find(
			(w) => w.record_id === party,
		);
		assert.ok(item);
		await approveDocWork(tx, {
			id: item.id,
			version: item.version,
			idempotency_key: crypto.randomUUID(),
			step_edits: [],
			draft_edits: [],
		});
	});
}

test("a partner's mailed letter informs the next visit without counting as a visit", async (t) => {
	const { db, connectionString } = await opportunityDatabase(t);
	await db.query(`
		set local engine.user_id = '${f.avery}';
		insert into candidate (source, source_key, source_row, name, qualification, status, promoted_party_id)
		values ('fixture', 'postal', '{"street_address":"3 Example Way","practice_state":"Florida","zip":"00001"}',
			'Example office', 'Matched', 'promoted', '${f.emerald}');
		with letter as (
			insert into activity(kind,happened_at,summary)
			values ('mail','2026-12-07T18:00Z','Mailed a letter') returning id
		) insert into activity_about(activity_id,party_id) select id,'${f.emerald}' from letter;
	`);
	const list = await buildWeeklyDocList(connectionString, "avery", monday);
	const touch = list.queued.find((item) => item.id === f.emerald);
	assert.equal(touch?.channel, "walk_in");
	assert.match(touch.why_now, /Letter mailed · 2026-12-07/);
	assert.match(touch.why_now, /First visit/);
	assert.doesNotMatch(touch.why_now, /Learn the front desk/);
	await approvePractice({ db, connectionString }, f.emerald);
	const plan = await nextTransaction(connectionString, "job", async (tx) => {
		await stampNextSave(tx, { user: "avery" });
		return officeVisitPlan(tx, { day: f.week, q: "", hours: [] });
	});
	assert.equal(plan.offices[0]?.field_notes, touch.why_now);
	assert.deepEqual(plan.routes, []);
});

test("an existing lead without a matching campaign gets one assigned email follow-up across weeks", async (t) => {
	const { db, connectionString } = await opportunityDatabase(t);
	await db.query(`set engine.user_id = '${f.avery}';
		update next_step set resolution='done', done_at=now() where party_id='${f.harbor}'`);
	for (const date of [monday, new Date("2026-12-21T11:30Z")]) {
		const list = await buildWeeklyDocList(connectionString, "avery", date);
		const touch = list.queued.find((item) => item.id === f.harbor);
		assert.equal(touch?.channel, "email");
		await approvePractice({ db, connectionString }, f.harbor);
		assert.deepEqual(
			(
				await db.query(
					"select what,owner_party_id from next_step where party_id=$1 and status='open'",
					[f.harbor],
				)
			).rows,
			[{ what: touch.title, owner_party_id: f.avery }],
		);
	}
	assert.equal((await db.query("select from lead_outreach_send")).rowCount, 0);
});
