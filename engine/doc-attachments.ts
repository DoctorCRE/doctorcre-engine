import { createHash } from "node:crypto";
import { sql, type Transaction } from "kysely";
import { Refusal } from "./answer.ts";
import type { DocSkillBindings } from "./doc-skill-results.ts";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER } from "./next-save.ts";
import { SaveRefusal } from "./save.ts";

const maxFileBytes = 5_000_000;
export const questionUploadLimit = maxFileBytes + 65_536;
const lifetime = 60 * 60 * 1000;
const prefix = "doc-questions/";
const types = {
	"application/pdf": [0x25, 0x50, 0x44, 0x46, 0x2d],
	"image/jpeg": [0xff, 0xd8, 0xff],
	"image/png": [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
	"image/webp": [0x52, 0x49, 0x46, 0x46],
} as const;

const sha256 = (data: Uint8Array) =>
	createHash("sha256").update(data).digest("hex");

function matches(data: Uint8Array, type: string) {
	const match = Object.entries(types).find(([mime]) => mime === type);
	if (!match) return false;
	const [, magic] = match;
	return (
		magic.every((byte, i) => data[i] === byte) &&
		(type !== "image/webp" ||
			Buffer.from(data.subarray(8, 12)).toString() === "WEBP")
	);
}

const unsupported = () => new SaveRefusal(new Refusal(422, "unsupported_file"));

export async function parseQuestionFiles(form: FormData) {
	const files = form.getAll("files");
	if (!files.length || files.length > 4) throw unsupported();

	let totalBytes = 0;
	return Promise.all(
		files.map(async (file) => {
			if (typeof file === "string") throw unsupported();
			const { name, type: content_type, size: bytes } = file;
			totalBytes += bytes;
			if (totalBytes > maxFileBytes)
				throw new SaveRefusal(new Refusal(422, "too_large"));
			if (
				!name.trim() ||
				!name.isWellFormed() ||
				[...name].length > 255 ||
				[...name].some((character) => character < " " || character === "\x7f")
			)
				throw unsupported();
			const data = new Uint8Array(await file.arrayBuffer());
			if (!matches(data, content_type)) throw unsupported();
			return {
				data,
				metadata: { name, content_type, bytes, sha256: sha256(data) },
			};
		}),
	);
}

type QuestionFiles = Awaited<ReturnType<typeof parseQuestionFiles>>;
type Bucket = NonNullable<DocSkillBindings["DEAL_DOCUMENTS"]>;
type CleanupBucket = Pick<R2Bucket, "list" | "delete">;
type Metadata = Omit<QuestionFiles[number]["metadata"], "sha256"> & {
	id: string;
};
type QuestionFile = Metadata & { r2_key: string; sha256: string };
export type StagedQuestionFiles = {
	expires_at: string;
	files: (QuestionFiles[number]["metadata"] & { id: string; r2_key: string })[];
	filed: boolean;
};
const fields = sql`id, name, content_type, bytes`;

// Uploads before the turn's transaction opens; objects stay only if run files them and commits.
export async function withStagedQuestionFiles<T>(
	bucket: Bucket,
	files: QuestionFiles,
	run: (staged: StagedQuestionFiles) => Promise<T>,
) {
	const expires = Date.now() + lifetime;
	const staged: StagedQuestionFiles = {
		expires_at: new Date(expires).toISOString(),
		files: [],
		filed: false,
	};
	let keep = false;
	try {
		for (const { data, metadata } of files) {
			const id = crypto.randomUUID();
			const r2_key = `${prefix}${expires}/${id}`;
			const stored = await bucket.put(r2_key, data, {
				httpMetadata: { contentType: metadata.content_type },
				onlyIf: { etagDoesNotMatch: "*" },
				sha256: metadata.sha256,
			});
			if (!stored) throw new Error("Doc question file key already exists");
			staged.files.push({ ...metadata, id, r2_key });
		}
		const result = await run(staged);
		keep = staged.filed;
		return result;
	} finally {
		if (!keep && staged.files.length)
			await bucket.delete(staged.files.map(({ r2_key }) => r2_key));
	}
}

export async function fileQuestionFiles(
	tx: Transaction<DB>,
	turn: string,
	staged: StagedQuestionFiles,
) {
	await tx
		.insertInto("doc_turn_attachment")
		.values(
			staged.files.map((file, i) => ({
				...file,
				owner_user_id: ACTING_USER,
				turn_id: turn,
				position: i + 1,
				expires_at: staged.expires_at,
			})),
		)
		.execute();
	staged.filed = true;
}

export async function claimedQuestionFiles(
	tx: Transaction<DB>,
	turn: string,
	claim: string,
) {
	await sql`select set_config('engine.doc_attachment_claim', ${claim}, true)`.execute(
		tx,
	);
	const { rows } = await sql<Metadata>`
		select ${fields} from doc_turn_attachment where turn_id = ${turn} order by position
	`.execute(tx);
	return rows;
}

export async function findQuestionFile(
	tx: Transaction<DB>,
	claim: string,
	attachment: string,
) {
	const {
		rows: [turn],
	} = await sql<{ id: string }>`
		select id from doc_turn
		where owner_user_id = ${ACTING_USER} and claim_id = ${claim}
			and state = 'working' and has_question_files
			and claim_state @> '{"prompt_released":true}'::jsonb
		for update
	`.execute(tx);
	if (!turn) return null;
	await sql`select set_config('engine.doc_attachment_claim', ${claim}, true)`.execute(
		tx,
	);
	const {
		rows: [file],
	} = await sql<QuestionFile>`
		select ${fields}, r2_key, sha256 from doc_turn_attachment where id = ${attachment} and turn_id = ${turn.id}
	`.execute(tx);
	return file ?? null;
}

export async function readQuestionFile(bucket: Bucket, file: QuestionFile) {
	const stored = await bucket.get(file.r2_key);
	if (!stored) return null;
	const data = await new Response(stored.body).arrayBuffer();
	if (
		data.byteLength !== file.bytes ||
		sha256(new Uint8Array(data)) !== file.sha256
	)
		return null;
	return { data, name: file.name, content_type: file.content_type };
}

export async function cleanQuestionFiles(
	bucket?: CleanupBucket,
	now = Date.now(),
) {
	if (!bucket) return;
	const { objects } = await bucket.list({ prefix });
	const expired = objects.filter(({ key }) => {
		const expires = /^doc-questions\/(\d+)\//.exec(key)?.[1];
		return expires !== undefined && Number(expires) <= now;
	});
	if (expired.length) await bucket.delete(expired.map(({ key }) => key));
}
