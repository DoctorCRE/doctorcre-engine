import { checkInAfter } from "../../shared/client-care.ts";
import type { WorkflowPlan } from "./checklist.ts";
import type { DateReview } from "./date-review.ts";
import type { SettledStep } from "./step-evidence.ts";

const PHASES = [
	"pending",
	"research",
	"site_selection",
	"negotiation",
	"legal",
	"due_diligence",
	"closing",
	"closed",
] as const;
type Phase = (typeof PHASES)[number];

// Invoiced is Closed.
const phaseOf = (slug: string | null): Phase | null =>
	slug === "invoiced"
		? "closed"
		: (PHASES.find((phase) => phase === slug) ?? null);
const rankOf = (phase: Phase | null) => (phase ? PHASES.indexOf(phase) : -1);

// Owner ruling on engine #1373: only these critical date kinds wait on a to-do.
const FOLLOWS = new Map([
	["loi_expiry", "loi_grid"],
	["lease_commencement", "commencement_letter"],
]);
export const forecastDateKinds = [...FOLLOWS.keys()];
// Prospective Client has no to-dos; its typical stay leads the chain without a row.
const BEFORE_RESEARCH = "before_research";
const OFF_CHAIN = new Set(["move_in", "check_in_90_day"]);
const FINISHED = new Set(["complete", "received"]);
const SHOWN_DATES = new Set(["proposed", "open", "cleared"]);

// Owner ruling on engine #3227: each group shows on the Plan as one dated row, its other steps as that row's checklist.
const FOLDS = new Map([
	[
		"intro_call",
		{
			label: "Onboarding call",
			datedByCall: true,
			parts: [
				"prepare_intake",
				"record_intro",
				"file_intro_notes",
				"send_intro_recap",
				"choose_requirement",
				"route_intake",
				"requirements",
				"purchase_lease_analysis",
			],
		},
	],
	[
		"bank_approval",
		{
			label: "Secure funding approval",
			datedByCall: false,
			parts: ["financing_prework"],
		},
	],
]);

const DAY_MS = 86_400_000;
const timeOf = (day: string) => Date.parse(`${day}T00:00:00Z`);
const addDays = (day: string, days: number) =>
	new Date(timeOf(day) + days * DAY_MS).toISOString().slice(0, 10);
const lastForecastDay = timeOf("9999-12-31");
const forecastAfter = (day: string, days: number) =>
	timeOf(day) + days * DAY_MS <= lastForecastDay ? addDays(day, days) : null;
const daysBetween = (from: string, to: string) =>
	Math.round((timeOf(to) - timeOf(from)) / DAY_MS);
const latest = (...days: (string | null)[]) =>
	days
		.filter((day) => day !== null)
		.sort()
		.at(-1) ?? null;

type Item = {
	id: string;
	label: string;
	status: string;
	skip_reason?: string | null;
	finished_on: string | null;
	settlement?: SettledStep;
	evidence_items?: { source_kind: string; occurred_on: string | null }[];
} & Partial<Pick<WorkflowPlan["steps"][number], "track" | "completion_mode">>;
type PlanFacts = {
	kind: string | null;
	phase: string | null;
	outcome: string | null;
	workflow?: WorkflowPlan | null;
	cohort?: string | null;
	parked?: boolean | null;
	phase_entered_on?: string | null;
	phase_entry_basis?: string | null;
	checklist: { phases: { id: string; items: Item[] }[] };
	phase_spans: {
		phase: string;
		from_on: string | null;
		to_on: string | null;
	}[];
	steps: {
		id: string;
		owner: string | null;
		status: string | null;
		set_on: string;
		due_on: string | null;
		done_on: string | null;
	}[];
	critical_dates: {
		id: string;
		kind: string;
		label: string;
		due_on: string | null;
		status: string;
		review_reason?: DateReview | null;
		source_reference?: string | null;
		note?: string | null;
	}[];
	lengths: Record<string, number>;
	own_dates?: Record<string, string>;
	today: string;
};
type FoldPart = {
	id: string;
	label: string;
	state: "recorded" | "covered" | "skipped" | "open";
	on: string | null;
};
type TodoBase = {
	kind: "todo";
	id: string;
	phase: Phase;
	label: string;
	typical_days: number | null;
	parts?: FoldPart[];
};
type TodoRow =
	| (TodoBase & {
			state: "finished";
			from_on: string | null;
			to_on: string | null;
	  })
	| (TodoBase & {
			state: "current";
			from_on: string | null;
			day: number | null;
			expected_to_on: string | null;
	  })
	| (TodoBase & {
			state: "expected";
			expected_from_on: string | null;
			expected_to_on: string | null;
	  })
	| (TodoBase & { state: "skipped"; skip_reason: string | null })
	| (TodoBase & { state: "not_recorded" })
	| (TodoBase & { state: "undated" });

type ForecastGap =
	| { reason: "kind_not_recorded" }
	| { reason: "no_typical_lengths" }
	| { reason: "missing_todo_length"; todo_key: string; label: string };

type ForecastStep = Pick<
	WorkflowPlan["steps"][number],
	"todo_key" | "phase" | "track" | "completion_mode" | "finished_on"
> & {
	label?: string;
	state: SettledStep["state"];
	typical_days: number | null;
	target_on: string | null;
};
type ForecastInput = {
	today: string;
	cohort: string;
	parked: boolean;
	phase: string | null;
	phase_entered_on: string | null;
	phase_entry_basis: string | null;
	steps: readonly ForecastStep[];
};
type ForecastRow = { todo_key: string } & (
	| { on: string | null; basis: "recorded" }
	| { on: string; basis: "confirmed" | "estimated" }
	| { on: null; basis: null }
);
type ForecastChain = {
	rows: ForecastRow[];
	expected_signing_on: string | null;
	gap: ForecastGap | null;
	stale: { phase: Phase; days: number } | null;
};

const carriesChain = (step: ForecastStep) =>
	step.track === "main" &&
	step.completion_mode !== "partner_checked" &&
	!OFF_CHAIN.has(step.todo_key);

const isRecorded = (step: ForecastStep) =>
	step.state === "partner_checked" ||
	step.state === "mail_reported" ||
	step.state === "proved_on_day" ||
	step.state === "proved_day_unknown";

function currentWork(input: ForecastInput) {
	const index = input.steps.findIndex(
		(step) =>
			step.phase === input.phase &&
			carriesChain(step) &&
			step.state !== "partner_skipped" &&
			!isRecorded(step),
	);
	const lastFinish = latest(
		...input.steps
			.slice(0, Math.max(index, 0))
			.flatMap((step) =>
				carriesChain(step) && isRecorded(step) ? [step.finished_on] : [],
			),
	);
	const step = input.steps[index];
	const from =
		input.phase_entry_basis === "seeded_unknown"
			? null
			: latest(lastFinish, input.phase_entered_on);
	return { step, from, lastFinish };
}

function staleWork(input: ForecastInput, work: ReturnType<typeof currentWork>) {
	const phase = phaseOf(input.phase);
	if (
		!phase ||
		!work.step ||
		input.cohort !== "open" ||
		input.parked ||
		input.phase_entry_basis === "seeded_unknown"
	)
		return null;
	const { target_on, typical_days } = work.step;
	const elapsed =
		work.from === null ? null : daysBetween(work.from, input.today);
	if (elapsed !== null && typical_days !== null && elapsed > 2 * typical_days)
		return { phase, days: elapsed };
	return target_on && target_on < input.today
		? { phase, days: elapsed ?? daysBetween(target_on, input.today) }
		: null;
}

function cursorAfter(cursor: string | null, row: ForecastRow, today: string) {
	if (row.basis === null) return null;
	if (row.basis === "recorded" && cursor === null) return null;
	return row.on === null ? cursor : latest(cursor, row.on, today);
}

export function forecastChain(input: ForecastInput): ForecastChain {
	const { today } = input;
	const phaseRank = rankOf(phaseOf(input.phase));
	const work = currentWork(input);
	const stale = staleWork(input, work);
	const activeChain = phaseRank >= 0 && input.cohort !== "lost" && !stale;
	let cursor = activeChain ? today : null;
	let gap: ForecastGap | null = null;
	const moveIn = input.steps.find((step) => step.todo_key === "move_in");
	const rows = input.steps.map((step): ForecastRow => {
		const { todo_key, target_on, typical_days, finished_on } = step;
		const main = carriesChain(step);
		const ahead = phaseRank >= 0 && rankOf(phaseOf(step.phase)) >= phaseRank;
		let row: ForecastRow = { todo_key, on: null, basis: null };
		if (step.state === "partner_skipped") return row;
		if (isRecorded(step)) {
			row = { todo_key, on: finished_on, basis: "recorded" };
		} else if (input.cohort !== "lost" && (ahead || OFF_CHAIN.has(todo_key))) {
			if (target_on) row = { todo_key, on: target_on, basis: "confirmed" };
			else {
				let end: string | null = null;
				if (todo_key === "check_in_90_day" && moveIn && isRecorded(moveIn)) {
					end = moveIn.finished_on && checkInAfter(moveIn.finished_on);
				} else if (!OFF_CHAIN.has(todo_key) && cursor) {
					const from =
						step === work.step &&
						(work.lastFinish || todo_key === BEFORE_RESEARCH)
							? (work.from ?? work.lastFinish ?? cursor)
							: cursor;
					if (typical_days !== null) end = forecastAfter(from, typical_days);
					else if (!main) end = from;
					else
						gap ??= {
							reason: "missing_todo_length",
							todo_key,
							label: step.label ?? todo_key,
						};
					if (end) end = latest(end, today);
				}
				if (end) row = { todo_key, on: end, basis: "estimated" };
			}
		}
		if (main && activeChain && (ahead || row.basis === "recorded"))
			cursor = cursorAfter(cursor, row, today);
		return row;
	});
	return {
		rows,
		expected_signing_on:
			rows.find(({ todo_key }) => todo_key === "executed_lease")?.on ?? null,
		gap,
		stale,
	};
}

function forecastContext(facts: PlanFacts): Omit<ForecastInput, "steps"> {
	const phase = phaseOf(facts.phase);
	return {
		today: facts.today,
		phase,
		cohort:
			facts.cohort ??
			(facts.outcome === "lost"
				? "lost"
				: facts.outcome === "won" || phase === "closed"
					? "closed_won"
					: "open"),
		parked: facts.parked ?? false,
		phase_entry_basis: facts.phase_entry_basis ?? null,
		phase_entered_on:
			facts.phase_entered_on === undefined
				? (facts.phase_spans.findLast((span) => phaseOf(span.phase) === phase)
						?.from_on ?? null)
				: facts.phase_entered_on,
	};
}

function stepState(item: Item): ForecastStep["state"] {
	if (item.settlement) return item.settlement.state;
	if (item.status === "skipped") return "partner_skipped";
	if (!FINISHED.has(item.status)) return "open";
	return item.finished_on ? "proved_on_day" : "proved_day_unknown";
}

type PlanStep = ForecastStep & { item: Item };

// The earliest call report on the call or any topic it covers dates a call no partner recorded.
function calledHost(host: PlanStep, members: readonly PlanStep[]): PlanStep {
	const called = members
		.flatMap(({ item }) => item.evidence_items ?? [])
		.flatMap(({ source_kind, occurred_on }) =>
			source_kind === "call_report" && occurred_on ? [occurred_on] : [],
		)
		.sort()[0];
	return called
		? { ...host, state: "proved_on_day", finished_on: called }
		: host;
}

// Folded parts never show as rows, so a call that covers them settles them and their own targets never count.
function foldSteps(steps: readonly PlanStep[]) {
	const hosts = new Map(
		steps.flatMap(({ todo_key, phase }) =>
			[...FOLDS].flatMap(([host, { parts }]) =>
				parts.includes(todo_key) &&
				steps.some((step) => step.todo_key === host && step.phase === phase)
					? [[todo_key, host] as const]
					: [],
			),
		),
	);
	const settled = new Map(
		steps.flatMap((host) => {
			const fold = FOLDS.get(host.todo_key);
			if (!fold) return [];
			const unrecorded =
				fold.datedByCall &&
				!isRecorded(host) &&
				host.state !== "partner_skipped";
			const members = steps.filter(
				(step) => step === host || hosts.get(step.todo_key) === host.todo_key,
			);
			return [
				[host.todo_key, unrecorded ? calledHost(host, members) : host] as const,
			];
		}),
	);
	const covered = new Set<string>();
	const folded = steps.map((step): PlanStep => {
		const own = settled.get(step.todo_key);
		if (own) return own;
		const host = settled.get(hosts.get(step.todo_key) ?? "");
		if (!host) return step;
		if (
			!isRecorded(host) ||
			isRecorded(step) ||
			step.state === "partner_skipped"
		)
			return { ...step, target_on: null };
		covered.add(step.todo_key);
		return { ...step, state: "proved_day_unknown", finished_on: null };
	});
	return { steps: folded, hosts, covered };
}

function partOf(row: TodoRow, covered: boolean): FoldPart {
	const { id, label } = row;
	if (covered) return { id, label, state: "covered", on: null };
	if (row.state === "finished")
		return { id, label, state: "recorded", on: row.to_on };
	if (row.state === "skipped") return { id, label, state: "skipped", on: null };
	return { id, label, state: "open", on: null };
}

function hostOf(host: TodoRow, parts: TodoRow[]) {
	if (host.state === "finished" || host.state === "skipped") return host;
	const current = parts.find((part) => part.state === "current");
	return current ? { ...current, id: host.id, label: host.label } : host;
}

function foldedTodos(
	todos: readonly TodoRow[],
	{ hosts, covered }: Pick<ReturnType<typeof foldSteps>, "hosts" | "covered">,
) {
	return todos.flatMap((row): TodoRow[] => {
		const fold = FOLDS.get(row.id);
		if (hosts.has(row.id)) return [];
		if (!fold) return [row];
		const parts = todos.filter((part) => hosts.get(part.id) === row.id);
		const host = { ...hostOf(row, parts), label: fold.label };
		return [
			parts.length
				? {
						...host,
						parts: parts.map((part) => partOf(part, covered.has(part.id))),
					}
				: host,
		];
	});
}

export function planOf(facts: PlanFacts) {
	const { kind, today, lengths } = facts;
	const current = phaseOf(facts.phase);
	const at = rankOf(current);
	const lastSpan = (phase: Phase) =>
		facts.phase_spans.findLast((span) => phaseOf(span.phase) === phase);
	const items = new Map<Phase, Item[]>([
		[
			"pending",
			[
				{
					id: BEFORE_RESEARCH,
					label: "Before Research begins",
					status: "",
					finished_on: null,
				},
			],
		],
	]);
	for (const { id, items: phaseItems } of facts.checklist.phases) {
		const phase = phaseOf(id);
		if (phase)
			items.set(phase, [
				...(items.get(phase) ?? []),
				...phaseItems.filter((item) => !item.id.startsWith("critical-date:")),
			]);
	}

	const stepsByPhase = new Map(
		PHASES.map((phase) => [
			phase,
			(items.get(phase) ?? []).map(
				(item): PlanStep => ({
					item,
					todo_key: item.id,
					phase,
					label: item.label,
					track: item.track ?? "main",
					completion_mode: item.completion_mode ?? "evidence",
					state: stepState(item),
					finished_on: item.finished_on,
					typical_days: lengths[item.id] ?? null,
					target_on: facts.own_dates?.[item.id] ?? null,
				}),
			),
		]),
	);
	const fold = foldSteps([...stepsByPhase.values()].flat());
	const input: ForecastInput = { ...forecastContext(facts), steps: fold.steps };
	const lost = input.cohort === "lost";
	const { rows, gap, stale, expected_signing_on } = forecastChain(input);
	const byKey = new Map(rows.map((row) => [row.todo_key, row]));
	const mainKeys = new Set(
		input.steps.filter(carriesChain).map(({ todo_key }) => todo_key),
	);
	const profile = facts.workflow?.forecast_kind;
	const profileGap: ForecastGap | null =
		kind === null && (!profile || profile === "other")
			? { reason: "kind_not_recorded" }
			: Object.keys(lengths).length === 0 &&
					!input.steps.some((step) => carriesChain(step) && step.target_on)
				? { reason: "no_typical_lengths" }
				: null;
	const work = currentWork(input);
	const todos: TodoRow[] = [];
	const phases = [];
	let cursor = current && !lost && !profileGap && !stale ? today : null;
	let lastFinish: string | null = null;
	for (const phase of PHASES) {
		const rank = rankOf(phase);
		const expected_from_on = rank > at ? cursor : null;
		const span = rank <= at ? lastSpan(phase) : undefined;
		for (const step of stepsByPhase.get(phase) ?? []) {
			const { item, typical_days } = step;
			const forecast = byKey.get(item.id);
			if (!forecast) continue;
			const base = {
				kind: "todo" as const,
				id: item.id,
				phase,
				label: item.label,
				typical_days,
			};
			const main = carriesChain(step);
			const from = cursor;
			if (
				main &&
				!lost &&
				!stale &&
				!profileGap &&
				(rank >= at || forecast.basis === "recorded") &&
				item.status !== "skipped"
			)
				cursor = cursorAfter(cursor, forecast, today);
			if (item.id === BEFORE_RESEARCH) continue;
			const on =
				profileGap && forecast.basis === "estimated" ? null : forecast.on;
			if (item.status === "skipped") {
				todos.push({
					...base,
					state: "skipped",
					skip_reason: item.skip_reason ?? null,
				});
			} else if (forecast.basis === "recorded") {
				const start = main
					? on &&
						latest(
							...[lastFinish, lastSpan(phase)?.from_on ?? null].filter(
								(day) => day && day <= on,
							),
						)
					: on;
				todos.push({ ...base, state: "finished", from_on: start, to_on: on });
				if (main) lastFinish = latest(lastFinish, on);
			} else if (OFF_CHAIN.has(item.id) && !on)
				todos.push({ ...base, state: "undated" });
			else if ((rank < at || lost) && !on)
				todos.push({ ...base, state: "not_recorded" });
			else if (
				item.id === work.step?.todo_key &&
				(base.typical_days !== null || on !== null)
			)
				todos.push({
					...base,
					state: "current",
					from_on: work.from,
					day: work.from === null ? null : daysBetween(work.from, today) + 1,
					expected_to_on: on,
				});
			else
				todos.push({
					...base,
					state: "expected",
					expected_from_on: on && !OFF_CHAIN.has(item.id) ? from : null,
					expected_to_on: on && main ? latest(from, on) : on,
				});
		}
		phases.push({
			phase,
			from_on: span?.from_on ?? null,
			to_on: span?.to_on ?? null,
			expected_from_on,
			expected_to_on: rank >= at ? cursor : null,
		});
	}

	const shown = foldedTodos(todos, fold);
	const todo = (id: string) =>
		shown.find((row) => row.id === id && row.state !== "skipped");
	const recordedOrExpectedEnd = (item: TodoRow | undefined) => {
		if (item?.state === "finished") return item.to_on;
		if (item?.state === "current" || item?.state === "expected")
			return item.expected_to_on;
		return null;
	};
	const expectedEnd = (item: TodoRow | undefined) =>
		item?.state === "current" || item?.state === "expected"
			? item.expected_to_on
			: null;
	const drawn = shown.filter(
		(row) => mainKeys.has(row.id) && recordedOrExpectedEnd(row),
	);
	const arrows = drawn.flatMap((row, i) => {
		const next = drawn[i + 1];
		return next ? [{ from: row.id, to: next.id, at_risk: false }] : [];
	});
	const dates = facts.critical_dates
		.flatMap(({ due_on, ...date }) =>
			due_on && SHOWN_DATES.has(date.status) ? [{ ...date, due_on }] : [],
		)
		.map((date) => {
			const before = todo(FOLLOWS.get(date.kind) ?? "");
			const end = expectedEnd(before);
			// A passed date has simply passed, so only a date still ahead can be missed.
			const at_risk = Boolean(
				date.due_on >= today &&
					date.status !== "cleared" &&
					!(
						date.status === "proposed" && date.review_reason === "superseded"
					) &&
					end &&
					end > date.due_on,
			);
			const id = `critical-date:${date.id}`;
			const note = date.note?.trim();
			if (before) arrows.push({ from: before.id, to: id, at_risk });
			return {
				kind: "critical_date" as const,
				id,
				phase: before?.phase ?? null,
				label: date.label,
				on: date.due_on,
				status: date.status,
				...(date.review_reason && { review_reason: date.review_reason }),
				...(date.source_reference && {
					source_reference: date.source_reference,
				}),
				...(note && { note }),
				at_risk,
			};
		});
	const steps = facts.steps
		.filter((step) => step.status === "open" || step.status === "done")
		.map((step) => {
			const span =
				facts.phase_spans.findLast(
					(s) => s.from_on !== null && s.from_on <= step.set_on,
				) ?? facts.phase_spans[0];
			const late =
				step.status === "open" && step.due_on !== null && step.due_on < today;
			return {
				kind: "step" as const,
				id: `step:${step.id}`,
				phase: phaseOf(span?.phase ?? null),
				owner: step.owner,
				state: step.status === "done" ? "done" : late ? "late" : "open",
				from_on: step.set_on,
				to_on: step.due_on,
				done_on: step.done_on,
			};
		});
	return {
		phases,
		rows: [...shown, ...steps, ...dates],
		arrows,
		expected_signing_on:
			profileGap && byKey.get("executed_lease")?.basis === "estimated"
				? null
				: expected_signing_on,
		stale,
		forecast_gap:
			stale || input.cohort !== "open" || input.parked
				? null
				: (profileGap ?? gap),
	};
}

const forecastDay = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	year: "numeric",
	timeZone: "UTC",
});

export function forecastAttention(
	concrete: { reason: string; since: string } | null,
	facts: PlanFacts,
	plan: ReturnType<typeof planOf>,
) {
	if (concrete) return concrete;
	const {
		cohort,
		parked,
		phase_entry_basis,
		phase_entered_on: entered,
	} = forecastContext(facts);
	if (cohort !== "open" || parked || phase_entry_basis === "seeded_unknown")
		return null;
	const risk = plan.rows
		.filter((row) => row.kind === "critical_date")
		.filter((row) => row.status === "open" && row.at_risk)
		.sort((a, b) => a.on.localeCompare(b.on) || a.id.localeCompare(b.id))[0];
	if (!entered || entered > facts.today || !risk) return null;
	let first = 0;
	let last = daysBetween(entered, facts.today);
	while (first < last) {
		const mid = Math.floor((first + last) / 2);
		const prior = planOf({ ...facts, today: addDays(entered, mid) });
		if (
			prior.rows.some(
				(row) =>
					row.kind === "critical_date" && row.id === risk.id && row.at_risk,
			)
		)
			last = mid;
		else first = mid + 1;
	}
	return {
		reason: `On pace to miss ${risk.label} (${forecastDay.format(timeOf(risk.on))}).`,
		since: addDays(entered, first),
	};
}
