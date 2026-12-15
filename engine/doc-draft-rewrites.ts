import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type {
	DraftRewriteReceipt,
	DraftRewriteRequest,
	DraftRewriteStatus,
	DraftRewriteTarget,
} from "../shared/doc.ts";
import { Refusal, refuse } from "./answer.ts";
import { checkDecisionDraft, decisionDraftRefusal } from "./doc-deal-mail.ts";
import { docEmailRewriteRestriction } from "./doc-email.ts";
import type { DocChoice } from "./doc-models.ts";
import { retainedRewrite as retained } from "./doc-preference-learning.ts";
import { readDocClaimPreferences } from "./doc-preferences.ts";
import {
	type rewriteClaim,
	rewriteInput,
	rewriteText,
} from "./doc-rewrite-prompt.ts";
import { dailyRewriteRestriction } from "./lead-management/daily-outreach.ts";
import { DocNotices, recordDocWorkReady } from "./live/doc-notices.ts";
import type { LivePublishEnv } from "./live/publish.ts";
import { needsDocReview } from "./mail-guidance.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv, userStamp } from "./next-door.ts";
import { ACTING_USER, stampNextSave } from "./next-save.ts";
import { replyEvidence } from "./reply-drafts.ts";
import { SaveRefusal } from "./save.ts";
import { isUuid } from "./uuid.ts";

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
) {
	if (target.kind === "local") return null;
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
	const evidence = await replyEvidence(tx, draft.id);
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

async function readRewrite(
	tx: Tx,
	id: string,
	reader: string | undefined,
): Promise<DraftRewriteStatus> {
	const job = await tx
		.selectFrom("doc_draft_rewrite")
		.select(["target", "state", "result", expired.as("expired")])
		.where("owner_user_id", "=", ACTING_USER)
		.where("id", "=", id)
		.where(retained)
		.executeTakeFirst();
	if (!job) throw new SaveRefusal(missing);
	const refusal = await restriction(
		tx,
		targetSchema.parse(job.target),
		reader,
		"result",
	);
	if (refusal) throw new SaveRefusal(refusal);
	if (job.state === "answered")
		return { state: "answered", ...rewriteText.parse(job.result) };
	if (!job.expired && (job.state === "queued" || job.state === "working"))
		return { state: job.state };
	return { state: "failed" };
}

export const draftRewriteRoutes = new Hono<
	NextSaveEnv & { Bindings: LivePublishEnv }
>()
	.post("/draft-rewrites", userStamp, async (c) => {
		const live = new DocNotices(c.env.LIVE_CHANNEL);
		const response = await answerNextSave<DraftRewriteRequest>(
			c,
			"doc-draft-rewrite",
			(body) =>
				requestSchema.safeParse(body).data ??
				new Refusal(400, "invalid_field_value"),
			live.watch(async (tx, { idempotency_key: id, target, ...input }) => {
				const refusal = await restriction(
					tx,
					target,
					c.env.DATABASE?.connectionString,
					"claim",
				);
				if (refusal) throw new SaveRefusal(refusal);
				const inserted = await tx
					.insertInto("doc_draft_rewrite")
					.values({
						id,
						owner_user_id: ACTING_USER,
						target,
						input,
						state: "queued",
						created_at: sql<string>`clock_timestamp()`,
					})
					.onConflict((conflict) => conflict.column("id").doNothing())
					.executeTakeFirst();
				if (!inserted.numInsertedOrUpdatedRows) throw new SaveRefusal(missing);
				recordDocWorkReady(tx, id);
				return { id };
			}),
			202,
			undefined,
			{ partnerReceipt: true },
			async (tx, _request, { id, replayed }) => {
				if (!isUuid(id)) throw new SaveRefusal(missing);
				if (replayed)
					await readRewrite(tx, id, c.env.DATABASE?.connectionString);
				return { id } satisfies DraftRewriteReceipt;
			},
		);
		if (response.ok) await live.publish();
		return response;
	})
	.get("/draft-rewrites/:id", userStamp, async (c) => {
		c.header("Cache-Control", "no-store");
		const id = c.req.param("id");
		if (!isUuid(id)) return refuse(c, new Refusal(400, "invalid_field_value"));
		const writer = c.env.DATABASE_WRITER;
		const unavailable = new Refusal(503, "database_unavailable");
		if (!writer) return refuse(c, unavailable);
		try {
			const result = await nextTransaction(
				writer.connectionString,
				"save",
				async (tx) => {
					await stampNextSave(tx, c.get("stamp"));
					return readRewrite(tx, id, c.env.DATABASE?.connectionString);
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

export function rewriteQueue(owner: string, capable: boolean) {
	return sql`
		select 'rewrite', null, id, created_at, state, claim_id, claim_until,
			(state = 'queued' and ${capable}::boolean and ${fresh}) as eligible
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

export async function claimRewrite(
	tx: Tx,
	id: string,
	run_with: DocChoice,
	reader: string | undefined,
): Promise<z.infer<typeof rewriteClaim> | undefined> {
	const row = await tx
		.selectFrom("doc_draft_rewrite")
		.select(["target", "input"])
		.where("owner_user_id", "=", ACTING_USER)
		.where("id", "=", id)
		.where("state", "=", "queued")
		.forUpdate()
		.executeTakeFirst();
	if (!row) return;
	const refusal = await restriction(
		tx,
		targetSchema.parse(row.target),
		reader,
		"claim",
	);
	const job = tx.updateTable("doc_draft_rewrite").where("id", "=", id);
	if (refusal) {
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
		.select(["id", "target"])
		.where("owner_user_id", "=", owner)
		.where("claim_id", "=", claim)
		.where("state", "=", "working")
		.forUpdate()
		.executeTakeFirst();
	if (!row) return 404;
	const job = tx.updateTable("doc_draft_rewrite").where("id", "=", row.id);
	const refusal = await restriction(
		tx,
		targetSchema.parse(row.target),
		reader,
		"result",
	);
	const result = answer.safeParse(outcome).data?.result;
	if (!refusal) {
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
	}
	await job.set(failed).execute();
	return 404;
}
