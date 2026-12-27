import assert from "node:assert/strict";
import { test } from "node:test";
import { CompiledQuery } from "kysely";
import { nextPartnerRead, nextTransaction } from "../next-connection.ts";
import { saveRadarBatch } from "../territory-radar/ingest.ts";
import {
	weeklyFixture as f,
	openingBatch,
	opportunityDatabase,
} from "./fixture.ts";
import {
	readOpportunityCoverage,
	readOpportunityProfile,
	readOpportunityReminders,
	readOpportunityWeek,
} from "./week.ts";

test("ranks dated practice evidence before contact status and keeps nearby evidence separate", async (t) => {
	const db = await opportunityDatabase(t);
	await nextPartnerRead(db.connectionString, "avery", async (tx) => {
		const week = await readOpportunityWeek(tx, f.avery, f.week, f.at);
		assert.deepEqual(
			week.practices
				.slice(0, 4)
				.map(({ id, timing, contact }) => [id, timing.band, contact]),
			[
				[f.harbor, "confirmed", "reachable"],
				[f.bayou, "possible", "do_not_contact"],
				[f.coastal, "unknown", "research"],
				[f.emerald, "unknown", "research"],
			],
		);
		const profile = await readOpportunityProfile(
			tx,
			f.avery,
			f.harbor,
			f.week,
			f.at,
		);
		assert.equal(profile?.timing.window?.label, "fall 2027");
		assert.equal(profile?.suggestion?.reason, "They opened a new location.");
		assert.ok(profile?.timing.evidence.some(({ kind }) => kind === "estimate"));
		assert.equal(
			profile?.timing.evidence.find((item) => item.kind === "nearby")?.href,
			"https://public.example.test/permit",
		);
		assert.equal(profile?.warm_paths[0]?.state, "unconfirmed");
		const gap = await readOpportunityProfile(
			tx,
			f.avery,
			f.coastal,
			f.week,
			f.at,
		);
		assert.ok(gap?.research.includes("lease timing"));
		assert.deepEqual(gap?.referral_gaps, [
			"No recorded lender path for this space decision",
		]);
		assert.doesNotMatch(JSON.stringify(week), /Private spring wording/);
		const coverage = await readOpportunityCoverage(
			tx,
			f.avery,
			f.at,
			"Santa Rosa",
			"Dental",
		);
		assert.deepEqual(
			coverage.known.map(({ id }) => id),
			[f.harbor, f.coastal],
		);
		assert.deepEqual(
			coverage.upcoming.map(({ id }) => id),
			[f.harbor],
		);
		assert.deepEqual(
			coverage.gaps.map(({ practice }) => practice.id),
			[f.coastal],
		);
	});
});

for (const [stated, reason] of [
	["Lease ends next summer.", "Lease may end summer 2027."],
	["Lease ends 2027-02-15.", "Lease may end Feb 2027."],
	["Decision due 2027-02-15.", "Decision due Feb 2027."],
] as const)
	test(`"${stated}" is suggested as stated`, async (t) => {
		const db = await opportunityDatabase(t);
		await db.db.query(`set engine.job = 'old_system';
			with said as (
				insert into activity(kind,happened_at,summary)
				values ('meeting','2026-12-01T17:00Z','${stated}') returning id
			) insert into activity_about(activity_id,party_id) select id,'${f.coastal}' from said;`);
		await nextPartnerRead(db.connectionString, "avery", async (tx) => {
			const profile = await readOpportunityProfile(
				tx,
				f.avery,
				f.coastal,
				f.week,
				f.at,
			);
			assert.equal(profile?.suggestion?.reason, reason);
		});
	});

test("weekly contact accepts clean primary MX checks and preserves contact restrictions", async (t) => {
	const db = await opportunityDatabase(t);
	await db.db.query(`
		set engine.user_id = '${f.avery}';
		insert into party_email (party_id, address, label, is_primary) values
			('${f.coastal}', 'mx@example.test', 'work', true),
			('${f.emerald}', 'role@example.test', 'work', true),
			('${f.sound}', 'unverified@example.test', 'work', true),
			('${f.seaside}', 'shared@example.test', 'work', true),
			('${f.pine}', 'shared@example.test', 'work', true),
			('${f.bayou}', 'held@example.test', 'work', true);
		insert into candidate_email_check (email, status, provider, checked_at) values
			('mx@example.test', 'mx_ok', 'fixture', '${f.at}'),
			('role@example.test', 'role_address', 'fixture', '${f.at}'),
			('harbor@example.test', 'invalid', 'fixture', '${f.at}'),
			('shared@example.test', 'mx_ok', 'fixture', '${f.at}'),
			('held@example.test', 'mx_ok', 'fixture', '${f.at}');
	`);
	await nextPartnerRead(db.connectionString, "avery", async (tx) => {
		const week = await readOpportunityWeek(tx, f.avery, f.week, f.at);
		const contact = new Map(
			week.practices.map(({ id, contact }) => [id, contact]),
		);
		assert.equal(contact.get(f.coastal), "reachable");
		assert.equal(contact.get(f.emerald), "research");
		assert.equal(contact.get(f.harbor), "research");
		assert.equal(contact.get(f.sound), "research");
		assert.equal(contact.get(f.seaside), "research");
		assert.equal(contact.get(f.bayou), "do_not_contact");
	});
});

test("uses the first observation and existing snooze, then returns one held reminder on its due date", async (t) => {
	const db = await opportunityDatabase(t);
	const reminders = (slug: string, id: string, at: string) =>
		nextPartnerRead(db.connectionString, slug, (tx) =>
			readOpportunityReminders(tx, id, at),
		);
	const [early] = await reminders("avery", f.avery, f.at);
	assert.equal(
		early?.early?.label,
		"Surfaced early: Navarre location added Dec 9",
	);
	assert.equal(early?.due_on, "2027-03-01");
	assert.deepEqual(await reminders("blake", f.blake, f.at), []);
	await db.db.query(`
		set engine.user_id = '${f.avery}';
		insert into home_mark (user_id, next_step_id, disposition, snoozed_until)
		values ('${f.avery}', '${f.proposal}', 'snoozed', '2026-12-21T15:00Z')
	`);
	assert.deepEqual(await reminders("avery", f.avery, f.at), []);
	assert.deepEqual(await reminders("avery", f.avery, "2026-12-21T15:00Z"), [
		early,
	]);
	const held = await reminders("blake", f.blake, "2027-01-11T15:00Z");
	assert.equal(held.length, 1);
	assert.equal(held[0]?.research_only, true);
	assert.equal(held[0]?.early, null);
});

test("shared weekly marks retain the reviewing partner while other partners hold their own reminders", async (t) => {
	const db = await opportunityDatabase(t);
	await db.db.query(`
		set engine.user_id = '${f.avery}';
		insert into weekly_review (party_id, week_of) values ('${f.bayou}', '${f.week}');
	`);
	for (const [slug, viewer] of [
		["avery", f.avery],
		["blake", f.blake],
	] as const) {
		await nextPartnerRead(db.connectionString, slug, async (tx) => {
			const week = await readOpportunityWeek(tx, viewer, f.week, f.at);
			const mark = week.practices.find(({ id }) => id === f.bayou)?.review;
			assert.equal(mark?.reviewer, "avery");
			assert.equal(mark?.own, slug === "avery");
			assert.equal(
				week.follow_ups.some(({ party_id }) => party_id === f.harbor),
				slug === "avery",
			);
		});
	}
	await db.db.query("delete from weekly_review where party_id = $1", [f.bayou]);
	const {
		rows: [deletion],
	} = await db.db.query<{ version: number }>(
		"select id::float8 as version from change where table_name = 'weekly_review' and action = 'delete'",
	);
	assert.ok(deletion);
	await nextPartnerRead(db.connectionString, "blake", async (tx) => {
		const week = await readOpportunityWeek(tx, f.blake, f.week, f.at);
		assert.deepEqual(week.practices.find(({ id }) => id === f.bayou)?.review, {
			id: null,
			reviewer: null,
			own: false,
			version: deletion.version,
		});
	});
});

test("a duplicate registry import retains its original date while a material correction returns", async (t) => {
	const db = await opportunityDatabase(t);
	await db.db.query(`
		set engine.user_id = '${f.avery}';
		insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, source_url, payload)
		select candidate_id, source_id, signal_kind, '2026-12-11', summary, source_url, payload
		from candidate_signal where signal_kind = 'pecos_observation';
		insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, source_url, payload)
		select candidate_id, source_id, signal_kind, '2026-12-12', summary, source_url, '{"corrected":true}'
		from candidate_signal where signal_kind = 'pecos_observation' and signal_date = '2026-12-03';
	`);
	await nextPartnerRead(db.connectionString, "avery", async (tx) => {
		const week = await readOpportunityWeek(tx, f.avery, f.week, f.at);
		const bayou = week.practices.find(({ id }) => id === f.bayou);
		assert.deepEqual(
			bayou?.timing.evidence
				.filter(({ kind }) => kind === "registry")
				.map(({ on }) => on),
			["2026-12-12", "2026-12-03"],
		);
		assert.deepEqual(
			bayou?.changes
				.filter(({ kind }) => kind === "registry")
				.map(({ on }) => on),
			["2026-12-12"],
		);
	});
});

test("coverage links a client-only practice to its Clients record", async (t) => {
	const db = await opportunityDatabase(t);
	await db.db.query(`
		set engine.job = 'old_system';
		insert into client (party_id) values ('${f.pine}');
	`);
	await nextPartnerRead(db.connectionString, "avery", async (tx) => {
		const coverage = await readOpportunityCoverage(tx, f.avery, f.at);
		assert.equal(
			coverage.known.find(({ id }) => id === f.pine)?.href,
			`/clients?record=${f.pine}`,
		);
		assert.equal(
			coverage.gaps.find(({ practice }) => practice.id === f.pine)?.practice
				.href,
			`/clients?record=${f.pine}`,
		);
	});
});

test("a cleared unpromoted candidate has research and coverage without exposing held reservoir records", async (t) => {
	const db = await opportunityDatabase(t);
	await db.db.query("set engine.job = 'old_system'");
	const {
		rows: [candidate],
	} = await db.db.query<{ id: string }>(`
		insert into candidate (source, source_key, name, qualification, source_row, estimated_lease_on, lease_estimate_source)
		values ('public-registry', 'reservoir', 'Sample Dental Group', 'Research',
			'{"vertical":"dental","city":"Pace","county":"Santa Rosa","state":"FL","email":"reservoir@example.test"}',
			'2027-02-01', 'Recorded estimate') returning id
	`);
	assert.ok(candidate);
	await db.db.query(`set session_replication_role = replica;
		update candidate set changed_at = '2026-12-01' where source_key = 'reservoir';
		set session_replication_role = origin;
		insert into candidate (source, source_key, name, qualification, source_row, reason, status) values
			('public-registry', 'held-reservoir', 'Held Example', 'Held', '{"email":"held-reservoir@example.test"}', 'do_not_contact', 'suppressed'),
			('public-registry', 'same-held-address', 'Held Address Example', 'Research', '{"email":"held-reservoir@example.test"}', null, 'unreviewed'),
			('public-registry', 'new-filing', 'New Filing Example', 'Research', '{}', null, 'unreviewed'),
			('public-registry', 'old-filing', 'Old Filing Example', 'Research', '{}', null, 'unreviewed'),
			('public-registry', 'future-filing', 'Future Filing Example', 'Research', '{}', null, 'unreviewed'),
			('public-registry', 'unlinked-filing', 'Unlinked Filing Example', 'Research', '{}', null, 'unreviewed'),
			('public-registry', 'unsupported-filing', 'Unsupported Filing Example', 'Research', '{}', null, 'unreviewed');
		insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, source_url, payload)
		select c.id, 'fixture-lead', signal.kind, signal.filed_on::date, 'Example registry update', signal.href, '{}'
		from (values
			('new-filing', 'entity_formed', '2026-12-14', 'https://public.example.test/new'),
			('old-filing', 'entity_formed', '2026-11-30', 'https://public.example.test/old'),
			('future-filing', 'entity_formed', '2026-12-16', 'https://public.example.test/future'),
			('unlinked-filing', 'entity_formed', '2026-12-14', null),
			('unsupported-filing', 'practice_location_added', '2026-12-14', 'https://public.example.test/unsupported'),
			('held-reservoir', 'entity_formed', '2026-12-14', 'https://public.example.test/held'),
			('same-held-address', 'entity_formed', '2026-12-14', 'https://public.example.test/held'),
			('harbor', 'entity_formed', '2026-12-14', 'https://public.example.test/promoted')
		) signal(source_key, kind, filed_on, href) join candidate c using (source_key);
		insert into candidate (source, source_key, name, qualification, source_row, estimated_lease_on, lease_estimate_source) values
			('public-registry', 'past-lease', 'Past Lease Example', 'Research', '{}', '2026-12-14', 'Recorded estimate'),
			('public-registry', 'distant-lease', 'Distant Lease Example', 'Research', '{}', '2028-12-16', 'Recorded estimate');
		set session_replication_role = replica;
		update candidate set changed_at = '2026-12-01' where source_key in ('past-lease', 'distant-lease');
		set session_replication_role = origin;
	`);
	await nextPartnerRead(db.connectionString, "avery", async (tx) => {
		const week = await readOpportunityWeek(tx, f.avery, f.week, f.at);
		assert.deepEqual(week.unavailable, []);
		assert.deepEqual(
			week.practices.slice(0, 3).map(({ name }) => name),
			[
				"Harbor Light Pediatric Dentistry",
				"Sample Dental Group",
				"New Filing Example",
			],
		);
		assert.deepEqual(
			week.practices
				.filter(({ review }) => review === null)
				.map(({ name, contact }) => [name, contact]),
			[
				["Sample Dental Group", "research"],
				["New Filing Example", "research"],
			],
		);
		assert.equal(
			week.practices.find(({ name }) => name === "New Filing Example")
				?.changes[0]?.href,
			"https://public.example.test/new",
		);
		assert.equal(
			week.practices.filter(
				({ name }) => name === "Harbor Light Pediatric Dentistry",
			).length,
			1,
		);
		const profile = await readOpportunityProfile(
			tx,
			f.avery,
			candidate.id,
			f.week,
			f.at,
		);
		assert.equal(profile?.timing.band, "possible");
		assert.equal(profile.suggestion?.reason, "Lease may end Feb 2027.");
		assert.equal(profile?.contact, "research");
		assert.equal(profile.href, `/leads/${candidate.id}`);
		const coverage = await readOpportunityCoverage(
			tx,
			f.avery,
			f.at,
			"Santa Rosa",
			"Dental",
		);
		assert.ok(coverage.upcoming.some(({ id }) => id === candidate.id));
		const all = await readOpportunityCoverage(tx, f.avery, f.at);
		assert.ok(!all.known.some(({ name }) => name === "Held Example"));
	});
});

test("weekly opportunities cap the ranked reservoir and retain one worked row per practice", async (t) => {
	const db = await opportunityDatabase(t);
	await db.db.query(`
		set engine.job = 'old_system';
		insert into party_company (person_id, company_id) values
			('${f.coastal}', '${f.supply}'), ('${f.emerald}', '${f.supply}');
		insert into candidate (source, source_key, name, qualification, source_row, estimated_lease_on, lease_estimate_source)
		select 'public-registry', 'weekly-' || i, 'Sample Practice ' || i, 'Research',
			'{}', '2027-01-01'::date + i, 'Recorded estimate'
		from generate_series(1, 52) i;
		set session_replication_role = replica;
		update candidate set changed_at = '2026-12-01' where source_key like 'weekly-%';
		set session_replication_role = origin;
	`);
	await nextPartnerRead(db.connectionString, "avery", async (tx) => {
		const week = await readOpportunityWeek(tx, f.avery, f.week, f.at);
		assert.deepEqual(
			week.practices
				.filter(({ review }) => review === null)
				.map(({ name }) => name),
			Array.from({ length: 50 }, (_, i) => `Sample Practice ${i + 1}`),
		);
		assert.deepEqual(
			week.practices
				.filter(({ id }) => id === f.coastal || id === f.emerald)
				.map(({ id }) => id),
			[f.coastal],
		);
		assert.ok(week.practices.some(({ id }) => id === f.harbor));
	});
});

test("an eligible client introduction links to its practice on Relationships", async (t) => {
	const db = await opportunityDatabase(t);
	await db.db.query("set engine.job = 'old_system'");
	await db.db.query(
		`
		insert into party_link (party_id, other_party_id, kind, started_on, note)
		values ($1, $2, 'can_introduce', '2026-10-01', 'Offered a practice introduction')
	`,
		[f.pine, f.harbor],
	);
	await nextPartnerRead(db.connectionString, "avery", async (tx) => {
		const profile = await readOpportunityProfile(
			tx,
			f.avery,
			f.harbor,
			f.week,
			f.at,
		);
		assert.deepEqual(profile?.warm_paths[0], {
			id: f.pine,
			name: "Pine Bluff Pediatrics",
			state: "offered",
			href: `/relationships?node=party:${f.harbor}&view=intro&context=lead`,
		});
	});
});

test("private mail cannot reorder the shared introduction offers", async (t) => {
	const db = await opportunityDatabase(t);
	const mail = "00000000-0000-4000-8000-000000000228";
	await db.db.query(`
		set engine.job = 'old_system';
		insert into party_link (party_id, other_party_id, kind, started_on, note) values
			('${f.pine}', '${f.emerald}', 'can_introduce', '2026-10-01', 'Offered a practice introduction'),
			('${f.bank}', '${f.emerald}', 'can_introduce', '2026-10-01', 'Offered a practice introduction');
		with contact as (
			insert into activity (kind, happened_at, summary) values ('meeting', '2026-11-20T15:00Z', 'Filed meeting')
			returning id
		)
		insert into activity_about (activity_id, party_id) select id, '${f.pine}' from contact;
	`);
	const order = () =>
		nextPartnerRead(db.connectionString, "avery", async (tx) =>
			(
				await readOpportunityProfile(tx, f.avery, f.emerald, f.week, f.at)
			)?.warm_paths.map(({ id }) => id),
		);
	assert.deepEqual(await order(), [f.pine, f.bank]);
	await db.db.query(`
		insert into activity (id, kind, happened_at, from_party_id, summary)
		values ('${mail}', 'email', '2026-12-03T15:00Z', '${f.blake}', 'Private example');
		insert into activity_about (activity_id, party_id) values ('${mail}', '${f.bank}');
		insert into email (activity_id, message_id, sender, subject, body)
		values ('${mail}', 'private-bank@example.test', 'blake@example.test', 'Private example', 'Example body');
		insert into email_mailbox (activity_id, user_id) values ('${mail}', '${f.blake}');
	`);
	assert.deepEqual(await order(), [f.pine, f.bank]);
	await db.db.query(
		"insert into email_mailbox (activity_id, user_id) values ($1, $2)",
		[mail, f.avery],
	);
	assert.deepEqual(await order(), [f.bank, f.pine]);
});

test("a corrected conversation retains its source date and ranks by the newly observed change", async (t) => {
	const db = await opportunityDatabase(t);
	const call = "00000000-0000-4000-8000-000000000233";
	const correction = "2026-12-16T02:10:00Z";
	await db.db.query(`
		set engine.user_id = '${f.avery}';
		insert into activity (id, kind, happened_at, reached, summary)
		values ('${call}', 'call', '2026-11-22T15:00Z', true, 'Our lease ends next fall.');
		insert into activity_about (activity_id, party_id) values ('${call}', '${f.coastal}');
		update activity set summary = 'Our lease ends next fall. Correction to the renewal discussion.' where id = '${f.call}';
		set session_replication_role = replica;
		update change set changed_at = '${correction}' where table_name = 'activity' and action = 'update'
			and record = jsonb_build_object('id', '${f.call}'::uuid);
		set session_replication_role = origin;
	`);
	await nextPartnerRead(db.connectionString, "avery", async (tx) => {
		const result = await readOpportunityWeek(tx, f.avery, f.week, correction);
		const rows = result.practices.filter(
			({ id }) => id === f.harbor || id === f.coastal,
		);
		assert.deepEqual(
			rows.map(({ id }) => id),
			[f.harbor, f.coastal],
		);
		const source = {
			id: f.call,
			href: `/leads/${f.harbor}?activity=${f.call}`,
		};
		assert.partialDeepStrictEqual(rows[0]?.changes[0], {
			...source,
			on: "2026-12-15",
		});
		assert.partialDeepStrictEqual(
			rows[0]?.timing.evidence.find(({ id }) => id === f.call),
			{ ...source, on: "2026-11-20" },
		);
	});
});

test("coverage scales in constant queries and preserves missing-location and missing-specialty gaps under filters", async (t) => {
	const db = await opportunityDatabase(t);
	await db.db.query(`
		set engine.job = 'old_system';
		insert into candidate (source, source_key, name, qualification, source_row)
		select 'public-registry', 'bulk-' || i, 'Bulk Practice ' || i, 'Research',
			jsonb_build_object('vertical', 'dental', 'city', 'Othertown', 'county', 'Other', 'state', 'FL')
		from generate_series(1, 1020) i;
		insert into candidate (source, source_key, name, qualification, source_row) values
			('public-registry', 'no-location-dental', 'No Location Dental', 'Research', '{"vertical":"dental"}'),
			('public-registry', 'no-specialty-santa-rosa', 'No Specialty Clinic', 'Research', '{"city":"Pace","county":"Santa Rosa","state":"FL"}');
	`);
	await nextPartnerRead(db.connectionString, "avery", async (tx) => {
		let queries = 0;
		const counted = tx.withPlugin({
			transformQuery(args) {
				queries++;
				return args.node;
			},
			transformResult(args) {
				return Promise.resolve(args.result);
			},
		});
		const filtered = await readOpportunityCoverage(
			counted,
			f.avery,
			f.at,
			"Santa Rosa",
			"Dental",
		);
		assert.equal(queries, 2);
		assert.deepEqual(
			filtered.known.map(({ id }) => id),
			[f.harbor, f.coastal],
		);
		assert.ok(
			filtered.gaps.some(
				({ practice, missing }) =>
					practice.name === "No Location Dental" &&
					missing.includes("location"),
			),
		);
		assert.ok(
			filtered.gaps.some(
				({ practice, missing }) =>
					practice.name === "No Specialty Clinic" &&
					missing.includes("specialty"),
			),
		);
		assert.ok(
			!filtered.gaps.some(({ practice }) =>
				practice.name.startsWith("Bulk Practice"),
			),
		);
		queries = 0;
		const all = await readOpportunityCoverage(counted, f.avery, f.at);
		assert.equal(queries, 2);
		assert.ok(all.known.length >= 1022);
	});
});

test("the week and profile follow a named opening and drop it when withdrawn", async (t) => {
	const db = await opportunityDatabase(t);
	const title = "HARBOR  Light Pediatric Dentistry opens a clinic";
	const batch = openingBatch({ title });
	await nextTransaction(db.connectionString, "save", (tx) =>
		saveRadarBatch(tx, batch, "c".repeat(64)),
	);
	const check = (active: boolean) =>
		nextPartnerRead(db.connectionString, "avery", async (tx) => {
			const week = await readOpportunityWeek(tx, f.avery, f.week, f.at);
			const practice = week.practices.find((p) => p.id === f.harbor);
			const profile = await readOpportunityProfile(
				tx,
				f.avery,
				f.harbor,
				f.week,
				f.at,
			);
			assert.equal(
				practice?.changes.some(
					(e) => e.kind === "practice_change" && e.text === title,
				),
				active,
			);
			assert.equal(
				profile?.timing.evidence.some(
					(e) => e.kind === "practice_change" && e.text === title,
				),
				active,
			);
			assert.ok(
				!profile?.timing.evidence.some(
					(e) => e.kind === "nearby" && e.text === title,
				),
			);
		});
	await check(true);
	await db.db.query(
		"update territory_radar_item set stage = 'withdrawn' where title = $1",
		[title],
	);
	await check(false);
});

test("six newer inactive stories cannot crowd a nearby permit out of the profile", async (t) => {
	const db = await opportunityDatabase(t);
	await db.db.query(`
		insert into territory_radar_item (fingerprint, story_key, source_id, first_run_id, last_run_id, external_id,
			corridor, market_id, jurisdiction, category, stage, signal_tier, confidence, relevance, title, summary,
			source_url, source_name, detected_at, updated_at)
		select lpad(n::text,64,'0'), lpad(n::text,64,'0'), source_id, first_run_id, last_run_id, n::text,
			corridor, market_id, jurisdiction, category, case when n=1 then 'withdrawn' else stage end, signal_tier,
			case when n=2 then 'rumor' else confidence end, case when n=3 then 0 else relevance end,
			case when n>3 then 'Community scoreboard' else title end, '', source_url || '/' || n, source_name,
			'2026-12-14T12:00Z', updated_at
		from territory_radar_item cross join generate_series(1,6) n where external_id = 'permit'`);
	const profile = await nextPartnerRead(db.connectionString, "avery", (tx) =>
		readOpportunityProfile(tx, f.avery, f.harbor, f.week, f.at),
	);
	assert.deepEqual(
		profile?.timing.evidence
			.filter((e) => e.kind === "nearby")
			.map((e) => e.href),
		["https://public.example.test/permit"],
	);
});

test("weekly check-ins use the partner's last contact and leave ranked practices intact", async (t) => {
	const db = await opportunityDatabase(t);
	const week = (at = f.at) =>
		nextPartnerRead(db.connectionString, "avery", (tx) =>
			readOpportunityWeek(tx, f.avery, f.week, at),
		);
	const before = await week();
	await db.db.query(`
		set engine.user_id = '${f.avery}';
		insert into client (party_id, owner_user_id) values ('${f.pine}', '${f.avery}');
		insert into introduction (vendor_id, made_by, introduced_party_id, introduced_on)
			values ('${f.bank}', 'vendor', '${f.pine}', '2026-06-01');
		update party_role set owner_user_id = '${f.blake}', refers_business = true where party_id = '${f.supply}';
	`);
	assert.equal(
		(await week()).check_ins?.find((row) => row.id === f.bank)?.reason,
		"Referral source, no contact yet",
	);
	await db.db.query(`
		set engine.user_id = '${f.avery}';
		with contacts as (
			insert into activity (kind, happened_at, summary) values
				('meeting', '2026-09-02T15:00Z', 'Example walkthrough'),
				('call', '2026-09-11T15:00Z', 'Example referral')
			returning id, kind
		)
		insert into activity_about (activity_id, party_id)
			select id, case kind when 'meeting' then '${f.pine}' else '${f.bank}' end::uuid from contacts;
	`);
	assert.deepEqual(
		(await week()).check_ins?.map((row) => row.id),
		[f.bank],
	);
	await db.db.query(`
		insert into deal (id, name, owner_user_id) values ('${f.pineDeal}', 'Example closing', '${f.avery}');
		insert into deal_party (deal_id, party_id, role) values ('${f.pineDeal}', '${f.pine}', 'client');
		insert into deal_phase_change (deal_id, happened_at, phase, reason)
			values ('${f.pineDeal}', '2026-06-01', 'closed', 'Example closing');
	`);
	const due = await week();
	assert.deepEqual(due.practices, before.practices);
	assert.deepEqual(due.check_ins, [
		{
			id: f.pine,
			name: "Pine Bluff Pediatrics",
			href: `/clients?record=${f.pine}`,
			reason: "Past client, no contact in 104 days",
			last_contact_on: "2026-09-02",
		},
		{
			id: f.bank,
			name: "Sound Bank",
			href: `/vendors?record=${f.bank}`,
			reason: "Referral source, no contact in 95 days",
			last_contact_on: "2026-09-11",
		},
	]);
	await nextPartnerRead(db.connectionString, "blake", async (tx) => {
		const other = await readOpportunityWeek(tx, f.blake, f.week, f.at);
		assert.deepEqual(
			other.check_ins?.map((row) => row.id),
			[f.supply, f.bank],
		);
	});
	await db.db.query(`
		with contacts as (
			insert into activity (kind, happened_at) values
				('call', '2026-12-15T14:00Z'), ('email', '2026-12-15T14:00Z') returning id, kind
		)
		insert into activity_about (activity_id, party_id, deal_id)
			select id, case when kind = 'email' then '${f.bank}'::uuid end,
				case when kind = 'call' then '${f.pineDeal}'::uuid end from contacts;
	`);
	assert.deepEqual((await week()).check_ins, []);
	assert.equal((await week("2027-03-15T15:00Z")).check_ins?.length, 2);
	await db.db.query(`
		insert into deal (id, name, owner_user_id) values ('${f.soundDeal}', 'Example expansion', '${f.avery}');
		insert into deal_party (deal_id, party_id, role) values ('${f.soundDeal}', '${f.pine}', 'client');
		insert into do_not_contact (party_id, reason) values ('${f.bank}', 'Example hold');
	`);
	assert.deepEqual((await week("2027-03-15T15:00Z")).check_ins, []);
});

test("shared company evidence preserves the lead’s own reachability, review and coverage", async (t) => {
	const db = await opportunityDatabase(t);
	const meeting = "00000000-0000-4000-8000-000000000381";
	const missed = "00000000-0000-4000-8000-000000000382";
	const mark = "00000000-0000-4000-8000-000000000383";
	const reply = "00000000-0000-4000-8000-000000000384";
	const port = "00000000-0000-4000-8000-000000000385";
	const inland = "00000000-0000-4000-8000-000000000386";
	const property = "00000000-0000-4000-8000-000000000391";
	const document = "00000000-0000-4000-8000-000000000392";
	const leaseVersion = "00000000-0000-4000-8000-000000000393";
	await db.db.query(`
		set engine.job = 'old_system';
		set engine.user_id = '${f.avery}';
		update party set city = 'Navarre', county_fips = '12091', how_found = 'referral' where id = '${f.supply}';
		insert into party_role (party_id, role) values ('${f.supply}', 'client');
		insert into party_company (person_id, company_id, started_on, ended_on) values
			('${f.harbor}', '${f.supply}', '2026-01-01', null),
			('${f.harbor}', '${f.sound}', '2026-01-01', null),
			('${f.harbor}', '${f.pine}', '2026-10-01', '2026-12-15'),
			('${f.harbor}', '${f.seaside}', '2026-12-16', null),
			('${f.emerald}', '${f.supply}', null, null);
		insert into party_specialty (person_id, specialty) values ('${f.harbor}', 'optometry');
		insert into market (id, name) values ('${port}', 'Port Example'), ('${inland}', 'Inland Example');
		insert into market_city (market_id, city) values ('${port}', 'NAVARRE');
		insert into market_county (market_id, county_fips) values ('${inland}', '12091');
		insert into party_email (party_id, address, label, is_primary) values
			('${f.emerald}', 'directory-unchecked@example.test', 'work', true);
		insert into activity (id, kind, happened_at, reached, summary) values
			('${meeting}', 'meeting', '2026-12-13T15:00Z', null, 'Discussed plans at the clinic.'),
			('${missed}', 'call', '2026-12-14T15:00Z', false, 'No answer at the clinic.');
		insert into activity_about (activity_id, party_id) values
			('${meeting}', '${f.harbor}'), ('${meeting}', '${f.supply}'), ('${missed}', '${f.emerald}');
		insert into lead_sequence_enrollment
			(id, sequence_id, candidate_id, party_id, owner_user_id, recipient_email, status, stopped_at, batch_id)
		select '${reply}', s.id, c.id, '${f.coastal}', '${f.avery}', 'directory-reply@example.test', 'stopped_reply',
			'2026-12-12T15:00Z', '00000000-0000-4000-8000-000000000388'
		from lead_sequence s cross join candidate c where s.slug = 'fixture-weekly' and c.source_key = 'harbor';
		insert into deal (id, name, owner_user_id) values ('${f.soundDeal}', 'Directory lease', '${f.avery}');
		insert into property (id, address) values ('${property}', '1 Example Avenue');
		insert into deal_party (deal_id, party_id, role) values ('${f.soundDeal}', '${f.supply}', 'client');
		insert into deal_property (deal_id, property_id) values ('${f.soundDeal}', '${property}');
		insert into document_kind (slug, label) values ('other', 'Other') on conflict do nothing;
		insert into document (id, name, r2_key) values ('${document}', 'Signed lease', 'directory-lease');
		with recorded as (
			insert into lease (deal_id, party_id, property_id)
			values ('${f.soundDeal}', '${f.supply}', '${property}') returning id
		)
		insert into lease_version (id, lease_id, version, document_id, executed_on, created_at, expiration_on)
		select '${leaseVersion}', id, 1, '${document}', '2026-10-01', '2026-10-01', '2027-10-01' from recorded;
		set engine.job = '';
		insert into weekly_review (id, party_id, week_of) values ('${mark}', '${f.harbor}', '${f.week}');
	`);
	const {
		rows: [history],
	} = await db.db.query<{ version: number }>(
		"select id::float8 as version from change where table_name = 'weekly_review' and record = jsonb_build_object('id', $1::uuid)",
		[mark],
	);
	assert.ok(history);
	await nextPartnerRead(db.connectionString, "avery", async (tx) => {
		const week = await readOpportunityWeek(tx, f.avery, f.week, f.at);
		assert.deepEqual(
			week.practices
				.filter(({ id }) => id === f.harbor || id === f.emerald)
				.map(({ id, name, city, specialty, contact, review }) => ({
					id,
					name,
					city,
					specialty,
					contact,
					review,
				})),
			[
				{
					id: f.harbor,
					name: "Pine Lantern Dental Supply",
					city: "Gulf Breeze",
					specialty: "Dental",
					contact: "reachable",
					review: {
						id: mark,
						reviewer: "avery",
						own: true,
						version: history.version,
					},
				},
			],
		);
		const harbor = week.practices.find(({ id }) => id === f.harbor);
		assert.deepEqual(
			harbor?.timing.evidence.map(({ id, kind, on }) => [id, kind, on]),
			[
				[meeting, "conversation", "2026-12-13"],
				[meeting, "conversation", "2026-12-13"],
				[reply, "response", "2026-12-12"],
				["a".repeat(64), "practice_change", "2026-12-09"],
				[f.call, "conversation", "2026-11-20"],
				[`estimate:${f.harbor}`, "estimate", "2026-11-20"],
				[`lease:${leaseVersion}`, "lease", "2026-10-01"],
			],
		);
		const emerald = await readOpportunityProfile(
			tx,
			f.avery,
			f.emerald,
			f.week,
			f.at,
		);
		assert.equal(emerald?.contact, "research");
		assert.deepEqual(
			emerald?.timing.evidence.map(({ id, href }) => [id, href]),
			[
				[meeting, `/leads/${f.emerald}?activity=${meeting}`],
				[`lease:${leaseVersion}`, `/deals?deal=${f.soundDeal}&tab=documents`],
			],
		);
		for (const market of ["Port Example", "Inland Example", "Santa Rosa"]) {
			const coverage = await readOpportunityCoverage(
				tx,
				f.avery,
				f.at,
				market,
				"Optometry",
			);
			assert.ok(
				coverage.known.some(({ id }) => id === f.harbor),
				market,
			);
		}
	});
});

test("weekly practice reads keep buffer work bounded across a populated directory", async (t) => {
	const db = await opportunityDatabase(t);
	await db.db.query(`
		begin;
		set local engine.job = 'old_system';
		create temporary table directory_parties on commit drop as
		select n, md5('directory-person-' || n)::uuid as person_id,
			md5('directory-company-' || (n % 120))::uuid as company_id
		from generate_series(1, 480) n;
		insert into party (id, kind, name, city, county_fips, how_found)
		select person_id, 'person', 'Directory clinician ' || n, 'Pace', '12113', 'referral' from directory_parties
		union all
		select distinct company_id, 'company', 'Directory clinic ' || (n % 120), 'Crestview', '12091', null
		from directory_parties;
		insert into party_role (party_id, role, stage, owner_user_id)
		select person_id, 'lead', 'new', '${f.avery}' from directory_parties;
		insert into party_company (person_id, company_id)
		select person_id, company_id from directory_parties;
		insert into party_specialty (person_id, specialty)
		select person_id, case when n % 2 = 0 then 'dental' else 'optometry' end from directory_parties;
		insert into party_email (party_id, address, label, is_primary)
		select person_id, 'directory-' || n || '@example.test', 'work', true from directory_parties;
		insert into do_not_contact (party_id, reason)
		select company_id, 'Fixture opt-out' from directory_parties where n % 10 = 0 and n <= 120;
		insert into lead_sequence_enrollment (sequence_id, party_id, owner_user_id, recipient_email, status, stopped_at, batch_id)
		select s.id, d.person_id, '${f.avery}', 'directory-' || d.n || '@example.test',
			case when d.n % 25 = 0 then 'stopped_dnc' else 'stopped_reply' end,
			'2026-12-12T15:00Z', '00000000-0000-4000-8000-000000000387'
		from directory_parties d cross join lead_sequence s where d.n % 5 = 0;
		create temporary table directory_calls on commit drop as
		select md5('directory-call-' || n || '-' || day)::uuid as id,
			case when day % 2 = 0 then person_id else company_id end as party_id, day
		from directory_parties cross join generate_series(1, 24) day;
		insert into activity (id, kind, happened_at, reached, summary)
		select id, 'call', '2026-12-12T15:00Z'::timestamptz - day * interval '7 days', day % 3 <> 0,
			'Discussed an upcoming move' from directory_calls;
		insert into activity_about (activity_id, party_id) select id, party_id from directory_calls;
		update activity set summary = 'Discussed a possible move' where id in (
			select id from directory_calls where day % 4 = 0
		);
		set local engine.job = '';
		set local engine.user_id = '${f.avery}';
		insert into weekly_review (party_id, week_of)
		select person_id, '${f.week}'::date - 7 * weeks from directory_parties
		cross join generate_series(0, 11) weeks where n % 3 = 0;
		commit;
		analyze;
	`);
	await nextPartnerRead(db.connectionString, "avery", async (tx) => {
		let directory: CompiledQuery | undefined;
		const traced = tx.withPlugin({
			transformQuery({ node, queryId }) {
				if (!directory) {
					const query = tx.getExecutor().compileQuery(node, queryId);
					if (query.sql.trimStart().startsWith("with ")) directory = query;
				}
				return node;
			},
			transformResult: async ({ result }) => result,
		});
		const week = await readOpportunityWeek(traced, f.avery, f.week, f.at);
		assert.deepEqual(week.unavailable, []);
		assert.equal(
			week.practices.filter(({ name }) => name.startsWith("Directory clinic"))
				.length,
			120,
		);
		assert.ok(directory);
		const {
			rows: [plan],
		} = await tx.executeQuery<{
			"QUERY PLAN": [
				{
					Plan: {
						"Shared Hit Blocks": number;
						"Shared Read Blocks": number;
						"Actual Rows": number;
					};
				},
			];
		}>(
			CompiledQuery.raw(
				`explain (analyze, buffers, timing off, format json) ${directory.sql}`,
				[...directory.parameters],
			),
		);
		assert.ok(plan);
		const root = plan["QUERY PLAN"][0].Plan;
		assert.equal(root["Actual Rows"], 486);
		const blocks = root["Shared Hit Blocks"] + root["Shared Read Blocks"];
		assert.ok(blocks < 25_000, `directory touched ${blocks} shared blocks`);
	});
});
