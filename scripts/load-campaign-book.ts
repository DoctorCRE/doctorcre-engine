import { readFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { AwsClient } from "aws4fetch";
import pg from "pg";
import { z } from "zod";
import { docFileBytes } from "../engine/doc-file-binding.ts";
import { isStoredText } from "../engine/request-shape.ts";
import { sortedHash } from "../engine/save.ts";

const date = z.iso.date().refine((value) => !value.startsWith("0000-"));
const manifest = z.array(
	z
		.strictObject({
			name: z
				.string()
				.refine((name) => isStoredText(name) && name.isWellFormed()),
			format: z.enum(["text", "photo", "photo_set", "document", "video"]),
			file: z
				.string()
				.refine(
					(file) =>
						isStoredText(file) &&
						file.isWellFormed() &&
						!isAbsolute(file) &&
						/\.(html|css)$/i.test(file),
					"Expected a relative HTML or CSS source file",
				),
			introduced_on: date,
			retired_on: date.optional(),
		})
		.refine(
			({ introduced_on, retired_on }) =>
				retired_on === undefined || retired_on >= introduced_on,
			{
				path: ["retired_on"],
				message: "design_template_retired_after_introduced",
			},
		),
);

type Db = Pick<pg.Client, "query">;
type BucketPut = (
	key: string,
	bytes: Buffer,
	metadata: { contentType: string; sha256: string },
) => Promise<unknown>;

async function readCampaignBook(file: string) {
	const entries = manifest.parse(JSON.parse(await readFile(file, "utf8")));
	if (new Set(entries.map(({ name }) => name)).size !== entries.length)
		throw new Error("Duplicate Campaign Book template name");

	return Promise.all(
		entries.map(async (entry) => {
			const bytes = await readFile(resolve(dirname(file), entry.file));
			if (!bytes.length)
				throw new Error(`Empty template source: ${entry.name}`);
			const { sha256, byte_count } = docFileBytes(bytes);
			const contentType = entry.file.toLowerCase().endsWith(".css")
				? "text/css"
				: "text/html";
			const r2Key = `campaign-book/${sortedHash({ name: entry.name, contentType, sha256 })}`;
			return {
				...entry,
				bytes,
				contentType,
				sha256,
				byte_count,
				r2Key,
				fileName: basename(entry.file),
				retired_on: entry.retired_on ?? null,
			};
		}),
	);
}

type CampaignTemplate = Awaited<ReturnType<typeof readCampaignBook>>[number];

async function hasTemplate(db: Db, entry: CampaignTemplate) {
	const {
		rows: [existing],
	} = await db.query<{ matches: boolean }>(
		`select (
			t.format, t.introduced_on, t.retired_on, d.r2_key, d.r2_bucket,
			d.name, d.content_type, d.sha256, d.bytes
		) is not distinct from (
			$2::text, $3::date, $4::date, $5::text, 'post_media',
			$6::text, $7::text, $8::text, $9::bigint
		) as matches
		from next.design_template t
		left join next.document d on d.id = t.document_id
		where t.name = $1`,
		[
			entry.name,
			entry.format,
			entry.introduced_on,
			entry.retired_on,
			entry.r2Key,
			entry.fileName,
			entry.contentType,
			entry.sha256,
			entry.byte_count,
		],
	);
	if (existing && !existing.matches)
		throw new Error(
			`Campaign Book template has different content: ${entry.name}`,
		);
	return existing !== undefined;
}

export async function loadCampaignBook(
	db: Db,
	bucketPut: BucketPut,
	file: string,
) {
	const entries = await readCampaignBook(file);
	await db.query(
		"begin isolation level read committed; set local search_path = next, pg_temp",
	);
	try {
		await db.query(
			"select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '', true)",
		);
		for (const name of entries.map(({ name }) => name).sort()) {
			await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
				`campaign-book:${name}`,
			]);
		}
		const pending = [];
		for (const entry of entries) {
			if (!(await hasTemplate(db, entry))) pending.push(entry);
		}
		for (const entry of pending) {
			// Store the bytes first. A retry can reuse the same object if the database rolls back.
			await bucketPut(entry.r2Key, entry.bytes, {
				contentType: entry.contentType,
				sha256: entry.sha256,
			});
			await db.query(
				`with file as (
					insert into next.document (name, r2_bucket, r2_key, content_type, sha256, bytes)
					values ($1, 'post_media', $2, $3, $4, $5)
					returning id
				)
				insert into next.design_template (name, format, document_id, introduced_on, retired_on, is_approved)
				select $6, $7, id, $8, $9, false from file`,
				[
					entry.fileName,
					entry.r2Key,
					entry.contentType,
					entry.sha256,
					entry.byte_count,
					entry.name,
					entry.format,
					entry.introduced_on,
					entry.retired_on,
				],
			);
		}
		await db.query("commit");
		return pending.map(({ name }) => name);
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}

if (import.meta.main) {
	const file = process.argv[2];
	const {
		DATABASE_URL,
		R2_ACCOUNT_ID,
		R2_ACCESS_KEY_ID,
		R2_SECRET_ACCESS_KEY,
		POST_MEDIA_BUCKET,
	} = process.env;
	if (
		!file ||
		process.argv.length !== 3 ||
		!DATABASE_URL ||
		!R2_ACCOUNT_ID ||
		!R2_ACCESS_KEY_ID ||
		!R2_SECRET_ACCESS_KEY ||
		!POST_MEDIA_BUCKET
	) {
		console.error(
			"Usage: DATABASE_URL=... R2_ACCOUNT_ID=... R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... POST_MEDIA_BUCKET=... node scripts/load-campaign-book.ts <manifest.json>",
		);
		process.exitCode = 2;
	} else {
		const db = new pg.Client({ connectionString: DATABASE_URL });
		try {
			const client = new AwsClient({
				accessKeyId: R2_ACCESS_KEY_ID,
				secretAccessKey: R2_SECRET_ACCESS_KEY,
				service: "s3",
				region: "auto",
			});
			await db.connect();
			const inserted = await loadCampaignBook(
				db,
				async (key, bytes, { contentType, sha256 }) => {
					const url = `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${POST_MEDIA_BUCKET}/${key}`;
					const response = await client.fetch(url, {
						method: "PUT",
						body: bytes,
						headers: {
							"Content-Type": contentType,
							"If-None-Match": "*",
							"x-amz-content-sha256": sha256,
						},
					});
					await response.body?.cancel();
					if (response.ok) return;
					if (response.status !== 412)
						throw new Error(`Template upload failed (${response.status})`);
					const existing = await client.fetch(url);
					if (!existing.ok) {
						await existing.body?.cancel();
						throw new Error(
							`Template verification failed (${existing.status})`,
						);
					}
					const saved = docFileBytes(
						new Uint8Array(await existing.arrayBuffer()),
					);
					if (
						saved.byte_count !== bytes.length ||
						saved.sha256 !== sha256 ||
						existing.headers.get("Content-Type") !== contentType
					) {
						throw new Error(
							"Stored template bytes or media type do not match the import",
						);
					}
				},
				file,
			);
			console.log(JSON.stringify({ inserted }));
		} catch (error) {
			console.error(error instanceof Error ? error.message : error);
			process.exitCode = 1;
		} finally {
			await db.end();
		}
	}
}
