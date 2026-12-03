import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import pg from "pg";
import {
	parseTemplateFiles,
	TemplateFileError,
} from "../engine/email-templates/template.ts";

type Loaded = ReturnType<typeof parseTemplateFiles>;

async function readFolder(folder: string) {
	const names = (await readdir(folder)).filter((name) =>
		name.endsWith(".emltpl"),
	);
	if (!names.length) throw new TemplateFileError("No .emltpl files found");
	const templates = await Promise.all(
		names.toSorted().map(async (name) => {
			const [emltpl, annotated] = await Promise.all([
				readFile(join(folder, name), "utf8"),
				readFile(
					join(folder, `${basename(name, ".emltpl")}.txt`),
					"utf8",
				).catch(() => {
					throw new TemplateFileError(
						`${name} has no annotated .txt beside it`,
					);
				}),
			]);
			try {
				return parseTemplateFiles({ name, emltpl, annotated });
			} catch (error) {
				if (error instanceof TemplateFileError)
					throw new TemplateFileError(`${name}: ${error.message}`);
				throw error;
			}
		}),
	);
	const seen = new Map<string, string>();
	for (const template of templates) {
		const { property_type, financing, space, tone } = template.variant;
		const identity = JSON.stringify([
			template.key,
			property_type,
			financing,
			space,
			tone,
		]);
		const earlier = seen.get(identity);
		if (earlier)
			throw new TemplateFileError(
				`Duplicate variant for ${template.key} in ${earlier} and ${template.source_file}`,
			);
		seen.set(identity, template.source_file);
	}
	return templates;
}

const columns = (part: Loaded["parts"][number]) => ({
	field: part.field,
	kind: part.kind,
	text: part.kind === "text" ? part.text : null,
	label: part.kind === "fill" ? part.label : null,
	fills_from: part.kind === "fill" ? part.fills_from : null,
	options: part.kind === "choose" ? part.options : null,
});

// Returns whether the variant's stored rows changed.
async function upsert(db: pg.ClientBase, template: Loaded) {
	const { property_type, financing, space, tone } = template.variant;
	const {
		rows: [variant],
	} = await db.query<{ id: string; source_file: string }>(
		`insert into email_template_variant (template_key, property_type, financing, space, tone, source_file)
		values ($1, $2, $3, $4, $5, $6)
		on conflict on constraint email_template_variant_once
		do update set source_file = excluded.source_file
			where email_template_variant.source_file is distinct from excluded.source_file
		returning id, source_file`,
		[template.key, property_type, financing, space, tone, template.source_file],
	);
	const id =
		variant?.id ??
		(
			await db.query<{ id: string }>(
				`select id from email_template_variant where template_key = $1
				and (property_type, financing, space, tone) is not distinct from ($2, $3, $4, $5)`,
				[template.key, property_type, financing, space, tone],
			)
		).rows[0]?.id;
	const wanted = template.parts.map(columns);
	const { rows: stored } = await db.query(
		`select field, kind, text, label, fills_from, options from email_template_part
		where variant_id = $1 order by field desc, position`,
		[id],
	);
	if (variant === undefined && isDeepStrictEqual(stored, wanted)) return false;
	await db.query("delete from email_template_part where variant_id = $1", [id]);
	await db.query(
		`insert into email_template_part (variant_id, field, position, kind, text, label, fills_from, options)
		select $1, p.field, p.position - 1, p.kind, p.text, p.label, p.fills_from, p.options
		from rows from (jsonb_to_recordset($2::jsonb) as (field text, kind text, text text, label text,
			fills_from text, options text[])) with ordinality as p(field, kind, text, label, fills_from, options, position)`,
		[id, JSON.stringify(wanted)],
	);
	return true;
}

export async function loadEmailTemplates(
	connectionString: string,
	folder: string,
) {
	const templates = await readFolder(folder);
	const db = new pg.Client({
		connectionString,
		options: "-c search_path=next",
	});
	await db.connect();
	try {
		await db.query("begin");
		const changed: string[] = [];
		for (const template of templates)
			if (await upsert(db, template)) changed.push(template.source_file);
		await db.query("commit");
		return {
			changed,
			unsourced: templates.flatMap((template) =>
				template.parts.flatMap((part) =>
					part.kind === "fill" && part.fills_from === null
						? [`${template.source_file}: ${part.label}`]
						: [],
				),
			),
		};
	} catch (error) {
		await db.query("rollback");
		throw error;
	} finally {
		await db.end();
	}
}

if (
	process.argv[1] &&
	import.meta.url === new URL(process.argv[1], `file://${process.cwd()}/`).href
) {
	const folder = process.argv[2];
	const connectionString = process.env.DATABASE_URL;
	if (!folder || !connectionString || process.argv.length > 3) {
		console.error(
			"Usage: DATABASE_URL=... node scripts/load-email-templates.ts <folder>",
		);
		process.exit(2);
	}
	try {
		const { changed, unsourced } = await loadEmailTemplates(
			connectionString,
			folder,
		);
		console.log(
			`changed ${changed.length}${changed.map((name) => `\n  ${name}`).join("")}`,
		);
		if (unsourced.length)
			console.log(
				`left for the partner ${unsourced.length}${unsourced.map((slot) => `\n  ${slot}`).join("")}`,
			);
	} catch (error) {
		console.error(error instanceof TemplateFileError ? error.message : error);
		process.exitCode = 1;
	}
}
