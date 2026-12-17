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
	client_name: null,
	client_email: null,
	participants: [],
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

const budgetEmail = {
	...email("2026-12-11T03:30:00Z", null),
	sender: "builder@example.test",
	sender_name: "Alex Example",
	subject: "Re: FW: Fwd: 100 Example Ave - Preliminary Remodel Budgets",
};

const budgetDeal: DealSummaryFacts = {
	...quiet,
	today: "2026-12-12",
	properties: [
		{
			name: "Example Plaza",
			address: "100 Example Avenue, Sample City",
			toured_at: null,
		},
	],
	participants: [
		{ name: "Alex Example", email: null, role: "architect" },
		{
			name: "Example Construction",
			email: "Builder@EXAMPLE.test",
			role: "general_contractor",
		},
	],
	correspondence: [budgetEmail],
};

test("the topic leads, the sender address beats a name match, and Thursday evening stays Thursday in Central time", () => {
	const line =
		"Preliminary remodel budgets emailed from General Contractor on Thursday";
	assert.partialDeepStrictEqual(buildDealSummaryBrief(budgetDeal), {
		headline: line,
		narrative: `${line}.`,
		last_note: line,
	});
});

test("email topics drop only a matching property and keep industry acronyms", () => {
	for (const [subject, topic] of [
		["Example Plaza — HVAC REPAIR ESTIMATES", "HVAC repair estimates"],
		["FW: Example Plaza — RFP FOR NNN AND CAM", "RFP for NNN and CAM"],
		["100 Example Avenue – LOI and PSA", "LOI and PSA"],
		["100 Example Avenue, Sample City: TI allowance", "TI allowance"],
		["EXAMPLE PLAZA | LOI", "LOI"],
		["Re: 100 Other Ave - HVAC", "100 Other Ave - HVAC"],
		["100 Example St - TI", "100 Example St - TI"],
		["100 Example Ave, Other City - LOI", "100 Example Ave, Other City - LOI"],
		["Budget - revised", "Budget - revised"],
	] as const) {
		const brief = buildDealSummaryBrief({
			...budgetDeal,
			correspondence: [{ ...budgetEmail, subject }],
		});
		assert.equal(
			brief?.last_note,
			`${topic} emailed from General Contractor on Thursday`,
		);
	}
});

test("email attribution uses the normalized full name, client, partner or recorded sender", () => {
	for (const [sender, sender_name, label] of [
		["unknown@example.test", "  ALEX   Example ", "Architect"],
		["client@example.test", null, "Client"],
		["other@example.test", "Example Client", "Client"],
		["partner@example.test", "Example Partner", "Dell"],
		["unknown@example.test", "joe", "joe"],
		["unknown@example.test", "Alex", "Alex"],
		["unknown@example.test", "  ", "unknown@example.test"],
		["unknown@example.test", null, "unknown@example.test"],
	] as const) {
		const brief = buildDealSummaryBrief({
			...budgetDeal,
			client_name: "Example Client",
			client_email: "CLIENT@example.test",
			participants: [
				...budgetDeal.participants,
				{
					name: "Example Partner",
					email: "partner@example.test",
					role: "support",
					actor: "dell",
				},
			],
			correspondence: [
				{ ...budgetEmail, sender, sender_name, subject: "Draft" },
			],
		});
		assert.equal(brief?.last_note, `Draft emailed from ${label} on Thursday`);
	}
});

test("an unmatched address and two parties with the same name leave the sender label intact", () => {
	const brief = buildDealSummaryBrief({
		...budgetDeal,
		participants: [
			{ name: "Alex Example", email: "legal@example.test", role: "attorney" },
			{ name: "ALEX  EXAMPLE", email: "loans@example.test", role: "lender" },
		],
	});
	const line =
		"Preliminary remodel budgets emailed from Alex Example on Thursday";
	assert.partialDeepStrictEqual(brief, {
		headline: line,
		narrative: `${line}.`,
		last_note: line,
	});
});

test("a shared email address alone does not identify a deal role", () => {
	const brief = buildDealSummaryBrief({
		...budgetDeal,
		client_email: budgetEmail.sender,
		correspondence: [{ ...budgetEmail, sender_name: null, subject: "Draft" }],
	});
	assert.equal(
		brief?.last_note,
		"Draft emailed from builder@example.test on Thursday",
	);
});

test("a summary leads with the news and credits the sender's deal role", () => {
	const brief = buildDealSummaryBrief({
		...budgetDeal,
		correspondence: [
			{
				...budgetEmail,
				summary: "The TI estimate dropped. More details attached.",
			},
		],
	});
	assert.equal(
		brief?.last_note,
		"The TI estimate dropped (email from General Contractor on Thursday)",
	);
});

test("email dates use Central calendar days through six days back", () => {
	for (const [at, when] of [
		["2026-12-12T06:00:00Z", "today"],
		["2026-12-12T05:59:59Z", "yesterday"],
		["2026-12-06T17:00:00Z", "on Sunday"],
		["2026-12-05T17:00:00Z", "on Dec 5"],
		["2026-12-13T17:00:00Z", "on Dec 13"],
	] as const) {
		const brief = buildDealSummaryBrief({
			...budgetDeal,
			correspondence: [email(at, null)],
		});
		assert.equal(
			brief?.last_note,
			`Example revised terms emailed from Example Landlord ${when}`,
		);
	}
});

test("a correspondence digest cleans a saved summary that repeats the email prefix", () => {
	const brief = buildDealSummaryBrief({
		...budgetDeal,
		correspondence: [
			{
				...budgetEmail,
				summary: "Fwd: 100 Example Ave - The TI estimate dropped.",
			},
		],
	});
	assert.match(
		brief?.narrative ?? "",
		/^The TI estimate dropped \(email from General Contractor on Thursday\)/,
	);
});

test("long email topics leave room for the sender and day", () => {
	const brief = buildDealSummaryBrief({
		...budgetDeal,
		correspondence: [{ ...budgetEmail, subject: "Estimate ".repeat(30) }],
	});
	assert.ok(brief?.last_note && brief.last_note.length <= 100);
	assert.match(
		brief.last_note,
		/… emailed from General Contractor on Thursday$/,
	);
});

test("a deal with only its phase gets a plain fallback summary", () => {
	assert.deepEqual(buildDealSummaryBrief(quiet), {
		headline: "No recent activity",
		narrative: "No recent activity.",
		last_note: null,
		context_line: null,
		waiting_on: null,
		open_issues: [],
		updated_at: "2026-03-10T00:00:00.000Z",
		source: "fallback",
	});
});

test("a deal with no phase and no activity has nothing to summarize", () => {
	assert.equal(buildDealSummaryBrief({ ...quiet, phase_label: null }), null);
});

test("the last note clips at a word boundary", () => {
	const text = `${"Example ".repeat(12)}extraordinary details`;
	const brief = buildDealSummaryBrief({
		...quiet,
		thread: [note("one", "2026-03-09T15:00:00Z", text, "partner")],
	});
	assert.equal(brief?.last_note, `${"Example ".repeat(12).trimEnd()}… (Mar 9)`);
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
		headline: "Open offer from Example Landlord",
		narrative:
			"The landlord accepted the TI ask (email from Example Landlord yesterday).",
		last_note:
			"The landlord accepted the TI ask (email from Example Landlord yesterday)",
		context_line: "Next: Example send the counter, due Mar 20",
		waiting_on: {
			role: "",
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
		role: "",
		name: "Dell",
		reason: "Proposal to review",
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
		"Example send the survey was due Mar 1",
		"Example book the tour was due Mar 5",
	]);
	assert.equal(brief?.headline, "Overdue: Example send the survey");
	assert.equal(brief?.context_line, "Due diligence due Mar 15");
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
	assert.equal(brief?.headline, "Due diligence due Jun 1");
	assert.equal(brief?.context_line, null);
	assert.equal(brief?.narrative, "No recent activity.");
});

test("the headline stays within 140 characters", () => {
	for (const title of ["P".repeat(141), "Example ".repeat(40)]) {
		const brief = buildDealSummaryBrief({
			...quiet,
			next_actions: [step(title, null)],
		});
		assert.ok(brief);
		assert.ok(brief.headline.length <= 140);
		assert.ok(brief.headline.endsWith("…"));
	}
});

test("parked, lost and closed deals say so", () => {
	assert.equal(
		buildDealSummaryBrief({ ...quiet, parked: true })?.headline,
		"Parked",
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
	assert.equal(closed?.narrative, "No recent activity.");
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
			"Lost · Due diligence due Mar 15",
			"Closed · Due diligence due Mar 15",
			"Parked · Due diligence due Mar 15",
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
	assert.equal(brief?.headline, "Closed · Option notice due Mar 12");
	assert.equal(brief?.context_line, null);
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

test("recent tours, emails, notes, calls and offers read as shorthand, newest first", () => {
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
		"The landlord accepted the TI ask (email from Example Landlord yesterday). Dell noted on Saturday: the client prefers the corner suite. Round 2 offer from Example Landlord on Friday.",
	);
	assert.equal(
		brief?.context_line,
		"Next: Example send the counter, due Mar 20 · Due diligence due Apr 15",
	);
	assert.equal(
		brief?.last_note,
		"The landlord accepted the TI ask (email from Example Landlord yesterday)",
	);
	assert.doesNotMatch(
		brief?.narrative ?? "",
		/\n|Links from matched email|stale|rent review/,
	);
});

test("a recent tour names every stop of its day", () => {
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
		"Toured Example Plaza and 200 Example Way on Mar 2. Call on Feb 25 about Example rent review.",
	);
	assert.equal(
		brief?.headline,
		"Toured Example Plaza and 200 Example Way on Mar 2",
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
		"The client chose another site (email from Example Landlord yesterday).",
	);
});

test("an email with a blank subject and no summary reads cleanly", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		correspondence: [
			{ ...email("2026-03-09T15:00:00.000Z", null), subject: "" },
		],
	});
	assert.equal(brief?.headline, "Email from Example Landlord yesterday");
	assert.equal(brief?.narrative, "Email from Example Landlord yesterday.");
	assert.doesNotMatch(
		`${brief?.headline} ${brief?.narrative}`,
		/: ?$|, ,| {2}|,\s*\./,
	);
});

test("repeated system link captures roll up into one digest while partner notes stay", () => {
	const links = [5, 4, 3, 2, 1].map((day) =>
		note(
			`link-${day}`,
			`2026-03-0${day}T15:00:00Z`,
			`Links from matched email\nlisting: https://example.test/${day}`,
			"system",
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
			origin: "system",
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

test("an accepted offer and a titled meeting join the movement while month-old signals drop out", () => {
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
		"Example Landlord's offer accepted on Wednesday. Meeting planned for Mar 3: the lease draft review.",
	);
	assert.equal(brief?.last_note, "Example tour planned for Mar 5");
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
	assert.equal(brief?.narrative, "Toured Example Plaza on Mar 2.");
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
		assert.match(
			brief?.narrative ?? "",
			/^(Call on Thursday|Toured Example Plaza)/,
		);
	}
});

test("no summary line repeats the phase label or open step count", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		phase_label: "Research",
		next_actions: [
			step("Example send the survey", "2026-03-20"),
			step("Example book the tour", "2026-03-25"),
		],
		correspondence: [email("2026-03-09T15:00:00.000Z", null)],
	});
	assert.ok(brief);
	for (const line of [
		brief.headline,
		brief.narrative,
		brief.context_line ?? "",
		brief.last_note ?? "",
	]) {
		assert.doesNotMatch(line, /phase|Research|open next step|\d+ open/);
	}
	assert.equal(brief.headline, "Next: Example send the survey");
	assert.equal(brief.context_line, null);
});

test("imported and system notes stay out of the last note line", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		thread: [
			note(
				"links",
				"2026-03-08T15:00:00Z",
				"Links from matched email\nlisting: https://example.test/a",
			),
			note(
				"system",
				"2026-03-07T16:00:00Z",
				"Example filed an email",
				"system",
			),
			note(
				"imported",
				"2026-03-07T15:00:00Z",
				"Example asked for the floor plan.",
			),
		],
	});
	assert.equal(brief?.last_note, null);
});

test("a newer email without a summary supersedes a partner note", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		thread: [
			note(
				"n-1",
				"2026-03-07T15:00:00Z",
				"Example prefers the corner suite",
				"partner",
			),
		],
		correspondence: [email("2026-03-09T15:00:00Z", null)],
	});
	assert.equal(
		brief?.last_note,
		"Example revised terms emailed from Example Landlord yesterday",
	);
});

const staleAt = "2026-02-07T23:59:00Z";
const staleSignals = {
	note: {
		last: "Example old partner note (Feb 7)",
		thread: [note("n-1", staleAt, "Example old partner note", "partner")],
	},
	email: {
		last: "Example old email (email from Example Landlord on Feb 7)",
		correspondence: [email(staleAt, "Example old email")],
	},
	meeting: {
		last: "Example old meeting planned for Feb 7",
		correspondence: [
			{
				kind: "meeting",
				activity_id: "m-1",
				happened_at: staleAt,
				title: "Example old meeting",
			},
		],
	},
	call: {
		last: "Call about Example old call (Feb 7)",
		activities: [
			{ kind: "call", occurred_at: staleAt, summary: "Example old call" },
		],
	},
} satisfies Record<string, Partial<DealSummaryFacts> & { last: string }>;

for (const [kind, { last, ...signals }] of Object.entries(staleSignals)) {
	test(`a stale ${kind} drops out of movement but stays the last note`, () => {
		assert.partialDeepStrictEqual(
			buildDealSummaryBrief({ ...quiet, ...signals }),
			{
				headline: "No recent activity",
				narrative: "No recent activity.",
				last_note: last,
			},
		);
	});
}

test("a closed deal's year-old call stays its last note with the year", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		cohort: "closed_won",
		outcome: "won",
		activities: [
			{
				kind: "call",
				occurred_at: "2025-08-31T15:00:00Z",
				summary: "Example signed lease walkthrough",
			},
		],
	});
	assert.equal(
		brief?.last_note,
		"Call about Example signed lease walkthrough (Aug 31, 2025)",
	);
});

test("movement keeps a note 30 days old alongside an upcoming meeting", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		thread: [
			note(
				"n-1",
				"2026-02-08T00:00:00Z",
				"Example wants the floor plan",
				"partner",
			),
		],
		correspondence: [
			{
				kind: "meeting",
				activity_id: "m-1",
				happened_at: "2026-03-12T15:00:00Z",
				title: "Site walk",
			},
		],
	});
	assert.equal(
		brief?.narrative,
		"Meeting planned for Mar 12: Site walk. Dell noted on Feb 7: Example wants the floor plan.",
	);
	assert.equal(brief?.last_note, "Site walk planned for Mar 12");
});

test("a Dec 8 note still describes a planned Dec 10 tour on Dec 12", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		today: "2026-12-12",
		thread: [
			note("tour", "2026-12-08T15:00:00Z", "We will tour Dec 10", "partner"),
		],
	});
	assert.partialDeepStrictEqual(brief, {
		last_note: "We will tour Dec 10 (Dec 8)",
		headline: "Dell noted on Tuesday: we will tour Dec 10",
		narrative: "Dell noted on Tuesday: we will tour Dec 10.",
	});
});

test("a Dec 8 email still describes a planned Dec 10 tour on Dec 12", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		today: "2026-12-12",
		correspondence: [email("2026-12-08T15:00:00Z", "We will tour Dec 10")],
	});
	const line = "We will tour Dec 10 (email from Example Landlord on Tuesday)";
	assert.partialDeepStrictEqual(brief, {
		last_note: line,
		headline: line,
		narrative: `${line}.`,
	});
});

test("confirmation of availability stays distinct from attendance", () => {
	const confirmation = buildDealSummaryBrief({
		...quiet,
		today: "2026-12-09",
		correspondence: [
			email(
				"2026-11-30T15:00:00.000Z",
				"Example Doctor confirmed they could attend the site walk scheduled for 2026-12-04",
			),
		],
	});
	assert.equal(
		confirmation?.narrative,
		"Example Doctor confirmed they could attend the site walk scheduled for 2026-12-04 (email from Example Landlord on Nov 30).",
	);
});

test("a scheduled meeting stays planned after its date passes", () => {
	const meeting = (happened_at: string) => ({
		activity_id: `m-${happened_at}`,
		kind: "meeting" as const,
		happened_at,
		title: "Site walk",
		properties: [],
	});
	const past = buildDealSummaryBrief({
		...quiet,
		today: "2026-12-09",
		correspondence: [meeting("2026-12-04T15:00:00.000Z")],
	});
	assert.equal(past?.last_note, "Site walk planned for Dec 4");
	assert.equal(past?.narrative, "Meeting planned for Friday: Site walk.");
	const ahead = buildDealSummaryBrief({
		...quiet,
		today: "2026-12-09",
		correspondence: [meeting("2026-12-12T15:00:00.000Z")],
	});
	assert.equal(ahead?.last_note, "Site walk planned for Dec 12");
	assert.equal(ahead?.narrative, "Meeting planned for Dec 12: Site walk.");
});

test("a critical date on today reads as due today", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		next_critical_date: { kind: "due_diligence", due_on: quiet.today },
	});
	assert.match(brief?.headline ?? "", /^Due diligence due /);
});

test("a date from another year carries its year", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		today: "2026-01-06",
		correspondence: [email("2025-12-30T15:00:00.000Z", null)],
	});
	assert.equal(
		brief?.narrative,
		"Example revised terms emailed from Example Landlord on Dec 30, 2025.",
	);
});

test("a January plan keeps the December note date separate", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		today: "2026-12-22",
		thread: [
			note(
				"lunch",
				"2026-12-20T15:00:00Z",
				"Lunch planned for Jan 5",
				"partner",
			),
		],
	});
	assert.equal(brief?.last_note, "Lunch planned for Jan 5 (Dec 20)");
});

test("a plan with any day still ahead keeps its future wording", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		today: "2026-12-09",
		thread: [
			note(
				"tour",
				"2026-12-05T15:00:00Z",
				"Following our Dec 4 call, client confirmed they will attend the tour scheduled for Dec 15.",
				"partner",
			),
		],
	});
	assert.equal(
		brief?.last_note,
		"Following our Dec 4 call, client confirmed they will attend the tour scheduled for Dec 15 (Dec 5)",
	);
});

test("a slash date in a plan stays separate from the note date", () => {
	const brief = buildDealSummaryBrief({
		...quiet,
		today: "2026-12-09",
		thread: [
			note(
				"walk",
				"2026-12-01T15:00:00Z",
				"Site walk scheduled for 12/4",
				"partner",
			),
		],
	});
	assert.equal(brief?.last_note, "Site walk scheduled for 12/4 (Dec 1)");
});

test("counts, rates, ratios and round-the-clock hours are not dates", () => {
	for (const text of [
		"Maybe 2 suites fit; client will tour Friday",
		"APR 6% quote received; meeting scheduled for Friday",
		"Space is 3/4 mile north; client will tour Friday",
		"Client needs 24/7 access",
	]) {
		const brief = buildDealSummaryBrief({
			...quiet,
			today: "2026-12-09",
			thread: [note("n", "2026-12-01T15:00:00Z", text, "partner")],
		});
		assert.equal(brief?.last_note, `${text} (Dec 1)`);
	}
});
