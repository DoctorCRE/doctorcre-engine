import assert from "node:assert/strict";
import { test } from "node:test";
import {
	buildLeadSuggestions,
	buildOwnerLeadSuggestions,
	centralDay,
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

const pick = (
	leads: SuggestionLead[],
	items: RadarItem[] = [],
	limit?: number,
) =>
	buildLeadSuggestions(leads, items, today, limit).map(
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
	assert.deepEqual(
		pick(
			[
				lead("f", noRadar),
				lead("e", noLease),
				lead("d", noStep),
				lead("c", noEmail),
				lead("b", noInquiry),
				lead("a", all),
			],
			[radar("r1")],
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

test("Territory Radar prefers an exact market, then medical, relevance, tier, recency and ID", () => {
	const inMarket = {
		market: { id: "m1", name: "Example Market" },
		city: "Harbor City",
	};
	const signalFor = (items: RadarItem[]) =>
		buildLeadSuggestions([lead("a", inMarket)], items, today)[0]?.radar_signal
			?.item_id;
	const cityMedical = radar("city", { category: "medical", relevance: 99 });
	const marketRetail = radar("market", {
		market_id: "m1",
		corridor: "bay",
		jurisdiction: "Elsewhere",
	});
	assert.equal(signalFor([cityMedical, marketRetail]), "market");
	assert.equal(
		signalFor([
			radar("r", { market_id: "m1" }),
			radar("m", { market_id: "m1", category: "medical" }),
		]),
		"m",
	);
	assert.equal(
		signalFor([
			radar("low", { relevance: 10 }),
			radar("high", { relevance: 90 }),
		]),
		"high",
	);
	assert.equal(
		signalFor([
			radar("t3", { signal_tier: 3 }),
			radar("t1", { signal_tier: 1 }),
		]),
		"t1",
	);
	assert.equal(
		signalFor([
			radar("old", { published_at: "2026-11-01T00:00:00Z" }),
			radar("new", { published_at: null, detected_at: "2026-12-05T00:00:00Z" }),
		]),
		"new",
	);
	assert.equal(signalFor([radar("b"), radar("a")]), "a");
	assert.equal(
		signalFor([radar("other", { market_id: "m2", jurisdiction: "Elsewhere" })]),
		undefined,
	);
});

test("a city matches a radar corridor or jurisdiction ignoring case and spaces", () => {
	const [byCorridor] = buildLeadSuggestions(
		[lead("a", { city: "  PENSACOLA " })],
		[radar("r", { jurisdiction: "Elsewhere", category: "medical" })],
		today,
	);
	assert.deepEqual(byCorridor?.radar_signal, {
		item_id: "r",
		title: "Example project r",
		category: "medical",
		corridor: "pensacola",
		source_url: "https://news.example.test/r",
		published_at: "2026-12-01T00:00:00+00:00",
	});
	assert.deepEqual(
		pick(
			[lead("a", { city: "harbor city" }), lead("blank", { city: " " })],
			[
				radar("r", { corridor: "bay" }),
				radar("blank", { corridor: "bay", jurisdiction: " " }),
			],
		).map(([id]) => id),
		["a"],
	);
});

test("Territory Radar leads rank medical, then relevance, then tier, then name", () => {
	const item = (city: string, fields: Partial<RadarItem>) =>
		radar(city, { jurisdiction: city, ...fields });
	assert.deepEqual(
		pick(
			[
				lead("tier", { city: "c4" }),
				lead("plain", { city: "c3", name: "Example 0" }),
				lead("relevant", { city: "c2" }),
				lead("medical", { city: "c1" }),
				lead("plain2", { city: "c3", name: "Example 1" }),
			],
			[
				item("c1", { category: "medical", relevance: 1 }),
				item("c2", { relevance: 90 }),
				item("c3", { relevance: 50, signal_tier: 2 }),
				item("c4", { relevance: 50, signal_tier: 4 }),
			],
		).map(([id]) => id),
		["medical", "relevant", "plain", "plain2", "tier"],
	);
});

test("a long radar title is cut at a word to keep the reason within 120 characters", () => {
	const title = `${"Example medical office building ".repeat(6)}phase two`;
	const [only] = buildLeadSuggestions(
		[lead("a", { city: "Harbor City" })],
		[radar("r", { title, category: "mixed_use" })],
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
		]).sort(([a], [b]) => a.localeCompare(b)),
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
