import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import { z } from "zod";
import { answerNextRead, Refusal, refuse } from "../answer.ts";
import { isCalendarDate } from "../calendar-date.ts";
import type { JsonObject } from "../database.d.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { ACTING_USER } from "../next-save.ts";
import type { DatabaseEnv } from "../reader.ts";
import { isStoredText, isUuid } from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import {
	type DealLeaseProperty,
	type FieldValue,
	leaseCandidateFromSources,
	leaseCandidateOf,
	leaseReading,
	leaseReadingsOf,
	leaseTargetOf,
} from "./lease-candidate.ts";

type Tx = Transaction<DB>;
type DealDocument = { deal_id: string; document_id: string };
const stampedAt = sql<string>`default`;
const uuid = z.custom<string>(isUuid).transform((value) => value.toLowerCase());
const storedText = z.custom<string>(isStoredText);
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
};
const structuredReading = leaseReading.extend({
	method: z.literal("structured_extraction"),
});
const structuredReceipt = z.object({ readings: z.array(structuredReading) });
const extractionBody = z.discriminatedUnion("method", [
	z.strictObject({
		...extractor,
		method: z.literal("pdf_text"),
		model: z.null(),
		pages: z
			.array(z.string().refine((page) => !page.includes("\0")))
			.max(1000)
			.refine((pages) => Array.from(pages.join("")).length <= 500000),
	}),
	z.strictObject({
		...extractor,
		method: z.literal("structured_extraction"),
		model: storedText,
		readings: structuredReceipt.shape.readings,
	}),
]);
const leaseBody = z.strictObject({
	idempotency_key: uuid,
	base_version: positiveInteger.nullable(),
	document_id: uuid,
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
type LeaseSave = { deal_id: string } & z.infer<typeof leaseBody>;

function invalidBody(error: z.ZodError) {
	return new Refusal(422, "invalid_field_value", {
		fields: [
			...new Set(
				error.issues.map(({ path }) => path.join(".")).filter(Boolean),
			),
		],
	});
}

function documentIds(deal: string, document: string): Refusal | DealDocument {
	if (!isUuid(deal) || !isUuid(document)) return new Refusal(404, "not_found");
	return { deal_id: deal.toLowerCase(), document_id: document.toLowerCase() };
}

function readDocument(
	tx: Tx,
	{ deal_id, document_id }: DealDocument,
	mailbox = false,
) {
	const document = tx
		.selectFrom("document")
		.select(["id as document_id", "sha256"])
		.where("id", "=", document_id)
		.where("deal_id", "=", deal_id)
		.$narrowType<{ sha256: string }>();
	return (
		mailbox
			? document.where(({ exists, selectFrom }) =>
					exists(
						selectFrom("email_document as ed")
							.innerJoin(
								"email_mailbox as m",
								"m.activity_id",
								"ed.email_activity_id",
							)
							.select("ed.document_id")
							.whereRef("ed.document_id", "=", "document.id")
							.where("m.user_id", "=", ACTING_USER),
					),
				)
			: document
	).executeTakeFirst();
}

function readExtractions(tx: Tx, { deal_id, document_id }: DealDocument) {
	return tx
		.selectFrom("document_extraction")
		.select([
			"id",
			"method",
			"model",
			"extractor_version",
			"text_format_version",
			"status",
			"pages",
			"receipt",
		])
		.where("document_id", "=", document_id)
		.where("deal_id", "=", deal_id)
		.orderBy("extracted_at")
		.orderBy("created_at")
		.orderBy("id")
		.execute();
}

type StoredExtraction = Awaited<ReturnType<typeof readExtractions>>[number];
type CandidateDocument = NonNullable<Awaited<ReturnType<typeof readDocument>>>;

function pdfSource(rows: StoredExtraction[], format: string) {
	return rows.findLast(
		({ method, text_format_version }) =>
			method === "pdf_text" && text_format_version === format,
	);
}

function storedCandidate(
	document: CandidateDocument,
	rows: StoredExtraction[],
) {
	const pagesByFormat = new Map<string, string[]>();
	return leaseCandidateFromSources(
		document,
		rows.flatMap((row) => {
			if (row.method === "pdf_text")
				pagesByFormat.set(row.text_format_version, row.pages);
			if (row.status === "produced")
				return [{ pages: row.pages, readings: leaseReadingsOf(row.pages) }];
			if (
				row.method !== "structured_extraction" ||
				row.status !== "receipt_only"
			)
				return [];
			const receipt = structuredReceipt.safeParse(row.receipt);
			const pages = pagesByFormat.get(row.text_format_version) ?? [];
			return receipt.success
				? [{ pages, readings: receipt.data.readings }]
				: [];
		}),
	);
}

async function dealProperties(
	tx: Tx,
	deal: string,
): Promise<DealLeaseProperty[]> {
	return tx
		.selectFrom("deal_property as dp")
		.innerJoin("property as p", "p.id", "dp.property_id")
		.select(["dp.property_id", "p.address"])
		.select((eb) =>
			jsonArrayFrom(
				eb
					.selectFrom("suite as s")
					.select(["s.id as suite_id", "s.label"])
					.whereRef("s.property_id", "=", "dp.property_id")
					.orderBy("s.id"),
			).as("suites"),
		)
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

function extractionSummary(
	document: CandidateDocument,
	rows: StoredExtraction[],
) {
	const { document_type, executed, savable, problems } = storedCandidate(
		document,
		rows,
	);
	return { document_type, executed, savable, problems };
}

const hasPageText =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: PostgreSQL's extraction status constraint treats these characters as whitespace.
	/[^\u0009-\u000D\u001C-\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/u;

async function saveExtraction(tx: Tx, request: Extraction) {
	const document = await readDocument(tx, request, true);
	if (!document || !(await lockDeal(tx, request.deal_id)))
		fail(404, "not_found");
	const rows = await readExtractions(tx, request);
	const {
		deal_id,
		document_id,
		method,
		extractor_version,
		model,
		text_format_version,
	} = request;
	const cached = rows.find(
		(row) =>
			row.method === method &&
			row.extractor_version === extractor_version &&
			row.model === model &&
			row.text_format_version === text_format_version,
	);
	if (cached)
		return {
			extraction_id: cached.id,
			existing: true,
			candidate: extractionSummary(document, rows),
		};

	if (method === "structured_extraction") {
		const source = pdfSource(rows, text_format_version);
		if (!source) fail(409, "pdf_text_missing");
		if (
			leaseCandidateOf({
				...document,
				pages: source.pages,
				readings: leaseReadingsOf(source.pages),
			}).savable
		)
			fail(409, "parsing_sufficient");
		if (
			rows.some(
				(row) =>
					row.method === method &&
					row.text_format_version === text_format_version,
			)
		)
			fail(409, "extraction_attempted");
	}

	const pages = method === "pdf_text" ? request.pages : [];
	const row = await tx
		.insertInto("document_extraction")
		.values({
			deal_id,
			document_id,
			method,
			extractor_version,
			model,
			text_format_version,
			pages,
			changed_at: stampedAt,
			extracted_at: sql<string>`clock_timestamp()`,
			status:
				method === "structured_extraction"
					? "receipt_only"
					: pages.some((page) => hasPageText.test(page))
						? "produced"
						: "no_text",
			receipt:
				method === "structured_extraction"
					? { readings: request.readings }
					: null,
		})
		.returning([
			"id",
			"method",
			"model",
			"extractor_version",
			"text_format_version",
			"status",
			"pages",
			"receipt",
		])
		.executeTakeFirstOrThrow();
	return {
		extraction_id: row.id,
		existing: false,
		candidate: extractionSummary(document, [...rows, row]),
	};
}

async function replayExtraction(
	tx: Tx,
	request: Extraction,
	{ replayed, ...result }: JsonObject,
) {
	if (!replayed) return result;
	const document = await readDocument(tx, request, true);
	if (!document) fail(404, "not_found");
	const rows = await readExtractions(tx, request);
	return {
		...result,
		existing: true,
		candidate: extractionSummary(document, rows),
	};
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
				return parsed.success
					? { ...ids, ...parsed.data }
					: invalidBody(parsed.error);
			},
			saveExtraction,
			201,
			undefined,
			undefined,
			replayExtraction,
		);
	},
);

const found = (field: FieldValue) =>
	field.status === "found" ? field.value : null;

export const leaseCandidates = new Hono<DatabaseEnv>().get(
	"/deals/:deal/documents/:document/lease-candidate",
	async (c): Promise<Response> => {
		const ids = documentIds(c.req.param("deal"), c.req.param("document"));
		if (ids instanceof Refusal) return refuse(c, ids);
		return answerNextRead(c, "read-lease-candidate", async (tx) => {
			const document = await readDocument(tx, ids);
			if (!document) return new Refusal(404, "not_found");
			const rows = await readExtractions(tx, ids);
			if (!rows.length) return new Refusal(404, "not_found");
			const candidate = storedCandidate(document, rows);
			const target = leaseTargetOf({
				premises_address: found(candidate.terms.premises_address),
				suite_label: found(candidate.terms.suite_label),
				deal_properties: await dealProperties(tx, ids.deal_id),
			});
			return { document_id: document.document_id, candidate, target };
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
	if (!(await lockDeal(tx, deal_id))) fail(404, "deal_not_found");
	const document = await readDocument(tx, request);
	if (!document) fail(404, "not_found");

	const lease = await tx
		.selectFrom("lease as l")
		.leftJoin("current_lease as v", "v.lease_id", "l.id")
		.select(["l.id", "l.property_id", "v.version"])
		.where("l.deal_id", "=", deal_id)
		.executeTakeFirst();
	const current_version = lease?.version ?? null;
	if (base_version !== current_version)
		fail(409, "version_conflict", { current_version });

	const candidate = storedCandidate(
		document,
		await readExtractions(tx, request),
	);
	if (candidate.document_type !== "lease") fail(422, "document_not_lease");
	if (!candidate.executed) fail(422, "document_not_executed");

	const properties = await dealProperties(tx, deal_id);
	const property = properties.find((row) => row.property_id === property_id);
	if (
		!property ||
		(lease && lease.property_id !== property_id) ||
		suite_ids.some(
			(id) => !property.suites.some(({ suite_id }) => suite_id === id),
		)
	)
		fail(422, "property_unresolved", {
			choices: properties.map((row) => row.property_id),
		});

	const offers = await tx
		.selectFrom("offer")
		.select("id")
		.where("deal_id", "=", deal_id)
		.where("property_id", "=", property_id)
		.where("status", "=", "accepted")
		.limit(2)
		.execute();
	const offer_id = offers.length === 1 ? offers[0]?.id : null;
	const lease_id = lease?.id ?? (await insertLease(tx, deal_id, property_id));
	const version = (current_version ?? 0) + 1;
	const { id: lease_version_id } = await tx
		.insertInto("lease_version")
		.values({
			lease_id,
			version,
			offer_id,
			document_id,
			changed_at: stampedAt,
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
	if (options.length)
		await tx
			.insertInto("lease_option")
			.values(
				options.map((option) => ({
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

async function insertLease(tx: Tx, deal_id: string, property_id: string) {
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
