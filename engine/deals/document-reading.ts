import { sql, type Transaction } from "kysely";
import { failureKind } from "../failure.ts";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { stampNextSave } from "../next-save.ts";
import {
	type DocumentBucket,
	readStoredDocumentBytes,
} from "./document-files.ts";

// Workers AI converts these without a model; images and embedded images would run paid vision models.
// Each maps to the extension the converter is given, so a stale file name never picks its format.
const READABLE_TYPES = {
	"application/pdf": "pdf",
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document":
		"docx",
	"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
	"application/vnd.ms-excel.sheet.macroenabled.12": "xlsm",
	"application/vnd.ms-excel.sheet.binary.macroenabled.12": "xlsb",
	"application/vnd.ms-excel": "xls",
	"application/vnd.oasis.opendocument.text": "odt",
	"application/vnd.oasis.opendocument.spreadsheet": "ods",
	"text/csv": "csv",
	"text/html": "html",
	"application/xml": "xml",
} as const;
type ReadableType = keyof typeof READABLE_TYPES;
// Imported rows can carry a document type for an image, so the name, stored object and bytes are checked too.
const IMAGE_NAME =
	/\.(?:png|jpe?g|webp|gif|svg|bmp|tiff?|heic|heif|avif|ico)$/i;
const IMAGE_BYTES =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: image signatures are binary.
	/^(?:\x89PNG\r\n\x1A\n|\xFF\xD8\xFF|GIF8[79]a|RIFF[\s\S]{4}WEBP|BM[\s\S]{4}\0{4}|II\*\0|MM\0\*|\0\0\x01\0)/;
const IMAGE_BRANDS = new Set([
	"heic",
	"heix",
	"hevc",
	"hevx",
	"mif1",
	"msf1",
	"avif",
	"avis",
	"heif",
]);
const XML_PROLOG = [
	["<?", "?>"],
	["<!--", "-->"],
	["<!", ">"],
] as const;
const CONVERSION = {
	conversionOptions: {
		pdf: { metadata: false, images: { convert: false } },
		docx: { images: { convert: false } },
		html: { images: { convert: false, convertOGImage: false } },
	},
};
const MAX_BYTES = 20_000_000;
const MAX_TEXT = 500_000;
const BATCH = 10;
export const ENGINE_READER = {
	method: "markdown",
	extractor_version: "workers-ai-tomarkdown/1",
	text_format_version: "markdown/1",
} as const;

export const hasPageText =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: PostgreSQL's extraction status constraint treats these characters as whitespace.
	/[^\u0009-\u000D\u001C-\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/u;

type Conversion =
	| { format: "markdown" | "text"; data: string }
	| { format: "error"; error: string };
export type DocumentConverter = {
	toMarkdown(
		file: { name: string; blob: Blob },
		options: typeof CONVERSION,
	): Promise<Conversion>;
};
type ReadingEnv = {
	AI: DocumentConverter;
	DEAL_DOCUMENTS: DocumentBucket;
	writer: string;
};
type Reading =
	| { status: "produced"; pages: [string] }
	| { status: "no_text" | "unavailable"; pages: [] };

function unreadFiles(tx: Transaction<DB>) {
	return tx
		.selectFrom("document as d")
		.select([
			"d.id as document_id",
			"d.deal_id",
			"d.name",
			sql<ReadableType>`lower(d.content_type)`.as("content_type"),
			"d.r2_key",
			sql<number>`d.bytes::float8`.as("bytes"),
		])
		.where("d.deal_id", "is not", null)
		.where("d.r2_bucket", "=", "deal_documents")
		.where(sql`lower(d.content_type)`, "in", Object.keys(READABLE_TYPES))
		.where("d.bytes", "<=", String(MAX_BYTES))
		.where(({ not, exists, selectFrom }) =>
			not(
				exists(
					selectFrom("document as successor")
						.select("successor.id")
						.whereRef("successor.supersedes_id", "=", "d.id"),
				),
			),
		)
		.where(({ not, exists, selectFrom }) =>
			not(
				exists(
					selectFrom("document_extraction as e")
						.select("e.id")
						.whereRef("e.document_id", "=", "d.id"),
				),
			),
		)
		.$narrowType<{ deal_id: string }>();
}
type UnreadFile = Awaited<
	ReturnType<ReturnType<typeof unreadFiles>["executeTakeFirstOrThrow"]>
>;

function boundedText(data: string) {
	const text = data.replaceAll("\0", "");
	if (text.length <= MAX_TEXT) return text;
	const split = /[\uD800-\uDBFF]/.test(text.charAt(MAX_TEXT - 1));
	return text.slice(0, split ? MAX_TEXT - 1 : MAX_TEXT);
}

function readingOf(conversion: Conversion): Reading {
	if (conversion.format === "error")
		return { status: "unavailable", pages: [] };
	const text = boundedText(conversion.data);
	return hasPageText.test(text)
		? { status: "produced", pages: [text] }
		: { status: "no_text", pages: [] };
}

// A text file's first four bytes read as a box size far past its head.
function hasImageTypeBox(head: Uint8Array, signature: string) {
	return (
		signature.slice(4, 8) === "ftyp" &&
		IMAGE_BRANDS.has(signature.slice(8, 12)) &&
		new DataView(head.buffer, head.byteOffset).getUint32(0) <= head.length
	);
}

function encodingOf([first, second]: Uint8Array) {
	if (first === 0xff && second === 0xfe) return "utf-16le";
	if (first === 0xfe && second === 0xff) return "utf-16be";
	return "utf-8";
}

function startsWithSvg(text: string) {
	let at = 0;
	for (;;) {
		while (/\s/.test(text.charAt(at))) at += 1;
		const tag = XML_PROLOG.find(([open]) => text.startsWith(open, at));
		if (!tag) return /^<svg[\s/>]/i.test(text.slice(at, at + 5));
		const end = text.indexOf(tag[1], at + tag[0].length);
		if (end < 0) return false;
		at = end + tag[1].length;
	}
}

function isImage(
	name: string,
	objectType: string | undefined,
	bytes: Uint8Array,
) {
	const head = bytes.subarray(0, 1024);
	const signature = String.fromCharCode(...head.subarray(0, 16));
	return (
		IMAGE_NAME.test(name) ||
		/^image\//i.test(objectType ?? "") ||
		IMAGE_BYTES.test(signature) ||
		hasImageTypeBox(head, signature) ||
		startsWithSvg(new TextDecoder(encodingOf(head)).decode(head))
	);
}

async function convert(env: ReadingEnv, file: UnreadFile): Promise<Reading> {
	const stored = await readStoredDocumentBytes(
		{ DEAL_DOCUMENTS: env.DEAL_DOCUMENTS },
		{ ...file, r2_bucket: "deal_documents", byte_size: file.bytes },
		MAX_BYTES,
	);
	if (stored.status === "missing") return { status: "unavailable", pages: [] };
	if (stored.status !== "ok") throw new Error(`Stored file ${stored.status}`);
	if (isImage(file.name, stored.object_type, stored.bytes))
		return { status: "unavailable", pages: [] };
	const name = `${file.name.replace(/\.[^.]*$/, "")}.${READABLE_TYPES[file.content_type]}`;
	const blob = new Blob([stored.bytes], { type: file.content_type });
	return readingOf(await env.AI.toMarkdown({ name, blob }, CONVERSION));
}

async function readFile(env: ReadingEnv, file: UnreadFile) {
	const reading = await convert(env, file);
	await nextTransaction(env.writer, "save", async (tx) => {
		await stampNextSave(tx, { job: "mail_capture" });
		await tx
			.insertInto("document_extraction")
			.values({
				document_id: file.document_id,
				deal_id: file.deal_id,
				...ENGINE_READER,
				...reading,
				model: null,
				changed_at: sql<string>`default`,
				extracted_at: sql<string>`clock_timestamp()`,
			})
			.onConflict((conflict) => conflict.doNothing())
			.execute();
	});
}

async function readFiledDocument(env: ReadingEnv, documentId: string) {
	const file = await nextTransaction(env.writer, "job", (tx) =>
		unreadFiles(tx).where("d.id", "=", documentId).executeTakeFirst(),
	);
	if (file) await readFile(env, file);
}

export type FilingReadBindings = {
	AI?: DocumentConverter;
	DEAL_DOCUMENTS?: DocumentBucket;
	DATABASE_WRITER?: { connectionString: string };
};

// Call only after the filing commits; a slow or failed read never holds up or fails the filing.
export function readAfterFiling(
	later: ((work: Promise<unknown>) => void) | undefined,
	{ AI, DEAL_DOCUMENTS, DATABASE_WRITER }: FilingReadBindings,
	documentId: string | null | undefined,
) {
	if (!later || !documentId || !AI || !DEAL_DOCUMENTS || !DATABASE_WRITER)
		return;
	later(
		readFiledDocument(
			{ AI, DEAL_DOCUMENTS, writer: DATABASE_WRITER.connectionString },
			documentId,
		).catch((error: unknown) =>
			console.warn("Document reading failed:", failureKind(error)),
		),
	);
}

// One file's failure leaves it unread for the next tick without holding back the rest.
export async function readUnreadDocuments(env: ReadingEnv) {
	const files = await nextTransaction(env.writer, "job", (tx) =>
		unreadFiles(tx)
			.orderBy("d.created_at", "desc")
			.orderBy("d.id")
			.limit(BATCH)
			.execute(),
	);
	const failures: unknown[] = [];
	for (const file of files)
		await readFile(env, file).catch((error: unknown) => failures.push(error));
	if (failures.length) throw failures[0];
}
