import type { Context } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { Refusal, refuse } from "./answer.ts";
import {
	type AttachmentEnv,
	documentDisposition,
	fileDealVersion,
} from "./attachments.ts";
import type { JsonObject } from "./database.d.ts";
import {
	CLIENT_WEBSITE_ORIGIN,
	checkWebsiteRegistration,
	isWebsitePassword,
	isWebsiteSlug,
	registerWebsite,
} from "./deals/client-website.ts";
import { clientWebsiteOf } from "./deals/next-board.ts";
import { docFileBytes, docPreviewBase64 } from "./doc-file-binding.ts";
import {
	documentTemplateArtifact,
	isCompleteWordDocument,
	templateMime,
} from "./doc-file-templates.ts";
import { isCompleteWorkbook } from "./doc-workbook.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import type { NextSaveEnv } from "./next-door.ts";
import { ACTING_USER, runNextSave, stampNextSave } from "./next-save.ts";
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
		skill: z.enum(["client_website", "requirement_email", "compare_lois"]),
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
export const stageSkillInput = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("website_preview"),
		slug: slug.optional(),
		content_base64: docPreviewBase64,
	}),
	z.strictObject({
		kind: z.literal("loi_comparison"),
		...sheetMetadata,
		content_base64: docPreviewBase64,
	}),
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
	}),
	z.strictObject({
		kind: z.literal("loi_comparison"),
		...artifactFields,
		...sheetMetadata,
	}),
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
		password: z.string().refine(isWebsitePassword),
	}),
]);
type SkillEdits = z.infer<typeof skillEdits>;
type WebsiteEdits = Extract<SkillEdits, { kind: "website_publish" }>;

const publishTarget = z.strictObject({
	...binding,
	slug,
	confirmation_key: uuid,
});
const publishReceipt = publishTarget.extend({
	canonical_url: z.string(),
	version_id: z.string().min(1).max(200),
});
type PublishTarget = z.infer<typeof publishTarget>;
type PublishReceipt = z.infer<typeof publishReceipt>;
type WebsitePublisher = {
	allows(target: PublishTarget): Promise<boolean>;
	// The publisher verifies the candidate before switching the slug and replays by confirmation key.
	publish(target: PublishTarget, bytes: Uint8Array): Promise<unknown>;
	read(target: PublishTarget): Promise<unknown>;
};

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
};
export type DocSkillBindings = {
	DEAL_DOCUMENTS?: Bucket;
	CLIENT_WEBSITE_PUBLISHER?: WebsitePublisher;
	CLIENT_WEBSITE_ORIGIN?: string;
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
): Promise<SkillArtifact> {
	const { DEAL_DOCUMENTS: bucket, CLIENT_WEBSITE_PUBLISHER: publisher } = env;
	const { kind, content_base64 } = input;
	if (
		!bucket ||
		(kind === "loi_comparison"
			? context.skill !== "compare_lois"
			: context.skill !== "client_website")
	)
		throw new Error("This skill result cannot be staged");
	const bytes = Buffer.from(content_base64, "base64");
	const { sha256 } = docFileBytes(bytes);
	const fields = {
		deal_id: context.id,
		sha256,
		preview_href: artifactHref(turn, sha256),
	};
	let result: SkillArtifact;
	if (input.kind === "loi_comparison") {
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
	} else {
		const html = new TextDecoder("utf-8", {
			fatal: true,
			ignoreBOM: false,
		}).decode(bytes);
		if (!html.trimStart().startsWith("<") || html.includes("\0"))
			throw new Error("Use a UTF-8 HTML document for the website preview");
		result =
			publisher &&
			env.CLIENT_WEBSITE_ORIGIN === CLIENT_WEBSITE_ORIGIN &&
			input.slug
				? { kind: "website_publish", ...fields, slug: input.slug }
				: { kind: "website_preview", ...fields };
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
	return { bucket, bytes };
}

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
			: file
				? sheetType
				: "text/html; charset=utf-8";
	return new Response(bytes, {
		headers: {
			"Content-Type": type,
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
		.select(["t.answer", "t.confirmation_key", "s.deal_id", "s.skill"])
		.select(
			sql<string | null>`t.answer ->> 'website_approval_key'`.as(
				"website_approval_key",
			),
		)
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
			: turn.skill !== "compare_lois")
	)
		return fail(409, "target_changed");
	return {
		proposal,
		confirmationKey: turn.confirmation_key,
		approvalKey: turn.website_approval_key,
	};
}

export async function fileDocSkillSheet(
	tx: Transaction<DB>,
	env: DocSkillBindings,
	turn: string,
	edits: Extract<SkillEdits, { kind: "loi_comparison" }>,
) {
	const { proposal } = await requireApproval(tx, turn, edits);
	if (proposal.kind !== "loi_comparison") return fail(409, "no_proposal");
	const { bucket, bytes } = await readDocSkillBytes(env, turn, proposal.sha256);
	if (!(await isCompleteWorkbook(bytes))) return fail(409, "invalid_workbook");
	return fileSkillDocument(tx, bucket, bytes, proposal, sheetType);
}

export async function fileDocTemplateArtifact(
	tx: Transaction<DB>,
	env: DocSkillBindings,
	turn: string,
	edits: Extract<SkillEdits, { kind: "document_template" }>,
) {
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
	const { bucket, bytes } = await readDocSkillBytes(env, turn, proposal.sha256);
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
	return fileSkillDocument(
		tx,
		bucket,
		bytes,
		oldDefault ? { ...proposal, document_kind: "other" } : proposal,
		templateMime[proposal.format],
	);
}

async function fileSkillDocument(
	tx: Transaction<DB>,
	bucket: Bucket,
	bytes: Buffer<ArrayBuffer>,
	proposal: Extract<
		SkillArtifact,
		{ kind: "loi_comparison" | "document_template" }
	>,
	type: string,
) {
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
	const { document } = await fileDealVersion(
		tx,
		() => bucket,
		proposal.deal_id,
		{
			sha256: proposal.sha256,
			name: proposal.name,
			kind: proposal.document_kind,
			...(proposal.supersedes_id && { supersedes_id: proposal.supersedes_id }),
		},
	);
	return {
		kind: proposal.kind,
		deal_id: proposal.deal_id,
		document_id: document.document_id,
		href: `/api/engine/documents/${document.document_id}`,
	};
}

// One key per turn and phase, even if the response that reserves the approval is lost.
function phaseKey(turn: string, phase: string) {
	const hex = docFileBytes(
		new TextEncoder().encode(`doc-website:${phase}:${turn}`),
	).sha256;
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function websitePublisher(env: DocSkillBindings) {
	if (
		!env.CLIENT_WEBSITE_PUBLISHER ||
		env.CLIENT_WEBSITE_ORIGIN !== CLIENT_WEBSITE_ORIGIN
	)
		return fail(503, "database_unavailable");
	return env.CLIENT_WEBSITE_PUBLISHER;
}

function checkedReceipt(value: unknown, target: PublishTarget) {
	const receipt = publishReceipt.safeParse(value).data;
	if (
		!receipt ||
		receipt.confirmation_key !== target.confirmation_key ||
		receipt.deal_id !== target.deal_id ||
		receipt.slug !== target.slug ||
		receipt.sha256 !== target.sha256 ||
		receipt.canonical_url !== `${CLIENT_WEBSITE_ORIGIN}/${target.slug}`
	)
		return fail(503, "database_unavailable");
	return receipt;
}

async function requireServed(
	publisher: WebsitePublisher,
	receipt: PublishReceipt,
) {
	const current = checkedReceipt(await publisher.read(receipt), receipt);
	if (current.version_id !== receipt.version_id)
		return fail(503, "database_unavailable");
}

export async function publishDocSkillWebsite(
	c: Context<SkillSaveEnv>,
	turn: string,
	key: string,
	edits: WebsiteEdits,
) {
	const writer = c.env.DATABASE_WRITER ?? fail(503, "database_unavailable");
	const { deal_id, slug, sha256, password } = edits;
	const target = { deal_id, slug, sha256, confirmation_key: key };
	const savePhase = (
		phase: string,
		idempotency_key: string,
		change: (tx: Transaction<DB>) => Promise<JsonObject>,
	) =>
		runNextSave(
			writer.connectionString,
			{
				stamp: c.get("stamp"),
				verb: `doc-website-${phase}`,
				partnerReceipt: true,
				// Website passwords are verified by registration and omitted from save hashes.
				args: { idempotency_key, turn, ...target },
			},
			change,
		);

	const admission = await savePhase("approval", key, async (tx) => {
		const approved = await requireApproval(tx, turn, edits);
		if (approved.confirmationKey || approved.approvalKey)
			return fail(409, "already_confirmed");
		const publisher = websitePublisher(c.env);
		if (!(await publisher.allows(target))) return fail(409, "target_changed");
		await readDocSkillBytes(c.env, turn, sha256);
		const { client } = await checkWebsiteRegistration(tx, {
			deal_id,
			slug,
			password,
		});
		await tx
			.updateTable("doc_turn")
			.set({
				answer: sql<JsonObject>`answer || jsonb_build_object('website_approval_key', ${key}::text)`,
			})
			.where("id", "=", turn)
			.where("owner_user_id", "=", ACTING_USER)
			.execute();
		return { client_party_id: client.party_id };
	});
	const verified = await savePhase(
		"verified",
		phaseKey(turn, "verified"),
		async (tx) => {
			const publisher = websitePublisher(c.env);
			const { client } = await checkWebsiteRegistration(tx, {
				deal_id,
				slug,
				password,
			});
			if (
				client.party_id !== admission.client_party_id ||
				!(await publisher.allows(target))
			)
				return fail(409, "target_changed");
			const { bytes } = await readDocSkillBytes(c.env, turn, sha256);
			const receipt = checkedReceipt(
				await publisher.publish(target, bytes),
				target,
			);
			await requireServed(publisher, receipt);
			return { receipt };
		},
	);
	const receipt = checkedReceipt(verified.receipt, target);
	const finalKey = phaseKey(turn, "registered");
	const saved = await savePhase("registered", finalKey, async (tx) => {
		await requireApproval(tx, turn, edits);
		const args = { deal_id, slug, password };
		const { client } = await checkWebsiteRegistration(tx, args);
		if (client.party_id !== admission.client_party_id)
			return fail(409, "target_changed");
		const publisher = websitePublisher(c.env);
		if (!(await publisher.allows(target))) return fail(409, "target_changed");
		await requireServed(publisher, receipt);
		await registerWebsite(tx, args);
		const opened = await clientWebsiteOf(
			tx,
			sql<string>`${deal_id}::uuid`,
			sql<string>`${client.party_id}::uuid`,
		).executeTakeFirst();
		const client_portal_url = opened?.url;
		if (client_portal_url !== receipt.canonical_url)
			return fail(503, "database_unavailable");
		await tx
			.updateTable("doc_turn")
			.set({
				confirmation_key: finalKey,
				answer: sql<JsonObject>`answer - 'website_approval_key'`,
			})
			.where("id", "=", turn)
			.where("owner_user_id", "=", ACTING_USER)
			.execute();
		await completeDocArtifact(tx, turn);
		return {
			result: {
				kind: edits.kind,
				deal_id,
				client_portal_url,
				open_href: `/api/engine/deals/${deal_id}/client-website/open`,
			},
		};
	});
	return c.json(saved);
}
