import { z } from "zod";

export const DOC_SCOREBOARD_SCHEMA = "doc-scoreboard.v1";
export const DOC_SCOREBOARD_DAYS = 7;
export const DOC_SCOREBOARD_PARTNERS = ["joe", "dell"] as const;

const count = z.int().nonnegative();
const suggestionKind = z.enum([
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
]);
const rejectionReason = z.enum([
	"draft_dropped",
	"draft_too_short",
	"suggestion_dismissed",
	"already_handled",
	"not_needed",
	"wrong_record",
	"too_early",
	"other",
]);

const partner = z.strictObject({
	partner: z.enum(DOC_SCOREBOARD_PARTNERS),
	drafts: z.strictObject({
		sent_unchanged: count,
		sent_edited: count,
		dropped: count,
		waiting: count,
	}),
	suggestions: z.strictObject({
		accepted: count,
		decided: count,
		by_kind: z.array(
			z.strictObject({ kind: suggestionKind, accepted: count, decided: count }),
		),
	}),
	timeliness: z.strictObject({
		decided_within_two_workdays: count,
		total_shown: count,
	}),
	background_runs: z.strictObject({
		approved: count,
		total: count,
		produced_item: count,
		failed: count,
	}),
	handled_automatically: z.strictObject({ total: count, undone: count }),
	rejection_reasons: z
		.array(
			z.strictObject({ reason: rejectionReason, count: z.int().positive() }),
		)
		.max(3),
});

export const docScoreboard = z
	.strictObject({
		schema: z.literal(DOC_SCOREBOARD_SCHEMA),
		window_days: z.literal(DOC_SCOREBOARD_DAYS),
		generated_at: z.iso.datetime({ precision: 3 }),
		partners: z.array(partner).max(DOC_SCOREBOARD_PARTNERS.length),
	})
	.refine(({ partners }) =>
		partners.every((p, index) => {
			const {
				suggestions,
				timeliness,
				background_runs,
				handled_automatically,
			} = p;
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
		}),
	);

export type DocScoreboard = z.infer<typeof docScoreboard>;
export type DocScoreboardPartner = DocScoreboard["partners"][number];
