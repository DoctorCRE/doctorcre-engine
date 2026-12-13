import { z } from "zod";
import { CRITICAL_DATE_KINDS } from "../../shared/deals.ts";
import { isCalendarDate } from "../calendar-date.ts";
import { UUID } from "../uuid.ts";

const uuid = z.string().regex(UUID).toLowerCase();
const text = z
	.string()
	.trim()
	.min(1)
	.max(4000)
	.refine((value) => !value.includes("\0"));
const day = z
	.string()
	.refine((value) => isCalendarDate(value) && !value.startsWith("0000-"));
const stepVersion = z.number().int().nonnegative();
const replaceProof = z.strictObject({
	next_step_id: uuid,
	change_id: stepVersion,
});
const completeProof = z.strictObject({
	next_step_id: uuid,
	base_version: stepVersion,
});
const deal = { deal_id: uuid };

export const criticalDateKind = z
	.string()
	.transform((label) => {
		const kind = label.toLowerCase().replaceAll(" ", "_");
		return kind === "lease_expiration" ? "lease_end" : kind;
	})
	.pipe(z.enum(CRITICAL_DATE_KINDS));

export const proposalAction = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("add_deal_note"), ...deal, text }),
	z.strictObject({
		kind: z.literal("set_next_step"),
		...deal,
		what: text,
		due_on: day.nullable(),
		seen_current_step: replaceProof.nullable(),
		seen_call_follow_up: replaceProof.nullable(),
	}),
	z
		.strictObject({
			kind: z.literal("complete_deal_actions"),
			...deal,
			ordinary_step: completeProof.nullable(),
			post_call_actions: z.array(completeProof).max(1),
			outcome: text.optional(),
		})
		.refine(
			({ ordinary_step, post_call_actions }) =>
				ordinary_step !== null || post_call_actions.length === 1,
		),
	z.strictObject({
		kind: z.literal("add_critical_date"),
		...deal,
		kind_label: text.refine(
			(label) => criticalDateKind.safeParse(label).success,
		),
		due_on: day,
		source: text,
		note: text.optional(),
	}),
	z.strictObject({
		kind: z.literal("mark_paid"),
		...deal,
		commission_id: uuid,
		base_version: z.number().int().positive().nullable(),
		received_on: day,
	}),
]);

export const evidenceRef = z.strictObject({
	kind: z.enum(["deal", "step", "critical_date", "payment"]),
	id: uuid,
});
export const requirementsHash = z
	.string()
	.regex(/^[0-9a-f]{64}$/)
	.optional();
const envelope = z.strictObject({
	requirements_hash: requirementsHash,
	request_id: uuid,
	action: z.looseObject({ kind: z.string().min(1) }),
	evidence: z.array(evidenceRef).min(1).max(5),
});

export type EvidenceRef = z.infer<typeof evidenceRef>;
export type ProposalAction = z.infer<typeof proposalAction>;
export function stepProofs(action: ProposalAction) {
	switch (action.kind) {
		case "set_next_step":
			return [action.seen_current_step, action.seen_call_follow_up] as const;
		case "complete_deal_actions": {
			const proof = (step: typeof action.ordinary_step) =>
				step && {
					next_step_id: step.next_step_id,
					change_id: step.base_version,
				};
			return [
				proof(action.ordinary_step),
				proof(action.post_call_actions[0] ?? null),
			] as const;
		}
	}
	return null;
}

export const proposalTool = {
	name: "propose_save",
	description:
		"Prepare an exact deal update for the partner to review in DoctorCRE. Use IDs and versions from get_deal and include the exact deal as evidence. Follow its save_requirements and copy requirements_hash when present. On stale, reread the deal before preparing a new proposal.",
	inputSchema: {
		...z.toJSONSchema(envelope.extend({ action: proposalAction }), {
			io: "input",
		}),
		type: "object" as const,
	},
};

export function parseProposal(input: unknown) {
	const params = envelope.safeParse(input);
	if (!params.success) return { code: "invalid_input" as const };
	const { kind } = params.data.action;
	if (
		!proposalAction.options.some((option) => option.shape.kind.value === kind)
	)
		return { code: "unsupported_action" as const };
	const parsed = proposalAction.safeParse(params.data.action);
	if (!parsed.success) return { code: "invalid_input" as const };
	return { ...params.data, action: parsed.data };
}
