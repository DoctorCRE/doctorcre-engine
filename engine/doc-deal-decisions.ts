import { type Context, Hono } from "hono";
import type { Transaction } from "kysely";
import { z } from "zod";
import type {
	DecisionReview,
	UndoDecisionNote,
} from "../shared/doc-deal-decisions.ts";
import type {
	DecisionWatchCommand,
	NudgeTarget,
} from "../shared/doc-watches.ts";
import { Refusal } from "./answer.ts";
import type { JsonObject } from "./database.d.ts";
import {
	reviewInboundDecision,
	undoInboundDecisionNote,
	validateInboundSource,
} from "./deals/inbound-decision.ts";
import { nudgeSources, validateNudgeSource } from "./deals/nudge.ts";
import type { ValidateDealSource } from "./doc-deal-contract.ts";
import { editDecisionDraft, withDealMailValidation } from "./doc-deal-mail.ts";
import { validateDebriefSource } from "./doc-debrief.ts";
import { docEmailValues, uuid } from "./doc-email-draft.ts";
import { changeDecisionWatch } from "./doc-watches.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import { ACTING_USER } from "./next-save.ts";
import { saveReviewedReplyText } from "./reply-drafts.ts";
import { SaveRefusal } from "./save.ts";
import { isUuid } from "./uuid.ts";

type Tx = Transaction<DB>;
const validate: ValidateDealSource = (tx, source, draft, phase) => {
	switch (source.kind) {
		case "inbound":
			return validateInboundSource(tx, source, draft, phase);
		case "debrief":
			return validateDebriefSource(tx, source, draft, phase);
		case "nudge":
			return validateNudgeSource(tx, source, draft, phase);
	}
};
export const withDecisionMail = <T>(run: () => T) =>
	withDealMailValidation(validate, run);

const version = z.int().positive();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const inbound = z.strictObject({ idempotency_key: uuid, deal_id: uuid });
const undo = inbound.extend({
	change_id: z
		.string()
		.refine(
			(value) =>
				/^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n,
		),
}) satisfies z.ZodType<UndoDecisionNote>;
const review = inbound.extend({
	previous_hash: digest,
	current_hash: digest,
	drafts: z.array(
		docEmailValues.pick({ subject: true, body: true }).extend({
			audience: z.enum(["broker", "client"]),
			draft: z.discriminatedUnion("kind", [
				z.strictObject({
					kind: z.literal("reply"),
					id: uuid,
					revision: version,
				}),
				z.strictObject({
					kind: z.literal("doc_email"),
					turn_id: uuid,
					version,
				}),
			]),
		}),
	),
}) satisfies z.ZodType<DecisionReview>;

function isTarget(value: string): value is NudgeTarget {
	const [kind, ...ids] = value.split(":");
	return (
		ids.every(isUuid) &&
		(kind === "deadline"
			? ids.length === 2
			: (kind === "stalled" || kind === "thread") && ids.length === 1)
	);
}
const watch = z.strictObject({
	idempotency_key: uuid,
	target: z.string().toLowerCase().refine(isTarget),
	action: z.enum([
		"create",
		"pause",
		"resume",
		"snooze",
		"show",
		"end",
		"delivery",
	]),
	basis: digest,
	watch: z.strictObject({ id: uuid, version }).nullable(),
}) satisfies z.ZodType<DecisionWatchCommand>;

const missing = () => {
	throw new SaveRefusal(new Refusal(404, "not_found"));
};
async function owner(tx: Tx) {
	return (await tx.selectNoFrom(ACTING_USER.as("id")).executeTakeFirstOrThrow())
		.id;
}

function inboundCommand<
	T extends JsonObject & (DecisionReview | UndoDecisionNote),
>(
	c: Context<NextSaveEnv>,
	verb: string,
	schema: z.ZodType<T>,
	change: (
		tx: Tx,
		owner: string,
		activity: string,
		input: T,
	) => Promise<JsonObject>,
) {
	const activity = c.req.param("activity");
	return answerNextSave(
		c,
		verb,
		(body) => {
			if (!isUuid(activity)) return new Refusal(404, "not_found");
			const parsed = schema.safeParse(body);
			return parsed.success
				? { ...parsed.data, activity_id: activity.toLowerCase() }
				: new Refusal(400, "invalid_field_value");
		},
		async (tx, input) => change(tx, await owner(tx), input.activity_id, input),
		200,
		undefined,
		{ partnerReceipt: true },
		async (tx, input, answer) => {
			const visible = await tx
				.selectFrom("doc_deal_decision as b")
				.innerJoin("deal as d", "d.id", "b.deal_id")
				.innerJoin("email_mailbox as m", "m.activity_id", "b.activity_id")
				.select("b.deal_id")
				.where("b.activity_id", "=", input.activity_id)
				.where("b.deal_id", "=", input.deal_id)
				.where("b.owner_user_id", "=", ACTING_USER)
				.where("d.owner_user_id", "=", ACTING_USER)
				.where("m.user_id", "=", ACTING_USER)
				.executeTakeFirst();
			if (!visible) missing();
			return answer;
		},
	);
}

export const decisionCommands = new Hono<NextSaveEnv>()
	.post("/:activity/undo-note", (c) =>
		inboundCommand(c, "doc-decision-undo-note", undo, undoInboundDecisionNote),
	)
	.post("/:activity/review", (c) =>
		inboundCommand(c, "doc-decision-review", review, (tx, user, id, input) =>
			reviewInboundDecision(tx, user, id, input, (tx, line) =>
				editDecisionDraft(tx, line, saveReviewedReplyText),
			),
		),
	)
	.post("/watch", (c) => {
		const now = new Date().toISOString();
		return answerNextSave(
			c,
			"doc-decision-watch",
			(body) =>
				watch.safeParse(body).data ?? new Refusal(400, "invalid_field_value"),
			async (tx, input) => {
				if (await changeDecisionWatch(tx, input, now)) return { ok: true };
				if (input.watch) {
					const visible = await tx
						.selectFrom("doc_watch")
						.select("id")
						.where("owner_user_id", "=", ACTING_USER)
						.where("id", "=", input.watch.id)
						.where("target", "=", input.target)
						.executeTakeFirst();
					if (!visible) missing();
				}
				throw new SaveRefusal(new Refusal(409, "version_conflict"));
			},
			200,
			undefined,
			{ partnerReceipt: true },
			async (tx, input, answer) => {
				const sources = await nudgeSources(tx, await owner(tx), now);
				if (!sources.some((s) => s.target === input.target)) missing();
				return answer;
			},
		);
	});
