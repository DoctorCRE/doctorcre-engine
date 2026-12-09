import assert from "node:assert/strict";
import { test } from "node:test";
import {
	buildDealSummaryBrief,
	type DealSummaryFacts,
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
	has_notes: false,
	signal_times: [],
};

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
		offers: [{ status: "open", from_party_name: "Example Landlord" }],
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
			"The deal is in the Negotiating phase with 1 open offer and 1 open next step. Latest from Example Landlord on 2026-03-09: The landlord accepted the TI ask.",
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
		offers: [{ status: "accepted", from_party_name: "Example Landlord" }],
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
		has_notes: true,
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
		offers: [{ status: "open", from_party_name: "Example Landlord" }],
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
