import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type {
	DraftRewriteReceipt,
	DraftRewriteRequest,
	DraftRewriteTarget,
} from "../shared/doc.ts";
import type {
	EmailRewrite,
	EmailStatus,
	WritingClaim,
} from "../shared/doc-writing.ts";
import { Refusal, refuse } from "./answer.ts";
import { proposalBasis } from "./doc-compose.ts";
import { checkDecisionDraft, decisionDraftRefusal } from "./doc-deal-mail.ts";
import { docEmailRewriteRestriction } from "./doc-email.ts";
import type { DocChoice } from "./doc-models.ts";
import { retainedRewrite as retained } from "./doc-preference-learning.ts";
import { readDocClaimPreferences } from "./doc-preferences.ts";
import {
	emailInput,
	question,
	type rewriteClaim,
	rewriteInput,
	rewriteText,
	validCopy,
	writingOutcome,
} from "./doc-rewrite-prompt.ts";
import {
	emailTemplate,
	mandatoryTemplate,
	writingBasis,
} from "./doc-writing.ts";
import { dailyRewriteRestriction } from "./lead-management/daily-outreach.ts";
import { DocNotices, recordDocWorkReady } from "./live/doc-notices.ts";
import type { LivePublishEnv } from "./live/publish.ts";
import { needsDocReview } from "./mail-guidance.ts";
import { nextTransaction, setNextReadViewer } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv, userStamp } from "./next-door.ts";
import { ACTING_USER, stampNextSave } from "./next-save.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";
import { replyEvidence } from "./reply-drafts.ts";
import { SaveRefusal } from "./save.ts";
import { isUuid } from "./uuid.ts";
import {
	checkWeeklyText,
	isWeeklyRewrite,
	weeklyDraft,
	weeklyRewrite,
} from "./weekly-call/composition.ts";

type Tx = Transaction<DB>;
const uuid = z.string().refine(isUuid).toLowerCase();
const targetSchema = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.enum(["reply", "doc_email"]),
		draft_id: uuid,
		version: z.int32().positive(),
	}),
	z.strictObject({
		kind: z.literal("daily"),
		enrollment_id: uuid,
		preview_fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
	}),
	z.strictObject({ kind: z.literal("local"), editor_id: uuid }),
]);
const requestSchema = rewriteInput.extend({
	idempotency_key: uuid,
	target: targetSchema,
});
const emailTarget = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("proposal"),
		turn_id: z.guid().lowercase(),
	}),
	z.strictObject({
		kind: z.enum(["reply", "doc_email"]),
		draft_id: z.guid().lowercase(),
		version: z.int32().positive(),
	}),
	z.strictObject({ kind: z.literal("local"), editor_id: z.guid().lowercase() }),
]);
const emailSchema = emailInput.extend({
	idempotency_key: z.guid().lowercase(),
	target: emailTarget,
});
const fresh = sql<boolean>`created_at > clock_timestamp() - interval '60 seconds'`;
const expired = sql<boolean>`((state = 'queued' and not ${fresh})
	or (state = 'working' and claim_until <= clock_timestamp()))`;
const failed = { state: "failed", claim_id: null, claim_until: null };
const missing = new Refusal(404, "not_found");
const changed = new Refusal(409, "draft_changed");

async function restriction(
	tx: Tx,
	target: DraftRewriteTarget,
	reader: string | undefined,
	phase: "claim" | "result",
	email: boolean,
) {
	if (target.kind === "local") return null;
	// The plain rewrite sends a weekly copy's text to a model without its units.
	if (
		target.kind === "doc_email" &&
		!email &&
		(await weeklyDraft(tx, target.draft_id))
	)
		return changed;
	if (target.kind === "doc_email")
		return docEmailRewriteRestriction(
			tx,
			target.draft_id,
			target.version,
			phase,
		);
	if (target.kind === "daily") {
		const { owner } = await tx
			.selectNoFrom(ACTING_USER.as("owner"))
			.executeTakeFirstOrThrow();
		return owner ? dailyRewriteRestriction(tx, owner, target) : missing;
	}
	const draft = await tx
		.selectFrom("reply_draft")
		.select([
			"id",
			"owner_user_id",
			"revision",
			"status",
			"email_activity_id",
			"proposed_by_job",
		])
		.where("id", "=", target.draft_id)
		.where("owner_user_id", "=", ACTING_USER)
		.forShare()
		.executeTakeFirst();
	if (!draft) return missing;
	const evidence = await replyEvidence(
		tx,
		draft.id,
		email ? "writing" : "observed",
	);
	if (!evidence.source_visible) return missing;
	if (
		draft.status !== "pending" ||
		draft.revision !== target.version ||
		!evidence.same_conversation ||
		evidence.newer ||
		(evidence.after_source && !evidence.visible)
	)
		return changed;
	if (
		(draft.proposed_by_job === "mail_capture" ||
			draft.proposed_by_job === "follow_up_draft") &&
		(await needsDocReview(reader, {
			owner_user_id: draft.owner_user_id,
			activity_id: draft.email_activity_id,
			kind: "reply_draft",
			follow_up: draft.proposed_by_job === "follow_up_draft",
		}))
	)
		return changed;
	const ref = {
		kind: "reply",
		id: draft.id,
		revision: draft.revision,
	} as const;
	return decisionDraftRefusal(
		await checkDecisionDraft(tx, ref, draft.owner_user_id, phase),
		ref,
	);
}

async function resolveWriting(
	tx: Tx,
	owner: string,
	target: EmailRewrite["target"],
	input: z.infer<typeof emailInput>,
	claim = false,
) {
	if (target.kind === "proposal")
		return proposalBasis(tx, owner, target.turn_id, input, claim);
	const weekly =
		target.kind === "doc_email" &&
		(await weeklyRewrite(tx, owner, target, input, claim));
	return weekly || writingBasis(tx, owner, target, input, claim);
}

type Stored = {
	target: unknown;
	input: unknown;
	writing: unknown;
	owner_user_id: string;
};
async function review(
	tx: Tx,
	row: Stored,
	reader: string | undefined,
	phase: "claim" | "result",
	writer?: string,
) {
	const target = targetSchema.parse(row.target);
	const refusal = await restriction(
		tx,
		target,
		reader,
		phase,
		row.writing !== null,
	);
	if (refusal || row.writing === null) return refusal;
	const stamp = z
		.object({ basis: z.string(), scope: z.string() })
		.parse(row.writing);
	const request =
		stamp.scope === "proposal" && target.kind === "local"
			? { kind: "proposal" as const, turn_id: target.editor_id }
			: emailTarget.safeParse(target).data;
	if (!request) return missing;
	const input = emailInput.parse(row.input);
	const owner = row.owner_user_id;
	// A weekly copy locks its prepared projection, which a read-only snapshot cannot.
	const weekly =
		request.kind === "doc_email" && (await weeklyDraft(tx, request.draft_id));
	const current = weekly
		? await resolveWriting(tx, owner, request, input, !!writer)
		: writer
			? await nextTransaction(writer, "job", async (snapshot) => {
					await setNextReadViewer(snapshot, owner);
					return resolveWriting(snapshot, owner, request, input, true);
				})
			: await resolveWriting(tx, owner, request, input);
	if (current instanceof Refusal) return current;

	return current.stamp.basis === stamp.basis &&
		current.stamp.scope === stamp.scope
		? current
		: changed;
}

async function readRewrite(
	tx: Tx,
	id: string,
	reader: string | undefined,
	email: boolean,
): Promise<EmailStatus> {
	const job = await tx
		.selectFrom("doc_draft_rewrite")
		.select([
			"owner_user_id",
			"target",
			"input",
			"writing",
			"state",
			"result",
			expired.as("expired"),
		])
		.where("writing", email ? "is not" : "is", null)
		.where("owner_user_id", "=", ACTING_USER)
		.where("id", "=", id)
		.where(retained)
		.executeTakeFirst();
	if (!job) throw new SaveRefusal(missing);
	const current = await review(tx, job, reader, "result");
	if (current instanceof Refusal) throw new SaveRefusal(current);
	if (job.state === "answered" && email) {
		const ask = question.safeParse(job.result).data;
		if (ask) return { state: "clarify", ...ask };
	}
	if (job.state === "answered")
		return { state: "answered", ...rewriteText.parse(job.result) };
	if (!job.expired && (job.state === "queued" || job.state === "working"))
		return { state: job.state };
	return { state: "failed" };
}

export const draftRewriteRoutes = new Hono<
	NextSaveEnv & {
		Bindings: LivePublishEnv;
		Variables: Partial<PartnerSessionEnv["Variables"]>;
	}
>()
	.use("/email-rewrites/*", async (c, next) => {
		c.header("Cache-Control", "no-store");
		const session = c.get("partnerSession");
		const params = new URL(c.req.url).searchParams;
		if (
			params.has("cover") ||
			c.get("stamp")?.job ||
			c.req.header("Engine-Job") !== undefined ||
			session?.readOnly ||
			(session && session.actor.slug !== c.get("partner")?.slug)
		)
			return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
		if (params.size) return refuse(c, new Refusal(400, "invalid_field_value"));
		await next();
	})
	.use("/draft-rewrites/*", userStamp)
	.use("/email-rewrites/*", userStamp)
	.on("POST", ["/draft-rewrites", "/email-rewrites"], async (c) => {
		const email = c.req.path.endsWith("/email-rewrites");
		const live = new DocNotices(c.env.LIVE_CHANNEL);
		const response = await answerNextSave<DraftRewriteRequest | EmailRewrite>(
			c,
			email ? "doc-email-rewrite" : "doc-draft-rewrite",
			(body) =>
				(email ? emailSchema : requestSchema).safeParse(body).data ??
				new Refusal(400, "invalid_field_value"),
			live.watch(
				async (tx, { idempotency_key: id, target: requested, ...input }) => {
					const target =
						requested.kind === "proposal"
							? { kind: "local" as const, editor_id: requested.turn_id }
							: requested;
					const refusal = await restriction(
						tx,
						target,
						c.env.DATABASE?.connectionString,
						"claim",
						email,
					);
					if (refusal) throw new SaveRefusal(refusal);
					const current = email
						? await resolveWriting(
								tx,
								(
									await tx
										.selectNoFrom(ACTING_USER.as("id"))
										.executeTakeFirstOrThrow()
								).id,
								emailTarget.parse(requested),
								input,
							)
						: null;
					if (current instanceof Refusal) throw new SaveRefusal(current);
					const inserted = await tx
						.insertInto("doc_draft_rewrite")
						.values({
							id,
							owner_user_id: ACTING_USER,
							target,
							input,
							writing: current?.stamp ?? null,
							state: current?.clarify ? "answered" : "queued",
							result: current?.clarify ? { need: "context" } : null,
							created_at: sql<string>`clock_timestamp()`,
						})
						.onConflict((conflict) => conflict.column("id").doNothing())
						.executeTakeFirst();
					if (!inserted.numInsertedOrUpdatedRows)
						throw new SaveRefusal(missing);
					if (!current?.clarify) recordDocWorkReady(tx, id);
					return { id };
				},
			),
			202,
			undefined,
			{ partnerReceipt: true },
			async (tx, _request, { id, replayed }) => {
				if (!isUuid(id)) throw new SaveRefusal(missing);
				if (replayed)
					await readRewrite(tx, id, c.env.DATABASE?.connectionString, email);
				return { id } satisfies DraftRewriteReceipt;
			},
		);
		if (response.ok) await live.publish();
		return response;
	})
	.on("GET", ["/draft-rewrites/:id", "/email-rewrites/:id"], async (c) => {
		const email = c.req.path.includes("/email-rewrites/");
		c.header("Cache-Control", "no-store");
		const id = c.req.param("id");
		if (!isUuid(id) || (email && id !== id.toLowerCase()))
			return refuse(c, new Refusal(400, "invalid_field_value"));
		const writer = c.env.DATABASE_WRITER;
		const unavailable = new Refusal(503, "database_unavailable");
		if (!writer) return refuse(c, unavailable);
		try {
			const result = await nextTransaction(
				writer.connectionString,
				"save",
				async (tx) => {
					await stampNextSave(tx, c.get("stamp"));
					return readRewrite(tx, id, c.env.DATABASE?.connectionString, email);
				},
			);
			return c.json(result);
		} catch (error) {
			return refuse(
				c,
				error instanceof SaveRefusal ? error.refusal : unavailable,
			);
		}
	});

export function rewriteQueue(owner: string, capable: boolean, email: boolean) {
	return sql`
		select 'rewrite', null, id, created_at, state, claim_id, claim_until,
			(state = 'queued' and ${capable}::boolean and (writing is null or ${email}::boolean) and ${fresh}) as eligible
		from doc_draft_rewrite
		where owner_user_id = ${owner} and is_account_partner and state in ('queued', 'working')
	`;
}

export function expireRewrites(tx: Tx, owner: string) {
	return tx
		.updateTable("doc_draft_rewrite")
		.set(failed)
		.where("owner_user_id", "=", owner)
		.where(expired);
}

export function cleanRewrites(tx: Tx, owner: string) {
	return tx
		.deleteFrom("doc_draft_rewrite")
		.where("owner_user_id", "=", owner)
		.where(sql<boolean>`not ${retained}`)
		.execute();
}

type LegacyClaim = z.infer<typeof rewriteClaim>;
type ClaimArgs = [
	tx: Tx,
	id: string,
	run_with: DocChoice,
	reader: string | undefined,
];
export function claimRewrite(
	...args: ClaimArgs
): Promise<LegacyClaim | undefined>;
export function claimRewrite(
	...args: [...ClaimArgs, writer: string | undefined]
): Promise<LegacyClaim | WritingClaim | undefined>;
export async function claimRewrite(
	tx: Tx,
	id: string,
	run_with: DocChoice,
	reader: string | undefined,
	writer?: string,
): Promise<LegacyClaim | WritingClaim | undefined> {
	const row = await tx
		.selectFrom("doc_draft_rewrite")
		.select(["target", "input", "writing", "owner_user_id"])
		.where("owner_user_id", "=", ACTING_USER)
		.where("id", "=", id)
		.where("state", "=", "queued")
		.$if(!writer, (q) => q.where("writing", "is", null))
		.forUpdate()
		.executeTakeFirst();
	if (!row) return;
	const current = await review(tx, row, reader, "claim", writer);
	const job = tx.updateTable("doc_draft_rewrite").where("id", "=", id);
	if (current instanceof Refusal) {
		await job.set(failed).execute();
		return;
	}
	const lease = await job
		.set({
			state: "working",
			claim_id: sql<string>`gen_random_uuid()`,
			claim_until: sql<string>`clock_timestamp() + interval '60 seconds'`,
		})
		.where(fresh)
		.returning([
			"claim_id",
			sql<string>`to_jsonb(claim_until) #>> '{}'`.as("claim_until"),
		])
		.executeTakeFirst();
	if (!lease?.claim_id) return;
	if (current)
		return {
			kind: "draft_rewrite",
			claim_id: lease.claim_id,
			claim_until: lease.claim_until,
			run_with,
			writing: current.writing,
		};
	const preferences = await readDocClaimPreferences(tx);
	return {
		kind: "draft_rewrite",
		claim_id: lease.claim_id,
		claim_until: lease.claim_until,
		run_with,
		...rewriteInput.parse(row.input),
		draft_length:
			preferences.find((p) => p.key === "draft_length")?.value ?? "standard",
	};
}

const answer = z.strictObject({
	kind: z.literal("answered"),
	result: rewriteText,
});
export async function finishRewrite(
	tx: Tx,
	owner: string,
	claim: string,
	outcome: unknown,
	reader: string | undefined,
) {
	const row = await tx
		.selectFrom("doc_draft_rewrite")
		.select(["id", "target", "input", "owner_user_id", "writing"])
		.where("owner_user_id", "=", owner)
		.where("claim_id", "=", claim)
		.where("state", "=", "working")
		.forUpdate()
		.executeTakeFirst();
	if (!row) return 404;
	const job = tx.updateTable("doc_draft_rewrite").where("id", "=", row.id);
	const current = await review(tx, row, reader, "result");
	if (current instanceof Refusal) {
		await job.set(failed).execute();
		return row.writing !== null ? current.status : 404;
	}
	const parsed = (current ? writingOutcome : answer).safeParse(outcome).data;
	let result = parsed?.kind === "answered" ? parsed.result : undefined;
	if (
		current &&
		result &&
		"body" in result &&
		(!validCopy(result, current.writing.facts) ||
			(isWeeklyRewrite(current) && !checkWeeklyText(current.units, result)) ||
			(current.ref &&
				(await emailTemplate(
					tx,
					current.ref,
					result,
					current.writing.instruction,
				))) ||
			(current.sourceId &&
				(await mandatoryTemplate(
					tx,
					current.sourceId,
					result,
					current.writing.instruction,
				))))
	)
		result = undefined;
	const done = await job
		.set(
			result
				? { state: "answered", claim_id: null, claim_until: null, result }
				: failed,
		)
		.where(retained)
		.where(sql<boolean>`claim_until > clock_timestamp()`)
		.executeTakeFirst();
	if (done.numUpdatedRows) return 204;
	await job.set(failed).execute();
	return 404;
}
