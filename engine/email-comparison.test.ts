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

const untimed: Grade = {
	clarity: 4,
	voice: 3,
	audience_fit: 5,
	unchanged: false,
	errors: [],
};
const baseline: Grade = { ...untimed, edit_ms: 100 };
const candidate: Grade = { ...baseline, unchanged: true, edit_ms: 75 };
function vote(
	k: (typeof key)[number],
	winner: "A" | "B" | "tie" | "neither",
	b: Grade = candidate,
	a: Grade = baseline,
): Ballot {
	function grade(side: typeof k.left) {
		if (side.failed) return null;
		const g = side.arm === "A" ? a : b;
		if (side.arm === k.edit?.arm) return g;
		const { edit_ms, ...ratings } = g;
		return ratings;
	}
	return {
		grader: "joe",
		edit_order: k.edit?.order ?? null,
		id: k.id,
		choice:
			winner === "tie" || winner === "neither"
				? winner
				: k.left.arm === winner
					? "left"
					: "right",
		left: grade(k.left),
		right: grade(k.right),
	};
}
function both(votes: Ballot[]): Ballot[] {
	return [...votes, ...votes.map((v) => ({ ...v, grader: "dell" as const }))];
}
const ballots = both(key.map((k, i) => vote(k, i < 18 ? "B" : "A")));

test("each sender and task has two matched edit pairs in opposite timing orders", () => {
	const cases = emailCases.filter((c) => c.split === "held_out");
	assert.equal(new Set(cases.map((c) => c.source.thread)).size, 48);
	const trial = pairs(cases, outputs(cases), "edits");
	for (const sender of ["joe", "dell"]) {
		for (const task of tasks) {
			const sample = trial.key.filter(
				(k) => k.sender === sender && k.task === task,
			);
			const pairsById = Map.groupBy(sample, (k) => k.edit?.pair);
			assert.equal(pairsById.size, 2);
			const orders = [];
			for (const variants of pairsById.values()) {
				const [first, second] = variants.toSorted(
					(a, b) => (a.edit?.order ?? 0) - (b.edit?.order ?? 0),
				);
				assert.ok(first?.edit && second?.edit);
				assert.deepEqual([first.edit.order, second.edit.order], [1, 2]);
				const a = cases.find((c) => c.id === first.id);
				const b = cases.find((c) => c.id === second.id);
				assert.ok(a && b);
				assert.equal(a.dictated, b.dictated);
				assert.equal(Boolean(a.allowed_question), Boolean(b.allowed_question));
				orders.push(first.edit.arm + second.edit.arm);
			}
			assert.deepEqual(orders.sort(), ["AB", "BA"]);
		}
	}
});

test("score rejects a second edit, missing edits and unbalanced timing", () => {
	const first = ballots[0];
	assert.ok(first?.left && first.right);
	const replace = (b: Ballot) => score([b, ...ballots.slice(1)], key);
	assert.throws(
		() => replace({ ...first, left: baseline, right: candidate }),
		/edit/i,
	);
	assert.throws(
		() => replace({ ...first, left: untimed, right: untimed }),
		/edit/i,
	);
	assert.throws(() => replace({ ...first, edit_order: 2 }), /order/i);
	const unbalanced = key.map((k) => {
		assert.ok(k.edit);
		const arm = k.edit.order === 1 ? ("A" as const) : ("B" as const);
		return { ...k, edit: { ...k.edit, arm } };
	});
	assert.throws(
		() => score(both(unbalanced.map((k) => vote(k, "B"))), unbalanced),
		/balance/i,
	);
});

test("a failed timed draft leaves no one-sided timing comparison for its task", () => {
	const direct = held.filter((c) => c.task === "direct_reply");
	const original = outputs(direct);
	const first = pairs(direct, original, "failure").key[0];
	assert.ok(first?.edit);
	const failed = original.map((o) =>
		o.id === first.id && o.arm === first.edit?.arm ? { ...o, text: null } : o,
	);
	const trial = pairs(direct, failed, "failure");
	const [report] = score(both(trial.key.map((k) => vote(k, "B"))), trial.key);
	assert.equal(report?.total, 4);
	assert.equal(report?.edit_reduction_pct, null);
});

test("a zero baseline excludes both edit orders from timing but keeps all 24 votes", () => {
	function compare(entries: typeof key) {
		const votes = entries.map((k) => {
			if (k.edit?.pair === "typed")
				return vote(k, "B", { ...candidate, edit_ms: 60 });
			if (k.task === "direct_reply")
				return vote(
					k,
					"B",
					{
						...candidate,
						edit_ms: 50,
						errors: [{ kind: "fact", serious: false }],
					},
					{ ...baseline, edit_ms: 0 },
				);
			return vote(
				k,
				"B",
				{ ...candidate, edit_ms: 200 },
				{ ...baseline, edit_ms: 200 },
			);
		});
		return score(both(votes), entries);
	}
	const reports = compare(key);
	const [sender] = reports;
	assert.ok(sender);
	assert.deepEqual(
		[sender.edit_reduction_pct, sender.meets_criterion],
		[20, false],
	);
	assert.equal(sender.A.edit_ms, 150);
	assert.equal(sender.B.edit_ms, 130);
	assert.equal(sender.total, 24);
	assert.equal(sender.b_wins, 24);
	assert.equal(sender.B.by_task.direct_reply?.errors.fact, 2);
	assert.deepEqual(
		compare(key.map((k) => ({ ...k, left: k.right, right: k.left }))),
		reports,
	);
});

test("edit reduction uses the median of matched percentages, independent of the other grader", () => {
	const votes = key.map((k, i) => {
		const [a, b] = i < 8 ? [100, 50] : i < 16 ? [200, 180] : [400, 200];
		return vote(
			k,
			"B",
			{ ...candidate, edit_ms: b },
			{ ...baseline, edit_ms: a },
		);
	});
	const [joe, dell] = score(
		[...votes, ...ballots.filter((b) => b.grader === "dell")],
		key.toReversed(),
	);
	assert.equal(joe?.A.edit_ms, 200);
	assert.equal(joe?.B.edit_ms, 180);
	assert.equal(joe?.edit_reduction_pct, 50);
	assert.equal(dell?.edit_reduction_pct, 25);
});

test("only the sender's own preference can qualify, with both graders reported", () => {
	const cases = [
		...held,
		...emailCases.filter((c) => c.split === "held_out" && c.sender === "dell"),
	];
	const trial = pairs(cases, outputs(cases), "disagree");
	for (const preferred of ["joe", "dell"] as const) {
		const votes = trial.key.flatMap((k, i) =>
			(["joe", "dell"] as const).map((grader) => ({
				...vote(k, i % 24 < (grader === preferred ? 20 : 10) ? "B" : "A"),
				grader,
			})),
		);
		const rows = score(votes.toReversed(), trial.key);
		assert.equal(rows.length, 4);
		for (const sender of ["joe", "dell"]) {
			const reports = rows.filter((r) => r.sender === sender);
			assert.deepEqual(
				reports.map((r) => [r.grader, r.b_wins, r.meets_criterion]),
				[
					[
						"joe",
						preferred === "joe" ? 20 : 10,
						preferred === "joe" && sender === "joe",
					],
					[
						"dell",
						preferred === "dell" ? 20 : 10,
						preferred === "dell" && sender === "dell",
					],
				],
			);
		}
		for (const v of votes.slice(0, 2)) {
			assert.throws(
				() =>
					score(
						votes.filter((b) => b !== v),
						trial.key,
					),
				/ballot/,
			);
			assert.throws(() => score([...votes, v], trial.key), /Duplicate/);
			assert.throws(
				() =>
					score(
						votes.filter((b) => b.grader === v.grader),
						trial.key,
					),
				/ballot/,
			);
		}
	}
});

test("one output per case and arm, one complete valid ballot per grader and case", () => {
	const first = runs[0];
	const ballot = ballots[0];
	assert.ok(first && ballot?.left);
	const left = ballot.left;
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
						{ ...ballot, left: { ...left, [metric]: rating } },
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
	const reversed = ballots.map(({ left, right, choice, ...rest }) => ({
		...rest,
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
	const [row] = score(both(votes), trial.key);
	assert.equal(row?.b_win_rate, 3 / 24);
	assert.equal(row?.B.failures, 1);
	assert.deepEqual(row?.sign_test, { one_sided: 5 / 16, two_sided: 10 / 16 });
	assert.deepEqual(
		score(
			both(key.map((k, i) => vote(k, i === 0 ? "B" : i < 4 ? "A" : "tie"))),
			key,
		)[0]?.sign_test,
		{ one_sided: 15 / 16, two_sided: 10 / 16 },
	);
	assert.deepEqual(
		score(both(key.map((k) => vote(k, "tie"))), key)[0]?.sign_test,
		{ one_sided: 1, two_sided: 1 },
	);
});

test("switch proposal needs all four thresholds on each sender's held-out email alone", () => {
	function result(wins: number, changes: Partial<Grade> = {}) {
		return score(
			both(
				key.map((k, i) =>
					vote(k, i < wins ? "B" : "A", { ...candidate, ...changes }),
				),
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
			both(
				key.map((k, i) =>
					vote(
						k,
						"B",
						i === 0
							? { ...candidate, errors: [{ kind, serious: true }] }
							: candidate,
					),
				),
			),
			key,
		);
		assert.equal(row?.B.by_task.direct_reply?.errors[kind], 1);
		assert.equal(row?.meets_criterion, false);
	}
	const mixed = pairs(all, outputs(all), "mixed").key;
	const rows = score(
		both(mixed.map((k) => vote(k, k.sender === "joe" ? "B" : "A"))),
		mixed,
	);
	assert.equal(rows.length, 16);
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
