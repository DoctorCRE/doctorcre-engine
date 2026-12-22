import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";
import { readOntologyCatalog } from "../scripts/ontology-catalog.ts";
import { loadNextSection, withSnapshot } from "../scripts/test-database.ts";
import type { Case, Refusal } from "./next-database.test-support.ts";
import {
	AGENT,
	asJob,
	assertRefusal,
	asUser,
	BROKERAGES,
	CALL,
	CHECK_AT_COMMIT,
	CHECKLIST_IDEA,
	CLAIM,
	CLIENT,
	cancel,
	DAY_7,
	DEAL,
	DOCTOR,
	DRAFT,
	DUPLICATE,
	EDITED,
	EMAIL,
	ENGINE_FROM,
	expected,
	HOME,
	IN_MARKET,
	IN_REACH,
	IN_STATE,
	INSTAGRAM,
	id,
	insert,
	LEAD,
	LENDER_DEAL,
	LENDERS,
	LINKEDIN,
	MISSING,
	NOT_MEASURED,
	NOTE,
	newIntroduction,
	newLeadDraft,
	newPost,
	newReading,
	newReview,
	noResponse,
	notGranted,
	OLD,
	OPEN,
	OUTSIDE,
	PHOTO,
	POST_ROWS,
	PROPERTY,
	post,
	RENT_IDEA,
	registerNextDatabaseHooks,
	STAT_CARD,
	STATEWIDE,
	TEAMMATE,
	USER,
	USERS,
	unstamped,
	VENDOR,
	X,
} from "./next-database.test-support.ts";
import {
	applyReceiptUndoMigration,
	beforeBrokerageSplits,
	copyTest,
	readSchema,
} from "./test-copy.ts";

const { db, connect, rolledBack, assertOwnerRefusals, compared } =
	registerNextDatabaseHooks();

const CLOSED_DEAL = id(650);

const DEAD_DEAL = id(651);

const MOVE = id(730);

const newLeadMove = (row: Record<string, string | null> = {}) =>
	insert("lead_stage_move", {
		id: MOVE,
		party_id: LEAD,
		from_stage: "nurture",
		to_stage: "opportunity",
		activity_id: CALL,
		evidence_ref: "example:held-call",
		strength: "weak",
		...row,
	});

const CANDIDATE = id(750);

const newCandidate = (row: Record<string, string | null> = {}) =>
	insert("candidate", {
		id: CANDIDATE,
		source: "example_sweep",
		source_key: "example-1",
		source_row: JSON.stringify({
			license: "example-1",
			email: "example@example.com",
		}),
		name: "Example Candidate",
		qualification: "Example lease window",
		...row,
	});

test("an agent working for a user edits and cancels a post as that user's", () =>
	assert.doesNotReject(
		rolledBack(() =>
			db.query(`${asJob("agent", TEAMMATE)}; ${EDITED}; ${cancel(OPEN)};
			${newReview({ outcome: "cancelled" })}`),
		),
	));

test("a property falls in a territory by a whole state, a named market or a distance from its base", async () => {
	const { rows } = await db.query(
		"select property_id, territory_id from property_territory where property_id = any($1) order by property_id",
		[[PROPERTY, IN_STATE, IN_MARKET, IN_REACH, OUTSIDE]],
	);
	assert.deepEqual(rows, [
		{ property_id: IN_STATE, territory_id: STATEWIDE },
		{ property_id: IN_MARKET, territory_id: HOME },
		{ property_id: IN_REACH, territory_id: HOME },
	]);
});

test("a distance is miles along the earth's surface", async () => {
	const { rows } = await db.query(
		`select round(miles_between(10, -150, 11, -150)::numeric, 1) as north,
			round(miles_between(60, 0, 60, 1)::numeric, 1) as east_at_60,
			round(miles_between(8, 0, -8, 180)::numeric) as half_way_round`,
	);
	assert.deepEqual(rows, [
		{ north: "69.1", east_at_60: "34.5", half_way_round: "12437" },
	]);
});

test("who serves a property today, while a vendor that left keeps its history", async () => {
	const { rows } = await db.query(
		`select t.property_id, s.party_id, s.ended_on is null as today
		from property_territory t join party_territory s using (territory_id)
		where t.property_id = any($1) order by t.property_id, s.party_id`,
		[[IN_STATE, IN_MARKET]],
	);
	assert.deepEqual(rows, [
		{ property_id: IN_STATE, party_id: VENDOR, today: true },
		{ property_id: IN_MARKET, party_id: USER, today: true },
		{ property_id: IN_MARKET, party_id: VENDOR, today: false },
	]);
});

test("a vendor's track record counts the deals it worked and the deals its introductions led to", () =>
	rolledBack(async () => {
		await db.query(`insert into phase values ('closed', 'Closed');
			insert into deal (id, name, owner_user_id) values
				('${CLOSED_DEAL}', 'Example Closed Deal', '${USER}'), ('${DEAD_DEAL}', 'Example Dead Deal', '${USER}');
			insert into deal_phase_change values
				('${CLOSED_DEAL}', '2026-04-01T15:00:00+00:00', 'negotiation', null),
				('${CLOSED_DEAL}', '2026-05-01T15:00:00+00:00', 'closed', null),
				('${DEAD_DEAL}', '2026-04-01T15:00:00+00:00', 'dead', 'Example: the client stayed put');
			insert into party_role (party_id, role) values ('${LENDERS[0]}', 'vendor'), ('${VENDOR}', 'client');
			insert into deal_party values
				('${DEAL}', '${VENDOR}', 'title'), ('${CLOSED_DEAL}', '${VENDOR}', 'title'), ('${CLOSED_DEAL}', '${VENDOR}', 'lender'),
				('${DEAD_DEAL}', '${VENDOR}', 'vendor'), ('${LENDER_DEAL}', '${VENDOR}', 'client'),
				('${LENDER_DEAL}', '${LENDERS[1]}', 'lender');
			${newIntroduction({ made_by: "vendor", introduced_by_user_id: null, deal_id: DEAL })}; ${newIntroduction({ deal_id: DEAD_DEAL })};
			${newIntroduction({ deal_id: CLOSED_DEAL, introduced_party_id: AGENT })}; ${newIntroduction({})}`);
		const { rows } = await db.query(
			"select * from vendor_track_record order by party_id",
		);
		assert.deepEqual(rows, [
			{
				party_id: LENDERS[0],
				deals_worked: "0",
				deals_closed: "0",
				deals_dead: "0",
				deals_it_introduced: "0",
				deals_we_introduced: "0",
			},
			{
				party_id: VENDOR,
				deals_worked: "3",
				deals_closed: "1",
				deals_dead: "1",
				deals_it_introduced: "1",
				deals_we_introduced: "2",
			},
		]);
	}));

test("the engine claims a scheduled post, then publishes it", () =>
	assert.doesNotReject(
		rolledBack(() =>
			db.query(`${CLAIM}; update post set status = 'published', platform_post_id = 'example-8',
			published_at = now() where id = '${post(8)}'`),
		),
	));

test("a user's edit and cancel are reviewed before review closes, and an untouched post gets no response", () =>
	assert.doesNotReject(
		rolledBack(() =>
			db.query(`${EDITED}; ${cancel(OPEN)}; ${newReview({ outcome: "cancelled" })};
			${noResponse()}`),
		),
	));

test("a review holds its post until it is saved", async () => {
	const [user, job] = [await connect(), await connect()];
	try {
		await user.query(`begin; ${EDITED}`);
		await job.query("begin; set local lock_timeout = '100ms'");
		await assert.rejects(
			job.query("select from post where id = $1 for no key update", [OPEN]),
			{ code: "55P03" },
		);
	} finally {
		for (const client of [user, job]) {
			await client.query("rollback");
			await client.end();
		}
	}
});

test("an account's engine_publishes_from waits while the engine claims one of its posts", async () => {
	const [engine, owner] = [await connect(), await connect("none")];
	try {
		await engine.query(`begin; ${CLAIM}`);
		await owner.query("begin; set local lock_timeout = '100ms'");
		await assert.rejects(
			owner.query(
				"update social_account set engine_publishes_from = null where id = $1",
				[LINKEDIN],
			),
			{ code: "55P03" },
		);
	} finally {
		for (const client of [engine, owner]) {
			await client.query("rollback");
			await client.end();
		}
	}
});

test("a Blotato save holds the account even before it cuts over", async () => {
	const [engine, owner] = [await connect(), await connect("none")];
	try {
		await engine.query(
			`begin; ${newPost({ social_account_id: X, platform: "x", external_publisher: "blotato" })}`,
		);
		await assert.rejects(
			owner.query(
				"select from social_account where id = $1 for no key update nowait",
				[X],
			),
			{ code: "55P03" },
		);
	} finally {
		await engine.query("rollback");
		await engine.end();
		await owner.end();
	}
});

test("posts compare at day 7, best and worst per account", async () => {
	const ranked = (
		n: number,
		idea: string,
		template: string,
		rate: number,
		age = 168,
	) => ({
		id: post(n),
		published_at: `${POST_ROWS[n - 1]?.[4]}T15:00:00+00:00`,
		idea_id: idea,
		design_template_id: template,
		engagement_per_view: rate,
		reading_age_hours: age,
	});
	const account = (
		id: string,
		platform: string,
		handle: string,
		...posts: ReturnType<typeof ranked>[]
	) => ({
		id,
		platform,
		owner_party_id: USER,
		handle,
		platform_account_id: id === LINKEDIN ? "example-person-1" : null,
		engine_publishes_from: id === LINKEDIN ? ENGINE_FROM : null,
		posts: posts.length,
		best: posts[0],
		worst: posts.at(-1),
	});
	const { rows } = await db.query("select posts_at_day_7($1) as read", [DAY_7]);
	const checklistOnStatCard = ranked(4, CHECKLIST_IDEA, STAT_CARD, 0.04, 160);
	assert.deepEqual(unstamped(rows[0].read), {
		accounts: [
			account(
				INSTAGRAM,
				"instagram",
				"jordan.example",
				ranked(9, CHECKLIST_IDEA, PHOTO, 0.09),
			),
			account(
				LINKEDIN,
				"linkedin",
				"jordan-example",
				ranked(2, CHECKLIST_IDEA, PHOTO, 0.07),
				ranked(1, RENT_IDEA, STAT_CARD, 0.05),
			),
			account(X, "x", "jordanexample", checklistOnStatCard),
		],
	});
});

test("at one instant, a measured reading wins over one that was not measured", () =>
	rolledBack(async () => {
		await db.query(
			newReading({
				...NOT_MEASURED,
				post_id: post(2),
				taken_at: "2026-06-10T15:00:00+00:00",
				source: "another_source",
			}),
		);
		assert.deepEqual((await compared())[1], ["linkedin", 2, post(2), post(1)]);
	}));

test("a metric added later is asked only of posts published since", async () => {
	const owner = await connect("none");
	try {
		await owner.query("begin");
		await owner.query(`insert into platform_metric (platform, metric) values ('x', 'saves');
			insert into platform_metric values ('linkedin', 'saves', '2026-06-02T00:00:00+00:00')`);
		assert.deepEqual(await compared(owner), [
			["instagram", 1, post(9), post(9)],
			["linkedin", 1, post(1), post(1)],
			["x", 1, post(4), post(4)],
		]);
	} finally {
		await owner.query("rollback");
		await owner.end();
	}
});

test("day 7 is 168 hours after publishing, even across a clock change", () =>
	rolledBack(async () => {
		await db.query("set local time zone 'America/Chicago'");
		await db.query(
			`insert into post (id, social_account_id, platform, format, scheduled_at, status, platform_post_id, published_at)
			values ($1, $2, 'x', 'text', $3, 'published', 'example-clock', $3)`,
			[post(11), X, "2026-10-29T15:00:00+00:00"],
		);
		await db.query(
			`insert into measurement (post_id, platform, metric, taken_at, source, value)
			select $1, 'x', metric, $2, 'example_source', value
			from unnest(array['views', 'reactions', 'comments', 'shares'], array[100, 10, 0, 0]) as r (metric, value)`,
			[post(11), "2026-11-05T15:00:00+00:00"],
		);
		const { rows } = await db.query("select posts_at_day_7($1) as read", [
			"2026-11-05T15:00:00+00:00",
		]);
		const x = rows[0].read.accounts.find(
			(account: { platform: string }) => account.platform === "x",
		);
		assert.equal(x.best.id, post(11));
	}));

for (const [label, sql, refusal] of [
	[
		"initial archive bypass",
		`insert into party_role (party_id, role, stage) values ('${DOCTOR}', 'lead', 'archived')`,
		"lead_stage_needs_evidence",
	],
	[
		"blank archive reason",
		newLeadMove({ to_stage: "archived", reason: " " }),
		"lead_stage_move_reason_check",
	],
	[
		"nonlead evidence",
		`insert into activity_about (activity_id, party_id) values ('${CALL}', '${DOCTOR}'); ${newLeadMove({ party_id: DOCTOR })}; ${CHECK_AT_COMMIT}`,
		"lead_stage_move_current_stage",
	],
	[
		"blank evidence",
		newLeadMove({ evidence_ref: " " }),
		"lead_stage_move_evidence_ref_check",
	],
	[
		"missing activity",
		newLeadMove({ activity_id: MISSING }),
		"lead_stage_move_activity_id_fkey",
	],
	[
		"wrong role's stage",
		newLeadMove({ to_stage: "unknown" }),
		"lead_stage_move_role_to_stage_fkey",
	],
	[
		"no stage change",
		newLeadMove({ to_stage: "nurture" }),
		"lead_stage_move_changes_stage",
	],
	[
		"archive without reason",
		newLeadMove({ to_stage: "archived" }),
		"lead_stage_move_archive_reason",
	],
	[
		"weak job evidence",
		`${asJob("agent", USER)}; ${newLeadMove({})}`,
		"lead_stage_move_needs_user",
	],
	[
		"job archive",
		`${asJob("agent", USER)}; ${newLeadMove({ strength: "strong", to_stage: "archived", reason: "Example retired" })}`,
		"lead_stage_move_needs_user",
	],
	[
		"job skips funnel",
		`${asJob("lead_stage")}; ${newLeadMove({ strength: "strong" })}`,
		"lead_stage_move_job_funnel",
	],
	[
		"stale proposal",
		newLeadMove({ from_stage: "new" }),
		"lead_stage_move_current_stage",
	],
	[
		"job bypass",
		`${asJob("lead_stage")}; update party_role set stage = 'engaged' where party_id = '${LEAD}'`,
		"lead_stage_needs_evidence",
	],
	[
		"archive bypass",
		`update party_role set stage = 'archived' where party_id = '${LEAD}'`,
		"lead_stage_needs_evidence",
	],
	[
		"rewrite evidence",
		"update lead_stage_move set evidence_ref = 'replacement'",
		notGranted("lead_stage_move"),
	],
	[
		"remove evidence",
		"delete from lead_stage_move",
		notGranted("lead_stage_move"),
	],
] satisfies [string, string, Refusal][]) {
	test(`lead stage evidence refuses ${label}`, () =>
		rolledBack(async () => {
			await assert.rejects(db.query(sql), expected(refusal));
		}));
}

test("stage evidence stays with the survivor when two leads merge", () =>
	rolledBack(async () => {
		await db.query(`${newLeadMove({})};
		insert into party (id, kind, name, how_found) values ('${OLD}', 'person', 'Example Survivor', 'public_records');
		insert into party_role (party_id, role, stage) values ('${OLD}', 'lead', 'new');
		${asJob("agent", USER)}; select merge_party('${LEAD}', '${OLD}'); ${CHECK_AT_COMMIT}`);
		assert.equal(
			(
				await db.query(
					`select party_id from lead_stage_move where id = '${MOVE}'`,
				)
			).rows[0].party_id,
			OLD,
		);
	}));

for (const [from, to] of [
	["new", "qualified"],
	["qualified", "outreach_active"],
	["outreach_active", "engaged"],
	["engaged", "nurture"],
	["engaged", "opportunity"],
] satisfies [string, string][]) {
	test(`strong evidence applies ${from} to ${to}`, () =>
		rolledBack(async () => {
			await db.query(
				`update party_role set stage = '${from}' where party_id = '${LEAD}';`,
			);
			await db.query(
				`${asJob("lead_stage")}; ${newLeadMove({
					id: id(732),
					activity_id: NOTE,
					from_stage: from,
					to_stage: to,
					strength: "strong",
				})}`,
			);
			assert.equal(
				(
					await db.query(
						`select stage from party_role where party_id = '${LEAD}'`,
					)
				).rows[0].stage,
				to,
			);
		}));
}

for (const [label, sql, refusal] of [
	[
		"duplicate proposal",
		`${newLeadMove()}; ${newLeadMove({ id: id(734) })}`,
		"lead_stage_move_party_id_from_stage_to_stage_activity_id_key",
	],
	[
		"missing evidence",
		newLeadMove({ activity_id: null, evidence_ref: null }),
		"lead_stage_move_has_evidence",
	],
	[
		"unrelated activity",
		`${newLeadMove({ activity_id: EMAIL })}; ${CHECK_AT_COMMIT}`,
		"lead_stage_move_activity_id_party_id_fkey",
	],
	[
		"unlink evidence",
		`${newLeadMove()}; delete from activity_about where activity_id = '${CALL}' and party_id = '${LEAD}'; ${CHECK_AT_COMMIT}`,
		"lead_stage_move_activity_id_party_id_fkey",
	],
] satisfies [string, string, Refusal][]) {
	test(`lead stage evidence refuses ${label}`, () =>
		rolledBack(async () => {
			await assert.rejects(db.query(sql), expected(refusal));
		}));
}

test("an agent working for a user corrects an ordinary stage, and a user archives without inventing an activity", () =>
	rolledBack(async () => {
		await db.query(`${asJob("agent", USER)}; update party_role set stage = 'new' where party_id = '${LEAD}';
		${asUser(USER)}; ${newLeadMove({ from_stage: "new", to_stage: "archived", activity_id: null, evidence_ref: null, reason: "Example retired" })}; ${CHECK_AT_COMMIT}`);
		assert.equal(
			(
				await db.query(
					`select stage from party_role where party_id = '${LEAD}'`,
				)
			).rows[0].stage,
			"archived",
		);
	}));

test("a merge collapses matching applied evidence and retains the removed row in change history", () =>
	rolledBack(async () => {
		await db.query(`insert into party (id, kind, name, how_found) values ('${OLD}', 'person', 'Example Duplicate', 'public_records');
		insert into party_role (party_id, role, stage) values ('${OLD}', 'lead', 'nurture');
		insert into activity_about (activity_id, party_id) values ('${CALL}', '${OLD}');
		${newLeadMove()}; ${newLeadMove({ id: id(735), party_id: OLD })};
		select merge_party('${OLD}', '${LEAD}'); ${CHECK_AT_COMMIT}`);
		assert.equal(
			(await db.query("select count(*) from lead_stage_move")).rows[0].count,
			"1",
		);
		assert.equal(
			(
				await db.query(
					`select count(*) from change where table_name = 'lead_stage_move' and action = 'delete'`,
				)
			).rows[0].count,
			"1",
		);
	}));

test("competing stage evidence holds the lead until the first move completes", async () => {
	const first = await connect(),
		second = await connect();
	try {
		await first.query(`begin; ${newLeadMove({})}`);
		await second.query("begin; set local lock_timeout = '100ms'");
		await assert.rejects(
			second.query(newLeadMove({ id: id(736), activity_id: NOTE })),
			{ code: "55P03" },
		);
	} finally {
		for (const connection of [first, second]) {
			await connection.query("rollback");
			await connection.end();
		}
	}
});

for (const [sql, refusal] of [
	[
		"update party_role set lane = 'unknown' where role = 'lead'",
		"party_role_lane_fkey",
	],
	[
		"update party_role set lane = 'renewal_radar' where role = 'vendor'",
		"party_role_working_details_on_lead",
	],
	[
		"update party_role set estimated_lease_on = '2030-01-01' where role = 'lead'",
		"party_role_lease_estimate_has_source",
	],
	[
		"update party_role set lease_estimate_source = 'Example feed' where role = 'lead'",
		"party_role_lease_estimate_has_source",
	],
	[
		"update party_role set estimated_lease_on = '2030-01-01', lease_estimate_source = ' ' where role = 'lead'",
		"party_role_lease_estimate_source_check",
	],
	[
		"update party_role set estimated_lease_on = '2030-01-01', lease_estimate_source = 'Example feed', lease_estimate_confidence = 'certain' where role = 'lead'",
		"party_role_lease_estimate_confidence_check",
	],
	[
		"update party_role set lease_estimate_confidence = 'high' where role = 'lead'",
		"party_role_lease_confidence_has_estimate",
	],
	[
		"update party_role set segment = ' ' where role = 'lead'",
		"party_role_segment_check",
	],
	[
		"update party_role set segment = 'Example segment' where role = 'vendor'",
		"party_role_working_details_on_lead",
	],
	[
		`update party set how_found_detail = ' ' where id = '${LEAD}'`,
		"party_how_found_detail_check",
	],
	[
		`update party set how_found_detail = 'Example referral' where id = '${AGENT}'`,
		"party_how_found_detail_has_source",
	],
] satisfies Case[]) {
	test(`lead working details refuse ${refusal}: ${sql}`, () =>
		rolledBack(async () => {
			await assert.rejects(db.query(sql), expected(refusal));
		}));
}

test("lead working details keep sourced dates together when leads merge", () =>
	rolledBack(async () => {
		await db.query(`update party_role set lane = 'renewal_radar', segment = 'Example segment',
		estimated_lease_on = '2030-01-01', lease_estimate_source = 'Example feed', lease_estimate_confidence = 'high'
		where party_id = '${LEAD}';
		update party set how_found_detail = 'Example public filing' where id = '${LEAD}';
		insert into party (id, kind, name, how_found) values ('${OLD}', 'person', 'Example Lead', 'public_records');
		insert into party_role (party_id, role, stage) values ('${OLD}', 'lead', 'new');
		select merge_party('${LEAD}', '${OLD}'); ${CHECK_AT_COMMIT}`);
		const read = async () =>
			(
				await db.query(`select lane, segment, estimated_lease_on::text as date,
		lease_estimate_source as source, lease_estimate_confidence as confidence, how_found_detail
		from party_role join party on id = party_id where party_id = '${OLD}'`)
			).rows;
		const expected = [
			{
				lane: "renewal_radar",
				segment: "Example segment",
				date: "2030-01-01",
				source: "Example feed",
				confidence: "high",
				how_found_detail: "Example public filing",
			},
		];
		assert.deepEqual(await read(), expected);
		await db.query(`insert into party (id, kind, name, how_found, how_found_detail) values ('${DUPLICATE}', 'person', 'Example Other', 'vendor', 'Different source');
		insert into party_role (party_id, role, stage, lane, estimated_lease_on, lease_estimate_source, lease_estimate_confidence)
		values ('${DUPLICATE}', 'lead', 'engaged', 'new_entity', '2040-01-01', 'Other feed', 'low');
		select merge_party('${DUPLICATE}', '${OLD}'); ${CHECK_AT_COMMIT}`);
		assert.deepEqual(await read(), expected);
	}));

for (const source of ["public_records", "vendor"]) {
	test(`a merge never borrows confidence and fills attribution detail only from matching ${source}`, () =>
		rolledBack(async () => {
			await db.query(`update party_role set estimated_lease_on = '2030-01-01', lease_estimate_source = 'Survivor feed'
			where party_id = '${LEAD}';
			insert into party (id, kind, name, how_found, how_found_detail) values ('${OLD}', 'person', 'Example Other', '${source}', 'Duplicate detail');
			insert into party_role (party_id, role, stage, estimated_lease_on, lease_estimate_source, lease_estimate_confidence)
			values ('${OLD}', 'lead', 'new', '2040-01-01', 'Duplicate feed', 'high');
			select merge_party('${OLD}', '${LEAD}'); ${CHECK_AT_COMMIT}`);
			assert.deepEqual(
				(
					await db.query(`select estimated_lease_on::text as date, lease_estimate_source as source,
			lease_estimate_confidence as confidence, how_found_detail as detail from party_role
			join party on id = party_id where party_id = '${LEAD}'`)
				).rows,
				[
					{
						date: "2030-01-01",
						source: "Survivor feed",
						confidence: null,
						detail: source === "public_records" ? "Duplicate detail" : null,
					},
				],
			);
		}));
}

for (const [label, sql, refusal] of [
	[
		"a new draft that skips the human send",
		newLeadDraft({ requires_human_send: "false" }),
		notGranted("lead_contact_draft"),
	],
	[
		"a new draft marked dispatchable",
		newLeadDraft({ dispatchable: "true" }),
		notGranted("lead_contact_draft"),
	],
	[
		"a new draft marked approved",
		newLeadDraft({ approved: "true" }),
		notGranted("lead_contact_draft"),
	],
	[
		"a blank subject",
		newLeadDraft({ subject: " " }),
		"lead_contact_draft_subject_check",
	],
	[
		"a blank body",
		newLeadDraft({ body: " " }),
		"lead_contact_draft_body_check",
	],
	[
		"a blank time zone",
		newLeadDraft({ time_zone: " " }),
		"lead_contact_draft_time_zone_check",
	],
	[
		"an owner who is not a user",
		newLeadDraft({ owner_user_id: CLIENT }),
		"lead_contact_draft_owner_user_id_fkey",
	],
	[
		"a party that is not a lead",
		`${newLeadDraft({ party_id: DOCTOR })}; ${CHECK_AT_COMMIT}`,
		"lead_contact_draft_party_id_role_fkey",
	],
	[
		"a second draft for the same lead",
		`${newLeadDraft()}; ${newLeadDraft({ id: id(741) })}`,
		"lead_contact_draft_party_id_key",
	],
	[
		"approval by an agent job",
		`${newLeadDraft()}; update party_role set stage = 'qualified' where party_id = '${LEAD}'; ${asJob("agent")}; update lead_contact_draft set approved = true`,
		"lead_contact_draft_user_approves",
	],
	[
		"marking a saved draft dispatchable",
		"update lead_contact_draft set dispatchable = true",
		notGranted("lead_contact_draft"),
	],
	[
		"changing a draft's revision",
		"update lead_contact_draft set revision = 5",
		notGranted("lead_contact_draft"),
	],
] satisfies [string, string, Refusal][]) {
	test(`outreach draft refuses ${label}`, () =>
		rolledBack(async () => {
			await assert.rejects(db.query(sql), expected(refusal));
		}));
}

for (const [field, value] of [
	["body", "Example revised contact"],
	["subject", "Example revised subject"],
	["owner_user_id", TEAMMATE],
	["scheduled_for", "2031-01-01T12:00:00Z"],
	["time_zone", "America/Chicago"],
] satisfies [string, string][]) {
	test(`editing outreach draft ${field} clears approval and increments its revision`, () =>
		rolledBack(async () => {
			await db.query(`update party_role set stage = 'qualified' where party_id = '${LEAD}'; ${asJob("agent", USER)}; ${newLeadDraft()}; update lead_contact_draft set approved = true;
		update lead_contact_draft set ${field} = '${value}', approved = true`);
			assert.deepEqual(
				(
					await db.query(
						"select approved, revision, requires_human_send, dispatchable from lead_contact_draft",
					)
				).rows,
				[
					{
						approved: false,
						revision: 2,
						requires_human_send: true,
						dispatchable: false,
					},
				],
			);
			await db.query(
				`${asUser(USER)}; update lead_contact_draft set approved = true where revision = 2`,
			);
			assert.equal(
				(await db.query("select approved from lead_contact_draft")).rows[0]
					.approved,
				true,
			);
		}));
}

test("a merge keeps the survivor's draft and retains the other in change history", () =>
	rolledBack(async () => {
		await db.query(`${newLeadDraft()};
		insert into party (id, kind, name, how_found) values ('${OLD}', 'person', 'Example Other', 'public_records');
		insert into party_role (party_id, role, stage) values ('${OLD}', 'lead', 'new');
		${newLeadDraft({ id: id(741), party_id: OLD, body: "Example other draft" })};
		select merge_party('${OLD}', '${LEAD}'); ${CHECK_AT_COMMIT}`);
		assert.deepEqual(
			(await db.query("select id, body from lead_contact_draft")).rows,
			[{ id: DRAFT, body: "Example first contact" }],
		);
		assert.equal(
			(
				await db.query(
					"select count(*) from change where table_name = 'lead_contact_draft' and action = 'delete'",
				)
			).rows[0].count,
			"1",
		);
	}));

test("a lone approved draft moves with its lead without losing approval or revision", () =>
	rolledBack(async () => {
		await db.query(`insert into party (id, kind, name, how_found) values ('${OLD}', 'person', 'Example Other', 'public_records');
		insert into party_role (party_id, role, stage) values ('${OLD}', 'lead', 'qualified');
		${newLeadDraft({ party_id: OLD })}; update lead_contact_draft set approved = true;
		${asJob("agent", USER)}; select merge_party('${OLD}', '${LEAD}'); ${CHECK_AT_COMMIT}`);
		assert.deepEqual(
			(
				await db.query(
					"select party_id, approved, revision from lead_contact_draft",
				)
			).rows,
			[{ party_id: LEAD, approved: true, revision: 1 }],
		);
	}));

for (const [label, sql, refusal] of [
	[
		"do not contact",
		`${newLeadDraft()}; update party_role set stage = 'qualified' where party_id = '${LEAD}'; insert into do_not_contact (party_id, reason) values ('${LEAD}', 'Example asked to stop'); update lead_contact_draft set approved = true`,
		"lead_contact_draft_contactable",
	],
	[
		"unqualified lead",
		`${newLeadDraft()}; update lead_contact_draft set approved = true`,
		"lead_contact_draft_contactable",
	],
	[
		"unattended edit",
		`${newLeadDraft()}; update party_role set stage = 'qualified' where party_id = '${LEAD}'; ${asJob("agent")}; update lead_contact_draft set body = 'Example changed'`,
		"lead_contact_draft_user_approves",
	],
] satisfies [string, string, Refusal][]) {
	test(`outreach draft refuses ${label}`, () =>
		rolledBack(async () => {
			await assert.rejects(db.query(sql), expected(refusal));
		}));
}

test("an expired contact pause permits a qualified lead's outreach approval", () =>
	rolledBack(async () => {
		await db.query(`${newLeadDraft()}; update party_role set stage = 'qualified' where party_id = '${LEAD}';
		insert into do_not_contact (party_id, reason, until_date) values ('${LEAD}', 'Example pause', current_date - 1);
		update lead_contact_draft set approved = true`);
		assert.equal(
			(await db.query("select approved from lead_contact_draft")).rows[0]
				.approved,
			true,
		);
	}));

for (const [label, sql, refusal] of [
	[
		"duplicate sweep row",
		`${newCandidate()}; ${newCandidate({ id: id(751) })}`,
		"candidate_source_source_key_key",
	],
	["blank source", newCandidate({ source: " " }), "candidate_source_check"],
	[
		"padded key",
		newCandidate({ source_key: " example-1 " }),
		"candidate_source_key_check",
	],
	[
		"nonobject context",
		newCandidate({ source_row: "[]" }),
		"candidate_source_row_check",
	],
	["blank name", newCandidate({ name: " " }), "candidate_name_check"],
	[
		"blank qualification",
		newCandidate({ qualification: " " }),
		"candidate_qualification_check",
	],
	[
		"estimate without source",
		newCandidate({ estimated_lease_on: "2030-01-01" }),
		"candidate_estimate_has_source",
	],
	[
		"source without estimate",
		newCandidate({ lease_estimate_source: "Example feed" }),
		"candidate_estimate_has_source",
	],
	[
		"blank estimate source",
		newCandidate({
			estimated_lease_on: "2030-01-01",
			lease_estimate_source: " ",
		}),
		"candidate_lease_estimate_source_check",
	],
	[
		"promotion without lead",
		newCandidate({ status: "promoted" }),
		"candidate_promoted_has_lead",
	],
	[
		"unreviewed linked to party",
		newCandidate({ promoted_party_id: LEAD }),
		"candidate_promoted_has_lead",
	],
	[
		"promoted nonlead",
		`${newCandidate({ status: "promoted", promoted_party_id: DOCTOR })}; ${CHECK_AT_COMMIT}`,
		"candidate_promoted_party_id_lead_role_fkey",
	],
	[
		"decline without reason",
		newCandidate({ status: "declined" }),
		"candidate_rejection_has_reason",
	],
	[
		"blank reason",
		newCandidate({ status: "suppressed", reason: " " }),
		"candidate_reason_check",
	],
	[
		"unattended promotion",
		`${asJob("candidate_sweep")}; ${newCandidate({ status: "promoted", promoted_party_id: LEAD })}`,
		"candidate_user_decides",
	],
	[
		"unattended decline",
		`${asJob("candidate_sweep")}; ${newCandidate({ status: "declined", reason: "Example not a fit" })}`,
		"candidate_user_decides",
	],
	[
		"suppressed promotion",
		`${newCandidate({ status: "suppressed", reason: "Example duplicate" })}; update candidate set status = 'promoted', reason = null, promoted_party_id = '${LEAD}'`,
		"candidate_unreviewed_promotes",
	],
	[
		"reopen declined",
		`${newCandidate({ status: "declined", reason: "Example not a fit" })}; update candidate set status = 'unreviewed', reason = null`,
		"candidate_decision_final",
	],
	[
		"reopen promoted",
		`${newCandidate({ status: "promoted", promoted_party_id: LEAD })}; update candidate set status = 'unreviewed', promoted_party_id = null`,
		"candidate_decision_final",
	],
	[
		"rewrite provenance",
		"update candidate set source = 'replacement'",
		notGranted("candidate"),
	],
	["remove candidate", "delete from candidate", notGranted("candidate")],
] satisfies [string, string, Refusal][]) {
	test(`candidate refuses ${label}`, () =>
		rolledBack(async () => {
			await assert.rejects(db.query(sql), expected(refusal));
		}));
}

test("a sweep adds no party; a user promotes a candidate to a lead and its source context stays", () =>
	rolledBack(async () => {
		const before = (await db.query("select count(*) from party")).rows[0].count;
		await db.query(
			`${asJob("candidate_sweep")}; ${newCandidate({ estimated_lease_on: "2030-01-01", lease_estimate_source: "Example feed" })}`,
		);
		assert.equal(
			(await db.query("select count(*) from party")).rows[0].count,
			before,
		);
		await db.query(
			`${asUser(USER)}; update candidate set status = 'promoted', promoted_party_id = '${LEAD}'`,
		);
		assert.deepEqual(
			(
				await db.query(
					"select status, promoted_party_id, source_row, estimated_lease_on::text as estimate, lease_estimate_source from candidate",
				)
			).rows,
			[
				{
					status: "promoted",
					promoted_party_id: LEAD,
					source_row: { license: "example-1", email: "example@example.com" },
					estimate: "2030-01-01",
					lease_estimate_source: "Example feed",
				},
			],
		);
	}));

test("suppression waits for a user to reopen before promotion", () =>
	rolledBack(async () => {
		await db.query(`${asJob("candidate_sweep")}; ${newCandidate({ status: "suppressed", reason: "Example possible duplicate" })};
		${asUser(USER)}; update candidate set status = 'unreviewed', reason = null;
		update candidate set status = 'promoted', promoted_party_id = '${LEAD}'; ${CHECK_AT_COMMIT}`);
		assert.equal(
			(await db.query("select status from candidate")).rows[0].status,
			"promoted",
		);
	}));

test("a promoted candidate can only follow its party through a merge", () =>
	rolledBack(async () => {
		await db.query(
			`${newCandidate({ status: "promoted", promoted_party_id: LEAD })}; savepoint promotion`,
		);
		await assert.rejects(
			db.query(`update candidate set promoted_party_id = '${CLIENT}'`),
			expected("candidate_promotion_stays"),
		);
		await db.query(`rollback to promotion;
		insert into party (id, kind, name, how_found) values ('${OLD}', 'person', 'Example Survivor', 'public_records');
		insert into party_role (party_id, role, stage) values ('${OLD}', 'lead', 'new');
		${asJob("agent", USER)}; select merge_party('${LEAD}', '${OLD}'); ${CHECK_AT_COMMIT}`);
		assert.equal(
			(await db.query("select promoted_party_id from candidate")).rows[0]
				.promoted_party_id,
			OLD,
		);
	}));

for (const [label, sql, refusal] of [
	[
		"job reopening suppression",
		`${newCandidate({ status: "suppressed", reason: "Example duplicate" })}; ${asJob("candidate_sweep")}; update candidate set status = 'unreviewed', reason = null`,
		"candidate_user_decides",
	],
	[
		"rewriting decline reason",
		`${newCandidate({ status: "declined", reason: "Example not a fit" })}; ${asJob("candidate_sweep")}; update candidate set reason = 'Example replacement'`,
		"candidate_decision_final",
	],
] satisfies [string, string, Refusal][]) {
	test(`candidate refuses ${label}`, () =>
		rolledBack(async () => {
			await assert.rejects(db.query(sql), expected(refusal));
		}));
}

for (const fields of [
	"source_row = '{}'",
	"name = 'Example replacement'",
	"qualification = 'Example new basis'",
	"estimated_lease_on = '2031-01-01', lease_estimate_source = 'Example new feed'",
]) {
	test(`a decided candidate refuses refreshed ${fields}`, () =>
		rolledBack(async () => {
			await db.query(
				newCandidate({ status: "promoted", promoted_party_id: LEAD }),
			);
			await assert.rejects(
				db.query(`update candidate set ${fields}`),
				expected("candidate_refresh_unreviewed"),
			);
		}));
}

test("a repeated sweep refreshes an unreviewed candidate and history keeps the earlier source facts", () =>
	rolledBack(async () => {
		await db.query(`${asJob("candidate_sweep")}; ${newCandidate()};
		${newCandidate({ id: id(751), name: "Example refreshed", source_row: JSON.stringify({ reading: 2 }), estimated_lease_on: "2031-01-01", lease_estimate_source: "Example new feed" })}
		on conflict (source, source_key) do update set name = excluded.name, source_row = excluded.source_row,
			estimated_lease_on = excluded.estimated_lease_on, lease_estimate_source = excluded.lease_estimate_source`);
		assert.deepEqual(
			(
				await db.query(
					"select name, source_row, estimated_lease_on::text as estimate from candidate",
				)
			).rows,
			[
				{
					name: "Example refreshed",
					source_row: { reading: 2 },
					estimate: "2031-01-01",
				},
			],
		);
		assert.deepEqual(
			(
				await db.query(
					"select old_value -> 'source_row' as source from change where table_name = 'candidate' and action = 'update'",
				)
			).rows,
			[{ source: { license: "example-1", email: "example@example.com" } }],
		);
	}));

test("an agent acting for a user can promote a reviewed candidate", () =>
	rolledBack(async () => {
		await db.query(
			`${newCandidate()}; ${asJob("agent", USER)}; update candidate set status = 'promoted', promoted_party_id = '${LEAD}'`,
		);
		assert.deepEqual(
			(
				await db.query(
					"select status, changed_by_job, changed_for_user_id from candidate",
				)
			).rows,
			[
				{
					status: "promoted",
					changed_by_job: "agent",
					changed_for_user_id: USER,
				},
			],
		);
	}));

const payment = (row: Record<string, string | number>) =>
	insert("commission_payment", { deal_id: DEAL, amount: 5000, ...row });

const share = (row: Record<string, string | number>) =>
	insert("commission_share", {
		deal_id: DEAL,
		party_id: AGENT,
		kind: "referral",
		...row,
	});

const tiers = (...rows: [number, number][]) =>
	`insert into commission_tier (user_id, from_deal, partner_user_id, closing_share) values ${rows
		.map(([from, closing]) => `('${USER}', ${from}, '${TEAMMATE}', ${closing})`)
		.join(", ")}`;

// Made up, and each count a broken rule could give lands on a different tier.
const LADDER = tiers([1, 0.9], [3, 0.7], [4, 0.6]);

const brokerage = (...rows: [number | null, number, string?][]) =>
	`insert into brokerage_split_tier (user_id, from_volume, agent_share, brokerage_party_id) values ${rows
		.map(
			([from, rate, company = BROKERAGES[0]]) =>
				`('${USER}', ${from}, ${rate}, '${company}')`,
		)
		.join(", ")}`;

const COMMISSION = `${LADDER}; insert into commission (deal_id, gross) values ('${DEAL}', 10000)`;

const COMMISSION_REFUSALS: Record<string, Case[]> = {
	"a deal's commission is recorded once, and its expected and gross amounts and any override are in range":
		[
			[
				`${COMMISSION}; insert into commission (deal_id) values ('${DEAL}')`,
				"commission_pkey",
			],
			[
				`insert into commission (deal_id) values ('${MISSING}')`,
				"commission_deal_id_fkey",
			],
			[
				`insert into commission (deal_id, expected) values ('${DEAL}', 0)`,
				"commission_expected_check",
			],
			[
				`insert into commission (deal_id, gross) values ('${DEAL}', -1)`,
				"commission_gross_check",
			],
			[
				`insert into commission (deal_id, closing_share) values ('${DEAL}', 1.1)`,
				"commission_closing_share_check",
			],
			[
				`insert into commission (deal_id, closed_closing_share) values ('${DEAL}', 0.4)`,
				"commission_closed_closing_share_check",
			],
			[
				`insert into commission (deal_id, closed_closing_share) values ('${DEAL}', 1.1)`,
				"commission_closed_closing_share_check",
			],
			[
				`insert into commission (deal_id, closed_closing_share) values ('${DEAL}', 0.75)`,
				"commission_closed_shares_when_closed",
			],
		],
	"a payment is part of a deal's gross, more than zero, invoiced before it is due or received":
		[
			[payment({}), "commission_payment_deal_id_fkey"],
			[
				`${COMMISSION}; ${payment({ amount: 0 })}`,
				"commission_payment_amount_check",
			],
			[
				`${COMMISSION}; ${payment({ received_on: "2026-05-01" })}`,
				"commission_payment_received_after_invoice",
			],
			[
				`${COMMISSION}; ${payment({ invoiced_on: "2026-05-01", due_on: "2026-04-30" })}`,
				"commission_payment_dates_in_order",
			],
			[
				`${COMMISSION}; ${payment({ invoiced_on: "2026-05-01", received_on: "2026-04-30" })}`,
				"commission_payment_dates_in_order",
			],
		],
	"payments never add up to more than the gross, checked when the change is saved":
		[
			[
				`${COMMISSION}; ${payment({ amount: 6000 })}; ${payment({})}; ${CHECK_AT_COMMIT}`,
				"commission_payments_within_gross",
			],
			[
				`${COMMISSION}; ${payment({})}; update commission set gross = 4000; ${CHECK_AT_COMMIT}`,
				"commission_payments_within_gross",
			],
		],
	"others' shares go to a person or company, by kind, and never add up to more than the whole":
		[
			[
				`${COMMISSION}; ${share({ kind: "house", share: 0.1 })}`,
				"commission_share_kind_check",
			],
			[`${COMMISSION}; ${share({ share: 0 })}`, "commission_share_share_check"],
			[
				`${COMMISSION}; ${share({ party_id: MISSING, share: 0.1 })}`,
				"commission_share_party_id_fkey",
			],
			[
				`${COMMISSION}; ${share({ share: 0.6 })}; ${share({ party_id: `${BROKERAGES[0]}`, kind: "brokerage", share: 0.5 })}; ${CHECK_AT_COMMIT}`,
				"commission_shares_within_whole",
			],
		],
	"a ladder is a user's, with another user as partner, and starts at the first closed deal, stepping down toward even":
		[
			[tiers([0, 0.9]), "commission_tier_from_deal_check"],
			[tiers([1, 0.4]), "commission_tier_closing_share_check"],
			[`${tiers([1, 0.9])}; ${tiers([1, 0.8])}`, "commission_tier_pkey"],
			[
				`insert into commission_tier values ('${USER}', 1, '${USER}', 0.9)`,
				"commission_tier_another_user",
			],
			[
				`insert into commission_tier values ('${USER}', 1, '${AGENT}', 0.9)`,
				"commission_tier_partner_user_id_fkey",
			],
			[
				`${tiers([2, 0.9])}; ${CHECK_AT_COMMIT}`,
				"commission_ladder_steps_down",
			],
			[
				`${tiers([1, 0.7], [3, 0.9])}; ${CHECK_AT_COMMIT}`,
				"commission_ladder_steps_down",
			],
			[
				`${LADDER}; delete from commission_tier where user_id = '${USER}' and from_deal = 1; ${CHECK_AT_COMMIT}`,
				"commission_ladder_steps_down",
			],
		],
	"brokerage tiers start at zero and never decrease, including the unset rate, at one company":
		[
			[
				`${brokerage([1, 0.55])}; ${CHECK_AT_COMMIT}`,
				"brokerage_split_steps_up",
			],
			[
				`${brokerage([null, 0.55])}; ${CHECK_AT_COMMIT}`,
				"brokerage_split_steps_up",
			],
			[
				`${brokerage([0, 0.55], [1, 0.5])}; ${CHECK_AT_COMMIT}`,
				"brokerage_split_steps_up",
			],
			[
				`${brokerage([0, 0.55], [1, 0.65], [null, 0.55])}; ${CHECK_AT_COMMIT}`,
				"brokerage_split_steps_up",
			],
			[
				`${brokerage([0, 0.55], [1, 0.65, BROKERAGES[1]])}; ${CHECK_AT_COMMIT}`,
				"brokerage_split_steps_up",
			],
			[
				brokerage([0, 0.55], [null, 0.65], [null, 0.75]),
				"brokerage_split_tier_one_unset",
			],
			[brokerage([0, 0]), "brokerage_split_tier_agent_share_check"],
			[
				`insert into commission (deal_id, agent_share) values ('${DEAL}', 1.1)`,
				"commission_agent_share_check",
			],
			[
				`insert into commission (deal_id, closed_agent_share) values ('${DEAL}', 0)`,
				"commission_closed_agent_share_check",
			],
			[
				`insert into commission (deal_id, closed_agent_share) values ('${DEAL}', 1.1)`,
				"commission_closed_agent_share_check",
			],
			[
				`insert into commission (deal_id, closed_agent_share) values ('${DEAL}', 0.55)`,
				"commission_closed_shares_when_closed",
			],
		],
	"a gross needs its closing user's ladder, so its split names both users": [
		[
			`insert into commission (deal_id, gross) values ('${DEAL}', 10000); ${CHECK_AT_COMMIT}`,
			"commission_split_names_both_users",
		],
		[
			`insert into commission (deal_id, gross, closing_share) values ('${DEAL}', 10000, 0.6); ${CHECK_AT_COMMIT}`,
			"commission_split_names_both_users",
		],
		[
			`delete from commission_tier where user_id = '${TEAMMATE}'; ${CHECK_AT_COMMIT}`,
			"commission_split_names_both_users",
		],
		[
			`update deal set owner_user_id = '${USER}' where id = '${LENDER_DEAL}'; ${CHECK_AT_COMMIT}`,
			"commission_split_names_both_users",
		],
	],
};

for (const [rule, cases] of Object.entries(COMMISSION_REFUSALS))
	test(rule, async () => {
		for (const [sql, refusal] of cases)
			await rolledBack(() => assert.rejects(db.query(sql), expected(refusal)));
	});

test("a user's ladder names one partner", () =>
	assertOwnerRefusals([
		[
			`insert into party (id, kind, name) values ('${id(22)}', 'person', 'Casey Example');
			insert into app_user (id, slug) values ('${id(22)}', 'user-${id(22)}');
			insert into commission_tier values ('${USER}', 1, '${TEAMMATE}', 0.9), ('${USER}', 3, '${id(22)}', 0.7)`,
			"commission_tier_one_partner",
		],
	]));

const FIRST = id(750);

const SECOND = id(751);

const DIED = id(752);

const TEAMMATES = id(753);

const THIRD = id(754);

const CLOSED_DEALS = `
insert into phase values ('closed', 'Closed');
insert into deal (id, name, owner_user_id) values
	('${FIRST}', 'Example First Deal', '${USER}'), ('${SECOND}', 'Example Second Deal', '${USER}'),
	('${DIED}', 'Example Reopened Deal', '${USER}'), ('${TEAMMATES}', 'Example Teammate Deal', '${TEAMMATE}'),
	('${THIRD}', 'Example Third Deal', '${USER}');
insert into deal_phase_change values
	('${FIRST}', '2019-03-01T15:00:00+00:00', 'closed', null), ('${SECOND}', '2026-02-01T15:00:00+00:00', 'closed', null),
	('${DIED}', '2025-01-01T15:00:00+00:00', 'closed', null), ('${DIED}', '2025-06-01T15:00:00+00:00', 'dead', 'Example fell through'),
	('${TEAMMATES}', '2025-03-01T15:00:00+00:00', 'closed', null), ('${THIRD}', '2026-02-01T15:00:00+00:00', 'closed', null);
`;

const TIER_BOUNDARY = `${LADDER}; ${CLOSED_DEALS};
	insert into commission (deal_id, gross) values ('${SECOND}', 10000), ('${THIRD}', 20000)`;

const BEFORE_IMPORT = id(763);

const AFTER_IMPORT = id(764);

const IMPORT_WITHOUT_CLOSE = id(765);

const IMPORT_WITH_HISTORY = id(766);

const LOST_IMPORT = id(767);

const UNDATED_IMPORT = id(768);

const IMPORTED_COMMISSION_DEALS = `
${tiers([1, 0.9], [2, 0.8], [3, 0.75], [4, 0.55])};
insert into phase values ('closed', 'Closed'), ('invoiced', 'Invoiced');
insert into deal (id, name, owner_user_id) values
	('${BEFORE_IMPORT}', 'Example Native Before', '${USER}'),
	('${AFTER_IMPORT}', 'Example Native After', '${USER}'),
	('${IMPORT_WITHOUT_CLOSE}', 'Example Invoiced Deal', '${USER}'),
	('${IMPORT_WITH_HISTORY}', 'Example Invoiced Deal with History', '${USER}'),
	('${LOST_IMPORT}', 'Example Lost Import', '${USER}'),
	('${UNDATED_IMPORT}', 'Example Undated Import', '${USER}');
insert into deal_phase_change values
	('${BEFORE_IMPORT}', '2026-02-01T05:59:59Z', 'closed', null),
	('${AFTER_IMPORT}', '2026-02-01T06:00:01Z', 'closed', null);
${asJob("old_system")};
insert into deal_phase_change values
	-- The imported board can say Invoiced while its last saved event still says Legal.
	('${IMPORT_WITHOUT_CLOSE}', '2026-02-10', 'legal', null),
	('${IMPORT_WITH_HISTORY}', '2026-02-02', 'closed', null),
	('${IMPORT_WITH_HISTORY}', '2026-02-09', 'invoiced', null),
	('${LOST_IMPORT}', '2026-02-09', 'dead', 'Example fell through'),
	('${UNDATED_IMPORT}', '2026-02-09', 'invoiced', null);
insert into imported_deal_board (deal_id, phase, outcome, closed_on, phase_at) values
	('${IMPORT_WITHOUT_CLOSE}', 'invoiced', 'won', '2026-02-01', '2026-02-10'),
	('${IMPORT_WITH_HISTORY}', 'invoiced', 'won', '2026-02-01', '2026-02-09'),
	('${LOST_IMPORT}', 'invoiced', 'lost', '2026-01-01', '2026-02-09'),
	('${UNDATED_IMPORT}', 'invoiced', 'won', null, '2026-02-09');
${asUser(USER)};
insert into commission (deal_id, gross) select id, 100.01 from deal
where id in ('${BEFORE_IMPORT}', '${AFTER_IMPORT}', '${IMPORT_WITHOUT_CLOSE}', '${IMPORT_WITH_HISTORY}', '${LOST_IMPORT}', '${UNDATED_IMPORT}');`;

const IMPORTED_CLOSING_SHARES = `select deal_id, share::float8, amount::text from commission_split
	where kind = 'closing_user' and deal_id between '${BEFORE_IMPORT}' and '${UNDATED_IMPORT}' order by deal_id`;

const importedClosingShares = [
	{ deal_id: BEFORE_IMPORT, share: 0.9, amount: "90.01" },
	{ deal_id: AFTER_IMPORT, share: 0.55, amount: "55.01" },
	{ deal_id: IMPORT_WITHOUT_CLOSE, share: 0.8, amount: "80.01" },
	{ deal_id: IMPORT_WITH_HISTORY, share: 0.75, amount: "75.01" },
	{ deal_id: LOST_IMPORT, share: null, amount: null },
	{ deal_id: UNDATED_IMPORT, share: null, amount: null },
];

const projectedImports = importedClosingShares.map((row) =>
	row.share === null ? { ...row, share: 0.55, amount: "55.01" } : row,
);

const commissionView = `select oid, relowner, relacl, pg_get_viewdef(oid) as definition
	from pg_class where oid = 'commission_split'::regclass`;

const split = async (deal: string) =>
	(
		await db.query(
			"select kind, party_id, share::float8 as share, amount::text as amount from commission_split where deal_id = $1 order by share desc nulls last, kind",
			[deal],
		)
	).rows;

test("outside shares leave the partner's share of the whole gross intact", () =>
	rolledBack(async () => {
		await db.query(`${tiers([1, 0.9], [3, 0.8])}; ${CLOSED_DEALS};
			insert into commission (deal_id, gross) values ('${THIRD}', 10000);
			insert into commission_share (deal_id, party_id, kind, share) values
				('${THIRD}', '${AGENT}', 'referral', 0.25), ('${THIRD}', '${BROKERAGES[0]}', 'brokerage', 0.1);
			insert into commission_payment (deal_id, amount, invoiced_on, due_on, received_on) values
				('${THIRD}', 5000, '2026-02-01', '2026-03-01', '2026-02-20'), ('${THIRD}', 5000, '2026-06-01', '2026-07-01', null);
			${CHECK_AT_COMMIT}`);
		assert.deepEqual(await split(THIRD), [
			{ kind: "closing_user", party_id: USER, share: 0.45, amount: "4500.00" },
			{ kind: "referral", party_id: AGENT, share: 0.25, amount: "2500.00" },
			{ kind: "partner", party_id: TEAMMATE, share: 0.2, amount: "2000.00" },
			{
				kind: "brokerage",
				party_id: BROKERAGES[0],
				share: 0.1,
				amount: "1000.00",
			},
		]);
	}));

test("a reopened deal leaves the ladder and a genuine reclose takes a new place without refreezing earlier closures", () =>
	rolledBack(async () => {
		await db.query(`${TIER_BOUNDARY};
			insert into deal_phase_change values ('${SECOND}', '2026-02-03', 'legal', null)`);
		const projected = await split(SECOND);
		assert.deepEqual(await split(THIRD), [
			{ kind: "closing_user", party_id: USER, share: 0.7, amount: "14000.00" },
			{ kind: "partner", party_id: TEAMMATE, share: 0.3, amount: "6000.00" },
		]);

		await db.query(`insert into deal_phase_change values
			('${SECOND}', '2026-02-05', 'closed', null),
			('${THIRD}', '2026-02-06', 'closed', 'Example later installment')`);
		assert.deepEqual(await split(SECOND), projected);
		assert.deepEqual(await split(SECOND), [
			{ kind: "closing_user", party_id: USER, share: 0.7, amount: "7000.00" },
			{ kind: "partner", party_id: TEAMMATE, share: 0.3, amount: "3000.00" },
		]);
		assert.deepEqual(await split(THIRD), [
			{ kind: "closing_user", party_id: USER, share: 0.7, amount: "14000.00" },
			{ kind: "partner", party_id: TEAMMATE, share: 0.3, amount: "6000.00" },
		]);
	}));

test("the commission order migration corrects existing splits and preserves view access on replay", async (t) => {
	const legacy = copyTest();
	await legacy.setup();
	t.after(legacy.cleanup);
	const viewAccess = `select oid, relowner, relacl from pg_class where oid = 'commission_split'::regclass`;
	const access = (await legacy.db.query(viewAccess)).rows;
	await legacy.db.query(await readSchema("add-deal-invoice-occurrence.sql"));
	await legacy.db.query(`begin; ${asJob("old_system")}; ${USERS}; ${asUser(USER)};
		insert into phase values ('dead', 'Dead');
		${TIER_BOUNDARY};
		insert into deal_phase_change values ('${SECOND}', '2026-04-01', 'closed', 'Example later installment');
		commit`);
	const closingShares = async () => {
		await legacy.db.query("set role engine_reader");
		try {
			return (
				await legacy.db.query(`select deal_id, share::float8, amount::text from commission_split
					where kind = 'closing_user' order by deal_id`)
			).rows;
		} finally {
			await legacy.db.query("reset role");
		}
	};
	assert.deepEqual(await closingShares(), [
		{ deal_id: SECOND, share: 0.7, amount: "7000.00" },
		{ deal_id: THIRD, share: 0.9, amount: "18000.00" },
	]);
	const migration = await readSchema("stabilize-commission-order.sql");
	for (const run of [1, 2]) {
		await legacy.db.query(migration);
		assert.deepEqual(
			(await legacy.db.query(viewAccess)).rows,
			access,
			`migration run ${run}`,
		);
		assert.deepEqual(await closingShares(), [
			{ deal_id: SECOND, share: 0.9, amount: "9000.00" },
			{ deal_id: THIRD, share: 0.7, amount: "14000.00" },
		]);
	}
});

test("the imported commission order migration ranks imports on replay with the same view and grants as a fresh database", async (t) => {
	const legacy = copyTest();
	await legacy.setup();
	t.after(legacy.cleanup);
	const fresh = (await legacy.db.query(commissionView)).rows;
	await legacy.db.query(await readSchema("stabilize-commission-order.sql"));
	await legacy.db.query(`begin; ${asJob("old_system")}; ${USERS}; ${asUser(USER)};
		insert into phase values ('dead', 'Dead'), ('legal', 'Legal'); ${IMPORTED_COMMISSION_DEALS}; commit`);
	const closingShares = async () => {
		await legacy.db.query("set role engine_reader");
		try {
			return (await legacy.db.query(IMPORTED_CLOSING_SHARES)).rows;
		} finally {
			await legacy.db.query("reset role");
		}
	};
	assert.deepEqual((await closingShares()).slice(0, 4), [
		{ deal_id: BEFORE_IMPORT, share: 0.9, amount: "90.01" },
		{ deal_id: AFTER_IMPORT, share: 0.8, amount: "80.01" },
		{ deal_id: IMPORT_WITHOUT_CLOSE, share: null, amount: null },
		{ deal_id: IMPORT_WITH_HISTORY, share: null, amount: null },
	]);
	const migration = await readSchema(
		"count-invoiced-imports-in-commission-order.sql",
	);
	for (const run of [1, 2]) {
		await legacy.db.query(migration);
		assert.deepEqual(await closingShares(), importedClosingShares);
		await legacy.db.query(
			await readSchema("add-commission-brokerage-split.sql"),
		);
		await legacy.db.query(await readSchema("add-commission-closed-shares.sql"));
		assert.deepEqual(
			(await legacy.db.query(commissionView)).rows,
			fresh,
			`migration run ${run}`,
		);
		assert.deepEqual(await closingShares(), projectedImports);
	}
});

test("the commission fee rate migration matches the fresh schema and preserves a recorded rate on replay", async (t) => {
	const legacy = copyTest();
	await legacy.setup();
	t.after(legacy.cleanup);
	const migration = await readSchema("add-commission-fee-rate.sql");
	const schema = await readSchema("next.sql");
	for (const line of migration
		.split("\n")
		.filter((line) => line.includes("fee_rate"))) {
		assert.ok(schema.split("\n").includes(line));
	}
	const metadata = async () =>
		(
			await legacy.db.query(`
			select format_type(a.atttypid, a.atttypmod) as type, a.attnotnull, a.attacl::text,
				pg_get_constraintdef(c.oid) as rule
			from pg_attribute a join pg_constraint c on c.conrelid = a.attrelid
				and c.conkey = array[a.attnum]
			where a.attrelid = 'commission'::regclass and a.attname = 'fee_rate'`)
		).rows;
	const fresh = await metadata();
	assert.equal(fresh.length, 1);
	await legacy.db.query(`alter table commission drop column fee_rate;
		begin; ${asJob("old_system")}; ${USERS};
		insert into deal (id, name, owner_user_id) values ('${DEAL}', 'Example fee rate deal', '${USER}');
		${COMMISSION}; commit`);
	await legacy.db.query(migration);
	assert.deepEqual(await metadata(), fresh);
	await legacy.db.query(`begin; set local role engine; ${asUser(USER)};
		update commission set fee_rate = 0.04 where deal_id = '${DEAL}'; commit`);
	await legacy.db.query(migration);
	assert.deepEqual(await metadata(), fresh);
	assert.deepEqual(
		(await legacy.db.query("select fee_rate::text from commission")).rows,
		[{ fee_rate: "0.04000" }],
	);
});

test("brokerage split upgrades replay with fresh permissions and history before any seed", async (t) => {
	const legacy = copyTest();
	await legacy.setup();
	t.after(legacy.cleanup);
	const metadata = async () => ({
		view: (await legacy.db.query(commissionView)).rows,
		tiers: (
			await legacy.db.query(`select relacl, array(select pg_get_triggerdef(oid) from pg_trigger
				where tgrelid = c.oid and not tgisinternal order by tgname) as triggers,
				array(select attacl::text from pg_attribute where attrelid = c.oid and attacl is not null order by attname) as grants
			from pg_class c where oid = 'brokerage_split_tier'::regclass`)
		).rows,
	});
	const fresh = await metadata();
	await beforeBrokerageSplits(legacy.db);
	const migration = await readSchema("add-commission-brokerage-split.sql");
	const closedShares = await readSchema("add-commission-closed-shares.sql");
	for (const run of [1, 2]) {
		await legacy.db.query(migration);
		await legacy.db.query(closedShares);
		assert.deepEqual(await metadata(), fresh, `run ${run}`);
	}
	await legacy.db.query("set role engine_reader");
	for (const table of ["commission_split", "brokerage_split_tier"])
		assert.equal((await legacy.db.query(`select * from ${table}`)).rowCount, 0);
	await legacy.db.query(`reset role; begin; ${asJob("old_system")}; ${USERS}; set local role engine; ${asUser(USER)};
		insert into party (id, kind, name) values ('${BROKERAGES[0]}', 'company', 'Example North Realty');
		${brokerage([0, 0.55])}; commit`);
	assert.equal(
		(
			await legacy.db.query(`select from brokerage_split_tier b join change c on c.table_name = 'brokerage_split_tier'
				and c.record = jsonb_build_object('id', b.id) where b.changed_by_user_id = '${USER}'`)
		).rowCount,
		1,
	);
});

test("a brokerage splits only the closer's remainder, rounding running cents", () =>
	rolledBack(async () => {
		await db.query(
			`${tiers([1, 0.75])}; ${brokerage([0, 0.55])}; insert into commission (deal_id, gross) values ('${DEAL}', 100.01)`,
		);
		const amounts = async () =>
			Object.fromEntries(
				(await split(DEAL)).map((row) => [row.kind, row.amount]),
			);
		assert.deepEqual(await amounts(), {
			closing_user: "41.25",
			partner: "25.01",
			closing_brokerage: "33.75",
		});
		await db.query(share({ share: 0.1 }));
		assert.deepEqual(await amounts(), {
			referral: "10.00",
			closing_user: "35.75",
			partner: "25.01",
			closing_brokerage: "29.25",
		});
		await db.query(
			`update commission set gross = 20000 where deal_id = '${DEAL}'; update commission_share set share = 0.2 where deal_id = '${DEAL}'`,
		);
		assert.deepEqual(await amounts(), {
			referral: "4000.00",
			closing_user: "6050.00",
			partner: "5000.00",
			closing_brokerage: "4950.00",
		});
	}));

test("only prior closed gross graduates the next deal, including after a reopen and reclose", () =>
	rolledBack(async () => {
		await db.query(`${tiers([1, 0.75])}; ${brokerage([0, 0.55], [150, 0.65], [null, 0.85])}; ${CLOSED_DEALS};
		insert into commission (deal_id, gross, expected) values ('${FIRST}', null, 500), ('${SECOND}', 100, null), ('${THIRD}', 75, null), ('${DEAL}', null, 100);
		${CHECK_AT_COMMIT}`);
		const take = async (id: string) =>
			(await split(id)).find((row) => row.kind === "closing_user")?.amount;
		assert.equal(await take(SECOND), "41.25");
		assert.equal(await take(THIRD), "30.94");
		assert.equal(await take(DEAL), "48.75");
		await db.query(
			`insert into deal_phase_change values ('${SECOND}', '2026-02-02', 'legal', null)`,
		);
		assert.equal(await take(DEAL), "41.25");
		await db.query(`insert into deal_phase_change values ('${DEAL}', '2026-04-01', 'closed', null);
			update commission set gross = 100 where deal_id = '${DEAL}'`);
		assert.equal(await take(DEAL), "41.25");
		assert.equal(await take(SECOND), "48.75");
		await db.query(
			`insert into deal_phase_change values ('${SECOND}', '2026-04-02', 'closed', null)`,
		);
		assert.equal(await take(SECOND), "48.75");
		await db.query(
			`update commission set agent_share = 0.5, closing_share = 0.8 where deal_id = '${SECOND}'`,
		);
		assert.equal(await take(SECOND), "40.00");
	}));

test("a deal's own split overrides the ladder, and the amounts add up to the gross to the cent", () =>
	rolledBack(async () => {
		await db.query(`${LADDER}; ${CLOSED_DEALS};
			insert into commission (deal_id, gross, closing_share) values ('${THIRD}', 100.01, 0.5)`);
		assert.deepEqual(await split(THIRD), [
			{ kind: "closing_user", party_id: USER, share: 0.5, amount: "50.01" },
			{ kind: "partner", party_id: TEAMMATE, share: 0.5, amount: "50.00" },
		]);
	}));

test("an open deal projects its expected commission as the next close", () =>
	rolledBack(async () => {
		await db.query(
			`${LADDER}; insert into commission (deal_id, expected) values ('${DEAL}', 8000)`,
		);
		assert.deepEqual(await split(DEAL), [
			{ kind: "closing_user", party_id: USER, share: 0.9, amount: "7200.00" },
			{ kind: "partner", party_id: TEAMMATE, share: 0.1, amount: "800.00" },
		]);
	}));

test("rounding never makes an amount negative, and the amounts still add up to the gross", () =>
	rolledBack(async () => {
		await db.query(`${LADDER};
			insert into commission (deal_id, gross, closing_share) values ('${DEAL}', 0.01, 1);
			${share({ id: id(760), share: 0.5 })};
			${share({ id: id(761), party_id: `${BROKERAGES[0]}`, kind: "brokerage", share: 0.5 })}`);
		assert.deepEqual(
			(
				await db.query(
					"select kind, amount::text as amount from commission_split where deal_id = $1 order by amount desc, kind",
					[DEAL],
				)
			).rows,
			[
				{ kind: "referral", amount: "0.01" },
				{ kind: "brokerage", amount: "0.00" },
				{ kind: "closing_user", amount: "0.00" },
				{ kind: "partner", amount: "0.00" },
			],
		);
	}));

// Each save passes alone; together they would break the rule, so the second waits for the first.
for (const [what, first, second] of [
	[
		"payments on one gross",
		payment({ deal_id: LENDER_DEAL, amount: 600 }),
		payment({ deal_id: LENDER_DEAL, amount: 600 }),
	],
	[
		"others' shares of one commission",
		share({ deal_id: LENDER_DEAL, share: 0.6 }),
		share({ deal_id: LENDER_DEAL, share: 0.6 }),
	],
	[
		"tiers of one ladder",
		`update commission_tier set closing_share = 0.65 where user_id = '${TEAMMATE}' and from_deal = 1`,
		`update commission_tier set closing_share = 0.7 where user_id = '${TEAMMATE}' and from_deal = 3`,
	],
])
	test(`${what} are checked one save at a time`, async () => {
		const sessions = [await connect(), await connect()] as const;
		try {
			await sessions[0].query(`begin; ${first}; ${CHECK_AT_COMMIT}`);
			await sessions[1].query(
				`begin; set local lock_timeout = '100ms'; ${second}`,
			);
			await assert.rejects(sessions[1].query(CHECK_AT_COMMIT), {
				code: "55P03",
			});
		} finally {
			for (const session of sessions) {
				await session.query("rollback");
				await session.end();
			}
		}
	});

const INVOICE = id(980);

const INVOICE_PAYMENT = id(981);

const invoiceEmail = (row: Record<string, string | null> = {}) =>
	insert("invoice_email", {
		id: INVOICE,
		evidence_ref: "local-mail:example-invoice",
		sender: "invoices@example.com",
		deal_name: " example DENTAL Springfield deal ",
		client_name: " Example DENTAL Group ",
		occurred_at: "2026-04-01T23:30:00-05:00",
		email_date: "2026-04-01",
		deal_id: DEAL,
		payment_id: INVOICE_PAYMENT,
		...row,
	});

const INVOICE_SETUP = `${COMMISSION}; ${payment({ id: INVOICE_PAYMENT })}; insert into phase values ('closed', 'Closed') on conflict do nothing`;

const RESEND = id(990);

const resendEmail = (row: Record<string, string | null> = {}) =>
	invoiceEmail({
		id: RESEND,
		evidence_ref: "local-mail:example-resend",
		...row,
	});

const APPLY_RESEND = `update invoice_email set status = 'applied' where id = '${RESEND}'`;

const APPLY_INVOICE = `update invoice_email set status = 'applied' where id = '${INVOICE}'`;

const UNDO_INVOICE = `update invoice_email set status = 'undone' where id = '${INVOICE}'`;

test("an invoice on a closed deal and its undo preserve both deals' commission splits", () =>
	rolledBack(async () => {
		const setup = `${TIER_BOUNDARY};
			${payment({ id: INVOICE_PAYMENT, deal_id: SECOND })};
			${invoiceEmail({ deal_id: SECOND })}; ${CHECK_AT_COMMIT}`;
		for (const step of [setup, APPLY_INVOICE, UNDO_INVOICE]) {
			await db.query(step);
			assert.deepEqual(await split(SECOND), [
				{ kind: "closing_user", party_id: USER, share: 0.9, amount: "9000.00" },
				{ kind: "partner", party_id: TEAMMATE, share: 0.1, amount: "1000.00" },
			]);
			assert.deepEqual(await split(THIRD), [
				{
					kind: "closing_user",
					party_id: USER,
					share: 0.7,
					amount: "14000.00",
				},
				{ kind: "partner", party_id: TEAMMATE, share: 0.3, amount: "6000.00" },
			]);
		}
	}));

test("invoiced imports keep their original ladder places through installment apply and undo, until reopening", () =>
	rolledBack(async () => {
		await db.query(
			`set local role none; ${IMPORTED_COMMISSION_DEALS}; set local role engine`,
		);
		const closingShares = async () =>
			(await db.query(IMPORTED_CLOSING_SHARES)).rows;
		assert.deepEqual(await closingShares(), projectedImports);

		for (const deal of [IMPORT_WITHOUT_CLOSE, IMPORT_WITH_HISTORY]) {
			await db.query(`
				${payment({ id: deal, deal_id: deal, amount: 50 })};
				${invoiceEmail({ id: deal, deal_id: deal, payment_id: deal, evidence_ref: `example-invoice:${deal}` })};
				${CHECK_AT_COMMIT}`);
			for (const [status, invoiced_on, phase] of [
				["applied", "2026-04-01", "closed"],
				["undone", null, "invoiced"],
			]) {
				await db.query("update invoice_email set status = $1 where id = $2", [
					status,
					deal,
				]);
				const { rows } = await db.query(
					`select i.status, p.invoiced_on::text,
					(select phase from deal_phase_change where deal_id = i.deal_id order by happened_at desc limit 1)
					from invoice_email i join commission_payment p on p.id = i.payment_id where i.id = $1`,
					[deal],
				);
				assert.deepEqual(rows, [{ status, invoiced_on, phase }]);
				assert.deepEqual(await closingShares(), projectedImports);
			}
		}

		await db.query(
			`insert into deal_phase_change (deal_id, happened_at, phase)
			select $1, max(happened_at) + interval '1 second', 'legal' from deal_phase_change where deal_id = $1`,
			[IMPORT_WITHOUT_CLOSE],
		);
		const reopenedShares = [
			projectedImports[0],
			projectedImports[1],
			{ deal_id: IMPORT_WITHOUT_CLOSE, share: 0.55, amount: "55.01" },
			projectedImports[3],
			...projectedImports.slice(4),
		];
		assert.deepEqual(await closingShares(), reopenedShares);
		await db.query(
			`insert into deal_phase_change (deal_id, happened_at, phase)
			select $1, max(happened_at) + interval '1 second', 'closed' from deal_phase_change where deal_id = $1`,
			[IMPORT_WITHOUT_CLOSE],
		);
		reopenedShares[2] = {
			deal_id: IMPORT_WITHOUT_CLOSE,
			share: 0.55,
			amount: "55.01",
		};
		assert.deepEqual(await closingShares(), reopenedShares);

		await db.query(
			"update commission set closing_share = 0.5 where deal_id = $1",
			[IMPORT_WITH_HISTORY],
		);
		assert.deepEqual(await split(IMPORT_WITH_HISTORY), [
			{ kind: "closing_user", party_id: USER, share: 0.5, amount: "50.01" },
			{ kind: "partner", party_id: TEAMMATE, share: 0.5, amount: "50.00" },
		]);
	}));

const INVOICE_REFUSALS: Case[] = [
	[
		`${INVOICE_SETUP}; ${invoiceEmail()}; ${asJob("mail_capture", USER)}; ${APPLY_INVOICE}`,
		"invoice_email_apply_job",
	],
	[
		`${INVOICE_SETUP}; ${invoiceEmail()}; update commission_payment set invoiced_on = '2026-04-02' where id = '${INVOICE_PAYMENT}'; ${payment({ id: id(983), invoiced_on: "2026-04-01" })}; ${asJob("lead_stage")}; ${APPLY_INVOICE}`,
		"invoice_email_needs_user",
	],
	...["evidence_ref", "deal_name", "client_name", "property_address"].map(
		(field): Case => [
			`${INVOICE_SETUP}; ${invoiceEmail({ [field]: " " })}`,
			`invoice_email_${field}_check`,
		],
	),
	[
		`${INVOICE_SETUP}; ${invoiceEmail({ email_date: "2026-03-01" })}`,
		"invoice_email_date_matches_time",
	],
	[
		`${INVOICE_SETUP}; ${invoiceEmail({ occurred_at: "-infinity" })}`,
		"invoice_email_date_matches_time",
	],
	[
		`${INVOICE_SETUP}; ${invoiceEmail()}; ${payment({ id: id(983) })}; ${asJob("lead_stage")}; ${APPLY_INVOICE}`,
		"invoice_email_needs_user",
	],
	[
		`${payment({ id: INVOICE_PAYMENT, deal_id: LENDER_DEAL, amount: 500 })}; ${invoiceEmail({ deal_id: LENDER_DEAL })}; ${APPLY_INVOICE}`,
		"invoice_email_needs_prior_phase",
	],
	[
		`${INVOICE_SETUP}; insert into invoice_email (status) values ('applied')`,
		notGranted("invoice_email"),
	],
	[
		`${INVOICE_SETUP}; ${invoiceEmail()}; ${invoiceEmail({ id: id(982) })}`,
		"invoice_email_evidence_ref_key",
	],
	[
		`${INVOICE_SETUP}; ${invoiceEmail({ deal_id: LENDER_DEAL })}`,
		"invoice_email_payment_id_deal_id_fkey",
	],
	[
		`${INVOICE_SETUP}; ${invoiceEmail({ payment_id: null })}`,
		"invoice_email_target_whole",
	],
	[
		`${INVOICE_SETUP}; ${invoiceEmail({ deal_id: null, payment_id: null })}; ${APPLY_INVOICE}`,
		"invoice_email_needs_payment",
	],
	...[
		{ sender: "unknown@example.com" },
		{ client_name: "Other Example" },
		{ client_name: null },
		{ property_address: "Wrong example address" },
		{ deal_name: "Other Example Deal" },
		{ occurred_at: "2999-04-01T00:00:00Z", email_date: "2999-04-01" },
	].map(
		(row): Case => [
			`${INVOICE_SETUP}; ${invoiceEmail(row)}; ${asJob("lead_stage", USER)}; ${APPLY_INVOICE}`,
			"invoice_email_needs_user",
		],
	),
	[
		`${INVOICE_SETUP}; ${invoiceEmail()}; update commission_payment set invoiced_on = '2026-03-31' where id = '${INVOICE_PAYMENT}'; ${asJob("lead_stage")}; ${APPLY_INVOICE}`,
		"invoice_email_needs_user",
	],
	[
		`${INVOICE_SETUP}; insert into deal (id, name, owner_user_id) values ('${id(982)}', 'Example Dental Springfield Deal', '${USER}'); insert into deal_party values ('${id(982)}', '${CLIENT}', 'client'); ${invoiceEmail()}; ${asJob("lead_stage")}; ${APPLY_INVOICE}`,
		"invoice_email_needs_user",
	],
	[
		`${INVOICE_SETUP}; ${invoiceEmail()}; ${APPLY_INVOICE}; ${APPLY_INVOICE}`,
		"invoice_email_status_moves",
	],
	[
		`${INVOICE_SETUP}; ${invoiceEmail()}; ${APPLY_INVOICE}; ${asJob("agent", USER)}; ${UNDO_INVOICE}`,
		"invoice_email_status_moves",
	],
	[
		`${INVOICE_SETUP}; ${invoiceEmail()}; ${APPLY_INVOICE}; update invoice_email set deal_id = null, payment_id = null`,
		"invoice_email_keeps_target",
	],
	[
		`${INVOICE_SETUP}; ${invoiceEmail()}; ${APPLY_INVOICE}; insert into deal_phase_change values ('${DEAL}', '2999-01-01', 'legal', 'Example newer move'); ${UNDO_INVOICE}`,
		"invoice_email_undo_current",
	],
	[
		`${INVOICE_SETUP}; ${invoiceEmail()}; ${APPLY_INVOICE}; update commission_payment set invoiced_on = '2026-04-02'; update commission_payment set invoiced_on = '2026-04-01'; ${UNDO_INVOICE}`,
		"invoice_email_undo_current",
	],
	[
		`${INVOICE_SETUP}; ${invoiceEmail()}; delete from invoice_email`,
		notGranted("invoice_email"),
	],
	[
		`${INVOICE_SETUP}; ${invoiceEmail()}; update invoice_email set email_date = '2026-04-02'`,
		notGranted("invoice_email"),
	],
	...[
		{ sender: "stranger@example.net" },
		{ deal_name: "Example Unrelated Deal" },
		{ client_name: "Example Other Client" },
	].map(
		(row): Case => [
			`${INVOICE_SETUP}; ${invoiceEmail()}; ${asJob("lead_stage")}; ${APPLY_INVOICE}; ${resendEmail(row)}; ${APPLY_RESEND}`,
			"invoice_email_needs_user",
		],
	),
	...[
		"update invoice_email set status = 'undone'",
		"update invoice_email set status = 'applied'",
		"update invoice_email set deal_id = null, payment_id = null",
	].map(
		(sql): Case => [
			`${INVOICE_SETUP}; ${invoiceEmail()}; ${APPLY_INVOICE}; ${resendEmail()}; ${APPLY_RESEND}; ${sql} where id = '${RESEND}'`,
			sql.includes("deal_id")
				? "invoice_email_keeps_target"
				: "invoice_email_status_moves",
		],
	),
	[
		`${INVOICE_SETUP}; ${invoiceEmail()}; update invoice_email set application_id = '${RESEND}'`,
		notGranted("invoice_email"),
	],
	[
		"insert into invoice_mailbox (address) values ('other@example.com')",
		notGranted("invoice_mailbox"),
	],
];

test("invoice evidence and guarded application obey rules 92 to 95", async () => {
	for (const testCase of INVOICE_REFUSALS) await assertRefusal(db, testCase);
});

test("invoice names normalize each Unicode dash, case, and whitespace", async () => {
	const { rows } = await db.query(
		"select invoice_name($1) as name, invoice_name(null) as missing",
		["  EXAMPLE\t A‐B‑C‒D–E—F―G−H-I  "],
	);
	assert.deepEqual(rows, [
		{ name: "example a-b-c-d-e-f-g-h-i", missing: null },
	]);
});

test("invoice email finds its payment through dash variants in deal, client, and address", async () => {
	await rolledBack(async () => {
		const deal_name = "Example Dental - Lease";
		await db.query(`${INVOICE_SETUP};
			update deal set name = 'Example Dental – Lease' where id = '${DEAL}';
			update party set name = 'Example–Dental Group' where id = '${CLIENT}';
			update property set address = '100—102 Example Way' where id = '${PROPERTY}';
			${invoiceEmail({ deal_name, client_name: "Example-Dental Group" })};
			${resendEmail({ deal_name, client_name: null, property_address: "100-102 Example Way" })}`);
		const { rows } = await db.query(
			`select i.id, target.deal_id, target.payment_id from invoice_email i
			cross join lateral invoice_email_target(i) target
			where i.id in ($1, $2) order by i.id`,
			[INVOICE, RESEND],
		);
		assert.deepEqual(rows, [
			{ id: INVOICE, deal_id: DEAL, payment_id: INVOICE_PAYMENT },
			{ id: RESEND, deal_id: DEAL, payment_id: INVOICE_PAYMENT },
		]);
	});
});

test("the invoice dash migration upgrades an existing routine and preserves its grants on replay", async (t) => {
	const legacy = copyTest();
	await legacy.setup();
	t.after(legacy.cleanup);
	await legacy.db.query(`create or replace function invoice_name(value text) returns text
		language sql immutable return lower(regexp_replace(btrim(value), '\\s+', ' ', 'g'))`);
	const state = `select invoice_name(' Example–Site ') as name, p.proacl::text as acl,
		has_function_privilege('engine', p.oid, 'execute') as engine,
		has_function_privilege('engine_reader', p.oid, 'execute') as engine_reader,
		has_function_privilege('public', p.oid, 'execute') as public
		from pg_proc p where p.oid = 'invoice_name(text)'::regprocedure`;
	const [before] = (await legacy.db.query(state)).rows;
	assert.partialDeepStrictEqual(before, {
		name: "example–site",
		engine: true,
		engine_reader: true,
		public: false,
	});
	const migration = await readSchema("normalize-invoice-name-dashes.sql");
	for (const run of [1, 2]) {
		await legacy.db.query(migration);
		assert.deepEqual(
			(await legacy.db.query(state)).rows,
			[{ ...before, name: "example-site" }],
			`migration run ${run}`,
		);
	}
});

test("the payment receipt migration installs the schema and preserves evidence and grants on replay", async (t) => {
	const legacy = copyTest();
	await legacy.setup();
	t.after(legacy.cleanup);
	const receipts = async () =>
		(await readOntologyCatalog(legacy.db)).filter(({ object }) =>
			object.startsWith("next.payment_receipt_"),
		);
	await legacy.db.query("set search_path = pg_catalog");
	const fresh = await receipts();
	await legacy.db.query(`
		drop table if exists next.payment_receipt_email cascade;
		drop table if exists next.payment_receipt_mailbox;
	`);
	const capture = await readSchema("add-payment-receipt-email.sql");
	const migrate = async () => {
		await legacy.db.query(capture);
		await applyReceiptUndoMigration(legacy.db);
	};
	await migrate();
	assert.deepEqual(await receipts(), fresh);
	await legacy.db.query(`
		set search_path = next, pg_catalog;
		set engine.job = 'old_system';
		insert into payment_receipt_mailbox (address) values ('receipts@example.test');
		set role engine;
		set engine.job = 'mail_capture';
		insert into payment_receipt_email (evidence_ref, sender, deal_or_client_name, amount, occurred_at, email_date)
		values ('receipt:example', 'receipts@example.test', 'Example Deal', 127.42, '2020-04-01T12:00:00Z', '2020-04-01');
		reset role;
	`);
	await migrate();
	await legacy.db.query("set search_path = pg_catalog");
	assert.deepEqual(await receipts(), fresh);
	await legacy.db.query(
		"set search_path = next, pg_catalog; set role engine_reader",
	);
	assert.deepEqual(
		(
			await legacy.db.query(`
			select r.evidence_ref, r.status, r.changed_by_job from next.payment_receipt_email r
			left join lateral next.payment_receipt_email_target(r) target on true
			where target.deal_id is null
		`)
		).rows,
		[
			{
				evidence_ref: "receipt:example",
				status: "captured",
				changed_by_job: "mail_capture",
			},
		],
	);
});

test("a trusted invoice closes its deal, dates one payment once, and a user undoes it", async () => {
	await rolledBack(async () => {
		await db.query(
			`${INVOICE_SETUP}; ${invoiceEmail()}; ${asJob("lead_stage", USER)}; ${APPLY_INVOICE}; ${CHECK_AT_COMMIT}`,
		);
		assert.deepEqual(
			(
				await db.query(`select d.invoiced_on::text, p.received_on, i.status, i.changed_by_job,
			i.changed_for_user_id from deal_invoiced d join commission_payment p using (deal_id)
			join invoice_email i on i.payment_id = p.id where p.id = '${INVOICE_PAYMENT}'`)
			).rows,
			[
				{
					invoiced_on: "2026-04-01",
					received_on: null,
					status: "applied",
					changed_by_job: "lead_stage",
					changed_for_user_id: USER,
				},
			],
		);
		assert.equal(
			(
				await db.query(
					`select phase from deal_phase_change where deal_id = '${DEAL}' order by happened_at desc limit 1`,
				)
			).rows[0].phase,
			"closed",
		);
		await db.query(`${asUser(USER)}; ${UNDO_INVOICE}; ${CHECK_AT_COMMIT}`);
		assert.deepEqual(
			(
				await db.query(
					`select invoiced_on from deal_invoiced where deal_id = '${DEAL}'`,
				)
			).rows,
			[],
			"an undone invoice leaves the deal uninvoiced",
		);
		assert.equal(
			(
				await db.query(
					`select phase from deal_phase_change where deal_id = '${DEAL}' order by happened_at desc limit 1`,
				)
			).rows[0].phase,
			"legal",
		);
		assert.equal(
			(
				await db.query(
					`select count(*) from change where table_name = 'invoice_email'`,
				)
			).rows[0].count,
			"3",
		);
	});
});

test("a direct user resolves doubtful evidence and undo restores the payment's prior date", async () => {
	await rolledBack(async () => {
		await db.query(`${INVOICE_SETUP}; update commission_payment set invoiced_on = '2026-03-31' where id = '${INVOICE_PAYMENT}';
			${invoiceEmail({ client_name: "Uncertain Example" })}; ${APPLY_INVOICE}; ${UNDO_INVOICE}; ${CHECK_AT_COMMIT}`);
		assert.equal(
			(
				await db.query(
					`select invoiced_on::text from deal_invoiced where deal_id = '${DEAL}'`,
				)
			).rows[0].invoiced_on,
			"2026-03-31",
		);
	});
});

test("a job dates a later payment and the deal reads its earliest invoice", async () => {
	await rolledBack(async () => {
		await db.query(`${INVOICE_SETUP}; ${payment({ id: id(983), invoiced_on: "2026-03-01" })};
			${invoiceEmail({ client_name: null, property_address: "  100 EXAMPLE Way,   Springfield ", deal_name: " example DENTAL Springfield deal " })};
			${asJob("lead_stage")}; ${APPLY_INVOICE}; ${CHECK_AT_COMMIT}`);
		assert.equal(
			(
				await db.query(
					`select invoiced_on::text from deal_invoiced where deal_id = '${DEAL}'`,
				)
			).rows[0].invoiced_on,
			"2026-03-01",
		);
		await db.query(`${asUser(USER)}; ${UNDO_INVOICE}; ${CHECK_AT_COMMIT}`);
		assert.equal(
			(
				await db.query(
					`select invoiced_on::text from deal_invoiced where deal_id = '${DEAL}'`,
				)
			).rows[0].invoiced_on,
			"2026-03-01",
		);
	});
});

test("an invoice cannot partly close a deal when its payment refuses the date", async () => {
	await rolledBack(async () => {
		await db.query(
			`${INVOICE_SETUP}; ${invoiceEmail()}; update commission_payment set due_on = '2026-03-31' where id = '${INVOICE_PAYMENT}'; savepoint applying`,
		);
		await assert.rejects(
			db.query(APPLY_INVOICE),
			expected("commission_payment_dates_in_order"),
		);
		await db.query("rollback to applying");
		assert.equal(
			(
				await db.query(
					`select status from invoice_email where id = '${INVOICE}'`,
				)
			).rows[0].status,
			"captured",
		);
		assert.equal(
			(
				await db.query(
					`select phase from deal_phase_change where deal_id = '${DEAL}' order by happened_at desc limit 1`,
				)
			).rows[0].phase,
			"legal",
		);
	});
});

test("phase writers serialize with invoice application", async () => {
	const holder = await connect();
	const writer = await connect();
	try {
		await holder.query(
			`begin; insert into deal_phase_change values ('${DEAL}', '2026-03-21', 'legal', 'Example manual move')`,
		);
		await writer.query(
			`begin; ${INVOICE_SETUP}; ${invoiceEmail()}; ${asUser(USER)}`,
		);
		const { pid } = (await writer.query("select pg_backend_pid() as pid"))
			.rows[0];
		let settled = false;
		const applying = writer.query(APPLY_INVOICE).finally(() => {
			settled = true;
		});
		let blocked = false;
		while (!settled && !blocked)
			blocked = (
				await db.query("select pg_blocking_pids($1) <> '{}' as blocked", [pid])
			).rows[0].blocked;
		await holder.query("rollback");
		await applying;
		assert.equal(blocked, true);
	} finally {
		await holder.query("rollback");
		await writer.query("rollback");
		await holder.end();
		await writer.end();
	}
});

test("automatic invoice decisions do not lock unrelated parties", async () => {
	const invoice = await connect();
	const unrelated = await connect();
	try {
		await invoice.query(
			`begin; ${INVOICE_SETUP}; ${invoiceEmail()}; ${asJob("lead_stage")}; ${APPLY_INVOICE}`,
		);
		assert.equal(
			(
				await invoice.query(
					`select status from invoice_email where id = '${INVOICE}'`,
				)
			).rows[0].status,
			"applied",
		);
		await unrelated.query("begin; set local lock_timeout = '1s'");
		const inserted = await unrelated.query(
			`insert into party (kind, name) values ('company', 'Unrelated Example') returning name`,
		);
		assert.equal(inserted.rows[0].name, "Unrelated Example");
	} finally {
		await unrelated.query("rollback");
		await invoice.query("rollback");
		await unrelated.end();
		await invoice.end();
	}
});

for (const status of ["applied", "undone"]) {
	test(`imported ${status} invoices require every undo reference`, () =>
		assertOwnerRefusals(
			["prior_phase_at", "applied_phase_at", "payment_change_id"].map(
				(field): Case => [
					`${INVOICE_SETUP}; ${invoiceEmail()}; ${APPLY_INVOICE};
			alter table invoice_email disable trigger invoice_email_transition;
			update invoice_email set status = '${status}', ${field} = null where id = '${INVOICE}'`,
					"invoice_email_applied_whole",
				],
			),
		));
}

test("the selected payment stays locked between the undo snapshot and date update", async () => {
	const owner = await connect("none");
	const writer = await connect();
	const deal = id(984);
	const paymentId = id(985);
	try {
		await owner.query(`insert into phase values ('closed', 'Closed') on conflict do nothing;
			insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Payment Lock Deal', '${TEAMMATE}');
			insert into commission (deal_id, gross) values ('${deal}', 1000);
			${payment({ id: paymentId, deal_id: deal, amount: 500 })};
			insert into deal_phase_change values ('${deal}', '2026-03-01', 'legal', 'Example prior phase');
			${invoiceEmail({ deal_id: deal, payment_id: paymentId })};
			create function pause_invoice_test() returns trigger language plpgsql as $$
			begin perform pg_advisory_xact_lock(324980); return new; end $$;
			create trigger pause_invoice_test before insert on deal_phase_change
			for each row when (new.deal_id = '${deal}' and new.phase = 'closed') execute function pause_invoice_test()`);
		await db.query("select pg_advisory_lock(324980)");
		await writer.query("begin");
		const writerPid = (await writer.query("select pg_backend_pid() as pid"))
			.rows[0].pid;
		const ownerPid = (await owner.query("select pg_backend_pid() as pid"))
			.rows[0].pid;
		let applied = false;
		const applying = writer.query(APPLY_INVOICE).finally(() => {
			applied = true;
		});
		let paused = false;
		while (!applied && !paused)
			paused = (
				await db.query(
					"select pg_backend_pid() = any(pg_blocking_pids($1)) as blocked",
					[writerPid],
				)
			).rows[0].blocked;
		let edited = false;
		const editing = owner
			.query(
				`update commission_payment set invoiced_on = '2026-03-31' where id = '${paymentId}'`,
			)
			.finally(() => {
				edited = true;
			});
		let blocked = false;
		while (!edited && !blocked)
			blocked = (
				await db.query("select $2 = any(pg_blocking_pids($1)) as blocked", [
					ownerPid,
					writerPid,
				])
			).rows[0].blocked;
		await db.query("select pg_advisory_unlock(324980)");
		await applying;
		await writer.query("commit");
		await editing;
		assert.equal(paused, true, "invoice application reached the advisory lock");
		assert.equal(blocked, true, "invoice application blocked the payment edit");
		await assert.rejects(
			writer.query(UNDO_INVOICE),
			expected("invoice_email_undo_current"),
		);
		assert.equal(
			(
				await owner.query(
					`select invoiced_on::text from commission_payment where id = '${paymentId}'`,
				)
			).rows[0].invoiced_on,
			"2026-03-31",
		);
	} finally {
		await db.query("select pg_advisory_unlock(324980)");
		await writer.query("rollback");
		await owner.query(`drop trigger if exists pause_invoice_test on deal_phase_change;
			drop function if exists pause_invoice_test();
			delete from invoice_email where deal_id = '${deal}';
			delete from deal_phase_change where deal_id = '${deal}';
			delete from commission_payment where deal_id = '${deal}';
			delete from commission where deal_id = '${deal}'; delete from deal where id = '${deal}'`);
		await writer.end();
		await owner.end();
	}
});

test("invoice matching and payment checks cannot straddle a user's transaction", async () => {
	const owner = await connect("none");
	const writer = await connect();
	const client = id(986);
	const deal = id(987);
	const selected = id(988);
	const other = id(989);
	try {
		await owner.query(`insert into phase values ('closed', 'Closed') on conflict do nothing;
			insert into party (id, kind, name, how_found) values ('${client}', 'company', 'Example Invoice Client', 'referral');
			insert into party_role (party_id, role) values ('${client}', 'client');
			insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Snapshot Deal', '${TEAMMATE}');
			insert into deal_party (deal_id, party_id, role) values ('${deal}', '${client}', 'client');
			insert into commission (deal_id, gross) values ('${deal}', 1000);
			${payment({ id: selected, deal_id: deal, amount: 500 })};
			${payment({ id: other, deal_id: deal, amount: 500 })};
			insert into deal_phase_change values ('${deal}', '2026-03-01', 'legal', 'Example prior phase');
			${invoiceEmail({ deal_id: deal, payment_id: selected, deal_name: "Example Snapshot Deal", client_name: "Example Invoice Client" })};
			create function pause_mailbox_test() returns boolean language plpgsql as $$
			begin perform pg_advisory_xact_lock(324989); return true; end $$;
			alter table invoice_mailbox enable row level security;
			create policy pause_mailbox_test on invoice_mailbox for select to engine using (pause_mailbox_test())`);
		await db.query("select pg_advisory_lock(324989)");
		await writer.query(`begin; ${asJob("lead_stage")}`);
		const { pid } = (await writer.query("select pg_backend_pid() as pid"))
			.rows[0];
		let settled = false;
		const applying = assert
			.rejects(
				writer.query(APPLY_INVOICE),
				expected("invoice_email_needs_user"),
			)
			.finally(() => {
				settled = true;
			});
		let paused = false;
		while (!settled && !paused)
			paused = (
				await db.query("select pg_blocking_pids($1) <> '{}' as blocked", [pid])
			).rows[0].blocked;
		await owner.query(`begin;
			update party set name = 'Renamed Example Client' where id = '${client}';
			delete from commission_payment where id = '${other}'; commit`);
		await db.query("select pg_advisory_unlock(324989)");
		await applying;
		await writer.query("rollback");
		assert.equal(paused, true);
		assert.equal(
			(
				await owner.query(
					`select status from invoice_email where id = '${INVOICE}'`,
				)
			).rows[0].status,
			"captured",
		);
		assert.equal(
			(
				await owner.query(
					`select invoiced_on from commission_payment where id = '${selected}'`,
				)
			).rows[0].invoiced_on,
			null,
		);
	} finally {
		await db.query("select pg_advisory_unlock(324989)");
		await writer.query("rollback");
		await owner.query(`rollback; drop policy if exists pause_mailbox_test on invoice_mailbox;
			alter table invoice_mailbox disable row level security;
			drop function if exists pause_mailbox_test();
			delete from invoice_email where deal_id = '${deal}';
			delete from deal_phase_change where deal_id = '${deal}';
			delete from commission_payment where deal_id = '${deal}';
			delete from commission where deal_id = '${deal}'; delete from deal_party where deal_id = '${deal}';
			delete from deal where id = '${deal}';
			delete from party_role where party_id = '${client}'; delete from party where id = '${client}'`);
		await writer.end();
		await owner.end();
	}
});

for (const [label, actor] of [
	["user", asUser(USER)],
	["job", asJob("lead_stage")],
]) {
	test(`resent invoice evidence attaches without changing the original close for a ${label}`, async () => {
		await rolledBack(async () => {
			await db.query(`${INVOICE_SETUP}; ${invoiceEmail()}; ${actor}; ${APPLY_INVOICE};
				${resendEmail()}; ${APPLY_RESEND}; ${CHECK_AT_COMMIT}`);
			assert.deepEqual(
				(
					await db.query(`select status, application_id, evidence_ref,
				prior_phase_at, applied_phase_at, payment_change_id from invoice_email where id = '${RESEND}'`)
				).rows,
				[
					{
						status: "attached",
						application_id: INVOICE,
						evidence_ref: "local-mail:example-resend",
						prior_phase_at: null,
						applied_phase_at: null,
						payment_change_id: null,
					},
				],
			);
			assert.equal(
				(
					await db.query(
						`select count(*) from deal_phase_change where deal_id = '${DEAL}' and phase = 'closed'`,
					)
				).rows[0].count,
				"1",
			);
			await db.query(`${asUser(USER)}; ${UNDO_INVOICE}; ${CHECK_AT_COMMIT}`);
			assert.equal(
				(
					await db.query(
						`select invoiced_on from commission_payment where id = '${INVOICE_PAYMENT}'`,
					)
				).rows[0].invoiced_on,
				null,
			);
			assert.equal(
				(
					await db.query(
						`select phase from deal_phase_change where deal_id = '${DEAL}' order by happened_at desc limit 1`,
					)
				).rows[0].phase,
				"legal",
			);
			await db.query(`${resendEmail({ id: id(991), evidence_ref: "local-mail:after-undo" })};
				${actor}; update invoice_email set status = 'applied' where id = '${id(991)}'; ${CHECK_AT_COMMIT}`);
			assert.deepEqual(
				(
					await db.query(
						`select status, application_id from invoice_email where id = '${id(991)}'`,
					)
				).rows,
				[{ status: "attached", application_id: INVOICE }],
			);
			assert.equal(
				(
					await db.query(
						`select count(*) from deal_phase_change where deal_id = '${DEAL}'`,
					)
				).rows[0].count,
				"4",
			);
		});
	});
}

test("concurrent invoice captures keep both sources and one undoable application", async () => {
	const owner = await connect("none");
	const first = await connect();
	const second = await connect();
	const deal = id(992);
	const paymentId = id(993);
	try {
		await owner.query(`insert into phase values ('closed', 'Closed') on conflict do nothing;
			insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Resend Deal', '${TEAMMATE}');
			insert into deal_party values ('${deal}', '${CLIENT}', 'client');
			insert into commission (deal_id, gross) values ('${deal}', 1000);
			${payment({ id: paymentId, deal_id: deal, amount: 500 })};
			insert into deal_phase_change values ('${deal}', '2026-03-01', 'legal', 'Example prior phase');
			${invoiceEmail({ deal_id: deal, payment_id: paymentId, deal_name: "Example Resend Deal" })}`);
		await first.query(`begin; ${asJob("lead_stage")}; ${APPLY_INVOICE}`);
		await second.query(`begin; ${asJob("lead_stage")}`);
		const { pid } = (await second.query("select pg_backend_pid() as pid"))
			.rows[0];
		let settled = false;
		const applying = second
			.query(
				`${resendEmail({ deal_id: deal, payment_id: paymentId, deal_name: "Example Resend Deal" })}; ${APPLY_RESEND}`,
			)
			.finally(() => {
				settled = true;
			});
		let blocked = false;
		while (!settled && !blocked)
			blocked = (
				await owner.query("select pg_blocking_pids($1) <> '{}' as blocked", [
					pid,
				])
			).rows[0].blocked;
		await first.query("commit");
		await applying;
		await second.query("commit");
		assert.equal(blocked, true);
		assert.deepEqual(
			(
				await owner.query(`select status, application_id from invoice_email
			where deal_id = '${deal}' order by id`)
			).rows,
			[
				{ status: "applied", application_id: null },
				{ status: "attached", application_id: INVOICE },
			],
		);
		assert.equal(
			(
				await owner.query(
					`select count(*) from deal_phase_change where deal_id = '${deal}' and phase = 'closed'`,
				)
			).rows[0].count,
			"1",
		);
		await first.query(`${asUser(USER)}; ${UNDO_INVOICE}`);
		assert.equal(
			(
				await owner.query(
					`select invoiced_on from commission_payment where id = '${paymentId}'`,
				)
			).rows[0].invoiced_on,
			null,
		);
		assert.equal(
			(
				await owner.query(
					`select phase from deal_phase_change where deal_id = '${deal}' order by happened_at desc limit 1`,
				)
			).rows[0].phase,
			"legal",
		);
	} finally {
		await first.query("rollback");
		await second.query("rollback");
		await owner.query(`delete from invoice_email where deal_id = '${deal}';
			delete from deal_phase_change where deal_id = '${deal}';
			delete from commission_payment where deal_id = '${deal}';
			delete from commission where deal_id = '${deal}';
			delete from deal_party where deal_id = '${deal}'; delete from deal where id = '${deal}'`);
		await first.end();
		await second.end();
		await owner.end();
	}
});

test("imported resends must reference one original application with the same target and date", () =>
	assertOwnerRefusals([
		[
			`${INVOICE_SETUP}; ${invoiceEmail()}; ${APPLY_INVOICE}; ${resendEmail()};
			alter table invoice_email disable trigger invoice_email_transition;
			update invoice_email set status = 'applied',
				prior_phase_at = (select prior_phase_at from invoice_email where id = '${INVOICE}'),
				applied_phase_at = (select applied_phase_at from invoice_email where id = '${INVOICE}'),
				payment_change_id = (select payment_change_id from invoice_email where id = '${INVOICE}')
			where id = '${RESEND}'`,
			"invoice_email_one_application",
		],
		...[
			{ status: "attached" },
			{ status: "captured", application_id: INVOICE },
			{
				status: "attached",
				application_id: INVOICE,
				prior_invoiced_on: "2026-03-01",
			},
		].map(
			(row): Case => [
				`${INVOICE_SETUP}; ${invoiceEmail()}; ${APPLY_INVOICE}; ${resendEmail(row)}`,
				"invoice_email_attachment_whole",
			],
		),
		...[
			{ application_id: RESEND },
			{ application_id: INVOICE, email_date: "2026-04-02" },
		].map(
			(row): Case => [
				`${INVOICE_SETUP}; ${invoiceEmail()}; ${APPLY_INVOICE};
			${resendEmail({ status: "attached", ...row })}`,
				"invoice_email_application_id_deal_id_payment_id_email_date_fkey",
			],
		),
	]));

test("Home vendor focus migration times out on a conflicting app_user writer", async (t) => {
	const copy = copyTest();
	await copy.setup();
	t.after(copy.cleanup);
	await copy.db.query("drop table next.home_vendor_focus");
	const migration = await readSchema("add-home-vendor-focus.sql");
	const migrator = new pg.Client({ connectionString: copy.connectionString });
	await migrator.connect();
	try {
		await copy.db.query(
			"begin; lock table next.app_user in row exclusive mode",
		);
		await migrator.query("set statement_timeout = '3s'");
		await assert.rejects(migrator.query(migration), { code: "55P03" });
	} finally {
		await migrator.end();
		await copy.db.query("rollback");
	}
});

test("Home vendor focus installs the same private choice table on upgrade and replay", async (t) => {
	const copy = copyTest();
	await copy.setup();
	t.after(copy.cleanup);
	const metadata = async () => {
		await copy.db.query("set search_path = pg_catalog");
		const catalog = (await readOntologyCatalog(copy.db)).filter(({ object }) =>
			object.startsWith("next.home_vendor_focus"),
		);
		const { rows: indexes } = await copy.db.query(
			"select indexdef from pg_indexes where schemaname = 'next' and tablename = 'home_vendor_focus' order by indexname",
		);
		assert.equal(indexes.length, 2);
		return { catalog, indexes };
	};
	const fresh = await metadata();
	await copy.db.query("drop table next.home_vendor_focus");
	const migration = await readSchema("add-home-vendor-focus.sql");
	await copy.db.query(migration);
	assert.deepEqual(await metadata(), fresh);
	await copy.db.query(`set search_path = next, pg_catalog; ${asJob("old_system")}; ${USERS};
		insert into home_vendor_focus values ('${USER}', '2026-12-15', 'day', null, null, 'exit')`);
	await copy.db.query(migration);
	assert.deepEqual(await metadata(), fresh);
	assert.deepEqual(
		(await copy.db.query("select choice from next.home_vendor_focus")).rows,
		[{ choice: "exit" }],
	);
});

test("Home vendor focus checks choice shape and restricts reads and writes to the direct partner", async (t) => {
	const copy = copyTest();
	await copy.setup();
	t.after(copy.cleanup);
	const db = copy.db;
	await db.query(`${asJob("old_system")}; ${USERS};
		insert into home_vendor_focus values
		('${USER}', '2026-12-15', 'day', null, null, 'exit'),
		('${USER}', '2026-12-15', 'meeting', '${CLIENT}', null, 'skip'),
		('${TEAMMATE}', '2026-12-15', 'day', null, null, 'wrap');
		set role engine; set engine.job = ''; set engine.user_id = '${USER}'`);
	const rows = async () =>
		(await db.query("select kind, choice from home_vendor_focus order by kind"))
			.rows;
	const add = (date: string, shape: string, user = USER) =>
		`insert into home_vendor_focus values ('${user}', '${date}', ${shape})`;
	assert.deepEqual(await rows(), [
		{ kind: "day", choice: "exit" },
		{ kind: "meeting", choice: "skip" },
	]);
	for (const [date, shape] of [
		["infinity", "'day', null, null, 'exit'"],
		["2026-12-16", "'day', null, null, 'skip'"],
		["2026-12-16", "'meeting', null, null, 'invited'"],
		["2026-12-16", `'intro', '${CLIENT}', null, 'skip'`],
		["2026-12-16", `'intro', '${AGENT}', '${CLIENT}', 'introduced'`],
		["2026-12-16", `'quiet', '${CLIENT}', '${AGENT}', 'followed_up'`],
		["2026-12-16", "'other', null, null, 'exit'"],
	] as const)
		await assert.rejects(db.query(add(date, shape)), { code: "23514" });
	await assert.rejects(
		db.query(add("2026-12-15", "'day', null, null, 'wrap'")),
		{ code: "23505" },
	);
	await db.query(
		add("2026-12-15", `'intro', '${CLIENT}', '${AGENT}', 'introduced'`),
	);
	await assert.rejects(
		db.query(add("2026-12-16", `'intro', '${CLIENT}', '${AGENT}', 'not_fit'`)),
		{ code: "23505" },
	);
	await assert.rejects(
		db.query(add("2026-12-16", "'day', null, null, 'wrap'", TEAMMATE)),
		{ code: "42501" },
	);
	await assert.rejects(db.query("delete from home_vendor_focus"), {
		code: "42501",
	});
	await assert.rejects(
		db.query("update home_vendor_focus set day = '2026-12-16'"),
		{ code: "42501" },
	);
	await assert.rejects(
		db.query("update home_vendor_focus set choice = 'exit' where kind = 'day'"),
		{ code: "42501" },
	);
	assert.equal(
		(
			await db.query(
				"update home_vendor_focus set choice = 'invited' where kind = 'meeting'",
			)
		).rowCount,
		0,
	);
	assert.equal(
		(
			await db.query(
				"update home_vendor_focus set choice = 'wrap' where kind = 'day'",
			)
		).rowCount,
		1,
	);
	assert.equal(
		(
			await db.query(
				"update home_vendor_focus set choice = 'exit' where kind = 'day'",
			)
		).rowCount,
		0,
	);
	await db.query("set engine.job = 'old_system'");
	assert.deepEqual(await rows(), []);
	await assert.rejects(
		db.query(add("2026-12-16", "'day', null, null, 'exit'")),
		{ code: "42501" },
	);
	await db.query("reset role; set role engine_reader");
	await assert.rejects(db.query("select from home_vendor_focus"), {
		code: "42501",
	});
});

test("post-close migration keeps approved partner edits and publishes only once", async (t) => {
	const actor = id(970);
	const steps = ["testimonial_request", "referral_thank_you"];
	const schema = (await readSchema("next.sql")).replace(
		/,\n[^\n]*\('testimonial_request'[^\n]*\n[^\n]*\('referral_thank_you'[^\n]*/,
		"",
	);
	await withSnapshot(async (url, template) => {
		await loadNextSection(url, schema);
		const copy = copyTest({ template });
		await copy.setup();
		t.after(copy.cleanup);
		await copy.db.query(`
		${asJob("old_system")};
		insert into deal_kind values ('lease', 'Lease'), ('purchase', 'Purchase'), ('other', 'Other');
		insert into phase (slug, label)
		select phase, phase from (select distinct phase from workflow_baseline()) phases;
		select seed_knowledge_workflows();
		insert into party (id, kind, name) values ('${actor}', 'person', 'Example Workflow Partner');
		insert into app_user (id, slug, is_account_partner) values ('${actor}', 'example_workflow_partner', true);
		insert into todo (key, completion_mode)
		values ('example_partner_follow_up', 'partner_checked'), ('example_scoped_follow_up', 'partner_checked');
		${asUser(actor)};
		select decide_knowledge_revision(id, 1, 'draft', 'proposed') from workflow;
		select decide_knowledge_revision(id, 1, 'proposed', 'approved',
			knowledge_business_day() - 2, knowledge_business_day() - 2) from workflow;
		insert into knowledge_revision (item_id, title, notes, playbook_gates)
		select id, 'Example updated lease workflow', 'Example partner instructions',
			'[{"key":"example_gate","target_phase":"closed","label":"Example gate",
				"all_of":[{"label":"Follow-up recorded","todo_keys":["example_partner_follow_up"]}],"any_of":[]}]'
		from workflow where (deal_kind, selector) = ('lease', 'standard');
	`);
		const {
			rows: [lease],
		} = await copy.db.query<{ id: string }>(
			"select item_id as id from knowledge_revision where version = 2",
		);
		assert.ok(lease);
		const workflow = lease.id;
		await copy.db.query(`
		${asUser(actor)};
		insert into knowledge_revision_topic (item_id, version, topic)
		values ('${workflow}', 2, 'deal_workflow'), ('${workflow}', 2, 'client_education');
		insert into knowledge_source (item_id, version, locator, observed_on)
		values ('${workflow}', 2, 'Example working notes', knowledge_business_day() - 3);
		insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common)
		select workflow_id, 2, todo_key, phase, position, label, common
		from playbook_step where (workflow_id, version) = ('${workflow}', 1);
		insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common,
			notes, owner_role, track, subtasks, coaching, resources)
		values
			('${workflow}', 2, 'example_partner_follow_up', 'closed', 101, 'Example partner follow-up', true,
				'Example note', 'client', 'after_close', array['Example subtask'], array['Example coaching'],
				'[{"title":"Example resource","href":"https://example.test/resource"}]'),
			('${workflow}', 2, 'example_scoped_follow_up', 'closed', 3, 'Example scoped follow-up', false,
				'Example scope note', 'vendor', 'conditional', '{}', '{}', '[]');
		insert into deal (id, name, kind, owner_user_id)
		values ('${id(971)}', 'Example scoped deal', 'lease', '${actor}');
		insert into knowledge_scope (item_id, version, todo_key, deal_id)
		values ('${workflow}', 2, 'example_scoped_follow_up', '${id(971)}');
		select decide_knowledge_revision('${workflow}', 2, 'draft', 'proposed');
		select decide_knowledge_revision('${workflow}', 2, 'proposed', 'approved',
			knowledge_business_day() - 1, knowledge_business_day() - 2);
	`);
		const contents = async (version: number) => {
			const { rows } = await copy.db.query(
				`select
				to_jsonb(r) - array['version', 'approved_at', 'home_review_id', 'changed_at',
					'changed_by_user_id', 'changed_by_job', 'changed_for_user_id'] as revision,
				(select jsonb_agg(to_jsonb(s) - array['version', 'changed_at', 'changed_by_user_id', 'changed_by_job', 'changed_for_user_id'] order by todo_key) from playbook_step s
					where (s.workflow_id, s.version) = (r.item_id, r.version)
						and s.todo_key <> all($3)) as steps,
				(select array_agg(topic order by topic) from knowledge_revision_topic t
					where (t.item_id, t.version) = (r.item_id, r.version)) as topics,
				(select jsonb_agg(to_jsonb(s) - array['id', 'version', 'changed_at', 'changed_by_user_id', 'changed_by_job', 'changed_for_user_id'] order by locator) from knowledge_source s
					where (s.item_id, s.version) = (r.item_id, r.version)) as sources,
				(select jsonb_agg(to_jsonb(s) - array['id', 'version', 'changed_at', 'changed_by_user_id', 'changed_by_job', 'changed_for_user_id'] order by todo_key) from knowledge_scope s
					where (s.item_id, s.version) = (r.item_id, r.version)) as scopes
			from knowledge_revision r where (r.item_id, r.version) = ($1, $2)`,
				[workflow, version, steps],
			);
			return rows;
		};
		const prior = await contents(2);
		const migration = await readSchema("add-post-close-checklist-steps.sql");
		const state = async () =>
			(
				await copy.db.query(
					`select w.id, r.version, r.status, r.approved_at, array_agg(s.todo_key order by s.todo_key) as follow_ups,
				(select max(version) from knowledge_revision where item_id = w.id) as latest_version
			from workflow w cross join lateral live_knowledge_revision(w.id) r
			join playbook_step s on (s.workflow_id, s.version) = (w.id, r.version)
			where s.todo_key = any($1)
			group by w.id, r.version, r.status, r.approved_at order by w.id`,
					[steps],
				)
			).rows;
		await copy.db.query(migration);
		assert.deepEqual(await contents(2), prior);
		assert.deepEqual(await contents(3), prior);
		const published = await state();
		assert.equal(published.length, 4);
		for (const row of published) {
			assert.partialDeepStrictEqual(row, {
				version: row.id === workflow ? 3 : 2,
				latest_version: row.version,
				status: "approved",
				follow_ups: [...steps].sort(),
			});
		}
		const followUps = (
			await copy.db.query(
				`select s.todo_key, s.phase, s.position, s.common, t.completion_mode
			from playbook_step s join todo t on t.key = s.todo_key
			where (s.workflow_id, s.version) = ($1, 3) and s.todo_key = any($2)
			order by s.position`,
				[workflow, steps],
			)
		).rows;
		assert.deepEqual(followUps, [
			{
				todo_key: "referral_thank_you",
				phase: "closed",
				position: 4,
				common: true,
				completion_mode: "partner_checked",
			},
			{
				todo_key: "testimonial_request",
				phase: "closed",
				position: 102,
				common: true,
				completion_mode: "partner_checked",
			},
		]);

		await copy.db.query(migration);
		assert.deepEqual(await state(), published);
		assert.deepEqual(await contents(3), prior);
	});
});
