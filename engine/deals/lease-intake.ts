import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import {
	jsonArrayFrom,
	jsonBuildObject,
	jsonObjectFrom,
} from "kysely/helpers/postgres";
import { z } from "zod";
import { versionsExistingLease } from "../../shared/lease-review.ts";
import { answerNextRead, Refusal, refuse } from "../answer.ts";
import { isCalendarDate } from "../calendar-date.ts";
import type { JsonObject } from "../database.d.ts";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { ACTING_USER, stampNextSave } from "../next-save.ts";
import type { DatabaseEnv } from "../reader.ts";
import { isStoredText, isUuid } from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import { reviewReplacementOffer } from "./auto-offer-tour.ts";
import {
	groundLeaseReadings,
	leaseCandidateOf,
	leaseReading,
	leaseReadingsOf,
	leaseTargetOf,
} from "./lease-candidate.ts";
import {
	type Coverage,
	confirmedCommencement,
	currentLease,
	documentDates,
	engineSelection,
	extractionCoverage,
	leaseReview,
	type NegotiatedTerms,
	partnerSelection,
	projectedCandidate,
	type ReviewProperty,
	sameSuites,
	storedEvidence,
} from "./lease-projection.ts";
import { seedInboundMail } from "./mail-comparison.ts";

type Tx = Transaction<DB>;
type DealDocument = { deal_id: string; document_id: string };
const stampedAt = sql<string>`default`;
const uuid = z.custom<string>(isUuid).transform((value) => value.toLowerCase());
const storedText = z.custom<string>(isStoredText);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const day = z.custom<string>(
	(value) => isCalendarDate(value) && !value.startsWith("0000-"),
);
const positiveInteger = z.int().min(1).max(2147483647);
const charge = z.union([
	z.string().regex(/^\d{1,8}(?:\.\d{1,2})?$/),
	z.number().min(0).max(99999999.99),
]);
const extractor = {
	idempotency_key: uuid,
	extractor_version: storedText,
	text_format_version: storedText,
	sha256: sha256.optional(),
};
const structuredReading = leaseReading.extend({
	method: z.literal("structured_extraction"),
});
const extractionBody = z.discriminatedUnion("method", [
	z.strictObject({
		...extractor,
		method: z.literal("pdf_text"),
		model: z.null(),
		coverage: extractionCoverage.exclude(["unknown"]).optional(),
		pages: z
			.array(z.string().refine((page) => !page.includes("\0")))
			.max(1000)
			.refine((pages) => Array.from(pages.join("")).length <= 500000),
	}),
	z.strictObject({
		...extractor,
		method: z.literal("structured_extraction"),
		model: storedText,
		source_id: uuid.optional(),
		readings: z.array(structuredReading),
	}),
]);
const leaseBody = z.strictObject({
	idempotency_key: uuid,
	base_version: positiveInteger.nullable(),
	extraction_id: uuid.optional(),
	document_id: uuid,
	attested_executed: z.boolean().optional(),
	property_id: uuid,
	suite_ids: z.array(uuid),
	terms: z.strictObject({
		executed_on: day,
		commencement_on: day,
		expiration_on: day,
		rent_starts_on: day.nullish(),
		rent_days_after_delivery: z.int().min(0).max(2147483647).nullish(),
		term_months: positiveInteger.nullish(),
		rent_per_sf_yr: charge.nullish(),
		nnn_per_sf_yr: charge.nullish(),
	}),
	options: z.array(
		z.strictObject({
			number: positiveInteger.max(32767),
			kind: z.enum(["renewal", "expansion", "early_termination"]),
			notice_on: day,
			terms: storedText,
		}),
	),
});
type Extraction = DealDocument & z.infer<typeof extractionBody>;
type PdfText = Extract<Extraction, { method: "pdf_text" }>;
type Structured = Extract<Extraction, { method: "structured_extraction" }>;
type LeaseSave = { deal_id: string } & z.infer<typeof leaseBody>;

function invalidBody(error: z.ZodError) {
	return invalidFields(error.issues.map(({ path }) => path.join(".")));
}

function invalidFields(fields: string[]) {
	return new Refusal(422, "invalid_field_value", {
		fields: [...new Set(fields.filter(Boolean))],
	});
}

function documentIds(deal: string, document: string): Refusal | DealDocument {
	if (!isUuid(deal) || !isUuid(document)) return new Refusal(404, "not_found");
	return { deal_id: deal.toLowerCase(), document_id: document.toLowerCase() };
}

function currentPdfs(tx: Tx, mailCapture: boolean) {
	return tx
		.selectFrom("document")
		.select(["id as document_id", "deal_id", "sha256"])
		.where("deal_id", "is not", null)
		.where("content_type", "=", "application/pdf")
		.where("r2_key", "is not", null)
		.where("sha256", "is not", null)
		.where(({ not, exists, selectFrom }) =>
			not(
				exists(
					selectFrom("document as successor")
						.select("successor.id")
						.whereRef("successor.supersedes_id", "=", "document.id"),
				),
			),
		)
		.$if(mailCapture, (query) =>
			query.where(({ or, not, exists, selectFrom }) => {
				const links = selectFrom("email_document as ed")
					.select("ed.document_id")
					.whereRef("ed.document_id", "=", "document.id");
				return or([
					not(exists(links)),
					exists(
						links
							.innerJoin(
								"email_mailbox as m",
								"m.activity_id",
								"ed.email_activity_id",
							)
							.where("m.user_id", "=", ACTING_USER),
					),
				]);
			}),
		)
		.$narrowType<{ deal_id: string; sha256: string }>();
}

function readDocument(
	tx: Tx,
	{ deal_id, document_id }: DealDocument,
	mailCapture = false,
) {
	return currentPdfs(tx, mailCapture)
		.where("id", "=", document_id)
		.where("deal_id", "=", deal_id)
		.executeTakeFirst();
}

type CandidateDocument = NonNullable<Awaited<ReturnType<typeof readDocument>>>;

// A replacement's foreign key waits on this document lock, so the fresh read sees any successor.
async function lockDocument(
	tx: Tx,
	request: DealDocument,
	mailCapture: boolean,
	missingDeal: "not_found" | "deal_not_found",
) {
	if (!(await lockDeal(tx, request.deal_id))) fail(404, missingDeal);
	await tx
		.selectFrom("document")
		.select("id")
		.where("id", "=", request.document_id)
		.where("deal_id", "=", request.deal_id)
		.forUpdate()
		.execute();
	const document = await readDocument(tx, request, mailCapture);
	if (!document) fail(404, "not_found");
	return document;
}

async function dealProperties(tx: Tx, deal: string): Promise<ReviewProperty[]> {
	return tx
		.selectFrom("deal_property as dp")
		.innerJoin("property as p", "p.id", "dp.property_id")
		.select(["dp.property_id", "p.address"])
		.select((eb) => [
			jsonArrayFrom(
				eb
					.selectFrom("suite as s")
					.select(["s.id as suite_id", "s.label"])
					.whereRef("s.property_id", "=", "dp.property_id")
					.orderBy("s.id"),
			).as("suites"),
			jsonObjectFrom(
				eb
					.selectFrom("offer as o")
					.select(["o.id", "o.round"])
					.select(({ cast }) =>
						jsonBuildObject({
							ti_per_sf: cast<string | null>("o.ti_per_sf", "text"),
							free_rent_months: cast<string | null>(
								"o.free_rent_months",
								"text",
							),
							escalation_pct: cast<string | null>("o.escalation_pct", "text"),
						}).as("additional_terms"),
					)
					.select(
						sql<NegotiatedTerms["terms"]>`jsonb_build_object(
					'rent_per_sf_yr', o.rent_per_sf_yr::text, 'nnn_per_sf_yr', o.nnn_per_sf_yr::text,
					'term_months', o.term_months::text, 'commencement_on', o.commencement_on::text,
					'commencement_days_after_delivery', o.commencement_days_after_delivery::text)`.as(
							"terms",
						),
					)
					.whereRef("o.deal_id", "=", "dp.deal_id")
					.whereRef("o.property_id", "=", "dp.property_id")
					.where("o.status", "=", "accepted"),
			).as("negotiated"),
		])
		.where("dp.deal_id", "=", deal)
		.orderBy("dp.created_at")
		.orderBy("dp.property_id")
		.execute();
}

function lockDeal(tx: Tx, deal: string) {
	return tx
		.selectFrom("deal")
		.select("id")
		.where("id", "=", deal)
		.forNoKeyUpdate()
		.executeTakeFirst();
}

function fail(
	status: Refusal["status"],
	error: Refusal["error"],
	extra?: Record<string, unknown>,
): never {
	throw new SaveRefusal(new Refusal(status, error, extra));
}

const hasPageText =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: PostgreSQL's extraction status constraint treats these characters as whitespace.
	/[^\u0009-\u000D\u001C-\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/u;

function pdfCoverage({ pages, coverage }: PdfText): Coverage | undefined {
	const texts = pages.filter((page) => hasPageText.test(page)).length;
	const read: Coverage =
		texts === 0 ? "no_text" : texts < pages.length ? "partial" : "complete";
	if (coverage === undefined) return read === "complete" ? "unknown" : read;
	if (coverage === "unavailable") return pages.length ? undefined : coverage;
	return coverage === read ? coverage : undefined;
}

async function receipt(
	tx: Tx,
	document: CandidateDocument,
	extraction_id: string,
	coverage: string | null,
	newPages?: string[],
	structured_allowed = false,
) {
	const selection = await engineSelection(tx, document);
	const { candidate } = projectedCandidate(document, selection);
	if (newPages && selection?.evidence) {
		const dates = documentDates(candidate, newPages, selection.filedKind);
		if (dates.length)
			await tx
				.insertInto("critical_date")
				.values(
					dates.map((date) => ({
						...date,
						deal_id: document.deal_id,
						document_id: document.document_id,
						changed_at: stampedAt,
					})),
				)
				.onConflict((conflict) => conflict.doNothing())
				.execute();
	}
	const { document_type, executed, savable, problems } = candidate;
	return {
		extraction_id,
		existing: newPages === undefined,
		coverage: extractionCoverage.parse(coverage ?? "unknown"),
		structured_allowed,
		candidate: { document_type, executed, savable, problems },
	};
}

// One structured attempt per document and text format, whatever the model or file version.
async function structuredAttempted(tx: Tx, request: Extraction) {
	return !!(await tx
		.selectFrom("document_extraction")
		.select("id")
		.where("document_id", "=", request.document_id)
		.where("method", "=", "structured_extraction")
		.where("text_format_version", "=", request.text_format_version)
		.executeTakeFirst());
}

function cachedAttempt(tx: Tx, request: Extraction) {
	const { document_id, method, extractor_version, model, text_format_version } =
		request;
	const content =
		method === "pdf_text"
			? sql<boolean>`e.pages = ${request.pages}::text[]`
			: sql<boolean>`e.receipt = ${JSON.stringify({ readings: request.readings })}::jsonb`;
	return tx
		.selectFrom("document_extraction as e")
		.leftJoin("document_extraction_projection as p", "p.extraction_id", "e.id")
		.select(["e.id", "p.coverage", "p.source_id", content.as("same")])
		.where("e.document_id", "=", document_id)
		.where("e.method", "=", method)
		.where("e.extractor_version", "=", extractor_version)
		.where(sql<boolean>`e.model is not distinct from ${model}`)
		.where("e.text_format_version", "=", text_format_version)
		.executeTakeFirst();
}

async function savePdfText(
	tx: Tx,
	document: CandidateDocument,
	request: PdfText,
) {
	const coverage = pdfCoverage(request);
	if (!coverage) fail(422, "invalid_field_value", { fields: ["coverage"] });
	if (request.sha256 !== undefined && request.sha256 !== document.sha256)
		fail(422, "sha256_mismatch");
	const cached = await cachedAttempt(tx, request);
	if (cached) {
		if (!cached.same) fail(409, "target_changed");
		return receipt(tx, document, cached.id, cached.coverage);
	}
	const { pages } = request;
	const status =
		coverage === "no_text" || coverage === "unavailable"
			? coverage
			: "produced";
	const extraction_id = await insertAttempt(tx, request, status, pages, null);
	await tx
		.insertInto("document_extraction_projection")
		.values({
			extraction_id,
			coverage,
			grounded:
				status === "produced"
					? storedEvidence(groundLeaseReadings(pages, leaseReadingsOf(pages)))
					: null,
		})
		.execute();
	const allowed =
		coverage === "complete" && !(await structuredAttempted(tx, request));
	return receipt(tx, document, extraction_id, coverage, pages, allowed);
}

function insertAttempt(
	tx: Tx,
	request: Extraction,
	status: "produced" | "no_text" | "unavailable" | "receipt_only",
	pages: string[],
	readings: Structured["readings"] | null,
) {
	const {
		deal_id,
		document_id,
		method,
		extractor_version,
		model,
		text_format_version,
	} = request;
	return tx
		.insertInto("document_extraction")
		.values({
			deal_id,
			document_id,
			method,
			extractor_version,
			model,
			text_format_version,
			pages,
			status,
			receipt: readings && { readings },
			changed_at: stampedAt,
			extracted_at: sql<string>`clock_timestamp()`,
		})
		.returning("id")
		.executeTakeFirstOrThrow()
		.then(({ id }) => id);
}

// The PDF a structured attempt reads: the pinned current one, or an old worker's only candidate.
async function structuredSource(
	tx: Tx,
	document: CandidateDocument,
	request: Structured,
) {
	const pinned = request.source_id !== undefined;
	if (pinned !== (request.sha256 !== undefined))
		fail(422, "invalid_field_value", {
			fields: [pinned ? "sha256" : "source_id"],
		});
	if (pinned && request.sha256 !== document.sha256)
		fail(422, "sha256_mismatch");
	const candidates = await tx
		.selectFrom("document_extraction as e")
		.leftJoin("document_extraction_projection as p", "p.extraction_id", "e.id")
		.select(["e.id", "e.status", "e.text_format_version", "p.coverage"])
		.where("e.document_id", "=", document.document_id)
		.where("e.deal_id", "=", document.deal_id)
		.where("e.method", "=", "pdf_text")
		.$if(pinned, (query) => query.where("e.id", "=", request.source_id ?? ""))
		.$if(!pinned, (query) =>
			query.where("e.text_format_version", "=", request.text_format_version),
		)
		.limit(2)
		.execute();
	const [source] = candidates;
	const current = (await engineSelection(tx, document))?.extraction_id;
	if (pinned) {
		if (!source) fail(404, "not_found");
		if (source.id !== current) fail(409, "target_changed");
		if (source.status !== "produced") fail(409, "pdf_text_missing");
		if (source.text_format_version !== request.text_format_version)
			fail(409, "target_changed");
		if (source.coverage !== "complete") fail(409, "pdf_text_missing");
	} else if (
		candidates.length !== 1 ||
		!source ||
		source.id !== current ||
		source.status !== "produced" ||
		(source.coverage !== "complete" && source.coverage !== "unknown")
	)
		fail(409, "pdf_text_missing");
	return source;
}

async function saveStructured(
	tx: Tx,
	document: CandidateDocument,
	request: Structured,
) {
	const source = await structuredSource(tx, document, request);
	const cached = await cachedAttempt(tx, request);
	if (cached) {
		if (!cached.same || (cached.source_id && cached.source_id !== source.id))
			fail(409, "target_changed");
		return receipt(tx, document, cached.id, source.coverage);
	}
	if (await structuredAttempted(tx, request)) fail(409, "extraction_attempted");
	const { pages } = await tx
		.selectFrom("document_extraction")
		.select("pages")
		.where("id", "=", source.id)
		.executeTakeFirstOrThrow();
	const extraction_id = await insertAttempt(
		tx,
		request,
		"receipt_only",
		[],
		request.readings,
	);
	await tx
		.insertInto("document_extraction_projection")
		.values({
			extraction_id,
			source_id: source.id,
			grounded: storedEvidence(groundLeaseReadings(pages, request.readings)),
		})
		.execute();
	return receipt(tx, document, extraction_id, source.coverage, pages);
}

async function requireCapturePartner(tx: Tx) {
	const partner = await tx
		.selectFrom("app_user")
		.select("id")
		.where("id", "=", ACTING_USER)
		.where("is_account_partner", "=", true)
		.executeTakeFirst();
	if (!partner) fail(404, "not_found");
}

async function saveExtraction(tx: Tx, request: Extraction) {
	await requireCapturePartner(tx);
	const document = await lockDocument(tx, request, true, "not_found");
	const result = await (request.method === "pdf_text"
		? savePdfText(tx, document, request)
		: saveStructured(tx, document, request));
	if (
		!result.existing &&
		(result.candidate.document_type === "lease" ||
			versionsExistingLease(result.candidate.document_type))
	)
		await seedInboundMail(tx, document.deal_id, document);
	if (!result.existing && result.candidate.document_type === "loi") {
		const read = await inboundDocument(tx, document);
		if (read?.target.status === "resolved") {
			const pdf = await tx
				.selectFrom("document_extraction")
				.select("pages")
				.where("id", "=", read.extraction_id)
				.executeTakeFirst();
			if (pdf?.pages)
				await reviewReplacementOffer(
					tx,
					document.deal_id,
					read.target.property_id,
					read.candidate,
					pdf.pages,
				);
		}
	}
	return result;
}

async function replayExtraction(
	tx: Tx,
	request: Extraction,
	{ replayed, ...result }: JsonObject,
) {
	if (!replayed) return result;
	await requireCapturePartner(tx);
	const document = await readDocument(tx, request, true);
	if (!document) fail(404, "not_found");
	const extraction_id = z.string().parse(result.extraction_id);
	const coverage =
		request.method === "pdf_text"
			? ((
					await tx
						.selectFrom("document_extraction_projection")
						.select("coverage")
						.where("extraction_id", "=", extraction_id)
						.executeTakeFirst()
				)?.coverage ?? null)
			: (await structuredSource(tx, document, request)).coverage;
	return receipt(tx, document, extraction_id, coverage);
}

export const leaseExtractions = new Hono<NextSaveEnv>().post(
	"/deals/:deal/documents/:document/extractions",
	async (c): Promise<Response> => {
		if (c.get("stamp").job !== "mail_capture")
			return refuse(c, new Refusal(403, "unknown_job"));
		const ids = documentIds(c.req.param("deal"), c.req.param("document"));
		if (ids instanceof Refusal) return refuse(c, ids);
		return answerNextSave(
			c,
			"document_extraction",
			(body) => {
				const parsed = extractionBody.safeParse(body);
				if (!parsed.success) return invalidBody(parsed.error);
				const { data } = parsed;
				if (
					data.method === "pdf_text" &&
					(data.sha256 === undefined) !== (data.coverage === undefined)
				)
					return invalidFields([data.sha256 ? "coverage" : "sha256"]);
				return { ...ids, ...data };
			},
			saveExtraction,
			201,
			undefined,
			undefined,
			replayExtraction,
		);
	},
);

leaseExtractions.get("/document-extractions/pending", async (c) => {
	const stamp = c.get("stamp");
	if (stamp.job !== "mail_capture")
		return refuse(c, new Refusal(403, "unknown_job"));
	const writer = c.env.DATABASE_WRITER;
	if (!writer) return refuse(c, new Refusal(503, "database_unavailable"));
	try {
		const documents = await nextTransaction(
			writer.connectionString,
			"job",
			async (tx) => {
				await stampNextSave(tx, stamp);
				await requireCapturePartner(tx);
				return currentPdfs(tx, true)
					.where(({ not, exists, selectFrom }) =>
						not(
							exists(
								selectFrom("document_extraction as e")
									.select("e.id")
									.whereRef("e.document_id", "=", "document.id"),
							),
						),
					)
					.orderBy("created_at")
					.orderBy("id")
					.limit(25)
					.execute();
			},
		);
		return c.json({ documents });
	} catch (error) {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		return refuse(c, new Refusal(503, "database_unavailable"));
	}
});

export const leaseCandidates = new Hono<DatabaseEnv>().get(
	"/deals/:deal/documents/:document/lease-candidate",
	async (c): Promise<Response> => {
		const ids = documentIds(c.req.param("deal"), c.req.param("document"));
		if (ids instanceof Refusal) return refuse(c, ids);
		return answerNextRead(c, "read-lease-candidate", async (tx) => {
			const document = await readDocument(tx, ids);
			const selection = document && (await partnerSelection(tx, ids));
			if (!document || !selection) return new Refusal(404, "not_found");
			const saved = await currentLease(tx, ids.deal_id, true);
			return {
				document_id: document.document_id,
				...leaseReview(
					projectedCandidate(document, selection),
					await dealProperties(tx, ids.deal_id),
					saved,
				),
				base_version: saved?.version ?? null,
				extraction_id: selection.extraction_id,
				coverage: selection.coverage ?? "unknown",
			};
		});
	},
);

async function saveLease(tx: Tx, request: LeaseSave) {
	const {
		deal_id,
		property_id,
		document_id,
		suite_ids,
		base_version,
		terms,
		options,
	} = request;
	const document = await lockDocument(tx, request, false, "deal_not_found");
	const selection = await engineSelection(tx, document);
	if (
		request.extraction_id !== undefined &&
		request.extraction_id !== selection?.extraction_id
	)
		fail(409, "target_changed");

	const current = await currentLease(tx, deal_id);
	const current_version = current?.version ?? null;
	if (base_version !== current_version)
		fail(409, "version_conflict", { current_version });

	const { candidate } = projectedCandidate(document, selection);
	const supplemental = versionsExistingLease(candidate.document_type);
	const attested = partnerAttested(candidate, request.attested_executed);

	const properties = await dealProperties(tx, deal_id);
	const property = properties.find((row) => row.property_id === property_id);
	if (
		!property ||
		(current && current.property_id !== property_id) ||
		suite_ids.some(
			(id) => !property.suites.some(({ suite_id }) => suite_id === id),
		)
	)
		fail(422, "property_unresolved", {
			choices: properties.map((row) => row.property_id),
		});
	validateLeaseRevision(candidate, current, suite_ids);
	if (!attested) {
		validateLeaseEvidence(
			candidate,
			current,
			property,
			suite_ids,
			terms.commencement_on,
		);
		await verifyCommencement(
			tx,
			document,
			selection,
			confirmedCommencement(current),
			terms.commencement_on,
		);
	}

	const lease_id =
		current?.lease_id ?? (await insertLease(tx, deal_id, property_id));
	const offer_id = property.negotiated?.id ?? null;
	const version = (current_version ?? 0) + 1;
	const { id: lease_version_id } = await tx
		.insertInto("lease_version")
		.values({
			lease_id,
			version,
			offer_id,
			document_id,
			changed_at: stampedAt,
			...(current?.additional_terms ?? property.negotiated?.additional_terms),
			...terms,
		})
		.returning("id")
		.executeTakeFirstOrThrow();

	if (suite_ids.length)
		await tx
			.insertInto("lease_suite")
			.values(
				suite_ids.map((suite_id) => ({
					lease_version_id,
					lease_id,
					property_id,
					suite_id,
					changed_at: stampedAt,
				})),
			)
			.execute();
	const mentioned = new Set(
		[...options, ...candidate.options].map(({ number }) => number),
	);
	const carried = supplemental
		? (current?.options.filter(({ number }) => !mentioned.has(number)) ?? [])
		: [];
	const savedOptions = [...options, ...carried];
	if (savedOptions.length)
		await tx
			.insertInto("lease_option")
			.values(
				savedOptions.map((option) => ({
					...option,
					lease_version_id,
					changed_at: stampedAt,
				})),
			)
			.execute();

	await sql`select propose_critical_dates(id) from deal
		where id = ${deal_id}::uuid or renews_lease_id = ${lease_id}::uuid`.execute(
		tx,
	);
	const proposed = await tx
		.selectFrom("critical_date")
		.select(["kind", sql<string>`due_on::text`.as("due_on")])
		.where("lease_version_id", "=", lease_version_id)
		.where("deal_id", "=", deal_id)
		.where("status", "=", "proposed")
		.orderBy("due_on")
		.orderBy("kind")
		.orderBy("option_number")
		.execute();
	return { ok: true, lease_id, lease_version_id, version, proposed };
}

async function verifyCommencement(
	tx: Tx,
	document: CandidateDocument,
	selection: Awaited<ReturnType<typeof engineSelection>>,
	confirmed: string | null,
	requested: string,
) {
	if (confirmed && requested !== confirmed && selection?.extraction_id) {
		// Original projections can predate the distinction between a signed date and an estimate.
		const { pages } = await tx
			.selectFrom("document_extraction")
			.select("pages")
			.where("id", "=", selection.extraction_id)
			.executeTakeFirstOrThrow();
		const readings = [
			...leaseReadingsOf(pages),
			...(selection.evidence
				?.slice(1)
				.flatMap((evidence) => evidence.readings) ?? []),
		];
		const verified = leaseCandidateOf({ ...document, pages, readings });
		const commencement = verified.terms.commencement_on;
		if (
			!verified.executed ||
			commencement.status !== "found" ||
			commencement.value !== requested
		)
			fail(422, "invalid_field_value", { fields: ["terms.commencement_on"] });
	}
}

type Candidate = ReturnType<typeof projectedCandidate>["candidate"];
type CurrentLease = Awaited<ReturnType<typeof currentLease>>;

// A partner vouches for what the reader could not confirm, never against what it did.
function partnerAttested(candidate: Candidate, attested_executed?: boolean) {
	const { document_type, executed } = candidate;
	const leaseKind =
		document_type === "lease" || versionsExistingLease(document_type);
	if (leaseKind && executed) return false;
	if (attested_executed) return true;
	fail(422, leaseKind ? "document_not_executed" : "document_not_lease");
}

// Another file versions the same lease only over the same suites.
function validateLeaseRevision(
	candidate: Candidate,
	current: CurrentLease,
	suiteIds: string[],
) {
	const replaces = !!current && current.document_id !== candidate.document_id;
	if (
		(versionsExistingLease(candidate.document_type) || replaces) &&
		!(current && sameSuites(current.suite_ids, suiteIds))
	)
		fail(422, "invalid_field_value", { fields: ["suite_ids"] });
}

function validateLeaseEvidence(
	candidate: Candidate,
	current: CurrentLease,
	property: ReviewProperty,
	suiteIds: string[],
	commencement: string,
) {
	const supplemental = versionsExistingLease(candidate.document_type);
	const suite = candidate.terms.suite_label;
	const premises = candidate.terms.premises_address;
	if (current && current.document_id !== candidate.document_id) {
		const evidenceTarget = leaseTargetOf({
			premises_address: premises.status === "found" ? premises.value : null,
			suite_label: suite.status === "found" ? suite.value : null,
			deal_properties: [property],
		});
		if (
			suite.status === "contradictory" ||
			premises.status === "contradictory" ||
			evidenceTarget.status !== "resolved" ||
			(suite.status === "found" &&
				!sameSuites(evidenceTarget.suite_ids, suiteIds)) ||
			(supplemental && suite.status === "missing" && suiteIds.length > 1)
		)
			fail(422, "invalid_field_value", { fields: ["suite_ids"] });
	}
	const confirmed = confirmedCommencement(current);
	const observed = candidate.terms.commencement_on;
	const estimated = candidate.terms.commencement_estimate_on;
	if (
		commencement !== confirmed &&
		(confirmed || estimated.status !== "missing") &&
		(observed.status !== "found" || observed.value !== commencement)
	)
		fail(422, "invalid_field_value", { fields: ["terms.commencement_on"] });
}

async function insertLease(tx: Tx, deal_id: string, property_id: string) {
	const existing = await tx
		.selectFrom("lease")
		.select(["id", "property_id"])
		.where("deal_id", "=", deal_id)
		.executeTakeFirst();
	if (existing) {
		if (existing.property_id !== property_id)
			fail(422, "property_unresolved", { choices: [existing.property_id] });
		return existing.id;
	}
	const client = tx
		.selectFrom("deal_party")
		.select("party_id")
		.where("deal_id", "=", deal_id)
		.where("role", "=", "client");
	const { id } = await tx
		.insertInto("lease")
		.values({ party_id: client, property_id, deal_id, changed_at: stampedAt })
		.returning("id")
		.executeTakeFirstOrThrow();
	return id;
}

export const leaseSaves = new Hono<NextSaveEnv>().post(
	"/deals/:deal/leases",
	async (c): Promise<Response> => {
		if (c.get("stamp").user === undefined)
			return refuse(c, new Refusal(403, "unknown_job"));
		const deal = c.req.param("deal");
		if (!isUuid(deal)) return refuse(c, new Refusal(404, "deal_not_found"));
		return answerNextSave(
			c,
			"save_lease",
			(body) => {
				const parsed = leaseBody.safeParse(body);
				return parsed.success
					? { ...parsed.data, deal_id: deal.toLowerCase() }
					: invalidBody(parsed.error);
			},
			saveLease,
			201,
			undefined,
			undefined,
			async (_tx, _request, { replayed: _replayed, ...answer }) => answer,
		);
	},
);

export async function inboundDocument(tx: Tx, ids: DealDocument) {
	const document = await readDocument(tx, ids, true);
	if (!document) return;
	const selection = await engineSelection(tx, document);
	if (!selection?.extraction_id || !selection.evidence) return;
	const projected = projectedCandidate(document, selection);
	const saved = await currentLease(tx, ids.deal_id);
	const review = leaseReview(
		projected,
		await dealProperties(tx, ids.deal_id),
		saved,
	);
	const version =
		saved &&
		(await tx
			.selectFrom("lease_version")
			.select("id")
			.where("lease_id", "=", saved.lease_id)
			.where("version", "=", saved.version)
			.executeTakeFirst());
	return {
		candidate: projected.candidate,
		target: review.target,
		saved,
		base_version_id: version?.id ?? null,
		extraction_id: selection.extraction_id,
		coverage: selection.coverage ?? "unknown",
	};
}
