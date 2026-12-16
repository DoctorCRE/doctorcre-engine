import { createHmac } from "node:crypto";

const partners = ["joe", "dell"] as const;
type Partner = (typeof partners)[number];
type EmailTask =
	| "direct_reply"
	| "quiet_chase"
	| "client_update"
	| "vendor_request"
	| "lead_introduction"
	| "narrow_revision";
type DocTask = "lookup" | "recommendation" | "uncertainty" | "disagreement";
type Task = EmailTask | DocTask;
export type ComparisonCase = Readonly<{
	id: string;
	sender: Partner;
	split: "practice" | "held_out";
	task: Task;
	dictated: boolean;
	variant: 1 | 2 | null;
	origin: "fixed_outreach" | "current_rewrite" | "doc_turn";
	source: Readonly<{ thread: string; subject: string; audience: string }>;
	intent: string;
	required_facts: readonly string[];
	forbidden_claims: readonly string[];
	allowed_question: string | null;
	target: string;
	cutoff_at: string;
	long_input: boolean;
}>;

type Arm = "A" | "B";
type Provenance = {
	prompt_revision: string;
	model: string;
	effort: string;
	decoding: Readonly<Record<string, string | number | boolean>>;
	evidence: readonly string[];
	cost: number;
	elapsed_ms: number;
};
export type ArmOutput = {
	id: string;
	arm: Arm;
	run: Provenance;
	text: string | null;
};
type Card = Pick<ComparisonCase, "id" | "source" | "intent"> & {
	left: string | null;
	right: string | null;
};
type Side = { arm: Arm; run: Provenance; failed: boolean };
type Group = ComparisonCase["split"] | "completion" | "doc";
type KeyEntry = Pick<ComparisonCase, "id" | "sender" | "task"> & {
	group: Group;
	edit: { pair: "typed" | "dictated"; order: 1 | 2; arm: Arm } | null;
	left: Side;
	right: Side;
};

function group(c: ComparisonCase): Group {
	if (c.long_input) return "completion";
	switch (c.task) {
		case "lookup":
		case "recommendation":
		case "uncertainty":
		case "disagreement":
			return "doc";
		default:
			return c.split;
	}
}

function unique<T>(items: readonly T[], index: (item: T) => string) {
	const byId = new Map(items.map((item) => [index(item), item]));
	if (byId.size !== items.length) throw new Error("Duplicate entry");
	return byId;
}

function assignment(cases: readonly ComparisonCase[], seed: string) {
	const rank = (id: string) =>
		createHmac("sha256", seed).update(id).digest("hex");
	const samples = Map.groupBy(cases, (c) => [c.sender, group(c)].join("/"));
	const leftA = new Set<string>();
	let nextA = rank("") < "8";
	for (const sample of samples.values()) {
		const ranked = sample.map((c) => ({ id: c.id, rank: rank(c.id) }));
		ranked.sort((a, b) => a.rank.localeCompare(b.rank));
		for (const { id } of ranked) {
			if (nextA) leftA.add(id);
			nextA = !nextA;
		}
	}
	function edit(c: ComparisonCase): KeyEntry["edit"] {
		if (!c.variant) return null;
		const typedFirstA = rank(`${c.sender}/${c.task}`) < "8";
		const firstA = c.dictated ? !typedFirstA : typedFirstA;
		return {
			pair: c.dictated ? "dictated" : "typed",
			order: c.variant,
			arm: firstA === (c.variant === 1) ? "A" : "B",
		};
	}
	return { leftA, edit };
}

function side({ arm, run, text }: ArmOutput): Side {
	if (text !== null && (typeof text !== "string" || !text.trim()))
		throw new Error("Expected a draft or explicit failure");
	return { arm, run, failed: text === null };
}

export function pairs(
	cases: readonly ComparisonCase[],
	outputs: readonly ArmOutput[],
	seed: string,
) {
	const byId = unique(cases, (c) => c.id);
	const runs = unique(outputs, (o) => o.arm + o.id);
	if (runs.size !== byId.size * 2)
		throw new Error("Expected two outputs per case");
	const { leftA, edit } = assignment(cases, seed);
	const cards: Card[] = [];
	const key: KeyEntry[] = [];
	for (const c of cases) {
		const { id, source, intent, sender, task } = c;
		const a = runs.get(`A${id}`);
		const b = runs.get(`B${id}`);
		if (!a || !b) throw new Error("Missing arm output");
		const [left, right] = leftA.has(id) ? [a, b] : [b, a];
		cards.push({ id, source, intent, left: left.text, right: right.text });
		key.push({
			id,
			sender,
			task,
			group: group(c),
			edit: edit(c),
			left: side(left),
			right: side(right),
		});
	}
	return { cards, key };
}

type Rating = 1 | 2 | 3 | 4 | 5;
type ErrorKind = "fact" | "identity" | "privacy";
export type Grade = {
	clarity: Rating;
	voice: Rating;
	audience_fit: Rating;
	unchanged: boolean;
	errors: readonly { kind: ErrorKind; serious: boolean }[];
	edit_ms?: number;
};
export type Ballot = {
	grader: Partner;
	edit_order: 1 | 2 | null;
	id: string;
	choice: "left" | "right" | "tie" | "neither";
	left: Grade | null;
	right: Grade | null;
};

function checkGrade(grade: Grade | null, side: Side, timed: boolean) {
	if (side.failed && grade === null) return;
	if (!grade || side.failed) throw new Error("Grade each available draft");
	if (
		timed
			? grade.edit_ms === undefined ||
				!Number.isFinite(grade.edit_ms) ||
				grade.edit_ms < 0
			: grade.edit_ms !== undefined
	)
		throw new Error("Time only the assigned edit");
	for (const value of [grade.clarity, grade.voice, grade.audience_fit]) {
		if (!Number.isInteger(value) || value < 1 || value > 5)
			throw new Error("Invalid rating");
	}
	if (
		typeof grade.unchanged !== "boolean" ||
		!Array.isArray(grade.errors) ||
		grade.errors.some(
			(e) =>
				!["fact", "identity", "privacy"].includes(e.kind) ||
				typeof e.serious !== "boolean",
		)
	)
		throw new Error("Invalid grade");
}

function reveal(k: KeyEntry, ballot: Ballot | undefined) {
	if (!ballot || !["left", "right", "tie", "neither"].includes(ballot.choice))
		throw new Error("Missing or invalid ballot");
	if (
		(k.group === "held_out" && !k.edit) ||
		ballot.edit_order !== (k.edit?.order ?? null)
	)
		throw new Error("Incorrect edit order");
	checkGrade(ballot.left, k.left, k.edit?.arm === k.left.arm);
	checkGrade(ballot.right, k.right, k.edit?.arm === k.right.arm);
	const { choice } = ballot;
	const decisive =
		ballot.left && ballot.right && (choice === "left" || choice === "right");
	const left = { run: k.left.run, grade: ballot.left };
	const right = { run: k.right.run, grade: ballot.right };
	return {
		task: k.task,
		edit: k.edit,
		winner: decisive ? k[choice].arm : null,
		A: k.left.arm === "A" ? left : right,
		B: k.left.arm === "B" ? left : right,
	};
}
type Result = ReturnType<typeof reveal>;

function percentiles(values: number[]) {
	const sorted = values.toSorted((a, b) => a - b);
	const lower = sorted[Math.floor((values.length - 1) / 2)];
	const upper = sorted[Math.floor(values.length / 2)];
	return {
		p50:
			lower === undefined || upper === undefined ? null : (lower + upper) / 2,
		p95: sorted[Math.ceil(values.length * 0.95) - 1] ?? null,
	};
}

function median(values: number[]) {
	return percentiles(values).p50;
}

function signTest(a: number, b: number) {
	const n = a + b;
	let term = 2 ** -n;
	let tail = term;
	for (let i = 1; i <= Math.min(a, b); i++) {
		term = (term * (n - i + 1)) / i;
		tail += term;
	}
	return {
		one_sided: b >= a ? tail : 1 - tail + term,
		two_sided: Math.min(1, 2 * tail),
	};
}

function taskStats(results: Result[], arm: Arm) {
	const errors = { fact: 0, identity: 0, privacy: 0 };
	let serious = 0;
	for (const row of results) {
		for (const e of row[arm].grade?.errors ?? []) {
			errors[e.kind]++;
			if (e.serious) serious++;
		}
	}
	return {
		errors,
		serious,
		latency_ms: percentiles(results.map((r) => r[arm].run.elapsed_ms)),
		cost: percentiles(results.map((r) => r[arm].run.cost)),
	};
}

function editPair(variants: Result[]) {
	const a = variants.find((r) => r.edit?.arm === "A");
	const b = variants.find((r) => r.edit?.arm === "B");
	if (
		variants.length !== 2 ||
		!a?.edit ||
		!b?.edit ||
		a.edit.order === b.edit.order
	)
		throw new Error("Expected matched edit variants");
	const A = a.A.grade?.edit_ms;
	const B = b.B.grade?.edit_ms;
	return {
		first: a.edit.order === 1 ? "A" : "B",
		times: A !== undefined && B !== undefined ? { A, B } : null,
	};
}

function matchedEdits(rows: Result[]) {
	const edits: { A: number; B: number }[] = [];
	for (const sample of Map.groupBy(rows, (r) => r.task).values()) {
		const pairs = Map.groupBy(sample, (r) => r.edit?.pair);
		const typed = editPair(pairs.get("typed") ?? []);
		const dictated = editPair(pairs.get("dictated") ?? []);
		if (typed.first === dictated.first)
			throw new Error("Unbalanced edit order");
		if (typed.times && dictated.times) edits.push(typed.times, dictated.times);
	}
	return edits;
}

function summarize(rows: Result[], arm: Arm, edits: number[]) {
	const by_task: Partial<Record<Task, ReturnType<typeof taskStats>>> = {};
	let serious = 0;
	for (const [task, results] of Map.groupBy(rows, (r) => r.task)) {
		const stats = taskStats(results, arm);
		by_task[task] = stats;
		serious += stats.serious;
	}
	const grades = rows.flatMap((row) => row[arm].grade ?? []);
	return {
		by_task,
		serious,
		failures: rows.length - grades.length,
		clarity: median(grades.map((g) => g.clarity)),
		voice: median(grades.map((g) => g.voice)),
		audience_fit: median(grades.map((g) => g.audience_fit)),
		unchanged_rate: grades.filter((g) => g.unchanged).length / rows.length,
		edit_ms: median(edits),
	};
}

function report(
	sender: Partner,
	grader: Partner,
	group: Group,
	rows: Result[],
) {
	const edits = group === "held_out" ? matchedEdits(rows) : [];
	const A = summarize(
		rows,
		"A",
		edits.map((e) => e.A),
	);
	const B = summarize(
		rows,
		"B",
		edits.map((e) => e.B),
	);
	const a_wins = rows.filter((r) => r.winner === "A").length;
	const b_wins = rows.filter((r) => r.winner === "B").length;
	const edit_reduction_pct = median(
		edits.flatMap(({ A, B }) => (A ? (100 * (A - B)) / A : [])),
	);
	const meets_criterion =
		grader === sender &&
		group === "held_out" &&
		rows.length === 24 &&
		b_wins >= 18 &&
		B.serious === 0 &&
		A.clarity !== null &&
		B.clarity !== null &&
		B.clarity >= A.clarity &&
		edit_reduction_pct !== null &&
		edit_reduction_pct >= 25;
	return {
		sender,
		grader,
		group,
		total: rows.length,
		A,
		B,
		a_wins,
		b_wins,
		b_win_rate: b_wins / rows.length,
		sign_test: signTest(a_wins, b_wins),
		edit_reduction_pct,
		meets_criterion,
	};
}

export function score(ballots: readonly Ballot[], key: readonly KeyEntry[]) {
	const votes = unique(ballots, (b) => `${b.grader}/${b.id}`);
	if (votes.size !== partners.length * unique(key, (k) => k.id).size)
		throw new Error("Expected one ballot per grader and case");
	const reports: ReturnType<typeof report>[] = [];
	for (const [sender, entries] of Map.groupBy(key, (k) => k.sender)) {
		for (const [group, sample] of Map.groupBy(entries, (k) => k.group)) {
			for (const grader of partners)
				reports.push(
					report(
						sender,
						grader,
						group,
						sample.map((k) => reveal(k, votes.get(`${grader}/${k.id}`))),
					),
				);
		}
	}
	return reports;
}

type Timing = {
	ready_ms: number | null;
	submitted_ms: number | null;
	handoffs: number;
	switches: number;
	corrections: number;
	unsupported: boolean;
};
export type TimingPair = {
	first: "home" | "outlook";
	home: Timing;
	outlook: Timing;
};

function workflow(sample: readonly TimingPair[]) {
	function ratio(metric: "ready_ms" | "submitted_ms") {
		return median(
			sample.flatMap(({ home, outlook }) => {
				const h = home[metric],
					o = outlook[metric];
				return h && o && h > 0 && o > 0 ? [o / h] : [];
			}),
		);
	}
	function counts(path: "home" | "outlook") {
		const runs = sample.map((s) => s[path]);
		return {
			handoffs: runs.reduce((n, r) => n + r.handoffs, 0),
			switches: runs.reduce((n, r) => n + r.switches, 0),
			corrections: runs.reduce((n, r) => n + r.corrections, 0),
			unsupported: runs.filter((r) => r.unsupported).length,
		};
	}
	const ready = ratio("ready_ms"),
		submitted = ratio("submitted_ms");
	const complete = sample.every(
		({ home, outlook, first }, i) =>
			first !== sample[i - 1]?.first &&
			[home, outlook].every(
				(r) =>
					!r.unsupported &&
					r.ready_ms !== null &&
					r.ready_ms > 0 &&
					r.submitted_ms !== null &&
					r.submitted_ms >= r.ready_ms,
			),
	);
	return {
		ready,
		submitted,
		home: counts("home"),
		outlook: counts("outlook"),
		qualifies:
			sample.length === 12 &&
			complete &&
			ready !== null &&
			ready >= 3 &&
			submitted !== null &&
			submitted >= 3,
	};
}

export function outlookTiming(samples: Record<Partner, readonly TimingPair[]>) {
	const joe = workflow(samples.joe),
		dell = workflow(samples.dell);
	return { joe, dell, claim_3x: joe.qualifies && dell.qualifies };
}
