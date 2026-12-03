import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { AwsClient } from "aws4fetch";
import pg from "pg";
import { z } from "zod";
import { docFileBytes } from "../engine/doc-file-binding.ts";
import {
	documentTemplateSchemaSpec,
	isCompleteWordDocument,
	templateMime,
} from "../engine/doc-file-templates.ts";
import { isCompleteWorkbook } from "../engine/doc-workbook.ts";

const key = z.string().regex(/^[a-z][a-z0-9_]*$/);
const manifest = z.array(
	z.strictObject({
		key,
		name: z
			.string()
			.min(1)
			.refine((name) => name === name.trim()),
		file_name: z
			.string()
			.regex(/^[^/\\]+\.(docx|xlsx)$/)
			.refine((name) => !name.includes("\0") && name.isWellFormed()),
		role: z.enum([
			"loi",
			"rfp",
			"comparison_grid",
			"financial_model",
			"checklist",
			"clause_library",
			"letter",
			"agreement",
			"intake",
			"other",
		]),
		phase: z
			.enum([
				"pending",
				"research",
				"site_selection",
				"negotiation",
				"legal",
				"due_diligence",
				"closing",
				"closed",
			])
			.optional(),
		deal_kind: key.optional(),
		todo_key: key.optional(),
		schema_spec: z
			.record(z.string(), z.json())
			.refine(
				(spec) => documentTemplateSchemaSpec.safeParse(spec).success,
				"Invalid document template schema",
			)
			.optional(),
		retired_on: z.iso.date().optional(),
	}),
);

type BucketPut = (
	key: string,
	bytes: Buffer,
	metadata: { contentType: string; sha256: string },
) => Promise<unknown>;

export async function loadDocumentTemplates(
	db: Pick<pg.Client, "query">,
	bucketPut: BucketPut,
	folder: string,
) {
	const entries = manifest.parse(
		JSON.parse(await readFile(join(folder, "manifest.json"), "utf8")),
	);
	const keys = new Set<string>();
	const uploads = new Map<
		string,
		{ bytes: Buffer; contentType: string; sha256: string }
	>();
	const rows = [];
	for (const entry of entries) {
		if (keys.has(entry.key))
			throw new Error(`Duplicate template key: ${entry.key}`);
		keys.add(entry.key);
		const bytes = await readFile(join(folder, entry.file_name));
		const format = entry.file_name.endsWith(".docx") ? "docx" : "xlsx";
		const valid =
			format === "docx" ? isCompleteWordDocument : isCompleteWorkbook;
		if (!(await valid(bytes)))
			throw new Error(`Invalid ${format} template: ${entry.key}`);
		const { sha256, byte_count } = docFileBytes(bytes);
		const r2_key = `company-templates/${sha256}`;
		uploads.set(r2_key, { bytes, contentType: templateMime[format], sha256 });
		rows.push({
			...entry,
			format,
			sha256,
			r2_key,
			bytes: byte_count,
			schema_spec: entry.schema_spec ?? {},
		});
	}
	if (!rows.length) return { changed: [] };
	for (const [key, { bytes, ...metadata }] of uploads)
		await bucketPut(key, bytes, metadata);
	await db.query("begin");
	try {
		await db.query(
			"select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '', true)",
		);
		const { rows: changed } = await db.query<{ key: string }>(
			`
			insert into next.company_document_template as t
				(key, name, file_name, format, role, r2_key, sha256, bytes, phase, deal_kind, todo_key, schema_spec, retired_on)
			select key, name, file_name, format, role, r2_key, sha256, bytes, phase, deal_kind, todo_key, schema_spec, retired_on
			from jsonb_to_recordset($1::jsonb) as entry(
				key text, name text, file_name text, format text, role text, r2_key text, sha256 text, bytes int,
				phase text, deal_kind text, todo_key text, schema_spec jsonb, retired_on date
			)
			order by key
			on conflict (key) do update set
				(name, file_name, format, role, r2_key, sha256, bytes, phase, deal_kind, todo_key, schema_spec, retired_on) =
				(excluded.name, excluded.file_name, excluded.format, excluded.role, excluded.r2_key, excluded.sha256,
					excluded.bytes, excluded.phase, excluded.deal_kind, excluded.todo_key, excluded.schema_spec, excluded.retired_on)
			where (t.name, t.file_name, t.format, t.role, t.r2_key, t.sha256, t.bytes, t.phase, t.deal_kind, t.todo_key, t.schema_spec, t.retired_on)
				is distinct from
				(excluded.name, excluded.file_name, excluded.format, excluded.role, excluded.r2_key, excluded.sha256,
					excluded.bytes, excluded.phase, excluded.deal_kind, excluded.todo_key, excluded.schema_spec, excluded.retired_on)
			returning key
		`,
			[JSON.stringify(rows)],
		);
		await db.query("commit");
		return { changed: changed.map(({ key }) => key) };
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	const folder = process.argv[2];
	const {
		DATABASE_URL,
		R2_ACCOUNT_ID,
		R2_ACCESS_KEY_ID,
		R2_SECRET_ACCESS_KEY,
		R2_BUCKET,
	} = process.env;
	if (
		!folder ||
		process.argv.length !== 3 ||
		!DATABASE_URL ||
		!R2_ACCOUNT_ID ||
		!R2_ACCESS_KEY_ID ||
		!R2_SECRET_ACCESS_KEY ||
		!R2_BUCKET
	) {
		console.error(
			"Usage: DATABASE_URL=... R2_ACCOUNT_ID=... R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... R2_BUCKET=... node scripts/load-document-templates.ts <folder>",
		);
		process.exitCode = 2;
	} else {
		const db = new pg.Client({
			connectionString: DATABASE_URL,
			options: "-c search_path=next,pg_temp",
		});
		try {
			const client = new AwsClient({
				accessKeyId: R2_ACCESS_KEY_ID,
				secretAccessKey: R2_SECRET_ACCESS_KEY,
				service: "s3",
				region: "auto",
			});
			await db.connect();
			const { changed } = await loadDocumentTemplates(
				db,
				async (key, bytes, { contentType, sha256 }) => {
					const url = `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${R2_BUCKET}/${key}`;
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
					const digest = docFileBytes(
						new Uint8Array(await existing.arrayBuffer()),
					);
					if (digest.byte_count !== bytes.length || digest.sha256 !== sha256)
						throw new Error("Stored template bytes do not match the import");
				},
				folder,
			);
			console.log(`Changed ${changed.length} document templates`);
		} catch (error) {
			console.error(
				error instanceof Error
					? error.message
					: "Document template load failed",
			);
			process.exitCode = 1;
		} finally {
			await db.end();
		}
	}
}
