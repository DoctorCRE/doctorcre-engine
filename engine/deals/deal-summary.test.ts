import assert from "node:assert/strict";
import { test } from "node:test";
import {
	buildDealSummaryBrief,
	type DealSummaryFacts,
	noteDigests,
} from "./deal-summary.ts";

const quiet: DealSummaryFacts = {
	today: "2026-03-10",
	phase_label: "Touring",
	cohort: "open",
	outcome: null,
	parked: false,
	attention: null,
	offers: [],
	next_actions: [],
	next_critical_date: null,
	correspondence: [],
	email_follow_ups: [],
	holders: [],
	thread: [],
	activities: [],
	properties: [],
	signal_times: [],
};

const offer = (
	status: string,
	from_party_name: string | null,
	offered_at: string | null = null,
	round: number | null = 1,
) => ({ status, from_party_name, offered_at, round });

const note = (
	id: string,
	created_at: string,
	text: string,
	origin: "partner" | "ai_import" | "system" = "ai_import",
	actor: string | null = origin === "partner" ? "dell" : "agent",
) => ({ id, kind: "note", actor, text, created_at, origin });

const step = (
	display_title: string,
	due_on: string | null,
	owner: string | null = null,
) => ({ status: "open", owner, due_on, display_title });

const email = (happened_at: string, summary: string | null) => ({
	activity_id: `email-${happened_at}`,
	happened_at,
	kind: "email" as const,
	sender: "landlord@example.test",
	sender_name: "Example Landlord",
	subject: "Example revised terms",
	summary,
});

test("a deal with only its phase gets a fallback summary", () => {
	assert.deepEqual(buildDealSummaryBrief(quiet), {
		headline: "Touring",
		narrative: "The deal is in the Touring phase.",
		waiting_on: null,
		open_issues: [],
		updated_at: "2026-03-10T00:00:00.000Z",
		source: "fallback",
	});
});

test("a deal with no phase and no activity has nothing to summarize", () => {
	assert.equal(buildDealSummaryBrief({ ...quiet, phase_label: null }), null);
});

test("the latest email summary and open offer drive the synthesis", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		phase_label: "Negotiating",
		offers: [offer("open", "Example Landlord")],
		next_actions: [step("Example send the counter", "2026-03-20", "joe")],
		correspondence: [
			email("2026-03-09T15:00:00.000Z", "The landlord accepted the TI ask"),
			email("2026-03-01T15:00:00.000Z", "An older summary"),
		],
		signal_times: ["2026-03-01T15:00:00Z", "2026-03-09T15:00:00Z", null],
	});
	assert.deepEqual(brief, {
		headline: "Negotiating · Open offer from Example Landlord",
		narrative:
			"The deal is in the Negotiating phase with 1 open offer and 1 open next step. On 2026-03-09, Example Landlord wrote that the landlord accepted the TI ask. Next step is Example send the counter, due 2026-03-20.",
		waiting_on: {
			role: "partner",
			name: "Joe",
			reason: "Example send the counter",
		},
		open_issues: [],
		updated_at: "2026-03-09T15:00:00.000Z",
		source: "synthesized",
	});
});

test("a proposal holder is who the deal waits on before any step owner", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		holders: [{ display_name: "Dell" }],
		next_actions: [step("Example call the client", null, "joe")],
	});
	assert.deepEqual(brief?.waiting_on, {
		role: "partner",
		name: "Dell",
		reason: "A proposal is waiting for review",
	});
});

test("open issues list attention, overdue steps, close deadlines and follow-ups, at most three", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		attention: { reason: "A critical date is within 7 days or past." },
		next_actions: [
			step("Example send the survey", "2026-03-01"),
			step("Example book the tour", "2026-03-05"),
			step("Example later step", "2026-04-01"),
		],
		next_critical_date: { kind: "due_diligence", due_on: "2026-03-15" },
		email_follow_ups: [{ title: "Example reply to the broker" }],
	});
	assert.deepEqual(brief?.open_issues, [
		"A critical date is within 7 days or past.",
		"Example send the survey was due 2026-03-01",
		"Example book the tour was due 2026-03-05",
	]);
	assert.equal(brief?.headline, "Touring · Overdue: Example send the survey");
});

test("repeated issues appear once", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		email_follow_ups: [
			{ title: "Example reply to the broker" },
			{ title: "Example reply to the broker" },
		],
	});
	assert.deepEqual(brief?.open_issues, ["Example reply to the broker"]);
});

test("a distant deadline is not an open issue", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		next_critical_date: { kind: "due_diligence", due_on: "2026-06-01" },
	});
	assert.deepEqual(brief?.open_issues, []);
	assert.equal(
		brief?.narrative,
		"The deal is in the Touring phase. The next deadline is Due diligence on 2026-06-01.",
	);
});

test("the headline stays within 140 characters", () => {
	for (const phase_label of ["P".repeat(141), "Example ".repeat(40)]) {
		const brief = buildDealSummaryBrief({ ...quiet, phase_label });
		assert.ok(brief);
		assert.equal(brief.headline.length, 140);
		assert.ok(brief.headline.endsWith("…"));
	}
});

test("parked, lost and closed deals say so", () => {
	assert.equal(
		buildDealSummaryBrief({ ...quiet, parked: true })?.narrative,
		"The deal is parked in the Touring phase.",
	);
	assert.equal(
		buildDealSummaryBrief({ ...quiet, cohort: "lost", outcome: "lost" })
			?.headline,
		"Lost",
	);
	const closed = buildDealSummaryBrief({
		...quiet,
		phase_label: null,
		cohort: "closed_won",
		offers: [offer("accepted", "Example Landlord")],
	});
	assert.equal(
		closed?.headline,
		"Closed · Offer from Example Landlord accepted",
	);
	assert.equal(closed?.narrative, "The deal closed with an accepted offer.");
});

test("updated_at is the newest signal, independent of the clock", () => {
	const facts = {
		...quiet,
		thread: [note("note-1", "2025-01-16T17:00:00Z", "Example imported note")],
		signal_times: [
			"2025-01-16 17:00:00+00",
			"2025-02-01T09:30:00.000Z",
			"not a time",
		],
	};
	assert.equal(
		buildDealSummaryBrief(facts)?.updated_at,
		"2025-02-01T09:30:00.000Z",
	);
	assert.equal(buildDealSummaryBrief(facts)?.source, "synthesized");
});

test("ended and parked deals claim no live work, waits or issues", () => {
	const history = {
		attention: { reason: "Example stale attention" },
		offers: [offer("open", "Example Landlord")],
		next_actions: [step("Example send the survey", "2026-03-01", "joe")],
		next_critical_date: { kind: "due_diligence", due_on: "2026-03-15" },
		email_follow_ups: [{ title: "Example reply to the broker" }],
		holders: [{ display_name: "Dell" }],
	};
	const ended = [
		{ cohort: "lost", outcome: "lost" as const, parked: false },
		{ cohort: "closed_won", outcome: "won" as const, parked: false },
		{ cohort: "open", outcome: null, parked: true },
	].map((state) => buildDealSummaryBrief({ ...quiet, ...history, ...state }));
	for (const brief of ended) {
		assert.ok(brief);
		assert.equal(brief.waiting_on, null);
		assert.deepEqual(brief.open_issues, []);
		assert.doesNotMatch(
			`${brief.headline} ${brief.narrative}`,
			/Overdue|open offer|Open offer|next step|Next:/,
		);
	}
	assert.deepEqual(
		ended.map((brief) => brief?.headline),
		[
			"Lost · Due diligence due 2026-03-15",
			"Closed · Due diligence due 2026-03-15",
			"Parked in Touring · Due diligence due 2026-03-15",
		],
	);
});

test("a closed renewal keeps its option notice as information", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		cohort: "closed_won",
		outcome: "won",
		next_actions: [step("Example confirm the renewal", "2026-03-01", "joe")],
		next_critical_date: { kind: "option_notice", due_on: "2026-03-12" },
	});
	assert.equal(
		brief?.narrative,
		"The deal closed. The next deadline is Option notice on 2026-03-12.",
	);
	assert.deepEqual(brief?.open_issues, []);
});

test("updated_at falls back to the read day and never throws on bad times", () => {
	assert.equal(
		buildDealSummaryBrief({ ...quiet, signal_times: ["2025-01-02"] })
			?.updated_at,
		"2025-01-02T00:00:00.000Z",
	);
	const blank = { ...quiet, today: "", signal_times: [null, "not a time"] };
	assert.equal(buildDealSummaryBrief(blank)?.updated_at, "");
});

test("recent tours, emails, notes, calls and offers read as one connected arc", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		phase_label: "Negotiating",
		offers: [offer("open", "Example Landlord", "2026-03-06T15:00:00Z", 2)],
		next_actions: [step("Example send the counter", "2026-03-20", "joe")],
		next_critical_date: { kind: "due_diligence", due_on: "2026-04-15" },
		properties: [
			{
				name: "Example Plaza",
				address: "100 Example Way",
				toured_at: "2026-03-02T16:00:00.000Z",
			},
			{
				name: null,
				address: "200 Example Way",
				toured_at: "2026-03-02T18:00:00.000Z",
			},
			{
				name: null,
				address: "300 Example Way",
				toured_at: "2025-11-01T18:00:00.000Z",
			},
		],
		correspondence: [
			email("2026-03-09T15:00:00.000Z", "The landlord accepted the TI ask."),
		],
		thread: [
			note(
				"n-3",
				"2026-03-08T15:00:00Z",
				"Links from matched email\nlisting: https://example.test/a",
			),
			note(
				"n-2",
				"2026-03-07T15:00:00Z",
				"The client prefers the corner suite.",
				"partner",
			),
			note(
				"n-1",
				"2025-10-01T15:00:00Z",
				"Example stale partner note",
				"partner",
			),
		],
		activities: [
			{
				kind: "call",
				summary: "Example rent review",
				occurred_at: "2025-09-01 15:00:00+00",
			},
		],
	});
	assert.equal(
		brief?.narrative,
		"The deal is in the Negotiating phase with 1 open offer and 1 open next step. Since 2026-03-06, Example Landlord sent a round 2 offer, Dell noted that the client prefers the corner suite, and Example Landlord wrote that the landlord accepted the TI ask. Next step is Example send the counter, due 2026-03-20, and the next deadline is Due diligence on 2026-04-15.",
	);
	assert.doesNotMatch(
		brief?.narrative ?? "",
		/\n|Links from matched email|stale|rent review/,
	);
});

test("a short recent arc names the tour on its day", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		properties: [
			{
				name: "Example Plaza",
				address: "100 Example Way",
				toured_at: "2026-03-02T16:00:00.000Z",
			},
			{
				name: null,
				address: "200 Example Way",
				toured_at: "2026-03-02T18:00:00.000Z",
			},
		],
		activities: [
			{
				kind: "call",
				summary: "Example rent review",
				occurred_at: "2026-02-25 15:00:00+00",
			},
		],
	});
	assert.equal(
		brief?.narrative,
		"The deal is in the Touring phase. Since 2026-02-25, the team logged a call about Example rent review and toured Example Plaza and 200 Example Way.",
	);
});

test("an ended deal keeps its recent arc but claims no next step", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		cohort: "lost",
		outcome: "lost",
		next_actions: [step("Example send the counter", "2026-03-20", "joe")],
		correspondence: [
			email("2026-03-09T15:00:00.000Z", "The client chose another site"),
		],
	});
	assert.equal(
		brief?.narrative,
		"The deal was lost. On 2026-03-09, Example Landlord wrote that the client chose another site.",
	);
});

test("an email with a blank subject and no summary reads cleanly", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		correspondence: [
			{ ...email("2026-03-09T15:00:00.000Z", null), subject: "" },
		],
	});
	assert.equal(brief?.headline, "Touring · Latest email from Example Landlord");
	assert.equal(
		brief?.narrative,
		"The deal is in the Touring phase. On 2026-03-09, Example Landlord emailed.",
	);
	assert.doesNotMatch(
		`${brief?.headline} ${brief?.narrative}`,
		/: ?$|, ,| {2}|,\s*\./,
	);
});

test("repeated link captures roll up into one digest while partner notes stay", () => {
	const links = [5, 4, 3, 2, 1].map((day) =>
		note(
			`link-${day}`,
			`2026-03-0${day}T15:00:00Z`,
			`Links from matched email\nlisting: https://example.test/${day}`,
		),
	);
	const partner = note(
		"partner-1",
		"2026-03-03T16:00:00Z",
		"Example call the client back",
		"partner",
	);
	const digests = noteDigests([
		...links.slice(0, 2),
		partner,
		...links.slice(2),
	]);
	assert.deepEqual(digests, [
		{
			text: "Links from matched email (5 notes)",
			origin: "ai_import",
			count: 5,
			latest_at: "2026-03-05T15:00:00Z",
			source_note_ids: ["link-5", "link-4", "link-3", "link-2", "link-1"],
		},
		{
			text: "Example call the client back",
			origin: "partner",
			count: 1,
			latest_at: "2026-03-03T16:00:00Z",
			source_note_ids: ["partner-1"],
		},
	]);
});

test("same-day imported micro-notes roll up without absorbing a partner note", () => {
	const digests = noteDigests([
		note("a-3", "2026-03-04T18:00:00Z", "Example asked for the floor plan"),
		note("a-2", "2026-03-04T17:00:00Z", "Example sent parking counts"),
		note("p-1", "2026-03-04T16:30:00Z", "Example partner follow-up", "partner"),
		note("a-1", "2026-03-04T16:00:00Z", "Example confirmed the tour"),
		note("a-0", "2026-03-03T16:00:00Z", "Example earlier import"),
		note("blank", "2026-03-03T15:00:00Z", "  "),
	]);
	assert.deepEqual(
		digests.map(({ text, count, source_note_ids }) => ({
			text,
			count,
			source_note_ids,
		})),
		[
			{
				text: "2 imported notes: Example asked for the floor plan; Example sent parking counts",
				count: 2,
				source_note_ids: ["a-3", "a-2"],
			},
			{ text: "Example partner follow-up", count: 1, source_note_ids: ["p-1"] },
			{
				text: "Example confirmed the tour",
				count: 1,
				source_note_ids: ["a-1"],
			},
			{ text: "Example earlier import", count: 1, source_note_ids: ["a-0"] },
		],
	);
});

test("an accepted offer and a titled meeting join the arc while month-old signals drop out", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		offers: [
			offer("countered", "Example Other Landlord", "2026-02-20T15:00:00Z"),
			offer("accepted", "Example Landlord", "2026-03-04T15:00:00Z"),
		],
		correspondence: [
			{
				activity_id: "tour",
				kind: "meeting",
				happened_at: "2026-03-05T15:00:00.000Z",
				title: "Example tour",
				properties: [{ id: "p", name: null, address: "100 Example Way" }],
			},
			{
				activity_id: "meeting",
				kind: "meeting",
				happened_at: "2026-03-03T15:00:00.000Z",
				title: "The lease draft review",
				properties: [],
			},
		],
		activities: [
			{
				kind: "call",
				summary: "Example old call",
				occurred_at: "2026-01-15 15:00:00+00",
			},
		],
	});
	assert.equal(
		brief?.narrative,
		"The deal is in the Touring phase with an accepted offer. Since 2026-03-03, the team met about the lease draft review and Example Landlord's offer was accepted.",
	);
});

test("an untoured first property does not hide a later tour", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		properties: [
			{ name: "Example Annex", address: "100 Example Way", toured_at: null },
			{
				name: "Example Plaza",
				address: "200 Example Way",
				toured_at: "2026-03-02T18:00:00.000Z",
			},
		],
	});
	assert.equal(
		brief?.narrative,
		"The deal is in the Touring phase. On 2026-03-02, the team toured Example Plaza.",
	);
});

test("a call-only or tour-only arc is synthesized even without a phase", () => {
	const call = {
		kind: "call",
		summary: "Example rent review",
		occurred_at: "2026-03-05 15:00:00+00",
	};
	const tour = {
		name: "Example Plaza",
		address: "200 Example Way",
		toured_at: "2026-03-02T18:00:00.000Z",
	};
	for (const facts of [
		{ ...quiet, activities: [call] },
		{ ...quiet, phase_label: null, activities: [call] },
		{ ...quiet, properties: [tour] },
		{ ...quiet, phase_label: null, properties: [tour] },
	]) {
		const brief = buildDealSummaryBrief(facts);
		assert.equal(brief?.source, "synthesized");
		assert.match(brief?.narrative ?? "", /logged a call|toured Example Plaza/);
	}
});
