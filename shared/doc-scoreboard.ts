export const DOC_SCOREBOARD_SCHEMA = "doc-scoreboard.v1";
export const DOC_SCOREBOARD_DAYS = 7;
export const DOC_SCOREBOARD_PARTNERS = ["joe", "dell"] as const;

export const DOC_SCOREBOARD_SUGGESTION_KINDS = [
	"next_step",
	"next_step_done",
	"phase_move",
	"new_lead",
	"lead_stage_move",
	"file_to_deal",
	"possible_new_deal",
	"email_lead",
	"log_call",
	"workflow_step",
] as const;
export const DOC_SCOREBOARD_REJECTION_REASONS = [
	"draft_dropped",
	"draft_too_short",
	"suggestion_dismissed",
	"already_handled",
	"not_needed",
	"wrong_record",
	"too_early",
	"other",
] as const;

type Check<T> = (value: unknown) => value is T;
type Checked<C> = C extends Check<infer T> ? T : never;

function strictObject<Fields extends Record<string, Check<unknown>>>(
	fields: Fields,
): Check<{ [Key in keyof Fields]: Checked<Fields[Key]> }> {
	const entries = Object.entries(fields);
	return (value): value is { [Key in keyof Fields]: Checked<Fields[Key]> } => {
		if (typeof value !== "object" || value === null || Array.isArray(value))
			return false;
		for (const key in value) {
			if (!Object.hasOwn(fields, key)) return false;
		}
		return entries.every(([key, check]) => check(Reflect.get(value, key)));
	};
}

const oneOf =
	<const T>(...values: T[]): Check<T> =>
	(value): value is T =>
		values.some((known) => known === value);

const arrayOf =
	<T>(check: Check<T>, max = Infinity): Check<T[]> =>
	(value): value is T[] =>
		Array.isArray(value) && value.length <= max && [...value].every(check);

const count = (value: unknown): value is number =>
	typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const positiveCount = (value: unknown): value is number =>
	count(value) && value > 0;
function isUtcTimestamp(value: unknown): value is string {
	if (
		typeof value !== "string" ||
		!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
	)
		return false;
	const date = new Date(value);
	return Number.isFinite(date.getTime()) && date.toISOString() === value;
}

const partner = strictObject({
	partner: oneOf(...DOC_SCOREBOARD_PARTNERS),
	drafts: strictObject({
		sent_unchanged: count,
		sent_edited: count,
		dropped: count,
		waiting: count,
	}),
	suggestions: strictObject({
		accepted: count,
		decided: count,
		by_kind: arrayOf(
			strictObject({
				kind: oneOf(...DOC_SCOREBOARD_SUGGESTION_KINDS),
				accepted: count,
				decided: count,
			}),
		),
	}),
	timeliness: strictObject({
		decided_within_two_workdays: count,
		total_shown: count,
	}),
	background_runs: strictObject({
		approved: count,
		total: count,
		produced_item: count,
		failed: count,
	}),
	handled_automatically: strictObject({ total: count, undone: count }),
	rejection_reasons: arrayOf(
		strictObject({
			reason: oneOf(...DOC_SCOREBOARD_REJECTION_REASONS),
			count: positiveCount,
		}),
		3,
	),
});

const scoreboard = strictObject({
	schema: oneOf(DOC_SCOREBOARD_SCHEMA),
	window_days: oneOf(DOC_SCOREBOARD_DAYS),
	generated_at: isUtcTimestamp,
	partners: arrayOf(partner, DOC_SCOREBOARD_PARTNERS.length),
});

export type DocScoreboard = Checked<typeof scoreboard>;
export type DocScoreboardPartner = Checked<typeof partner>;

export function parseDocScoreboard(value: unknown): DocScoreboard | null {
	if (!scoreboard(value)) return null;
	const { partners } = value;
	return partners.every((p, index) => {
		const { suggestions, timeliness, background_runs, handled_automatically } =
			p;
		return (
			(index === 0 ||
				(p.partner === "dell" && partners[index - 1]?.partner === "joe")) &&
			suggestions.accepted <= suggestions.decided &&
			suggestions.by_kind.every((kind) => kind.accepted <= kind.decided) &&
			timeliness.decided_within_two_workdays <= timeliness.total_shown &&
			background_runs.approved + background_runs.failed <=
				background_runs.total &&
			background_runs.produced_item <= background_runs.total &&
			handled_automatically.undone <= handled_automatically.total
		);
	})
		? value
		: null;
}
