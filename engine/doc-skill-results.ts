import type { Context } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	renderShortlistReview,
	shortlistFeedbackPath,
} from "../shared/client-shortlist.ts";
import { Refusal, refuse } from "./answer.ts";
import {
	type AttachmentEnv,
	documentDisposition,
	fileDealVersion,
	uploadedMetadata,
} from "./attachments.ts";
import {
	lockWebsiteDeal,
	nextWebsiteRevision,
	recordWebsiteRevision,
	registerPortalWebsite,
	releaseWebsiteRevision,
	websiteProperties,
} from "./client-portal/websites.ts";
import { isWebsiteSlug } from "./deals/client-website.ts";
import {
	readShortlistReview,
	requireShortlistReview,
	shortlistApproval,
	shortlistReviewDigest,
	shortlistSelection,
} from "./deals/client-website-shortlist.ts";
import { applyPresentationEdits } from "./deals/presentation/commands.ts";
import {
	type PresentationEditStageInput,
	presentationEditArtifactSchema,
	presentationEditConfirmSchema,
	presentationEditPayloadSchema,
	presentationEditStageInput,
	verifyPresentationGuidanceRefs,
} from "./deals/presentation/doc-edits.ts";
import { docFileBytes, docPreviewBase64 } from "./doc-file-binding.ts";
import {
	documentTemplateArtifact,
	isCompleteWordDocument,
	templateMime,
} from "./doc-file-templates.ts";
import { isCompleteWorkbook } from "./doc-workbook.ts";
import { failureKind } from "./failure.ts";
import { hashedUuid } from "./lead-management/campaigns.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import type { NextSaveEnv } from "./next-door.ts";
import {
	ACTING_USER,
	runNextSave,
	type Stamp,
	stampNextSave,
} from "./next-save.ts";
import { storeFile } from "./post-media.ts";
import { isStoredText } from "./request-shape.ts";
import { SaveRefusal, sortedHash } from "./save.ts";
import { isUuid } from "./uuid.ts";

const uuid = z
	.string()
	.refine(isUuid)
	.transform((value) => value.toLowerCase());
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const slug = z.string().refine(isWebsiteSlug);
const storedText = z
	.string()
	.refine((value) => isStoredText(value) && value.isWellFormed());
const sheetType = templateMime.xlsx;

export const recordSkill = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("deal"),
		id: uuid,
		skill: z.enum([
			"client_website",
			"requirement_email",
			"compare_lois",
			"presentation",
		]),
	}),
	z.object({
		kind: z.literal("lead"),
		id: uuid,
		skill: z.literal("lead_outreach"),
	}),
]);
export type RecordSkill = z.infer<typeof recordSkill>;

export async function completeDocArtifact(tx: Transaction<DB>, turnId: string) {
	await sql`
		update doc_skill_session s
		set completed_position = t.position, completed_at = clock_timestamp()
		from doc_turn t
		where t.id = ${turnId} and t.owner_user_id = ${ACTING_USER}
			and (s.conversation_id, s.owner_user_id) = (t.conversation_id, t.owner_user_id)
			and (s.completed_position is null or s.completed_position < t.position)
	`.execute(tx);
}

const sheetMetadata = {
	name: storedText,
	document_kind: storedText,
	supersedes_id: uuid.optional(),
};
export const stageSkillInput = z.union([
	z.strictObject({
		kind: z.literal("website_preview"),
		slug: slug.optional(),
		content_base64: docPreviewBase64,
	}),
	z.strictObject({
		kind: z.literal("website_revision"),
		slug,
		shortlist: shortlistSelection,
	}),
	z.strictObject({
		kind: z.literal("website_revision"),
		slug,
		properties: websiteProperties,
	}),
	z.strictObject({
		kind: z.literal("loi_comparison"),
		...sheetMetadata,
		content_base64: docPreviewBase64,
	}),
	presentationEditStageInput,
]);
type StageInput = z.infer<typeof stageSkillInput>;
const binding = { deal_id: uuid, sha256: digest };
const artifactFields = { ...binding, preview_href: z.string() };
const skillArtifact = z.discriminatedUnion("kind", [
	documentTemplateArtifact,
	z.strictObject({ kind: z.literal("website_preview"), ...artifactFields }),
	z.strictObject({
		kind: z.literal("website_publish"),
		...artifactFields,
		slug,
		shortlist: z.literal(true).optional(),
	}),
	z.strictObject({
		kind: z.literal("loi_comparison"),
		...artifactFields,
		...sheetMetadata,
	}),
	presentationEditArtifactSchema,
]);
export type SkillArtifact = z.infer<typeof skillArtifact>;
const skillAnswer = z.object({
	artifact: skillArtifact.optional(),
	proposal: skillArtifact.optional().nullable(),
});
export const skillEdits = z.discriminatedUnion("kind", [
	z.discriminatedUnion("mode", [
		z.strictObject({
			kind: z.literal("document_template"),
			...binding,
			mode: z.undefined().optional(),
		}),
		z.strictObject({
			kind: z.literal("document_template"),
			...binding,
			mode: z.literal("both"),
			approval_id: uuid,
		}),
	]),
	z.strictObject({ kind: z.literal("loi_comparison"), ...binding }),
	z.strictObject({
		kind: z.literal("website_publish"),
		...binding,
		slug,
		shortlist_review: shortlistApproval.optional(),
	}),
	presentationEditConfirmSchema,
]);
type SkillEdits = z.infer<typeof skillEdits>;
type WebsiteEdits = Extract<SkillEdits, { kind: "website_publish" }>;
type PresentationEdits = Extract<SkillEdits, { kind: "presentation_edit" }>;

type Bucket = NonNullable<AttachmentEnv["Bindings"]["DEAL_DOCUMENTS"]> & {
	put(
		key: string,
		value: Uint8Array,
		options: {
			httpMetadata: { contentType: string };
			onlyIf: { etagDoesNotMatch: "*" };
			sha256: string;
		},
	): Promise<unknown>;
	delete(keys: string | string[]): Promise<unknown>;
};
export type DocSkillBindings = {
	DEAL_DOCUMENTS?: Bucket;
	CLIENT_PORTAL_ORIGIN?: string;
};
type SkillSaveEnv = NextSaveEnv & { Bindings: DocSkillBindings };

const artifactKey = (turn: string, sha256: string) =>
	`doc-skills/${turn}/${sha256}`;
const artifactHref = (turn: string, sha256: string) =>
	`/api/engine/doc/turns/${turn}/skill-artifact/${sha256}`;

export async function stageSkillResult(
	turn: string,
	context: RecordSkill,
	env: DocSkillBindings,
	input: StageInput,
	prior: SkillArtifact | undefined,
	preparePresentation?: (
		input: PresentationEditStageInput,
	) => Promise<z.infer<typeof presentationEditPayloadSchema>>,
): Promise<SkillArtifact> {
	const { DEAL_DOCUMENTS: bucket } = env;
	const { kind } = input;
	if (
		!bucket ||
		(kind === "presentation_edit"
			? context.kind !== "deal" ||
				context.skill !== "presentation" ||
				!preparePresentation
			: kind === "loi_comparison"
				? context.skill !== "compare_lois"
				: context.skill !== "client_website")
	)
		throw new Error("This skill result cannot be staged");
	let presentationPayload:
		| z.infer<typeof presentationEditPayloadSchema>
		| undefined;
	let bytes: Buffer<ArrayBuffer>;
	if (input.kind === "presentation_edit") {
		if (!preparePresentation)
			throw new Error("This skill result cannot be staged");
		presentationPayload = await preparePresentation(input);
		bytes = Buffer.from(JSON.stringify(presentationPayload));
	} else if (input.kind === "website_revision") {
		bytes = Buffer.from(
			JSON.stringify("shortlist" in input ? input.shortlist : input.properties),
		);
	} else {
		bytes = Buffer.from(input.content_base64, "base64");
	}
	if (
		(kind === "website_revision" || kind === "presentation_edit") &&
		bytes.length > 256 * 1024
	)
		throw new Error("Use up to 256 KiB for the staged skill revision");
	const { sha256 } = docFileBytes(bytes);
	const fields = {
		deal_id: context.id,
		sha256,
		preview_href: artifactHref(turn, sha256),
	};
	let result: SkillArtifact;
	if (presentationPayload !== undefined) {
		result = {
			kind: "presentation_edit",
			...fields,
			base_revision: presentationPayload.base_revision,
			summary: presentationPayload.summary,
			changes: presentationPayload.changes,
			guidance_refs: presentationPayload.guidance_refs,
		};
	} else if (input.kind === "loi_comparison") {
		if (!(await isCompleteWorkbook(bytes)))
			throw new Error("Use a complete Excel workbook for the comparison");
		const { name, document_kind, supersedes_id } = input;
		result = {
			kind: input.kind,
			...fields,
			name,
			document_kind,
			...(supersedes_id && { supersedes_id }),
		};
	} else if (input.kind === "website_revision") {
		result = {
			kind: "website_publish",
			...fields,
			slug: input.slug,
			...("shortlist" in input && { shortlist: true }),
		};
	} else {
		const html = new TextDecoder("utf-8", {
			fatal: true,
			ignoreBOM: false,
		}).decode(bytes);
		if (!html.trimStart().startsWith("<") || html.includes("\0"))
			throw new Error("Use a UTF-8 HTML document for the website preview");
		result = { kind: "website_preview", ...fields };
	}
	if (prior) {
		if (sortedHash(prior) !== sortedHash(result))
			throw new Error("Stage a changed artifact in a new turn");
		return prior;
	}
	await bucket.put(artifactKey(turn, sha256), bytes, {
		httpMetadata: {
			contentType:
				input.kind === "loi_comparison"
					? sheetType
					: input.kind === "website_revision" ||
							input.kind === "presentation_edit"
						? "application/json"
						: "text/html; charset=utf-8",
		},
		onlyIf: { etagDoesNotMatch: "*" },
		sha256,
	});
	return result;
}

function fail(status: 404 | 409 | 503, error: Refusal["error"]): never {
	throw new SaveRefusal(new Refusal(status, error));
}

export async function readDocSkillBytes(
	env: DocSkillBindings,
	turn: string,
	sha256: string,
) {
	const bucket = env.DEAL_DOCUMENTS ?? fail(503, "database_unavailable");
	const object = await bucket.get(artifactKey(turn, sha256));
	if (!object) return fail(404, "not_found");
	const bytes = Buffer.from(await new Response(object.body).arrayBuffer());
	if (docFileBytes(bytes).sha256 !== sha256) return fail(409, "target_changed");
	return { bucket, bytes, sha256 };
}
// A read settled before the save opens; its refusal surfaces only after the save's own checks.
type SkillRead = PromiseSettledResult<
	Awaited<ReturnType<typeof readDocSkillBytes>>
>;
const settled = <T>(result: PromiseSettledResult<T>) => {
	if (result.status === "rejected") throw result.reason;
	return result.value;
};

export async function openDocSkillArtifact(c: Context<SkillSaveEnv>) {
	const id = uuid.safeParse(c.req.param("id")).data;
	const sha256 = digest.safeParse(c.req.param("sha256")).data;
	const writer = c.env.DATABASE_WRITER;
	if (!id || !sha256) return refuse(c, new Refusal(404, "not_found"));
	if (!writer) return fail(503, "database_unavailable");
	const artifact = await nextTransaction(
		writer.connectionString,
		"save",
		async (tx) => {
			// Read-only route, with the same owner stamp as a confirmation.
			await stampNextSave(tx, c.get("stamp"));
			const turn = await tx
				.selectFrom("doc_turn")
				.select("answer")
				.where("id", "=", id)
				.where("owner_user_id", "=", ACTING_USER)
				.where("state", "=", "answered")
				.executeTakeFirst();
			const answer = skillAnswer.safeParse(turn?.answer).data;
			return [answer?.artifact, answer?.proposal].find(
				(entry) => entry?.sha256 === sha256,
			);
		},
	);
	if (artifact?.sha256 !== sha256) return fail(404, "not_found");
	const { bytes } = await readDocSkillBytes(c.env, id, sha256);
	const file =
		artifact.kind === "loi_comparison" || artifact.kind === "document_template";
	const type =
		artifact.kind === "document_template"
			? templateMime[artifact.format]
			: artifact.kind === "presentation_edit"
				? "application/json; charset=utf-8"
				: file
					? sheetType
					: "text/html; charset=utf-8";
	const structured =
		artifact.kind === "website_publish"
			? await renderStructuredWebsite(
					c,
					writer.connectionString,
					id,
					artifact,
					bytes,
				)
			: undefined;
	return new Response(structured?.html ?? bytes, {
		headers: {
			"Content-Type": type,
			...(artifact.kind === "presentation_edit" && {
				"X-Presentation-Artifact-Sha256": sha256,
			}),
			...(structured && {
				"X-Website-Artifact-Sha256": sha256,
				"X-Website-Preview-Sha256": docFileBytes(Buffer.from(structured.html))
					.sha256,
				...structured.headers,
			}),
			...(file && {
				"Content-Disposition": documentDisposition(artifact.name),
			}),
			"Cache-Control": "private, no-store",
			"X-Content-Type-Options": "nosniff",
			"Content-Security-Policy":
				"sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'",
			"Referrer-Policy": "no-referrer",
		},
	});
}

async function requireApproval(
	tx: Transaction<DB>,
	turnId: string,
	edits: Exclude<SkillEdits, { kind: "document_template" }>,
) {
	const turn = await tx
		.selectFrom("doc_turn as t")
		.innerJoin("doc_skill_session as s", (join) =>
			join
				.onRef("s.conversation_id", "=", "t.conversation_id")
				.onRef("s.owner_user_id", "=", "t.owner_user_id"),
		)
		.select([
			"t.answer",
			"t.confirmation_key",
			"t.owner_user_id",
			"s.deal_id",
			"s.skill",
		])
		.where("t.id", "=", turnId)
		.where("t.owner_user_id", "=", ACTING_USER)
		.where("t.state", "=", "answered")
		.forUpdate("t")
		.executeTakeFirst();
	if (!turn) return fail(404, "not_found");
	const proposal = skillAnswer.safeParse(turn.answer).data?.proposal;
	if (proposal?.kind !== edits.kind) return fail(409, "no_proposal");
	if (
		turn.deal_id !== edits.deal_id ||
		proposal.deal_id !== edits.deal_id ||
		proposal.sha256 !== edits.sha256 ||
		(proposal.kind === "website_publish"
			? turn.skill !== "client_website" ||
				edits.kind !== "website_publish" ||
				proposal.slug !== edits.slug
			: proposal.kind === "presentation_edit"
				? turn.skill !== "presentation" ||
					edits.kind !== "presentation_edit" ||
					proposal.base_revision !== edits.base_revision
				: turn.skill !== "compare_lois")
	)
		return fail(409, "target_changed");
	return {
		proposal,
		confirmationKey: turn.confirmation_key,
		owner: turn.owner_user_id,
	};
}

type SkillFileEdits = Extract<
	SkillEdits,
	{ kind: "loi_comparison" | "document_template" }
>;
type SkillFiling = {
	bucket: Bucket;
	bytes: Buffer<ArrayBuffer>;
	proposal: Extract<
		SkillArtifact,
		{ kind: "loi_comparison" | "document_template" }
	>;
	type: string;
};
// The R2 store settled before the save opens; its refusal surfaces only after the save's own checks.
type SkillStore = PromiseSettledResult<
	Awaited<ReturnType<typeof uploadedMetadata>>
>;

async function checkDocSkillSheet(
	tx: Transaction<DB>,
	read: SkillRead,
	turn: string,
	edits: Extract<SkillEdits, { kind: "loi_comparison" }>,
): Promise<SkillFiling> {
	const { proposal } = await requireApproval(tx, turn, edits);
	if (proposal.kind !== "loi_comparison") return fail(409, "no_proposal");
	const { bucket, bytes, sha256 } = settled(read);
	if (proposal.sha256 !== sha256) return fail(409, "target_changed");
	if (!(await isCompleteWorkbook(bytes))) return fail(409, "invalid_workbook");
	return { bucket, bytes, proposal, type: sheetType };
}

async function checkDocTemplateArtifact(
	tx: Transaction<DB>,
	read: SkillRead,
	turn: string,
	edits: Extract<SkillEdits, { kind: "document_template" }>,
): Promise<SkillFiling> {
	const record = await tx
		.selectFrom("doc_turn")
		.select(["answer", "confirmation_key"])
		.where("id", "=", turn)
		.where("owner_user_id", "=", ACTING_USER)
		.where("state", "=", "answered")
		.forUpdate()
		.executeTakeFirst();
	if (!record) return fail(404, "not_found");
	if (record.confirmation_key) return fail(409, "already_confirmed");
	const proposal = skillAnswer.safeParse(record.answer).data?.proposal;
	if (proposal?.kind !== "document_template") return fail(409, "no_proposal");
	if (proposal.deal_id !== edits.deal_id || proposal.sha256 !== edits.sha256)
		return fail(409, "target_changed");
	const { bucket, bytes, sha256 } = settled(read);
	if (sha256 !== proposal.sha256) return fail(409, "target_changed");
	const complete =
		proposal.format === "xlsx" ? isCompleteWorkbook : isCompleteWordDocument;
	if (!(await complete(bytes))) return fail(409, "target_changed");
	const oldDefault =
		!proposal.deal_name &&
		(await tx
			.selectFrom("company_document_template as template")
			.leftJoin("document_kind as kind", "kind.slug", "template.role")
			.select("template.key")
			.where("template.key", "=", proposal.template_key)
			.where("template.role", "=", proposal.document_kind)
			.where("kind.slug", "is", null)
			.executeTakeFirst());
	return {
		bucket,
		bytes,
		proposal: oldDefault ? { ...proposal, document_kind: "other" } : proposal,
		type: templateMime[proposal.format],
	};
}

async function storeSkillFile({ bucket, bytes, proposal, type }: SkillFiling) {
	const stored = await storeFile(
		bucket,
		proposal.sha256,
		new Blob([bytes]).stream(),
		bytes.length,
	);
	if (
		"refused" in stored ||
		stored.type !== type ||
		stored.bytes !== bytes.length
	)
		return fail(409, "target_changed");
	return uploadedMetadata(bucket, proposal.sha256);
}

// Writes R2 only after the approval checks pass outside the save; a refused check stores nothing
// and the save then returns that same refusal in its usual order.
export async function storeDocSkillFile(
	connectionString: string,
	stamp: Stamp,
	read: SkillRead,
	turn: string,
	edits: SkillFileEdits,
): Promise<SkillStore | undefined> {
	const [checked] = await Promise.allSettled([
		nextTransaction(connectionString, "save", async (tx) => {
			await stampNextSave(tx, stamp);
			return edits.kind === "loi_comparison"
				? checkDocSkillSheet(tx, read, turn, edits)
				: checkDocTemplateArtifact(tx, read, turn, edits);
		}),
	]);
	if (checked.status === "rejected") return undefined;
	const [stored] = await Promise.allSettled([storeSkillFile(checked.value)]);
	return stored;
}

export async function fileDocSkillSheet(
	tx: Transaction<DB>,
	read: SkillRead,
	store: SkillStore | undefined,
	turn: string,
	edits: Extract<SkillEdits, { kind: "loi_comparison" }>,
) {
	return fileSkillDocument(
		tx,
		await checkDocSkillSheet(tx, read, turn, edits),
		store,
	);
}

export async function fileDocTemplateArtifact(
	tx: Transaction<DB>,
	read: SkillRead,
	store: SkillStore | undefined,
	turn: string,
	edits: Extract<SkillEdits, { kind: "document_template" }>,
) {
	return fileSkillDocument(
		tx,
		await checkDocTemplateArtifact(tx, read, turn, edits),
		store,
	);
}

async function fileSkillDocument(
	tx: Transaction<DB>,
	{ proposal }: SkillFiling,
	store: SkillStore | undefined,
) {
	const upload = settled(store ?? fail(409, "target_changed"));
	const { document } = await fileDealVersion(tx, upload, proposal.deal_id, {
		sha256: proposal.sha256,
		name: proposal.name,
		kind: proposal.document_kind,
		...(proposal.supersedes_id && { supersedes_id: proposal.supersedes_id }),
	});
	return {
		kind: proposal.kind,
		deal_id: proposal.deal_id,
		document_id: document.document_id,
		href: `/api/engine/documents/${document.document_id}`,
	};
}

const websiteDraft = z.union([websiteProperties, shortlistSelection]);

function parseWebsiteBytes(bytes: Uint8Array) {
	try {
		return websiteDraft.safeParse(JSON.parse(new TextDecoder().decode(bytes)))
			.data;
	} catch {
		return undefined;
	}
}

async function requireCurrentShortlist(tx: Transaction<DB>, turn: string) {
	const newer = await tx
		.selectFrom("doc_turn as current")
		.innerJoin("doc_turn as later", (join) =>
			join
				.onRef("later.conversation_id", "=", "current.conversation_id")
				.onRef("later.position", ">", "current.position"),
		)
		.select("later.id")
		.where("current.id", "=", turn)
		.where("later.state", "=", "answered")
		.where("later.answer", "@>", { proposal: { kind: "website_publish" } })
		.limit(1)
		.executeTakeFirst();
	if (newer) return fail(409, "target_changed");
}

async function renderStructuredWebsite(
	c: Context<SkillSaveEnv>,
	connection: string,
	turn: string,
	artifact: Extract<SkillArtifact, { kind: "website_publish" }>,
	bytes: Uint8Array,
) {
	const draft = parseWebsiteBytes(bytes);
	if (!draft) return fail(409, "target_changed");
	if (Array.isArray(draft)) return { html: renderWebsitePreview(draft) };
	const review = await nextTransaction(connection, "save", async (tx) => {
		await stampNextSave(tx, c.get("stamp"));
		await requireCurrentShortlist(tx, turn);
		return readShortlistReview(tx, artifact.deal_id, draft);
	});
	const path = shortlistFeedbackPath(artifact.deal_id);
	const origin = URL.parse(c.env.CLIENT_PORTAL_ORIGIN ?? "");
	return {
		html: renderShortlistReview(
			review,
			origin?.protocol === "https:" ? new URL(path, origin).href : path,
		),
		headers: {
			"X-Shortlist-Review": shortlistReviewDigest(review, turn),
			"X-Shortlist-Photos": review.properties.some(({ photo }) => photo)
				? "required"
				: "none",
		},
	};
}

function renderWebsitePreview(properties: z.infer<typeof websiteProperties>) {
	const escapeHtml = (text: string) =>
		text
			.replaceAll("&", "&amp;")
			.replaceAll("<", "&lt;")
			.replaceAll(">", "&gt;")
			.replaceAll('"', "&quot;");
	const items = properties
		.map((property) => {
			const { name, address, size_sf, rate, photo } = property;
			const size = size_sf?.toLocaleString("en-US");
			return [
				`<li><h2>${escapeHtml(name ?? address)}</h2>`,
				photo
					? `<img alt="" src="data:${escapeHtml(photo.type)};base64,${escapeHtml(photo.content_base64)}">`
					: "",
				name ? `<p>${escapeHtml(address)}</p>` : "",
				size === undefined ? "" : `<p>${escapeHtml(size)} sq ft</p>`,
				rate ? `<p>${escapeHtml(rate)}</p>` : "",
				"</li>",
			].join("");
		})
		.join("");
	return ["<!doctype html><h1>Deal website</h1><ol>", items, "</ol>"].join("");
}

// Photos go to R2 before the save opens, under the expected revision and a key only this attempt
// writes, so a failed save deletes no photo another publish may have committed.
async function stageWebsitePhotos(
	env: DocSkillBindings,
	turn: string,
	edits: WebsiteEdits,
	revision: number,
) {
	const { slug, sha256 } = edits;
	const { bucket, bytes } = await readDocSkillBytes(env, turn, sha256);
	const draft = parseWebsiteBytes(bytes);
	if (!draft) return fail(409, "target_changed");
	const candidates = Array.isArray(draft) ? draft : draft.properties;
	if (
		!Array.isArray(draft) &&
		(!edits.shortlist_review ||
			(candidates.some(({ photo }) => photo) &&
				!edits.shortlist_review.approve_photos))
	)
		return fail(409, "target_changed");
	const photos = new Map<string, { key: string; sha256: string }>();
	const created: string[] = [];
	try {
		for (const { property_id, photo } of candidates) {
			if (!photo) continue;
			const bytes = Buffer.from(photo.content_base64, "base64");
			const { sha256 } = docFileBytes(bytes);
			const key = `website-assets/${slug}/${revision}/${property_id}/${crypto.randomUUID()}`;
			await bucket.put(key, bytes, {
				httpMetadata: { contentType: photo.type },
				onlyIf: { etagDoesNotMatch: "*" },
				sha256,
			});
			created.push(key);
			photos.set(property_id, { key, sha256 });
		}
	} catch (error) {
		if (created.length) await bucket.delete(created);
		throw error;
	}
	return { bucket, revision, draft, photos, created };
}

async function reviewWebsiteForRelease(
	tx: Transaction<DB>,
	turn: string,
	edits: WebsiteEdits,
	draft: z.infer<typeof websiteDraft>,
) {
	const deal = edits.deal_id;
	if (!Array.isArray(draft)) {
		await requireCurrentShortlist(tx, turn);
		const review = await readShortlistReview(tx, deal, draft);
		if (!requireShortlistReview(review, turn, edits.shortlist_review))
			return fail(409, "target_changed");
		return review.properties.map(
			({ property_id, name, address, size_sf, rate }) => ({
				property_id,
				name,
				address,
				size_sf,
				rate,
			}),
		);
	}
	const members = await tx
		.selectFrom("deal_property")
		.select("property_id")
		.where("deal_id", "=", deal)
		.where(
			"property_id",
			"in",
			draft.map(({ property_id }) => property_id),
		)
		.execute();
	if (members.length !== draft.length) return fail(409, "target_changed");
	return draft;
}

export async function publishDocSkillWebsite(
	c: Context<SkillSaveEnv>,
	turn: string,
	key: string,
	edits: WebsiteEdits,
) {
	const writer = c.env.DATABASE_WRITER ?? fail(503, "database_unavailable");
	const origin = URL.parse(c.env.CLIENT_PORTAL_ORIGIN ?? "");
	if (origin?.protocol !== "https:" || origin.href !== `${origin.origin}/`)
		return fail(503, "database_unavailable");
	const { deal_id: deal, slug } = edits;
	const stamp = c.get("stamp");
	const revision = await nextTransaction(
		writer.connectionString,
		"save",
		async (tx) => {
			await stampNextSave(tx, stamp);
			const { confirmationKey, proposal } = await requireApproval(
				tx,
				turn,
				edits,
			);
			if (confirmationKey) return null;
			if (proposal.kind === "website_publish" && proposal.shortlist)
				await requireCurrentShortlist(tx, turn);
			return nextWebsiteRevision(tx, slug);
		},
	);
	const staged =
		revision === null
			? undefined
			: await stageWebsitePhotos(c.env, turn, edits, revision);
	let keep = false;
	try {
		const saved = await runNextSave(
			writer.connectionString,
			{
				stamp,
				verb: "doc-website-release",
				partnerReceipt: true,
				args: { idempotency_key: key, turn, ...edits },
			},
			async (tx) => {
				const { confirmationKey, owner } = await requireApproval(
					tx,
					turn,
					edits,
				);
				if (confirmationKey) return fail(409, "already_confirmed");
				if (!staged || !(await lockWebsiteDeal(tx, deal)))
					return fail(409, "target_changed");
				const { revision, draft, photos } = staged;
				const properties = await reviewWebsiteForRelease(
					tx,
					turn,
					edits,
					draft,
				);
				await registerPortalWebsite(tx, deal, slug);
				await recordWebsiteRevision(tx, { slug, revision, properties, photos });
				await releaseWebsiteRevision(tx, {
					deal,
					slug,
					revision,
					broker: owner,
				});
				await tx
					.insertInto("portal_website_redirect")
					.values({ deal_id: deal })
					.onConflict((conflict) => conflict.column("deal_id").doNothing())
					.execute();
				const { id } = await tx
					.selectFrom("portal_website_redirect")
					.select("id")
					.where("deal_id", "=", deal)
					.where("disabled_at", "is", null)
					.executeTakeFirstOrThrow();
				await tx
					.updateTable("doc_turn")
					.set({ confirmation_key: key })
					.where("id", "=", turn)
					.where("owner_user_id", "=", ACTING_USER)
					.execute();
				await completeDocArtifact(tx, turn);
				return {
					result: {
						kind: edits.kind,
						deal_id: deal,
						client_portal_url: new URL(`/w/${id}`, origin).href,
					},
				};
			},
		);
		keep = true;
		return c.json(saved);
	} finally {
		if (!keep && staged?.created.length)
			await staged.bucket.delete(staged.created);
	}
}

function parsePresentationBytes(bytes: Uint8Array) {
	try {
		return presentationEditPayloadSchema.safeParse(
			JSON.parse(new TextDecoder().decode(bytes)),
		).data;
	} catch (error) {
		console.warn("presentation_artifact_parse_failed", failureKind(error));
		return undefined;
	}
}

export async function applyDocSkillPresentationEdit(
	c: Context<SkillSaveEnv>,
	turn: string,
	key: string,
	edits: PresentationEdits,
) {
	const writer = c.env.DATABASE_WRITER;
	if (!writer) return refuse(c, new Refusal(503, "database_unavailable"));
	const stamp = c.get("stamp");
	if (!("user" in stamp) || !stamp.user)
		return refuse(c, new Refusal(404, "not_found"));
	const user = stamp.user;
	try {
		const checked = await nextTransaction(
			writer.connectionString,
			"save",
			async (tx) => {
				await stampNextSave(tx, stamp);
				const { proposal, confirmationKey, owner } = await requireApproval(
					tx,
					turn,
					edits,
				);
				if (proposal.kind !== "presentation_edit")
					return fail(409, "no_proposal");
				if (confirmationKey) {
					if (confirmationKey === key) return { replaying: true as const };
					return fail(409, "already_confirmed");
				}
				if (
					!(await verifyPresentationGuidanceRefs(
						{
							dealId: edits.deal_id,
							partnerId: owner,
							database: writer.connectionString,
						},
						proposal.guidance_refs,
					))
				)
					return fail(409, "guidance_changed");
				return { replaying: false as const };
			},
		);
		let appliedRevision: number | undefined;
		if (!checked.replaying) {
			const { bytes } = await readDocSkillBytes(c.env, turn, edits.sha256);
			const payload = parsePresentationBytes(bytes);
			if (
				!payload ||
				payload.deal_id !== edits.deal_id ||
				payload.base_revision !== edits.base_revision
			)
				return fail(409, "target_changed");
			const saveKey = hashedUuid(["presentation-doc-apply", turn, key]);
			const saved = await applyPresentationEdits(
				{ database: writer.connectionString, user, deal: edits.deal_id },
				edits.base_revision,
				saveKey,
				payload.operations,
			);
			appliedRevision = saved.revision;
		}
		const confirmed = await runNextSave(
			writer.connectionString,
			{
				stamp,
				verb: "doc-presentation-edit",
				partnerReceipt: true,
				args: { idempotency_key: key, turn, ...edits },
			},
			async (tx) => {
				const { confirmationKey } = await requireApproval(tx, turn, edits);
				if (confirmationKey) return fail(409, "already_confirmed");
				if (appliedRevision === undefined) return fail(409, "target_changed");
				await tx
					.updateTable("doc_turn")
					.set({ confirmation_key: key })
					.where("id", "=", turn)
					.where("owner_user_id", "=", ACTING_USER)
					.execute();
				await completeDocArtifact(tx, turn);
				return {
					result: {
						kind: edits.kind,
						deal_id: edits.deal_id,
						sha256: edits.sha256,
						base_revision: edits.base_revision,
						revision: appliedRevision,
					},
				};
			},
		);
		return c.json(confirmed);
	} catch (error) {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		throw error;
	}
}
