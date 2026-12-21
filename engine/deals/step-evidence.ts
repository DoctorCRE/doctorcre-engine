type SourceRef = {
	source_kind: string;
	source_id: string;
	occurred_on: string | null;
};

export type EvidenceRow = SourceRef & {
	todo_key: string;
	detail: string;
	workflow_id?: string;
	version?: number;
	completed?: boolean;
};

type StepProgress = {
	todo_key: string;
	completed_on: string | null;
	skip_reason: string | null;
	by: string | null;
	skipped?: boolean;
};

type Settlement =
	| { state: "open" }
	| { state: "partner_skipped"; by: string | null; skip_reason: string | null }
	| { state: "partner_checked"; by: string | null }
	| { state: "mail_reported" }
	| {
			state: "proved_on_day" | "proved_day_unknown";
			source: SourceRef;
			corroborating: SourceRef[];
	  }
	| { state: "conflict"; sources: SourceRef[] };

export type SettledStep = { todo_key: string } & Settlement;

type EvidenceRule = {
	sourceKinds: readonly string[];
	conflicts?: (sources: SourceRef[]) => boolean;
	latest?: boolean;
};

const rules: ReadonlyMap<string, EvidenceRule> = new Map([
	["requirements", { sourceKinds: ["call_report"] }],
	// The first signing secured representation; a replacement signed later does not move it.
	[
		"representation",
		{ sourceKinds: ["signed_agreement"], conflicts: () => false },
	],
	["executed_lease", { sourceKinds: ["current_lease"] }],
	["expiration_recorded", { sourceKinds: ["current_lease"] }],
	[
		"invoice_recorded",
		{
			sourceKinds: ["deal_invoice"],
			conflicts: invoiceDaysConflict,
		},
	],
	[
		"commission_received",
		{
			sourceKinds: ["commission_payment"],
			conflicts: () => false,
			latest: true,
		},
	],
	[
		"plan_tour_route",
		{ sourceKinds: ["tour_plan"], conflicts: () => false, latest: true },
	],
	[
		"tour_notes",
		{ sourceKinds: ["tour_activity"], conflicts: () => false, latest: true },
	],
	["introduce_lenders", { sourceKinds: ["introduction"] }],
	["vendor_introductions", { sourceKinds: ["introduction"] }],
	["business_terms", { sourceKinds: ["offer_round"] }],
	[
		"market_survey",
		{ sourceKinds: ["portal_release"], conflicts: () => false, latest: true },
	],
	[
		"loi_submission",
		{ sourceKinds: ["offer_round", "document"], conflicts: () => false },
	],
	[
		"loi_grid",
		{
			sourceKinds: ["offer_round", "document"],
			conflicts: () => false,
			latest: true,
		},
	],
	["contract_draft", { sourceKinds: ["document"], conflicts: () => false }],
	[
		"attorney_comments",
		{ sourceKinds: ["document_comment"], conflicts: () => false, latest: true },
	],
	["commencement_letter", { sourceKinds: ["critical_date", "current_lease"] }],
]);

function compareText(a: string, b: string) {
	return a < b ? -1 : Number(a > b);
}

function compareSources(a: SourceRef, b: SourceRef) {
	return (
		compareText(a.occurred_on ?? "\uffff", b.occurred_on ?? "\uffff") ||
		compareText(a.source_kind, b.source_kind) ||
		compareText(a.source_id, b.source_id)
	);
}

function daysConflict(sources: SourceRef[]) {
	const days = new Set(
		sources.flatMap(({ occurred_on }) =>
			occurred_on === null ? [] : [occurred_on],
		),
	);
	return days.size > 1;
}

function invoiceDaysConflict(sources: SourceRef[]) {
	const imported = sources.find((source) =>
		source.source_id.startsWith("imported:"),
	);
	return (
		imported?.occurred_on != null &&
		sources.some(
			(source) =>
				source.occurred_on !== null &&
				source.occurred_on !== imported.occurred_on,
		)
	);
}

function settle(
	todo: string,
	progress: StepProgress | undefined,
	evidence: EvidenceRow[],
): Settlement {
	if (progress?.skipped || progress?.skip_reason != null)
		return {
			state: "partner_skipped",
			by: progress.by,
			skip_reason: progress.skip_reason,
		};
	const rule = rules.get(todo);
	const proved = rule && proveFrom(rule, evidence);
	if (progress?.completed_on != null) {
		if (progress.by !== "mail_capture" && progress.by !== "doc_work")
			return { state: "partner_checked", by: progress.by };
		// An automatic report is supporting history while the records still disagree.
		return proved?.state === "conflict" ? proved : { state: "mail_reported" };
	}
	return proved ?? { state: "open" };
}

function proveFrom(rule: EvidenceRule, evidence: EvidenceRow[]): Settlement {
	const sources = evidence
		.filter((row) => rule.sourceKinds.includes(row.source_kind))
		.map(({ source_kind, source_id, occurred_on }) => ({
			source_kind,
			source_id,
			occurred_on,
		}))
		.sort(compareSources);
	const source = rule.latest
		? (sources.findLast(({ occurred_on }) => occurred_on !== null) ??
			sources[0])
		: sources[0];
	if (!source) return { state: "open" };
	if ((rule.conflicts ?? daysConflict)(sources))
		return { state: "conflict", sources };
	return {
		state: source.occurred_on === null ? "proved_day_unknown" : "proved_on_day",
		source,
		corroborating: sources.filter((other) => other !== source),
	};
}

export function settleSteps({
	steps,
	evidence,
	progress,
}: {
	today: string;
	steps: readonly ({ todo_key: string } & Partial<
		Record<"phase" | "track" | "completion_mode", string>
	>)[];
	evidence: readonly EvidenceRow[];
	progress: readonly StepProgress[];
}): SettledStep[] {
	const choices = new Map(progress.map((row) => [row.todo_key, row]));
	const sources = Map.groupBy(evidence, (row) => row.todo_key);
	return steps.map(({ todo_key }) => ({
		todo_key,
		...settle(todo_key, choices.get(todo_key), sources.get(todo_key) ?? []),
	}));
}
