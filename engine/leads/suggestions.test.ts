import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
	insightSubjectKey,
	type RecordInsight,
	recordInsightExamples,
} from "../../shared/record-insight.ts";
import type { LocalContextMeta } from "../record-insights/read.ts";
import { doorTest } from "../test-door.ts";
import {
	buildLeadSuggestions,
	buildOwnerLeadSuggestions,
	centralDay,
	type LeadSuggestionInsights,
	type RadarItem,
	type SuggestionLead,
} from "./suggestions.ts";

const today = "2026-12-10";

function lead(id: string, fields: Partial<SuggestionLead> = {}) {
	return {
		id,
		party_id: `party-${id}`,
		name: `Example ${id}`,
		practice_name: null,
		specialty: null,
		city: null,
		market: null,
		stage: "new",
		stage_label: "New",
		owner: null,
		contact_eligible: true,
		do_not_contact: false,
		is_deal: false,
		next_action_date: null,
		est_lease_event: null,
		last_touch: null,
		updated_at: "2026-12-01T00:00:00+00:00",
		new_from_email: false,
		last_outbound_kind: null,
		last_outbound_at: null,
		new_inquiry: false,
		inquiry: null,
		reachability: { classification: "research", source_inputs: null },
		...fields,
	} satisfies SuggestionLead;
}

function radar(id: string, fields: Partial<RadarItem> = {}) {
	return {
		id,
		market_id: null,
		corridor: "pensacola",
		jurisdiction: "Harbor City",
		category: "retail",
		signal_tier: 3,
		relevance: 50,
		title: `Example project ${id}`,
		source_url: `https://news.example.test/${id}`,
		published_at: "2026-12-01T00:00:00+00:00",
		detected_at: "2026-12-02T00:00:00+00:00",
		...fields,
	} satisfies RadarItem;
}

const reachable = {
	reachability: {
		classification: "research",
		source_inputs: { email: "lead@example.test", cell: null, phone: null },
	},
} satisfies Partial<SuggestionLead>;

function localInsight(
	id: string,
	fields: {
		title?: string;
		event_date?: string;
		date_basis?: "published" | "detected";
	} = {},
): Extract<RecordInsight, { kind: "local_context" }> {
	return {
		...recordInsightExamples.local_context,
		source_id: id,
		event_date: fields.event_date ?? "2026-12-01T00:00:00+00:00",
		date_basis: fields.date_basis ?? "published",
		evidence: {
			...recordInsightExamples.local_context.evidence,
			radar_item_id: id,
			radar_item_title: fields.title ?? `Example project ${id}`,
			source_url: `https://news.example.test/${id}`,
		},
	};
}

function insightsOf(
	entries: readonly [
		lead: SuggestionLead,
		insight: RecordInsight,
		meta?: LocalContextMeta,
	][],
): LeadSuggestionInsights {
	const winners = new Map<
		ReturnType<typeof insightSubjectKey>,
		RecordInsight
	>();
	const localContextMeta = new Map<
		ReturnType<typeof insightSubjectKey>,
		LocalContextMeta
	>();
	for (const [row, insight, meta] of entries) {
		const subject = insightSubjectKey({ kind: "lead", id: row.party_id });
		winners.set(subject, insight);
		if (meta) localContextMeta.set(subject, meta);
	}
	return { winners, localContextMeta };
}

const pick = (
	leads: SuggestionLead[],
	evidence: LeadSuggestionInsights | RadarItem[] = [],
	limit?: number,
) =>
	buildLeadSuggestions(leads, evidence, today, limit).map(
		({ lead_id, reason_kind, reason_summary }) => [
			lead_id,
			reason_kind,
			reason_summary,
		],
	);

test("each lead shows its strongest recorded reason, strongest kind first", () => {
	const all = {
		new_inquiry: true,
		inquiry: { offer_label: "Lease timeline audit" },
		new_from_email: true,
		next_action_date: "2026-12-01",
		est_lease_event: "2027-06-01",
		city: "Harbor City",
		stage: "engaged",
		...reachable,
	} satisfies Partial<SuggestionLead>;
	const { inquiry: _, new_inquiry: __, ...noInquiry } = all;
	const { new_from_email: ___, ...noEmail } = noInquiry;
	const { next_action_date: ____, ...noStep } = noEmail;
	const { est_lease_event: _____, ...noLease } = noStep;
	const { city: ______, ...noRadar } = noLease;
	const a = lead("a", all);
	const b = lead("b", noInquiry);
	const c = lead("c", noEmail);
	const d = lead("d", noStep);
	const e = lead("e", noLease);
	const f = lead("f", noRadar);
	const radarMatch = localInsight("r1");
	const radarMeta: LocalContextMeta = {
		category: "retail",
		corridor: "pensacola",
	};
	assert.deepEqual(
		pick(
			[f, e, d, c, b, a],
			insightsOf([
				[a, recordInsightExamples.inquiry],
				[b, radarMatch, radarMeta],
				[c, radarMatch, radarMeta],
				[d, radarMatch, radarMeta],
				[e, radarMatch, radarMeta],
			]),
		),
		[
			["a", "new_inquiry", "Unseen inquiry: Lease timeline audit"],
			["b", "new_from_email", "New lead from email awaiting review"],
			["c", "overdue_next_step", "Next step due 2026-12-01"],
			["d", "upcoming_lease_window", "Estimated lease window 2027-06-01"],
			[
				"e",
				"territory_radar_signal",
				"Territory Radar (retail): Example project r1",
			],
			["f", "quiet_active_lead", "Active stage with no recorded touch"],
		],
	);
});

test("an unseen inquiry without an offer says it is a marketing inquiry", () => {
	assert.deepEqual(pick([lead("a", { new_inquiry: true })]), [
		["a", "new_inquiry", "Unseen marketing inquiry"],
	]);
});

test("restricted, deal, closed and ineligible leads are never suggested", () => {
	const signal = { new_from_email: true } satisfies Partial<SuggestionLead>;
	assert.deepEqual(
		pick([
			lead("dnc", { ...signal, do_not_contact: true }),
			lead("deal", { ...signal, is_deal: true }),
			lead("archived", { ...signal, stage: "archived" }),
			lead("won", { ...signal, stage: "closed_won" }),
			lead("lost", { ...signal, stage: "closed_lost" }),
			lead("held", { ...signal, contact_eligible: false }),
			lead("ok", signal),
		]),
		[["ok", "new_from_email", "New lead from email awaiting review"]],
	);
});

test("no signal and no leads give no suggestions", () => {
	assert.deepEqual(buildLeadSuggestions([], [radar("r")], today), []);
	assert.deepEqual(
		pick([lead("a", { city: "Elsewhere", stage: "qualified" })], [radar("r")]),
		[],
	);
});

test("inquiries and email leads show the most recently changed first", () => {
	const at = (updated_at: string) =>
		({ new_from_email: true, updated_at }) satisfies Partial<SuggestionLead>;
	assert.deepEqual(
		pick([
			lead("b", at("2026-12-01T00:00:00Z")),
			lead("c", { ...at("2026-12-01T00:00:00Z"), name: "Example a" }),
			lead("a", at("2026-12-05T00:00:00Z")),
		]).map(([id]) => id),
		["a", "c", "b"],
	);
});

test("next steps due today or earlier show the earliest date first", () => {
	assert.deepEqual(
		pick([
			lead("future", { next_action_date: "2026-12-11" }),
			lead("today", { next_action_date: today }),
			lead("late", { next_action_date: "2026-11-02" }),
			lead("tie", { next_action_date: today, name: "Example a" }),
		]).map(([id, kind]) => [id, kind]),
		[
			["late", "overdue_next_step"],
			["tie", "overdue_next_step"],
			["today", "overdue_next_step"],
		],
	);
});

test("only valid lease dates within the next 540 days count", () => {
	assert.deepEqual(
		pick([
			lead("past", { est_lease_event: "2026-12-09" }),
			lead("edge", { est_lease_event: "2028-06-02" }),
			lead("beyond", { est_lease_event: "2028-06-03" }),
			lead("invalid", { est_lease_event: "2027-02-30" }),
			lead("loose", { est_lease_event: "2027-1-5" }),
			lead("today", { est_lease_event: today }),
		]).map(([id, , summary]) => [id, summary]),
		[
			["today", "Estimated lease window 2026-12-10"],
			["edge", "Estimated lease window 2028-06-02"],
		],
	);
});

test("only verified local context fills the Radar slot while raw Radar items and other insights do not", () => {
	const candidate = lead("a", {
		market: { id: "m1", name: "Example Market" },
		city: "Harbor City",
	});
	assert.deepEqual(
		buildLeadSuggestions([candidate], [radar("r", { market_id: "m1" })], today),
		[],
	);
	assert.deepEqual(
		buildLeadSuggestions(
			[candidate],
			insightsOf([[candidate, recordInsightExamples.warm_reply]]),
			today,
		),
		[],
	);
	const matched = localInsight("m");
	const [suggested] = buildLeadSuggestions(
		[candidate],
		insightsOf([
			[candidate, matched, { category: "medical", corridor: "bay" }],
		]),
		today,
	);
	assert.equal(suggested?.reason_kind, "territory_radar_signal");
	assert.equal(suggested?.radar_signal?.item_id, "m");
	assert.deepEqual(suggested?.insight, matched);
});

test("verified local context populates radar_signal and omits published_at when detected", () => {
	const target = lead("a", { city: "  PENSACOLA " });
	const [published] = buildLeadSuggestions(
		[target],
		insightsOf([
			[
				target,
				localInsight("r"),
				{ category: "medical", corridor: "pensacola" },
			],
		]),
		today,
	);
	assert.deepEqual(published?.radar_signal, {
		item_id: "r",
		title: "Example project r",
		category: "medical",
		corridor: "pensacola",
		source_url: "https://news.example.test/r",
		published_at: "2026-12-01T00:00:00+00:00",
	});
	const [detected] = buildLeadSuggestions(
		[target],
		insightsOf([
			[
				target,
				localInsight("d", { date_basis: "detected" }),
				{ category: "medical", corridor: "pensacola" },
			],
		]),
		today,
	);
	assert.equal(detected?.radar_signal?.published_at, null);
});

test("verified local context leads rank newest event date first, then name, then ID", () => {
	const newest = lead("newest", { name: "Example 2" });
	const olderA = lead("older-a", { name: "Example 0" });
	const olderB = lead("older-b", { name: "Example 1" });
	const oldest = lead("oldest", { name: "Example 0" });
	const meta: LocalContextMeta = { category: "medical", corridor: "pensacola" };
	assert.deepEqual(
		pick(
			[oldest, olderB, newest, olderA],
			insightsOf([
				[
					newest,
					localInsight("n", { event_date: "2026-12-08T12:00:00Z" }),
					meta,
				],
				[
					olderA,
					localInsight("a", { event_date: "2026-12-05T12:00:00Z" }),
					meta,
				],
				[
					olderB,
					localInsight("b", { event_date: "2026-12-05T12:00:00Z" }),
					meta,
				],
				[
					oldest,
					localInsight("o", { event_date: "2026-12-01T12:00:00Z" }),
					meta,
				],
			]),
		).map(([id]) => id),
		["newest", "older-a", "older-b", "oldest"],
	);
});

test("a long radar title is cut at a word to keep the reason within 120 characters", () => {
	const title = `${"Example medical office building ".repeat(6)}phase two`;
	const target = lead("a", { city: "Harbor City" });
	const [only] = buildLeadSuggestions(
		[target],
		insightsOf([
			[
				target,
				localInsight("r", { title }),
				{ category: "mixed_use", corridor: "pensacola" },
			],
		]),
		today,
	);
	assert.ok(only);
	assert.ok(only.reason_summary.length <= 120);
	assert.equal(
		only.reason_summary,
		"Territory Radar (mixed use): Example medical office building Example medical office building Example medical office…",
	);
	assert.equal(only.radar_signal?.title, title);
});

test("quiet active leads need a contact route and 14 days without a touch", () => {
	assert.deepEqual(
		pick([
			lead("recent", {
				...reachable,
				stage: "qualified",
				last_touch: "2026-11-27T12:00:00Z",
			}),
			lead("quiet", {
				...reachable,
				stage: "qualified",
				last_touch: "2026-11-26T12:00:00Z",
			}),
			lead("no-route", { stage: "qualified" }),
			lead("reachable", {
				stage: "outreach_active",
				reachability: { classification: "reachable", source_inputs: null },
			}),
			lead("blank-route", {
				stage: "engaged",
				reachability: {
					classification: "research",
					source_inputs: { email: " ", cell: null, phone: "" },
				},
			}),
			lead("new-stage", { ...reachable, stage: "new" }),
			lead("nurture", { ...reachable, stage: "nurture_drip" }),
		]),
		[
			["quiet", "quiet_active_lead", "No recorded touch in 14 days"],
			["reachable", "quiet_active_lead", "Active stage with no recorded touch"],
		],
	);
});

test("quiet leads rank engaged, qualified, outreach, then never touched, then oldest touch", () => {
	const quiet = (stage: string, last_touch: string | null, name?: string) =>
		({
			...reachable,
			stage,
			last_touch,
			...(name ? { name } : {}),
		}) satisfies Partial<SuggestionLead>;
	assert.deepEqual(
		pick([
			lead("outreach", quiet("outreach_active", null)),
			lead("qualified-old", quiet("qualified", "2026-01-01T00:00:00Z")),
			lead("qualified-never", quiet("qualified", null)),
			lead("engaged-newer", quiet("engaged", "2026-11-01T00:00:00Z")),
			lead("engaged-older", quiet("engaged", "2026-10-01T00:00:00Z")),
			lead(
				"engaged-tie",
				quiet("engaged", "2026-10-01T00:00:00Z", "Example 0"),
			),
		]).map(([id]) => id),
		[
			"engaged-tie",
			"engaged-older",
			"engaged-newer",
			"qualified-never",
			"qualified-old",
			"outreach",
		],
	);
});

test("at most the limit is returned, eight by default", () => {
	const leads = Array.from({ length: 10 }, (_, i) =>
		lead(`l${i}`, { new_from_email: true }),
	);
	assert.equal(buildLeadSuggestions(leads, [], today).length, 8);
	assert.equal(buildLeadSuggestions(leads, [], today, 3).length, 3);
});

test("daily targets keep the global rank with up to ten per owner, including unclaimed", () => {
	const leads = [
		...Array.from({ length: 12 }, (_, i) =>
			lead(`unclaimed-${i}`, { ...reachable, new_from_email: true }),
		),
		...Array.from({ length: 12 }, (_, i) =>
			lead(`joe-${i}`, { ...reachable, owner: "joe", next_action_date: today }),
		),
		lead("dell", { ...reachable, owner: "dell", new_inquiry: true }),
	];
	const globallyRanked = buildLeadSuggestions(leads, [], today, leads.length);
	assert.deepEqual(
		buildOwnerLeadSuggestions([...leads, ...leads.slice(0, 1)], [], today),
		[
			globallyRanked[0],
			...globallyRanked.slice(1, 11),
			...globallyRanked.slice(13, 23),
		],
	);
});

test("daily targets skip a lead with neither phone nor email", () => {
	const signal = { new_from_email: true } satisfies Partial<SuggestionLead>;
	const routes = (
		source_inputs: SuggestionLead["reachability"]["source_inputs"],
	) =>
		({
			...signal,
			reachability: { classification: "research", source_inputs },
		}) satisfies Partial<SuggestionLead>;
	assert.deepEqual(
		buildOwnerLeadSuggestions(
			[
				lead("none", signal),
				lead("blank", routes({ email: " ", cell: null, phone: "" })),
				lead(
					"email",
					routes({ email: "lead@example.test", cell: null, phone: null }),
				),
				lead(
					"cell",
					routes({ email: null, cell: "+12025550100", phone: null }),
				),
				lead(
					"phone",
					routes({ email: null, cell: null, phone: "+12025550101" }),
				),
			],
			[],
			today,
		).map(({ lead_id }) => lead_id),
		["cell", "email", "phone"],
	);
});

test("an email lead someone already contacted shows that touch instead of awaiting review", () => {
	const touched = (
		last_outbound_kind: SuggestionLead["last_outbound_kind"],
		last_outbound_at: string,
	) =>
		({
			new_from_email: true,
			last_outbound_kind,
			last_outbound_at,
		}) satisfies Partial<SuggestionLead>;
	assert.deepEqual(
		pick([
			lead("a", touched("email", "2026-12-04T03:00:00Z")),
			lead("b", touched("call", "2026-12-05T15:00:00Z")),
			lead("c", touched("meeting", "2026-12-06T15:00:00Z")),
		]),
		[
			["a", "new_from_email", "Lead from email · emailed 2026-12-03"],
			["b", "new_from_email", "Lead from email · called 2026-12-05"],
			["c", "new_from_email", "Lead from email · met 2026-12-06"],
		],
	);
});

test("a touch late at night counts on its Central day", () => {
	assert.equal(centralDay("2026-12-10T05:30:00Z"), "2026-12-09");
	assert.deepEqual(
		pick([
			lead("a", {
				...reachable,
				stage: "engaged",
				last_touch: "2026-11-27T03:00:00Z",
			}),
		]),
		[["a", "quiet_active_lead", "No recorded touch in 14 days"]],
	);
});

test("S06/S10 loss of story visibility cannot fall back to a city match or remove a due call", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-28T18:00:00Z"),
	});
	const { db, setup, cleanup, save } = doorTest();
	await setup();
	t.after(cleanup);
	const partner = randomUUID();
	const local = randomUUID();
	const due = randomUUID();
	const item = randomUUID();
	await db.query(`
		set engine.job='old_system';
		insert into party(id,kind,name) values ('${partner}','person','Example partner');
		insert into app_user(id,slug,is_account_partner) values ('${partner}','joe',true);
		insert into how_found values ('referral','Referral');
		insert into role values ('lead','Lead');
		insert into stage values ('lead','opportunity','Opportunity');
		insert into party(id,kind,name,city,how_found) values
			('${local}','person','Example local','Example Inlet','referral'),
			('${due}','person','Example due','Example Inlet','referral');
		insert into party_role(party_id,role,stage,owner_user_id) values
			('${local}','lead','opportunity','${partner}'), ('${due}','lead','opportunity','${partner}');
		insert into party_email(party_id,address,label,is_primary) values
			('${local}','local@example.test','work',true), ('${due}','due@example.test','work',true);
		insert into specialty values ('example-dental','Dental');
		insert into party_specialty(person_id,specialty) values ('${local}','example-dental'), ('${due}','example-dental');
		insert into market(name) values ('Example Inlet');
		insert into next_step(party_id,what,due_on,owner_party_id) values ('${due}','Call','2026-12-28','${partner}');
		with run as (
			insert into territory_radar_run(run_key,collector_version,started_at,finished_at,request_hash,items_received)
			values (gen_random_uuid(),'example','2026-12-27','2026-12-27',repeat('a',64),1) returning id
		)
		insert into territory_radar_item(id,fingerprint,story_key,source_id,first_run_id,last_run_id,
			external_id,corridor,market_id,jurisdiction,category,stage,signal_tier,confidence,relevance,
			title,summary,source_url,source_name,published_at,detected_at,updated_at)
		select '${item}',repeat('b',64),repeat('c',64),'civicclerk-escambiacofl',run.id,run.id,
			'example','pensacola',market.id,'Example Inlet','medical','filed',1,'official',80,
			'Example dental permit filed','Permitted use: Dental.','https://permits.example.test/1','Example permits',
			'2026-12-27T15:00Z','2026-12-27T15:00Z','2026-12-27T15:00Z'
		from run cross join market where market.name='Example Inlet'`);
	async function calls() {
		const [status, body] = await save(
			{ user: "joe" },
			"leads/call-list",
			{},
			"GET",
		);
		assert.equal(status, 200);
		assert.ok(Array.isArray(body.items));
		return body.items;
	}
	const before = await calls();
	assert.deepEqual(
		before.map((row) => row.party_id),
		[due, local],
	);
	await db.query(
		"revoke select on territory_radar_partner_state from engine_reader",
	);
	const after = await calls();
	assert.deepEqual(
		after.map((row) => row.party_id),
		[due],
	);
	assert.equal(after[0].reason_kind, "overdue_next_step");
	assert.equal(after[0].insight, undefined);
	assert.equal(before[1].insight?.source_id, item);
});
