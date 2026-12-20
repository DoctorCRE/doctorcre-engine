import { type Context, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { DocLinkCredential, DocLinkPresence } from "../shared/doc.ts";
import { Refusal } from "./answer.ts";
import { documentDisposition } from "./attachments.ts";
import { docApprovalInstalled, docFileApproval } from "./doc-approval.ts";
import { findQuestionFile, readQuestionFile } from "./doc-attachments.ts";
import { finishChildJob } from "./doc-child-jobs.ts";
import { childOutcome } from "./doc-child-protocol.ts";
import { finishRewrite } from "./doc-draft-rewrites.ts";
import {
	docFileCommand,
	docFilingCommand,
	docInlineCommand,
} from "./doc-file-binding.ts";
import {
	type DocWorkReadiness,
	docLinkBackends,
	docLinkOwnerTransaction,
	docLinkPresence,
	docLinkReadiness,
	docWorkReadiness,
	issueDocLink,
	recordDocPoll,
	revokeDocLink,
	withDocLink,
} from "./doc-link.ts";
import {
	claimDocLocalFiling,
	runDocFilingCommand,
	startDocInlineFiling,
} from "./doc-local-filing.ts";
import {
	type DocChoices,
	defaultDocChoices,
	docCatalogReport,
	docChoices,
	docProvider,
	docResetTime,
	readSavedDocChoices,
	readyDocChoice,
	recordDocCatalog,
	saveDocChoices,
} from "./doc-models.ts";
import { docLinkPromptBoundary } from "./doc-prompt.ts";
import {
	claimMacDocWork,
	expireDocTurns,
	finishDocJudgment,
	finishDocTurn,
	lockDocQueue,
	renewableMacClaim,
	renewDocClaim,
	retryDocTurnFresh,
	saveDocProgress,
	startDocTurn,
} from "./doc-queue.ts";
import type { DocSkillBindings } from "./doc-skill-results.ts";
import { DocAnswerRefusal, DocVisualRefusal } from "./doc-tools.ts";
import { readPartnerAsks } from "./home-inbox-reviews-updates.ts";
import { isWebSocketUpgrade } from "./live/channel.ts";
import { DocNotices } from "./live/doc-notices.ts";
import { connectLiveMac } from "./live/mac.ts";
import type { LiveChannelBinding } from "./live/session.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv, userStamp } from "./next-door.ts";
import { ACTING_USER } from "./next-save.ts";
import {
	type PartnerSessionEnv,
	requireFreshPartnerSession,
} from "./partner-session.ts";
import type { DatabaseEnv } from "./reader.ts";
import { SaveRefusal, type WriterEnv } from "./save.ts";
import { isArguments } from "./save-door.ts";
import { isUuid } from "./uuid.ts";

type DocLinkEnv = PartnerSessionEnv & WriterEnv;

const noStore = { "Cache-Control": "no-store" };
const renewalFields = z.strictObject({
	kind: z.literal("renew"),
	claim_id: z.uuid(),
	spent_cents: z.int().nonnegative().default(0),
});
const renewal = z.union([
	renewalFields.extend({ lane: z.enum(["chat", "mail"]) }),
	renewalFields.extend({
		lane: z.literal("chat"),
		job: z.literal("draft_rewrite"),
	}),
	renewalFields.extend({ job: z.literal("lead_child") }),
]);
const freshRetry = z.strictObject({
	claim_id: z.string(),
	kind: z.literal("retry_fresh"),
	native_session_id: z.string().min(1).max(256),
	parent_unusable: z.boolean().optional(),
});
const unavailable = () =>
	Response.json(
		{ error: "doc_link_unavailable" },
		{ status: 503, headers: noStore },
	);
const unauthorized = () =>
	Response.json({ error: "unauthorized" }, { status: 401, headers: noStore });

function manageLink<T>(
	c: Context<DocLinkEnv>,
	run: (
		tx: Transaction<DB>,
		owner: string,
		binding: LiveChannelBinding | undefined,
	) => Promise<T>,
) {
	const writer = c.env.DATABASE_WRITER;
	if (!writer) throw new Error("Doc link database unavailable");
	const owner = c.get("partnerSession").appUserId;
	return docLinkOwnerTransaction(writer.connectionString, owner, (tx) =>
		run(tx, owner, c.env.LIVE_CHANNEL),
	);
}

function saveLinkChoice(c: Context<NextSaveEnv>) {
	return answerNextSave<DocChoices & { idempotency_key: string }>(
		c,
		"doc-model-choice",
		(body) => {
			const { first, second, idempotency_key, ...extra } = body;
			if (!isUuid(idempotency_key))
				return new Refusal(400, "invalid_idempotency_key", {
					fields: ["idempotency_key"],
				});
			const parsed = docChoices.safeParse({ first, second });
			if (!parsed.success || Object.keys(extra).length) {
				const fields = parsed.success
					? Object.keys(extra)
					: [
							...new Set(
								parsed.error.issues.map(({ path }) => String(path[0])),
							),
						];
				return new Refusal(422, "invalid_field_value", { fields });
			}
			return {
				idempotency_key: idempotency_key.toLowerCase(),
				...parsed.data,
			};
		},
		async (tx, { first, second }) => {
			const choice = { first, second };
			const fields = await saveDocChoices(tx, ACTING_USER, choice);
			if (fields.length)
				throw new SaveRefusal(
					new Refusal(422, "invalid_field_value", { fields }),
				);
			return { choice };
		},
	);
}

export const docLinkRoutes = new Hono<DocLinkEnv>()
	.onError(unavailable)
	.get("/link", async (c) =>
		c.json(
			await manageLink(
				c,
				(tx, owner, liveChannel): Promise<DocLinkPresence> =>
					docLinkPresence(tx, owner, { liveChannel }),
			),
		),
	)
	.post("/link/choice", userStamp, saveLinkChoice)
	.post("/link", requireFreshPartnerSession("/settings"), async (c) =>
		c.json(
			(await manageLink(c, issueDocLink)) satisfies DocLinkCredential,
			201,
		),
	)
	.post("/link/revoke", async (c) => {
		await manageLink(c, revokeDocLink);
		return c.body(null, 204);
	});

export function docLinkCredential(c: Pick<Context<WriterEnv>, "req">) {
	if (c.req.header("Cookie") !== undefined) return undefined;
	return c.req
		.header("Authorization")
		?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i)?.[1];
}

function supportsContinuity(boundary: string | undefined) {
	return (
		boundary === "6" ||
		boundary === "7" ||
		boundary === "8" ||
		boundary === "9" ||
		boundary === docLinkPromptBoundary
	);
}

function supportsCatalogClaims(boundary: string | undefined) {
	return boundary === "4" || supportsContinuity(boundary);
}

function supportsIsolatedPrompt(boundary: string | undefined) {
	return (
		boundary === "2" || boundary === "3" || supportsCatalogClaims(boundary)
	);
}

function supportsPromptBoundary(boundary: string | undefined) {
	return boundary === "1" || supportsIsolatedPrompt(boundary);
}

async function withMac<T extends object>(
	c: Pick<Context<DocLinkEnv>, "req" | "env">,
	run: (tx: Transaction<DB>, owner: string, linkId: string) => Promise<T>,
): Promise<T | Response> {
	const credential = docLinkCredential(c);
	if (!credential) return unauthorized();
	const writer = c.env.DATABASE_WRITER;
	if (!writer) return unavailable();
	try {
		const live = new DocNotices(c.env.LIVE_CHANNEL);
		const response = await live.afterCommit(
			withDocLink(writer.connectionString, credential, live.watch(run)),
		);
		return response ?? unauthorized();
	} catch {
		return unavailable();
	}
}

export function openDocLinkSocket(c: Context<DocLinkEnv>) {
	return withMac(c, async (_tx, owner, linkId) => {
		if (c.req.raw.method !== "GET" || !isWebSocketUpgrade(c.req.raw))
			return c.body(null, 426, { ...noStore, Upgrade: "websocket" });
		const binding = c.env.LIVE_CHANNEL;
		return binding
			? connectLiveMac(binding, owner, linkId, c.req.query("after"))
			: unavailable();
	});
}

export async function readDocLinkPartnerPing(
	c: Pick<Context<DocLinkEnv>, "req" | "env" | "body" | "json">,
) {
	if (c.req.header("Origin") !== undefined) return c.body(null, 403, noStore);
	return withMac(c, async (tx, owner) => {
		const id = c.req.param("id");
		if (!isUuid(id)) return c.body(null, 404, noStore);
		const [ask] = await readPartnerAsks(tx, owner, { id, home: true });
		if (!ask) return c.body(null, 404, noStore);
		const { slug } = await tx
			.selectFrom("app_user")
			.select("slug")
			.where("id", "=", ask.partner_ask.author_id)
			.executeTakeFirstOrThrow();
		return c.json(
			{
				kind: ask.partner_ask.source.kind,
				author: slug.charAt(0).toUpperCase() + slug.slice(1),
				message: ask.title.split("\n", 1)[0],
				subtitle: ask.context_label ?? "",
			},
			200,
			noStore,
		);
	});
}

export async function readDocLinkAttachment(
	c: Pick<
		Context<WriterEnv & { Bindings: DocSkillBindings }>,
		"req" | "env" | "body"
	>,
) {
	if (c.req.header("Origin") !== undefined) return c.body(null, 403, noStore);
	const claim = c.req.header("Doc-Claim-Id");
	const id = c.req.param("id");
	const found = await withMac(c, async (tx) => ({
		file:
			isUuid(claim) && isUuid(id)
				? await findQuestionFile(tx, claim, id)
				: null,
	}));
	if (found instanceof Response) return found;
	const bucket = c.env.DEAL_DOCUMENTS;
	const file =
		found.file && bucket ? await readQuestionFile(bucket, found.file) : null;
	return file
		? new Response(file.data, {
				headers: {
					...noStore,
					"Content-Type": file.content_type,
					"Content-Disposition": documentDisposition(file.name),
					"Content-Length": String(file.data.byteLength),
					"X-Content-Type-Options": "nosniff",
				},
			})
		: c.body(null, 404, noStore);
}

export function claimDocLink(c: Context<WriterEnv & DatabaseEnv>) {
	return withMac(c, async (tx, owner) => {
		const lane = c.req.header("Doc-Link-Lane");
		if (
			lane !== undefined &&
			lane !== "any" &&
			lane !== "chat" &&
			lane !== "mail"
		)
			return Response.json(
				{ error: "invalid_lane" },
				{ status: 400, headers: noStore },
			);
		const header = c.req.header("Doc-Link-Readiness");
		const legacy = docLinkReadiness.find((value) => value === header);
		const readinessByKind = c.req.header("Doc-Link-Work-Readiness");
		const readiness =
			readinessByKind === undefined
				? legacy && { chat: legacy, mail: legacy }
				: docWorkReadiness.safeParse(parseReadiness(readinessByKind)).data;
		if (
			(header !== undefined && !legacy) ||
			(readinessByKind !== undefined && !readiness)
		)
			return Response.json(
				{ error: "invalid_readiness" },
				{ status: 400, headers: noStore },
			);

		const backendHeader = c.req.header("Doc-Link-Backend");
		const backend = docLinkBackends.find((value) => value === backendHeader);
		if (backendHeader !== undefined && !backend)
			return Response.json(
				{ error: "invalid_backend" },
				{ status: 400, headers: noStore },
			);
		const body = await c.req.text();
		const report = body
			? docCatalogReport.safeParse(parseReadiness(body)).data
			: undefined;
		const boundary = c.req.header("Doc-Link-Prompt-Boundary");
		// Boundary 5 can report health while waiting for a Mac update.
		if (
			body &&
			(!report || (boundary !== "5" && !supportsPromptBoundary(boundary)))
		)
			return Response.json(
				{ error: "invalid_catalog" },
				{ status: 400, headers: noStore },
			);
		const protocolHeader = c.req.header("Doc-Link-Protocol");
		const protocol =
			protocolHeader && /^[1-9][0-9]{0,9}$/.test(protocolHeader)
				? z.int32().safeParse(Number(protocolHeader)).data
				: undefined;
		if (protocolHeader !== undefined && protocol === undefined)
			return Response.json(
				{ error: "invalid_protocol_version" },
				{ status: 400, headers: noStore },
			);
		const updateRequired = !supportsCatalogClaims(boundary);
		// A setup verification poll must leave the last full report intact.
		const installed =
			protocol ??
			(report || readiness || backend || updateRequired
				? Number(boundary && /^[1-5]$/.test(boundary) ? boundary : 0)
				: undefined);
		const savedChoice = report && (await readSavedDocChoices(tx, owner));
		const choice = savedChoice ?? defaultDocChoices;
		const runWith =
			!updateRequired && report && readyDocChoice(choice, report.providers);
		const mail = report?.providers.find(({ provider }) => provider === backend);
		const mailRunWith =
			!updateRequired && savedChoice && mail
				? readyDocChoice(savedChoice, [mail], "mail_readiness")
				: null;
		if (report) await recordDocCatalog(tx, owner, report.providers);
		const available: DocWorkReadiness | undefined = report
			? {
					chat: updateRequired ? "signed_out" : runWith ? "ready" : null,
					mail: mail?.mail_readiness ?? null,
				}
			: updateRequired
				? { chat: "signed_out", mail: readiness?.mail ?? null }
				: readiness;
		await recordDocPoll(
			tx,
			owner,
			available,
			backend,
			updateRequired,
			installed,
			report?.local_folder,
		);
		const asked = new Set(
			c.req
				.header("Doc-Link-Work")
				?.split(",")
				.map((token) => token.trim()),
		);
		if (updateRequired) asked.delete("lead_children");
		if (
			!available ||
			((!report || updateRequired) &&
				available.chat !== "ready" &&
				available.mail !== "ready")
		) {
			await expireDocTurns(tx, owner);
			return new Response(null, { status: 204, headers: noStore });
		}
		const work = await claimMacDocWork(
			tx,
			owner,
			asked,
			available,
			supportsContinuity(boundary) ? boundary : undefined,
			c.env.DATABASE?.connectionString,
			report && !updateRequired
				? {
						choice,
						catalog: report.providers,
						writer: c.env.DATABASE_WRITER?.connectionString,
						run_with: runWith || null,
						mail: mailRunWith,
					}
				: undefined,
			lane,
		);
		if ("work" in work)
			return Response.json(
				lane ? await renewableMacClaim(tx, owner, work.work) : work.work,
				{ headers: noStore },
			);
		return new Response(null, {
			status: 204,
			headers:
				work.retryAfter === null
					? noStore
					: { ...noStore, "Retry-After": String(work.retryAfter) },
		});
	});
}

function parseReadiness(value: string): unknown {
	try {
		return JSON.parse(value);
	} catch {
		return undefined;
	}
}

export async function progressDocLink(c: Context<WriterEnv>) {
	const body: unknown = await c.req.json().catch(() => null);
	return withMac(c, async (tx, owner) => {
		if (
			!isArguments(body) ||
			!isUuid(body.claim_id) ||
			(body.text !== null &&
				(typeof body.text !== "string" ||
					body.text.includes("\0") ||
					!body.text.isWellFormed())) ||
			Object.keys(body).length !== 2
		)
			return new Response(null, { status: 400, headers: noStore });
		const progress = await saveDocProgress(tx, owner, body.claim_id, body.text);
		return progress
			? Response.json(progress, { headers: noStore })
			: new Response(null, { status: 404, headers: noStore });
	});
}

export async function completeDocLink(c: Context<WriterEnv>) {
	const body: unknown = await c.req.json().catch(() => null);
	return withMac(c, async (tx, owner) => {
		if (!isArguments(body) || !isUuid(body.claim_id))
			return new Response(null, { status: 400, headers: noStore });

		const { claim_id, kind } = body;
		if (kind === "renew") {
			const request = renewal.safeParse(body).data;
			if (!request)
				return new Response(null, { status: 400, headers: noStore });
			await recordDocPoll(tx, owner);
			const result = await renewDocClaim(
				tx,
				owner,
				"job" in request ? request.job : request.lane,
				request.claim_id,
				request.spent_cents,
			);
			return Response.json(result, {
				status: "error" in result ? 409 : 200,
				headers: noStore,
			});
		}
		const fields = Object.keys(body).length;
		if (kind === "cancelled" && fields === 2)
			return new Response(null, {
				status: await finishDocTurn(tx, owner, { claim_id, kind }),
				headers: noStore,
			});
		const boundary = c.req.header("Doc-Link-Prompt-Boundary");
		if (kind === "retry_fresh") {
			const retry = freshRetry.safeParse(body).data;
			if (!retry || !supportsContinuity(boundary))
				return new Response(null, { status: 400, headers: noStore });
			await lockDocQueue(tx, owner);
			const turn = await tx
				.selectFrom("doc_turn")
				.select("id")
				.where("owner_user_id", "=", owner)
				.where("claim_id", "=", claim_id)
				.where(
					sql<boolean>`claim_state #>> '{continuity,native,prompt_boundary}' = ${boundary}`,
				)
				.where(sql<boolean>`not (claim_state @> '{"mcp_used":true}'::jsonb)`)
				.forUpdate()
				.executeTakeFirst();
			const status = turn
				? await retryDocTurnFresh(
						tx,
						owner,
						claim_id,
						retry.native_session_id,
						retry.parent_unusable,
					)
				: 404;
			return new Response(null, { status, headers: noStore });
		}
		if (
			kind === "lead_child" &&
			supportsCatalogClaims(boundary) &&
			fields === 3
		) {
			const outcome = childOutcome.safeParse(body.outcome).data;
			const status = outcome
				? await finishChildJob(tx, owner, claim_id, outcome)
				: 400;
			return new Response(null, { status, headers: noStore });
		}
		if (kind === "started" && fields === 2 && supportsPromptBoundary(boundary))
			return new Response(null, {
				status:
					!supportsIsolatedPrompt(boundary) && (await docApprovalInstalled(tx))
						? 404
						: await startDocTurn(tx, owner, claim_id),
				headers: noStore,
			});
		if (
			kind === "draft_rewrite" &&
			fields === 3 &&
			Object.hasOwn(body, "outcome")
		) {
			const status = await finishRewrite(
				tx,
				owner,
				claim_id,
				body.outcome,
				c.env.DATABASE?.connectionString,
			);
			return new Response(null, { status, headers: noStore });
		}
		if (kind === "judgment" && fields === 3 && Object.hasOwn(body, "outcome")) {
			const status = await finishDocJudgment(tx, owner, claim_id, body.outcome);
			return new Response(null, { status, headers: noStore });
		}
		const { provider: rawProvider, resets_at, native_session_id } = body;
		const provider = docProvider.safeParse(rawProvider).data;
		const resultFields = fields - Number(provider !== undefined);
		const attribution = provider ? { provider } : {};
		const nativeReported = Object.hasOwn(body, "native_session_id");
		const result: Parameters<typeof finishDocTurn>[2] | null =
			kind === "answered" &&
			resultFields === 3 + Number(nativeReported) &&
			Object.hasOwn(body, "answer") &&
			(!nativeReported ||
				(supportsContinuity(boundary) && typeof native_session_id === "string"))
				? {
						claim_id,
						kind,
						answer: body.answer,
						...attribution,
						...(typeof native_session_id === "string" && { native_session_id }),
					}
				: (kind === "failed" ||
							kind === "startup_failed" ||
							kind === "signed_out" ||
							kind === "plan_limited") &&
						(resultFields === 2 ||
							(kind === "plan_limited" &&
								provider &&
								resultFields === 3 &&
								docResetTime.safeParse(resets_at).success))
					? {
							claim_id,
							kind: supportsPromptBoundary(boundary) ? kind : "failed",
							...attribution,
							resets_at: typeof resets_at === "string" ? resets_at : null,
						}
					: null;
		try {
			const status = result
				? await finishDocTurn(tx, owner, result, boundary)
				: 400;
			return new Response(null, { status, headers: noStore });
		} catch (error) {
			if (
				!(
					error instanceof DocVisualRefusal || error instanceof DocAnswerRefusal
				)
			)
				throw error;
			if (
				error instanceof DocAnswerRefusal &&
				error.body.error === "working_state_too_large"
			)
				return Response.json(
					{ error: error.body.error },
					{ status: 422, headers: noStore },
				);
			return Response.json(error.body, { status: 422, headers: noStore });
		}
	});
}

export async function approveDocLinkFileWrite(
	c: Context<WriterEnv & { Bindings: DocSkillBindings }>,
) {
	const body: unknown = await c.req.json().catch(() => null);
	const command = docFileCommand.safeParse(body).data;
	const filing = docFilingCommand.safeParse(body).data;
	const inline = docInlineCommand.safeParse(body).data;
	const next = z
		.strictObject({
			kind: z.literal("next_filing"),
			claim_id: z.uuid().optional(),
		})
		.safeParse(body).data;
	const allowed =
		supportsIsolatedPrompt(c.req.header("Doc-Link-Prompt-Boundary")) &&
		c.req.header("Origin") === undefined;
	if (filing && allowed)
		return runDocFilingCommand((run) => withMac(c, run), c.env, filing);
	return withMac(c, async (tx, owner) => {
		if (!command && !filing && !inline && !next)
			return new Response(null, { status: 400, headers: noStore });
		if (!allowed) return new Response(null, { status: 404, headers: noStore });
		if (next) {
			const work = await claimDocLocalFiling(tx, next.claim_id);
			return work
				? Response.json(work, { headers: noStore })
				: new Response(null, { status: 204, headers: noStore });
		}
		const action = inline
			? await startDocInlineFiling(
					tx,
					inline.claim_id,
					inline.path,
					inline.exact_bytes,
				)
			: command && (await docFileApproval(tx, owner, command));
		if (!action) return new Response(null, { status: 404, headers: noStore });
		return command?.kind === "check"
			? new Response(null, { status: 204, headers: noStore })
			: Response.json(action, { status: 201, headers: noStore });
	});
}
