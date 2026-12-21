import type { Context } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	chaseFor,
	filedAs,
	isFilingKind,
} from "../../../shared/client-portal-requests.ts";
import { optionalWaitUntil } from "../../answer.ts";
import { isCalendarDate } from "../../calendar-date.ts";
import { streamPortalObject } from "../../client-portal/documents.ts";
import { fileTypes, isFileType } from "../../client-portal/file-check.ts";
import {
	type NoticeBindings,
	type NoticedSave,
	noticeAfterCommit,
	sendFileRequestNotice,
	sendFileReuploadNotice,
} from "../../client-portal/notices.ts";
import { portalNotFound } from "../../client-portal/session.ts";
import { nextTransaction } from "../../next-connection.ts";
import type { DB } from "../../next-database.d.ts";
import { stampNextSave } from "../../next-save.ts";
import type { PartnerSessionEnv } from "../../partner-session.ts";
import { isUuid } from "../../uuid.ts";
import {
	type DocumentConverter,
	readAfterFiling,
} from "../document-reading.ts";

type PartnerRequestsEnv = PartnerSessionEnv & {
	Bindings: NoticeBindings & {
		DEAL_DOCUMENTS?: R2Bucket;
		AI?: DocumentConverter;
	};
};
type Db = Transaction<DB>;
type ReviewedSave = NoticedSave & { accepted?: string };

const createRequest = z
	.object({
		party_id: z.string().refine(isUuid),
		label: z.string().trim().min(1),
		due_on: z.string().refine(isCalendarDate).nullish(),
		accepted_types: z.array(z.string().refine(isFileType)).min(1).optional(),
	})
	.strict();

const reviewRequest = z.discriminatedUnion("decision", [
	z.object({ decision: z.literal("accepted") }).strict(),
	z
		.object({
			decision: z.literal("needs_reupload"),
			note: z.string().trim().min(1),
		})
		.strict(),
]);

const fileRequest = z
	.object({ kind: z.string().refine(isFilingKind) })
	.strict();

async function listRequests(db: Db, deal: string) {
	const contacts = await db
		.selectFrom("portal_enrollment as e")
		.innerJoin("portal_contact as c", "c.party_id", "e.party_id")
		.innerJoin("party as p", "p.id", "e.party_id")
		.where("e.deal_id", "=", deal)
		.where("e.revoked_at", "is", null)
		.where("c.revoked_at", "is", null)
		.select(["e.party_id", "p.name"])
		.orderBy("p.name")
		.orderBy("e.party_id")
		.execute();
	const requests = await db
		.selectFrom("portal_document_request as r")
		.innerJoin("party as contact", "contact.id", "r.party_id")
		.select([
			"r.id",
			"r.label",
			"r.due_on",
			"r.state",
			"r.review_note",
			"contact.name as contact",
		])
		.where("r.deal_id", "=", deal)
		.orderBy("r.due_on")
		.orderBy("r.id")
		.execute();
	const uploads = await db
		.selectFrom("portal_upload as u")
		.leftJoin("document as d", "d.id", "u.document_id")
		.select([
			"u.id",
			"u.request_id",
			"u.state",
			"u.created_at",
			"u.review_note",
			"d.kind",
		])
		.where("u.deal_id", "=", deal)
		.where("u.state", "!=", "checking")
		.orderBy("u.created_at", "desc")
		.orderBy("u.id", "desc")
		.execute();
	const byRequest = Map.groupBy(
		uploads.map(({ kind, ...upload }) => ({
			...upload,
			filed_as: filedAs(kind),
		})),
		(upload) => upload.request_id,
	);
	return Response.json({
		contacts,
		requests: requests.map((request) => ({
			...request,
			chase: chaseFor(request.state),
			uploads: byRequest.get(request.id) ?? [],
		})),
	});
}

async function requestDocument(
	db: Db,
	request: Request,
	deal: string,
): Promise<NoticedSave> {
	const input = createRequest.safeParse(
		await request.json().catch(() => undefined),
	);
	if (!input.success)
		return {
			response: Response.json({ error: "invalid_request" }, { status: 400 }),
		};
	const { party_id, label, due_on, accepted_types } = input.data;
	const enrollment = await db
		.selectFrom("portal_enrollment as e")
		.innerJoin("portal_contact as c", "c.party_id", "e.party_id")
		.select("e.id")
		.where("e.deal_id", "=", deal)
		.where("e.party_id", "=", party_id)
		.where("e.revoked_at", "is", null)
		.where("c.revoked_at", "is", null)
		.forShare()
		.executeTakeFirst();
	if (!enrollment) return { response: portalNotFound() };
	const created = await db
		.insertInto("portal_document_request")
		.values({
			deal_id: deal,
			party_id,
			label,
			due_on: due_on ?? null,
			requested_by: sql<string>`current_setting('engine.user_id')::uuid`,
			accepted_types: accepted_types ? [...new Set(accepted_types)] : fileTypes,
		})
		.returning("id")
		.executeTakeFirstOrThrow();
	return {
		response: Response.json(created, { status: 201 }),
		notice: (env) => sendFileRequestNotice(env, deal, created.id),
	};
}

async function reviewUpload(
	db: Db,
	request: Request,
	deal: string,
	id: string,
	reviewer: string,
): Promise<ReviewedSave> {
	const result = reviewRequest.safeParse(
		await request.json().catch(() => undefined),
	);
	if (!result.success)
		return {
			response: Response.json({ error: "invalid_request" }, { status: 400 }),
		};
	const review = result.data;
	const scope = await db
		.selectFrom("portal_upload")
		.select("request_id")
		.where("deal_id", "=", deal)
		.where("id", "=", id)
		.executeTakeFirst();
	if (!scope) return { response: portalNotFound() };
	const target = await db
		.selectFrom("portal_document_request")
		.select(["id", "label", "state"])
		.where("id", "=", scope.request_id)
		.forUpdate()
		.executeTakeFirstOrThrow();
	const upload = await db
		.selectFrom("portal_upload")
		.select([
			"id",
			"state",
			"document_id",
			"quarantine_key",
			"bytes",
			"mime",
			"sha256",
			"review_note",
		])
		.where("id", "=", id)
		.executeTakeFirstOrThrow();
	if (upload.state === review.decision)
		return {
			response: Response.json({
				state: upload.state,
				document_id: upload.document_id,
			}),
		};
	if (upload.state !== "in_review" || target.state !== "in_review")
		return { response: portalNotFound() };

	const note = review.decision === "needs_reupload" ? review.note : null;
	const document =
		review.decision === "accepted"
			? await db
					.insertInto("document")
					.values({
						deal_id: deal,
						name: target.label,
						kind: "other",
						r2_bucket: "deal_documents",
						r2_key: upload.quarantine_key,
						changed_at: sql<string>`statement_timestamp()`,
						bytes: String(upload.bytes),
						content_type: upload.mime,
						sha256: upload.sha256,
					})
					.returning("id")
					.executeTakeFirstOrThrow()
			: null;
	await db
		.updateTable("portal_upload")
		.set({
			state: review.decision,
			review_note: note,
			document_id: document?.id ?? null,
		})
		.where("id", "=", id)
		.execute();
	await db
		.updateTable("portal_document_request")
		.set({ state: document ? "accepted" : "requested", review_note: note })
		.where("id", "=", target.id)
		.execute();
	return {
		response: Response.json({
			state: review.decision,
			document_id: document?.id ?? null,
		}),
		...(document && { accepted: document.id }),
		...(review.decision === "needs_reupload" && {
			notice: (env: NoticeBindings) =>
				sendFileReuploadNotice(env, deal, id, reviewer),
		}),
	};
}

/** Files a confirmed upload's document under a kind, once; confirming it left the kind "other". */
async function fileUpload(db: Db, request: Request, deal: string, id: string) {
	const input = fileRequest.safeParse(
		await request.json().catch(() => undefined),
	);
	if (!input.success)
		return Response.json({ error: "invalid_request" }, { status: 400 });
	const { kind } = input.data;
	const filed = await db
		.updateTable("document")
		.set({ kind })
		.from("portal_upload as u")
		.whereRef("u.document_id", "=", "document.id")
		.where("u.id", "=", id)
		.where("u.deal_id", "=", deal)
		.where("document.kind", "=", "other")
		.returning("document.id")
		.executeTakeFirst();
	if (filed) return Response.json({ filed_as: kind });
	const current = await db
		.selectFrom("portal_upload as u")
		.innerJoin("document as d", "d.id", "u.document_id")
		.select("d.kind")
		.where("u.id", "=", id)
		.where("u.deal_id", "=", deal)
		.executeTakeFirst();
	if (!current) return portalNotFound();
	return current.kind === kind
		? Response.json({ filed_as: kind })
		: Response.json(
				{ error: "already_filed", filed_as: current.kind },
				{ status: 409 },
			);
}

function uploadFile(db: Db, deal: string, id: string) {
	return db
		.selectFrom("portal_upload as u")
		.innerJoin("deal as d", "d.id", "u.deal_id")
		.innerJoin("portal_document_request as r", "r.id", "u.request_id")
		.select(["u.quarantine_key", "u.mime", "r.label"])
		.where("u.deal_id", "=", deal)
		.where("u.id", "=", id)
		.where("u.state", "in", ["in_review", "accepted", "needs_reupload"])
		.executeTakeFirst();
}

export async function partnerPortalRequests(c: Context<PartnerRequestsEnv>) {
	const deal = c.req.param("deal");
	if (!isUuid(deal)) return portalNotFound();
	const suffix = c.req.path.split("/").slice(7);
	const [id, action] = suffix;
	const request = c.req.raw;
	const connection = c.env.DATABASE_WRITER?.connectionString;
	if (!connection)
		return Response.json({ error: "portal_unavailable" }, { status: 503 });
	if (
		(request.method === "GET" || request.method === "HEAD") &&
		isUuid(id) &&
		action === "file" &&
		suffix.length === 2
	) {
		const file = await nextTransaction(connection, "save", (db) =>
			uploadFile(db, deal, id),
		);
		return file && c.env.DEAL_DOCUMENTS
			? streamPortalObject(request, c.env.DEAL_DOCUMENTS, file.quarantine_key, {
					label: file.label,
					mime: file.mime,
				})
			: portalNotFound();
	}
	const { response, notice, accepted } = await nextTransaction(
		connection,
		"save",
		async (db): Promise<ReviewedSave> => {
			if (
				!(await db
					.selectFrom("deal")
					.select("id")
					.where("id", "=", deal)
					.executeTakeFirst())
			)
				return { response: portalNotFound() };
			if (
				request.method === "GET" &&
				(!id || id === "list") &&
				suffix.length <= 1
			)
				return { response: await listRequests(db, deal) };
			if (request.method !== "POST") return { response: portalNotFound() };
			await stampNextSave(db, { user: c.get("partner").slug });
			if ((!id || id === "create") && suffix.length <= 1)
				return requestDocument(db, request, deal);
			if (isUuid(id) && action === "review" && suffix.length === 2)
				return reviewUpload(
					db,
					request,
					deal,
					id,
					c.get("partnerSession").appUserId,
				);
			if (isUuid(id) && action === "filing" && suffix.length === 2)
				return { response: await fileUpload(db, request, deal, id) };
			return { response: portalNotFound() };
		},
	);
	noticeAfterCommit(c, notice);
	readAfterFiling(optionalWaitUntil(c), c.env, accepted);
	return response;
}
