import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type ArmOutput,
	type Ballot,
	type ComparisonCase,
	type Grade,
	outlookTiming,
	pairs,
	score,
	type TimingPair,
} from "./email-comparison.ts";
import {
	completionCases,
	docCases,
	emailCases,
} from "./fixtures/email-comparison.ts";

const all = [...emailCases, ...completionCases, ...docCases];
const held = emailCases.filter(
	(c) => c.sender === "joe" && c.split === "held_out",
);
const tasks = [
	"direct_reply",
	"quiet_chase",
	"client_update",
	"vendor_request",
	"lead_introduction",
	"narrow_revision",
];

test("frozen synthetic cases separate practice, held-out, long completion and Doc", () => {
	assert.equal(new Set(all.map((c) => c.id)).size, all.length);
	for (const sender of ["joe", "dell"]) {
		for (const split of ["practice", "held_out"]) {
			const cases = emailCases.filter(
				(c) => c.sender === sender && c.split === split,
			);
			assert.equal(cases.length, split === "practice" ? 12 : 24);
			assert.equal(cases.filter((c) => c.dictated).length, cases.length / 2);
			for (const task of tasks)
				assert.equal(
					cases.filter((c) => c.task === task).length,
					cases.length / 6,
				);
		}
		assert.equal(
			new Set(
				emailCases
					.filter((c) => c.sender === sender)
					.map((c) => c.source.thread),
			).size,
			36,
		);
		assert.deepEqual(
			docCases
				.filter((c) => c.sender === sender)
				.map((c) => c.task)
				.sort(),
			["disagreement", "lookup", "recommendation", "uncertainty"],
		);
		assert.ok(completionCases.some((c) => c.sender === sender));
	}
	for (const c of all) {
		assert.ok(Object.isFrozen(c) && Object.isFrozen(c.source));
		assert.ok(
			c.target &&
				c.intent &&
				c.source.subject &&
				c.source.thread &&
				c.source.audience,
		);
		assert.ok(c.required_facts.length && c.forbidden_claims.length);
		assert.equal(new Date(c.cutoff_at).toISOString(), c.cutoff_at);
		assert.equal(c.long_input, completionCases.includes(c));
		assert.equal(c.intent.length > 500, c.long_input);
		assert.doesNotMatch(
			JSON.stringify(c),
			/@|\d{3}[- ]\d{3}[- ]\d{4}|DoctorCRE/i,
		);
		if (c.dictated)
			assert.match(c.intent, /\b(um|uh|wait|actually|scratch|sorry)\b/i);
	}
});

function outputs(cases: readonly ComparisonCase[]): ArmOutput[] {
	return cases.flatMap(({ id }, i) =>
		(["A", "B"] as const).map((arm) => ({
			id,
			arm,
			text: arm === "A" ? "  First\n\n  draft  " : "Second",
			run: {
				prompt_revision: "rev",
				model: "Hidden",
				effort: "low",
				decoding: { temperature: 0 },
				evidence: ["private"],
				cost: arm === "A" ? 0 : i + 1,
				elapsed_ms: arm === "A" ? 1 : 10 * (i + 1),
			},
		})),
	);
}
const runs = outputs(held);
const { cards, key } = pairs(held, runs, "trial");
test("seeded blind cards preserve the exact copy, hide provenance and balance each sample", () => {
	assert.deepEqual(pairs(held, runs.toReversed(), "trial"), { cards, key });
	assert.notDeepEqual(pairs(held, runs, "other").cards, cards);
	for (const [i, card] of cards.entries()) {
		const c = held[i];
		assert.ok(c);
		const [left, right] =
			key[i]?.left.arm === "A"
				? ["  First\n\n  draft  ", "Second"]
				: ["Second", "  First\n\n  draft  "];
		assert.deepEqual(card, {
			id: c.id,
			source: c.source,
			intent: c.intent,
			left,
			right,
		});
	}
	const combined = pairs(all, outputs(all), "mix");
	for (const sender of ["joe", "dell"]) {
		const sample = combined.key.filter(
			(k) => k.sender === sender && k.group === "held_out",
		);
		assert.equal(sample.length, 24);
		assert.equal(sample.filter((k) => k.left.arm === "B").length, 12);
	}
	for (const count of [2, 6, 10, 24]) {
		const cases = held.slice(0, count);
		assert.equal(
			pairs(cases, outputs(cases), "small").key.filter(
				(k) => k.left.arm === "A",
			).length,
			count / 2,
		);
	}
});

const baseline: Grade = {
	clarity: 4,
	voice: 3,
	audience_fit: 5,
	unchanged: false,
	errors: [],
	edit_ms: 100,
};
const candidate: Grade = { ...baseline, unchanged: true, edit_ms: 75 };
function vote(
	k: (typeof key)[number],
	winner: "A" | "B" | "tie" | "neither",
	b: Grade = candidate,
): Ballot {
	return {
		id: k.id,
		choice:
			winner === "tie" || winner === "neither"
				? winner
				: k.left.arm === winner
					? "left"
					: "right",
		left: k.left.arm === "A" ? baseline : b,
		right: k.right.arm === "A" ? baseline : b,
	};
}
const ballots = key.map((k, i) => vote(k, i < 18 ? "B" : "A"));
test("one output per case and arm, one complete valid ballot per case", () => {
	const first = runs[0];
	const ballot = ballots[0];
	assert.ok(first && ballot);
	assert.throws(() => pairs([...held, ...held], runs, "trial"));
	for (const bad of [
		runs.slice(1),
		[...runs, first],
		[...runs, { ...first, id: "unknown" }],
		[{ ...first, id: "unknown" }, ...runs.slice(1)],
		[{ ...first, text: " " }, ...runs.slice(1)],
	]) {
		assert.throws(() => pairs(held, bad, "trial"));
	}
	for (const bad of [
		ballots.slice(1),
		[...ballots, ballot],
		[{ ...ballot, id: "unknown" }, ...ballots.slice(1)],
	]) {
		assert.throws(() => score(bad, key));
	}
	for (const rating of [0, 6, 1.5, NaN]) {
		for (const metric of ["clarity", "voice", "audience_fit"]) {
			assert.throws(() =>
				score(
					[
						{ ...ballot, left: { ...baseline, [metric]: rating } },
						...ballots.slice(1),
					],
					key,
				),
			);
		}
	}
	assert.throws(() =>
		score([{ ...ballot, right: null }, ...ballots.slice(1)], key),
	);
});

test("swapping both sides preserves scores, including per-task measurements", () => {
	const report = score(ballots, key);
	const reversed = ballots.map(({ left, right, choice, id }) => ({
		id,
		left: right,
		right: left,
		choice: choice === "left" ? ("right" as const) : ("left" as const),
	}));
	assert.deepEqual(
		score(
			reversed.toReversed(),
			key.map((k) => ({ ...k, left: k.right, right: k.left })),
		),
		report,
	);
	const [row] = report;
	assert.ok(row);
	assert.equal(row.b_wins, 18);
	assert.equal(row.total, 24);
	assert.equal(row.b_win_rate, 0.75);
	assert.deepEqual(row.sign_test, {
		one_sided: 190051 / 2 ** 24,
		two_sided: 380102 / 2 ** 24,
	});
	assert.equal(row.edit_reduction_pct, 25);
	assert.equal(row.B.clarity, 4);
	assert.equal(row.B.voice, 3);
	assert.equal(row.B.audience_fit, 5);
	assert.equal(row.B.unchanged_rate, 1);
	assert.equal(row.A.unchanged_rate, 0);
	const direct = row.B.by_task.direct_reply;
	assert.deepEqual(direct?.latency_ms, { p50: 25, p95: 40 });
	assert.deepEqual(direct?.cost, { p50: 2.5, p95: 4 });
});

test("ties, neither and failed pairs stay in 24 but do not vote in the sign test", () => {
	const failed = runs.map((r, i) => (i === 1 ? { ...r, text: null } : r));
	const trial = pairs(held, failed, "trial");
	const votes = trial.key.map((k, i) =>
		vote(k, i < 2 ? "neither" : i < 20 ? "tie" : i === 20 ? "A" : "B"),
	);
	const first = votes[0];
	assert.ok(first);
	if (trial.cards[0]?.left === null) first.left = null;
	else first.right = null;
	const [row] = score(votes, trial.key);
	assert.equal(row?.b_win_rate, 3 / 24);
	assert.equal(row?.B.failures, 1);
	assert.deepEqual(row?.sign_test, { one_sided: 5 / 16, two_sided: 10 / 16 });
	assert.deepEqual(
		score(
			key.map((k, i) => vote(k, i === 0 ? "B" : i < 4 ? "A" : "tie")),
			key,
		)[0]?.sign_test,
		{ one_sided: 15 / 16, two_sided: 10 / 16 },
	);
	assert.deepEqual(
		score(
			key.map((k) => vote(k, "tie")),
			key,
		)[0]?.sign_test,
		{ one_sided: 1, two_sided: 1 },
	);
});

test("switch proposal needs all four thresholds on each sender's held-out email alone", () => {
	function result(wins: number, changes: Partial<Grade> = {}) {
		return score(
			key.map((k, i) =>
				vote(k, i < wins ? "B" : "A", { ...candidate, ...changes }),
			),
			key,
		)[0];
	}
	assert.equal(result(18)?.meets_criterion, true);
	assert.equal(result(17)?.meets_criterion, false);
	assert.equal(result(18, { clarity: 3 })?.meets_criterion, false);
	assert.equal(result(18, { edit_ms: 76 })?.meets_criterion, false);
	for (const kind of ["fact", "identity", "privacy"] as const) {
		const [row] = score(
			key.map((k, i) =>
				vote(
					k,
					"B",
					i === 0
						? { ...candidate, errors: [{ kind, serious: true }] }
						: candidate,
				),
			),
			key,
		);
		assert.equal(row?.B.by_task.direct_reply?.errors[kind], 1);
		assert.equal(row?.meets_criterion, false);
	}
	const mixed = pairs(all, outputs(all), "mixed").key;
	const rows = score(
		mixed.map((k) => vote(k, k.sender === "joe" ? "B" : "A")),
		mixed,
	);
	assert.equal(rows.length, 8);
	assert.deepEqual(
		rows
			.filter((r) => r.meets_criterion)
			.map((r) => [r.sender, r.group, r.total]),
		[["joe", "held_out", 24]],
	);
});

test("Outlook needs twelve alternating matched pairs, comparable completion and 3x for each partner", () => {
	const home = {
		ready_ms: 10,
		submitted_ms: 20,
		handoffs: 1,
		switches: 2,
		corrections: 0,
		unsupported: false,
	};
	const samples: TimingPair[] = Array.from({ length: 12 }, (_, i) => ({
		first: i % 2 ? "home" : "outlook",
		home,
		outlook: { ...home, ready_ms: 30, submitted_ms: 60 },
	}));
	const check = (dell: TimingPair[]) =>
		outlookTiming({ joe: samples, dell }).claim_3x;
	assert.equal(check(samples), true);
	const varied = samples.map((s, i) => ({
		...s,
		home: { ...home, ready_ms: i < 6 ? 1 : 10 },
		outlook: { ...s.outlook, ready_ms: i < 6 ? 4 : 20 },
	}));
	const result = outlookTiming({ joe: varied, dell: samples });
	assert.equal(result.joe.ready, 3);
	assert.equal(result.joe.home.switches, 24);
	assert.equal(result.claim_3x, true);
	assert.equal(
		outlookTiming({ joe: samples.slice(1), dell: samples }).claim_3x,
		false,
	);
	assert.equal(check(samples.slice(1)), false);
	assert.equal(check(samples.map((s) => ({ ...s, first: "home" }))), false);
	assert.equal(
		check(
			samples.map((s) => ({
				...s,
				outlook: { ...s.outlook, submitted_ms: 59 },
			})),
		),
		false,
	);
	assert.equal(
		check(
			samples.map((s, i) =>
				i ? s : { ...s, home: { ...home, submitted_ms: null } },
			),
		),
		false,
	);
});
