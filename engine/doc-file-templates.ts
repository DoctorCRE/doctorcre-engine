import { posix } from "node:path";
import { sql, type Transaction } from "kysely";
import type { SaxesTagNS } from "saxes";
import { z } from "zod";
import {
	type Assumptions,
	compareOptions,
	comparisonCellValues,
	type FiledTerms,
} from "../shared/option-comparison.ts";
import { docFileBytes } from "./doc-file-binding.ts";
import type { DocSkillBindings, SkillArtifact } from "./doc-skill-results.ts";
import {
	editXml,
	escapeXml,
	openXmlPackage,
	openXmlPart,
	packOpenXml,
	partName,
	populateWorkbook,
	scanOpenXml,
	type TemplateValue,
	type XmlEdit,
	type XmlSpan,
	xmlText,
} from "./doc-workbook.ts";
import { type DealFacts, fillTemplate } from "./email-templates/template.ts";
import {
	dealKnowledgeTraits,
	matchingKnowledgeTraits,
} from "./knowledge/market.ts";
import type { DB } from "./next-database.d.ts";
import { isStoredText } from "./request-shape.ts";
import { sortedHash } from "./save.ts";
import { isUuid } from "./uuid.ts";

const wordPart = "word/document.xml";
const wordNamespace =
	"http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const strictWordNamespace = "http://purl.oclc.org/ooxml/wordprocessingml/main";
const contentTypesNamespace =
	"http://schemas.openxmlformats.org/package/2006/content-types";
const relationshipsNamespace =
	"http://schemas.openxmlformats.org/package/2006/relationships";
const officeDocumentRelationship = new Set([
	"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument",
	"http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument",
]);

const isWord = (tag: SaxesTagNS) =>
	tag.uri === wordNamespace || tag.uri === strictWordNamespace;
const wordParts = /^word\/(?:document|header[^/]*|footer[^/]*)\.xml$/;
const invalidWord = (): never => {
	throw new Error("Invalid Word package");
};

async function readWordPackage(bytes: Buffer) {
	const parts = openXmlPackage(bytes);
	if (
		!parts?.has(wordPart) ||
		!parts.has("[Content_Types].xml") ||
		!parts.has("_rels/.rels")
	)
		return invalidWord();

	const contentTypes = new Map<string, string>();
	const defaultTypes = new Map<string, string>();
	const contentType = (name: string) =>
		contentTypes.get(name) ??
		defaultTypes.get(posix.extname(name).slice(1).toLowerCase());
	const editable = new Map<string, string>();
	let documentLinks = 0;
	const typesPart = "[Content_Types].xml";
	for (const name of [
		typesPart,
		...[...parts.keys()].filter((part) => part !== typesPart),
	]) {
		const data = await openXmlPart(parts.get(name));
		if (
			!/\.(?:xml|rels|vml)$/i.test(name) &&
			!/(?:[+/])xml$/i.test(contentType(name) ?? "")
		)
			continue;
		const xml = xmlText(data);
		const word = wordParts.test(name);
		const root =
			name === wordPart
				? "document"
				: name.startsWith("word/header")
					? "hdr"
					: "ftr";
		const rels = name.endsWith(".rels");
		const content = name === typesPart;
		const ids = new Set<string>();
		let bodies = 0;
		scanOpenXml(xml, {
			open(tag, _span, parents) {
				if (content) {
					if (tag.uri !== contentTypesNamespace) invalidWord();
					if (!parents.length && tag.local === "Types") return;
					if (parents.length !== 1) invalidWord();
					if (tag.local === "Override") {
						const part = partName("", tag.attributes.PartName?.value ?? "");
						const type = tag.attributes.ContentType?.value;
						if (!type || contentTypes.has(part)) invalidWord();
						contentTypes.set(part, type ?? invalidWord());
					} else if (tag.local === "Default") {
						const extension = tag.attributes.Extension?.value.toLowerCase();
						const type = tag.attributes.ContentType?.value;
						if (!extension || !type || defaultTypes.has(extension))
							return invalidWord();
						defaultTypes.set(extension, type);
					} else invalidWord();
				}
				if (rels) {
					if (tag.uri !== relationshipsNamespace) invalidWord();
					if (!parents.length && tag.local === "Relationships") return;
					if (parents.length !== 1 || tag.local !== "Relationship")
						invalidWord();
					const id = tag.attributes.Id?.value;
					const type = tag.attributes.Type?.value ?? invalidWord();
					const target = tag.attributes.Target?.value ?? invalidWord();
					const mode = tag.attributes.TargetMode?.value;
					if (!id || ids.has(id) || (mode !== undefined && mode !== "Internal"))
						return invalidWord();
					ids.add(id);
					const base =
						name === "_rels/.rels"
							? ""
							: `${posix.dirname(posix.dirname(name))}/`.replace(/^\.\//, "");
					const part = partName(base, target);
					if (!parts.has(part)) invalidWord();
					if (name === "_rels/.rels" && officeDocumentRelationship.has(type)) {
						if (part !== wordPart) invalidWord();
						documentLinks++;
					}
				}
				if (!word) return;
				if (!parents.length && (!isWord(tag) || tag.local !== root))
					invalidWord();
				if (
					name === wordPart &&
					parents.length === 1 &&
					tag.local === "body" &&
					isWord(tag)
				)
					bodies++;
			},
		});
		if (name === wordPart && bodies !== 1) invalidWord();
		if (word) editable.set(name, xml);
	}
	if (documentLinks !== 1) invalidWord();
	for (const name of editable.keys()) {
		const type =
			name === wordPart
				? "document.main"
				: name.startsWith("word/header")
					? "header"
					: "footer";
		if (
			contentType(name) !==
			`application/vnd.openxmlformats-officedocument.wordprocessingml.${type}+xml`
		)
			invalidWord();
	}
	return { parts, editable };
}

export async function isCompleteWordDocument(bytes: Buffer) {
	try {
		await readWordPackage(bytes);
		return true;
	} catch {
		return false;
	}
}

type WordRun = {
	tag: SaxesTagNS;
	start: number;
	end: number;
	openEnd: number;
	parent: SaxesTagNS;
	paragraph: SaxesTagNS;
	text: string;
	simple: boolean;
	properties?: {
		start: number;
		openEnd: number;
		end: number;
		selfClosing: boolean;
		name: string;
	};
	colors: (XmlSpan & { red: boolean; highlight: boolean })[];
};

function wordRun(
	xml: string,
	run: WordRun,
	text: string,
	mode: "keep" | "fill" | "unfilled",
) {
	const { tag, properties } = run;
	const prefix = tag.prefix ? `${tag.prefix}:` : "";
	const rPr = properties ? xml.slice(properties.start, properties.end) : "";
	const edits: XmlEdit[] = [];
	if (properties && mode !== "keep") {
		for (const color of run.colors) {
			if (color.red || (mode === "unfilled" && !color.highlight))
				edits.push({
					start: color.start - properties.start,
					end: color.end - properties.start,
					text: "",
				});
		}
	}
	const color = tag.prefix
		? `<${prefix}color ${prefix}val="C00000"/>`
		: `<w:color xmlns:w="${tag.uri}" w:val="C00000"/>`;
	if (mode === "unfilled" && properties) {
		const start = properties.openEnd - properties.start;
		edits.unshift(
			properties.selfClosing
				? {
						start: start - 2,
						end: start,
						text: `>${color}</${properties.name}>`,
					}
				: { start, end: start, text: color },
		);
	}
	const style = properties
		? editXml(rPr, edits)
		: mode === "unfilled"
			? `<${prefix}rPr>${color}</${prefix}rPr>`
			: "";
	const value = text
		.split(/\r\n|\r|\n/)
		.map(
			(line) =>
				`<${prefix}t xml:space="preserve">${escapeXml(line)}</${prefix}t>`,
		)
		.join(`<${prefix}br/>`);
	return `${xml.slice(run.start, run.openEnd)}${style}${value}</${tag.name}>`;
}

type WordPopulation = {
	fill(label: string, source: string): TemplateValue | undefined;
	clauses: ReadonlyMap<string, string>;
	inserted: Set<string>;
	unfilled: { label: string }[];
	section?: string | undefined;
};
const marker = /\[\[(FILL|CLAUSE):\s*([^[\]]+?)\s*\]\]/g;

function editRuns(xml: string, runs: WordRun[], population: WordPopulation) {
	const first = runs[0];
	const last = runs.at(-1);
	if (!first || !last) return;
	const text = runs.map((run) => run.text).join("");
	let cursor = 0;
	let runIndex = 0;
	let runStart = 0;
	let touched = false;
	const parts: string[] = [];
	const advance = () => {
		const run = runs[runIndex++];
		runStart += run?.text.length ?? 0;
	};
	const through = (end: number, keep: boolean) => {
		let run = runs[runIndex];
		while (run && cursor < end) {
			const runEnd = runStart + run.text.length;
			const stop = Math.min(runEnd, end);
			if (keep) {
				parts.push(
					cursor === runStart && stop === runEnd
						? xml.slice(run.start, run.end)
						: wordRun(xml, run, text.slice(cursor, stop), "keep"),
				);
			}
			cursor = stop;
			if (stop === runEnd) advance();
			run = runs[runIndex];
		}
	};
	for (const match of text.matchAll(marker)) {
		const label = match[2]?.trim() ?? "";
		const equals = label.indexOf("=");
		const field = equals < 0 ? label : label.slice(0, equals).trim();
		const clause = match[1] === "CLAUSE";
		const value = clause
			? population.clauses.get(label)
			: population.fill(
					field,
					equals < 0 ? field : label.slice(equals + 1).trim(),
				);
		if (clause && value === undefined) continue;
		const start = match.index ?? 0;
		through(start, true);
		const run = runs[runIndex];
		if (!run) break;
		const missing = value === null || value === undefined || value === "";
		if (clause) population.inserted.add(label);
		else if (missing) population.unfilled.push({ label: field });
		parts.push(
			wordRun(
				xml,
				run,
				missing ? match[0] : String(value),
				missing ? "unfilled" : "fill",
			),
		);
		through(start + match[0].length, false);
		touched = true;
	}
	if (touched) {
		through(text.length, true);
		return { start: first.start, end: last.end, text: parts.join("") };
	}
}

function populateWordPart(xml: string, population: WordPopulation) {
	const edits: XmlEdit[] = [];
	const paragraphs = new Map<SaxesTagNS, string>();
	let heading: { at: number; tag: SaxesTagNS } | undefined;
	let run: WordRun | undefined;
	let textTag: SaxesTagNS | undefined;
	let propertyTag: SaxesTagNS | undefined;
	let color:
		| { tag: SaxesTagNS; start: number; red: boolean; highlight: boolean }
		| undefined;
	let group: WordRun[] = [];
	const flush = () => {
		const edit = editRuns(xml, group, population);
		if (edit) edits.push(edit);
		group = [];
	};

	scanOpenXml(xml, {
		open(tag, span, parents) {
			const parent = parents.at(-1);
			if (isWord(tag) && tag.local === "p") paragraphs.set(tag, "");
			if (run) {
				if (parent === run.tag) {
					if (isWord(tag) && tag.local === "rPr" && !run.properties) {
						propertyTag = tag;
						run.properties = {
							start: span.start,
							openEnd: span.end,
							end: span.end,
							selfClosing: tag.isSelfClosing,
							name: tag.name,
						};
					} else if (isWord(tag) && tag.local === "t") textTag = tag;
					else run.simple = false;
				} else if (textTag) run.simple = false;
				if (
					parent &&
					parent === propertyTag &&
					isWord(tag) &&
					(tag.local === "color" || tag.local === "highlight")
				) {
					const val = Object.values(tag.attributes).find(
						(attr) => attr.uri === tag.uri && attr.local === "val",
					)?.value;
					color = {
						tag,
						start: span.start,
						red: /^(?:c00000|ff0000|red)$/i.test(val ?? ""),
						highlight: tag.local === "highlight",
					};
				}
			} else if (isWord(tag) && tag.local === "r" && parent) {
				const paragraph = parents.findLast((ancestor) =>
					paragraphs.has(ancestor),
				);
				if (paragraph) {
					run = {
						tag,
						parent,
						paragraph,
						...span,
						openEnd: span.end,
						text: "",
						simple: true,
						colors: [],
					};
				}
			}
		},
		text(value) {
			if (run && textTag) run.text += value;
		},
		close(tag, span) {
			if (color?.tag === tag) {
				run?.colors.push({
					start: color.start,
					end: span.end,
					red: color.red,
					highlight: color.highlight,
				});
				color = undefined;
			}
			if (tag === propertyTag && run?.properties) {
				run.properties.end = span.end;
				propertyTag = undefined;
			}
			if (tag === textTag) textTag = undefined;
			if (run?.tag === tag) {
				run.end = span.end;
				paragraphs.set(
					run.paragraph,
					(paragraphs.get(run.paragraph) ?? "") + run.text,
				);
				const previous = group.at(-1);
				if (
					previous &&
					(previous.parent !== run.parent ||
						xml.slice(previous.end, run.start).trim())
				)
					flush();
				if (run.simple && run.text) group.push(run);
				else flush();
				run = undefined;
			}
			if (paragraphs.has(tag)) {
				flush();
				if (
					population.section !== undefined &&
					paragraphs.get(tag)?.trim() === population.section
				) {
					if (heading) throw new Error("Ambiguous template clauses section");
					heading = { at: span.end, tag };
				}
				paragraphs.delete(tag);
			}
		},
	});
	return { edits, heading };
}

async function prepareWordDocument(
	bytes: Buffer,
	fill: WordPopulation["fill"],
	clauses: ReadonlyMap<string, string>,
	section: string | undefined,
) {
	const { parts, editable } = await readWordPackage(bytes);
	const inserted = new Set<string>();
	const unfilled: { label: string }[] = [];
	const changes = new Map(
		[...editable].map(([name, xml]) => [
			name,
			{
				xml,
				...populateWordPart(xml, {
					fill,
					clauses,
					inserted,
					unfilled,
					section: name === wordPart ? section : undefined,
				}),
			},
		]),
	);
	const remaining = [...clauses].filter(([slug]) => !inserted.has(slug));
	if (remaining.length) {
		const body = changes.get(wordPart);
		const heading = body?.heading;
		if (!body || !heading)
			throw new Error(
				"A required or requested clause has no template anchor or section",
			);
		const { at, tag } = heading;
		const prefix = tag.prefix ? `${tag.prefix}:` : "";
		// The heading may carry its own namespace declaration.
		const ns = tag.prefix ? `xmlns:${tag.prefix}` : "xmlns";
		const text = remaining
			.flatMap(([, clause]) => clause.split(/\r\n|\r|\n/))
			.map(
				(line) =>
					`<${prefix}p ${ns}="${tag.uri}"><${prefix}r><${prefix}t xml:space="preserve">${escapeXml(line)}</${prefix}t></${prefix}r></${prefix}p>`,
			)
			.join("");
		body.edits.push({ start: at, end: at, text });
	}
	const part = changes.get(wordPart) ?? invalidWord();
	const output = new Map<
		string,
		Buffer | (typeof parts extends Map<string, infer E> ? E : never)
	>([[wordPart, Buffer.from(editXml(part.xml, part.edits))]]);
	for (const [name, entry] of parts) {
		if (name === wordPart) continue;
		const change = changes.get(name);
		output.set(
			name,
			change?.edits.length
				? Buffer.from(editXml(change.xml, change.edits))
				: entry,
		);
	}
	return { output, unfilled };
}

async function populateWordDocument(
	...args: Parameters<typeof prepareWordDocument>
) {
	const { output, unfilled } = await prepareWordDocument(...args);
	const populated = packOpenXml(output);
	if (!(await isCompleteWordDocument(populated))) invalidWord();
	return { bytes: populated, unfilled_slots: unfilled };
}

export async function preparePackageWord(
	bytes: Buffer,
	values: ReadonlyMap<string, string>,
	clauses: ReadonlyMap<string, string>,
	section: string | undefined,
) {
	const { output } = await prepareWordDocument(
		bytes,
		(_label, source) => values.get(source),
		clauses,
		section,
	);
	const missing = new Map<string, "missing_slot" | "missing_clause">();
	for (const [name, entry] of output) {
		if (!wordParts.test(name)) continue;
		let text = "";
		scanOpenXml(
			xmlText(Buffer.isBuffer(entry) ? entry : await openXmlPart(entry)),
			{
				text(value) {
					text += value;
				},
				close(tag) {
					if (!isWord(tag) || tag.local !== "p") return;
					for (const match of text.matchAll(marker)) {
						const label = match[2]?.split("=", 1)[0]?.trim();
						if (label)
							missing.set(
								label,
								match[1] === "CLAUSE" ? "missing_clause" : "missing_slot",
							);
					}
					text = "";
				},
			},
		);
	}
	return {
		blockers: [...missing].map(([label, code]) => ({ code, label })),
		render: () => packOpenXml(output),
	};
}

const templateKey = z.string().regex(/^[a-z][a-z0-9_]*$/);
const uuid = z
	.string()
	.refine(isUuid)
	.transform((id) => id.toLowerCase());
const storedText = z
	.string()
	.refine((value) => isStoredText(value) && value.isWellFormed());
const documentFormat = z.enum(["docx", "xlsx"]);
export const templateMime = {
	docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};
const documentMetadata = {
	name: storedText,
	document_kind: storedText,
	supersedes_id: uuid.optional(),
};
export const documentTemplateArtifact = z.strictObject({
	kind: z.literal("document_template"),
	deal_id: uuid,
	deal_name: storedText.optional(),
	template_key: templateKey,
	format: documentFormat,
	sha256: z.string().regex(/^[a-f0-9]{64}$/),
	preview_href: z.string(),
	...documentMetadata,
	unfilled_slots: z.array(z.strictObject({ label: z.string() })),
});
const amount = z.number().finite().min(0).nullable();
const filedTerms: z.ZodType<FiledTerms> = z.strictObject({
	rentableSf: amount,
	rentBasis: z.enum(["nnn", "gross"]).nullable(),
	baseRentPerSfYr: amount,
	nnnPerSfYr: amount,
	escalationPct: amount,
	freeRentMonths: amount,
	tiPerSf: amount,
	termMonths: z.number().int().min(1).max(1200).nullable(),
	occupancyStart: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/)
		.nullable(),
	purchasePrice: amount,
});
const assumptions: z.ZodType<Assumptions> = z.strictObject({
	approved: z.boolean(),
	relocationCost: amount,
	financing: z
		.discriminatedUnion("kind", [
			z.strictObject({ kind: z.literal("cash") }),
			z.strictObject({
				kind: z.literal("loan"),
				ltvPct: amount,
				ratePct: amount,
				amortMonths: z.number().int().min(1).max(1200).nullable(),
			}),
		])
		.nullable(),
	closingCostPct: amount,
	ownerOpexPerSfYr: amount,
	exitAppreciationPctYr: z.number().finite().nullable(),
	sellingCostPct: amount,
});
const comparisonInput = z.strictObject({
	horizon_months: z.number().int().min(1).max(600),
	options: z
		.array(
			z.strictObject({
				id: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
				label: storedText,
				kind: z.enum(["purchase", "lease", "renewal"]),
				relocates: z.boolean(),
				filed: filedTerms,
				assumptions,
			}),
		)
		.min(1)
		.max(6)
		.refine(
			(options) => new Set(options.map(({ id }) => id)).size === options.length,
		),
});
export const fileTemplateInput = z.strictObject({
	comparison: comparisonInput.optional(),
	template_key: templateKey,
	deal_id: uuid,
	values: z
		.record(
			z.string().min(1).max(120),
			z.union([
				z.string().max(4000),
				z.number().finite(),
				z.boolean(),
				z.null(),
			]),
		)
		.optional(),
	clause_keys: z.array(templateKey).max(20).optional(),
	name: documentMetadata.name.optional(),
	document_kind: documentMetadata.document_kind.optional(),
	supersedes_id: documentMetadata.supersedes_id,
});
export const documentTemplateSchemaSpec = z.object({
	cells: z
		.record(
			z.string(),
			z.strictObject({ sheet: z.string().min(1).optional(), cell: z.string() }),
		)
		.default({}),
	clauses: z.array(templateKey).default([]),
	clauses_section: z.string().min(1).optional(),
});

async function readTemplateFacts(
	db: Transaction<DB>,
	dealId: string,
): Promise<(DealFacts & { name: string }) | undefined> {
	const deal = await db
		.selectFrom("deal as d")
		.leftJoin("party as owner", "owner.id", "d.owner_user_id")
		.select([
			"d.name",
			"owner.name as partner_name",
			sql<string | null>`(select case when count(*) = 1 then min(p.address) end
				from deal_property dp join property p on p.id = dp.property_id where dp.deal_id = d.id)`.as(
				"property_address",
			),
		])
		.where("d.id", "=", dealId)
		.executeTakeFirst();
	if (!deal) return;
	const parties = await db
		.selectFrom("deal_party as dp")
		.innerJoin("party as p", "p.id", "dp.party_id")
		.select([
			"dp.role",
			"p.name",
			"p.kind",
			sql<
				string | null
			>`(select coalesce(min(e.address) filter (where e.is_primary),
				case when count(*) = 1 then min(e.address) end)
				from party_email e where e.party_id = p.id)`.as("email"),
		])
		.where("dp.deal_id", "=", dealId)
		.execute();
	const confirmed_dates = await db
		.selectFrom("critical_date")
		.select(["kind", sql<string>`due_on::text`.as("due_on")])
		.where("deal_id", "=", dealId)
		.where("status", "in", ["open", "done", "passed"])
		.execute();
	return {
		...deal,
		parties: parties.map((party) => ({
			...party,
			kind: party.kind === "person" ? "person" : "company",
		})),
		confirmed_dates,
	};
}

const maxTemplateClauses = 50;

export async function readTemplateClauseSources(
	db: Transaction<DB>,
	dealId: string,
	templateConcepts: string[],
	explicit: string[],
	todoKey: string | null,
	packageConcepts?: string[],
) {
	const { rows } = await sql<{
		concept: string;
		text: string;
		item_id: string;
		version: number;
		title: string;
	}>`
		with concepts as (
			${
				packageConcepts === undefined
					? sql`select concept from deal_active_concepts(${dealId}::uuid)`
					: sql`select unnest(${packageConcepts}::text[]) as concept`
			}
			union select unnest(${templateConcepts}::text[])
		)
		select distinct on (l.concept) l.concept, r.notes as text, r.item_id, r.version, r.title
		from knowledge_concept_link l
		join knowledge_concept c on c.slug = l.concept and c.kind = 'clause'
		join knowledge_item i on i.id = l.knowledge_item_id and i.kind in ('company_rule', 'playbook')
		cross join lateral live_knowledge_revision(i.id) r
		where r.notes is not null
			and (${packageConcepts === undefined} or (i.private_to_user_id is null and btrim(r.notes) <> ''))
			and (l.concept = any(${explicit}::text[]) or exists (
			select from knowledge_concept_link gate
			where gate.knowledge_item_id = i.id and gate.concept in (select concept from concepts)
			and (('document_draft' = any(r.gate_on)) or
				(gate.enforcement = 'mandatory_read' and cardinality(r.gate_on) = 0))
		))
		and (not exists (
			select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version)
		) or exists (
			select from knowledge_scope s
			cross join lateral (${dealKnowledgeTraits(sql<string>`${dealId}::uuid`)}) traits
			where (s.item_id, s.version) = (r.item_id, r.version)
				and ${matchingKnowledgeTraits()}
				and (s.phase is null or s.phase = (
					select phase from deal_state where deal_id = traits.deal_id
				))
				and (s.concept is null or s.concept in (select concept from concepts))
				and (s.todo_key is null or s.todo_key = ${todoKey})
				and (s.workflow_id is null or s.workflow_id::text = (workflow_plan_for_deal(traits.deal_id) ->> 'id'))
				and knowledge_deal_geography_matches(traits.deal_id, s.market_id, s.market_city)
		))
		order by l.concept, (i.private_to_user_id is not null) desc, r.effective_on desc, r.approved_at desc, i.id
		limit ${maxTemplateClauses + 1}
	`.execute(db);
	if (rows.length > maxTemplateClauses)
		throw new Error(`Use at most ${maxTemplateClauses} template clauses`);
	return rows;
}

async function readTemplateClauses(
	...args: Parameters<typeof readTemplateClauseSources>
) {
	const rows = await readTemplateClauseSources(...args);
	const clauses = new Map(rows.map(({ concept, text }) => [concept, text]));
	const [, , , explicit] = args;
	if (explicit.some((slug) => !clauses.has(slug)))
		throw new Error("A required or requested template clause is unavailable");
	return clauses;
}

type MandatoryRule = {
	item_id: string;
	version: number;
	title: string;
	concept: string | null;
};
type ReadTransaction = <T>(
	run: (db: Transaction<DB>) => Promise<T>,
) => Promise<T>;
type DraftOptions = {
	turnId: string;
	bindings: DocSkillBindings;
	state: { knowledge_reads?: number; skill_artifact?: SkillArtifact };
	canReadDeal(dealId: string): boolean;
	missingRules(
		db: Transaction<DB>,
		target: {
			deal_id: string;
			template_key: string;
			concepts: string[];
		},
	): Promise<readonly MandatoryRule[]>;
};

async function readTemplateDraft(
	db: Transaction<DB>,
	input: z.infer<typeof fileTemplateInput>,
	{ state, missingRules }: Pick<DraftOptions, "state" | "missingRules">,
) {
	const { deal_id, template_key } = input;
	const links = await db
		.selectFrom("knowledge_concept_link")
		.select("concept")
		.where("document_template_key", "=", template_key)
		.orderBy("concept")
		.execute();
	const concepts = links.map(({ concept }) => concept);
	const missing_rules = await missingRules(db, {
		deal_id,
		template_key,
		concepts,
	});
	if (missing_rules.length)
		return {
			status: 422 as const,
			error: "mandatory_rules_unread" as const,
			missing_rules,
		};
	const reads = state.knowledge_reads ?? 0;
	if (reads >= 4) throw new Error("Doc knowledge read limit exceeded");
	state.knowledge_reads = reads + 1;

	const template = await db
		.selectFrom("company_document_template")
		.leftJoin(
			"document_kind as file_kind",
			"file_kind.slug",
			"company_document_template.role",
		)
		.select([
			"key",
			"file_name",
			"format",
			"file_kind.slug as file_kind",
			"sha256",
			"bytes",
			"schema_spec",
			"todo_key",
		])
		.where("key", "=", template_key)
		.where("retired_on", "is", null)
		.executeTakeFirst();
	if (!template) return { status: 404 as const, error: "not_found" as const };
	const facts = await readTemplateFacts(db, deal_id);
	if (!facts) return { status: 404 as const, error: "not_found" as const };
	const format = documentFormat.parse(template.format);
	const spec = documentTemplateSchemaSpec.parse(template.schema_spec);
	const clauses =
		format === "docx"
			? await readTemplateClauses(
					db,
					deal_id,
					concepts,
					[...spec.clauses, ...(input.clause_keys ?? [])],
					template.todo_key,
				)
			: new Map<string, string>();
	return { template, format, spec, facts, clauses };
}

// Reads the database in its own transaction, then touches R2 only after it closes.
export async function draftFromFileTemplate(
	read: ReadTransaction,
	input: z.infer<typeof fileTemplateInput>,
	{ turnId, bindings, state, canReadDeal, missingRules }: DraftOptions,
) {
	const { deal_id } = input;
	const bucket = bindings.DEAL_DOCUMENTS;
	if (!bucket)
		return { status: 503 as const, error: "database_unavailable" as const };
	if (!canReadDeal(deal_id))
		return { status: 404 as const, error: "not_found" as const };
	const draft = await read((db) =>
		readTemplateDraft(db, input, { state, missingRules }),
	);
	if ("error" in draft) return draft;
	const { template, format, spec, facts, clauses } = draft;
	const object = await bucket.get(`company-templates/${template.sha256}`);
	if (!object) return { status: 404 as const, error: "not_found" as const };
	const bytes = Buffer.from(await new Response(object.body).arrayBuffer());
	if (
		bytes.length !== template.bytes ||
		docFileBytes(bytes).sha256 !== template.sha256
	)
		return { status: 409 as const, error: "target_changed" as const };
	const values = {
		...(input.comparison &&
			comparisonCellValues(
				compareOptions(
					input.comparison.options,
					input.comparison.horizon_months,
				),
			)),
		...input.values,
	};
	const fill = (label: string, source: string): TemplateValue | undefined => {
		if (Object.hasOwn(values, label)) return values[label];
		if (Object.hasOwn(values, source)) return values[source];
		const resolved = fillTemplate(
			[{ kind: "fill", label, fills_from: source, field: "body" }],
			facts,
		);
		return resolved.unfilled.length ? undefined : resolved.body;
	};

	let output: Buffer;
	let unfilled_slots: { label: string }[] = [];
	if (format === "docx") {
		const word = await populateWordDocument(
			bytes,
			fill,
			clauses,
			spec.clauses_section,
		);
		output = word.bytes;
		unfilled_slots = word.unfilled_slots;
	} else {
		const auto = Object.entries(spec.cells).flatMap(([field]) => {
			const value = fill(field, field);
			return value === undefined ? [] : [[field, value] as const];
		});
		const workbook = await populateWorkbook(
			bytes,
			{ ...Object.fromEntries(auto), ...values },
			spec.cells,
		);
		if ("error" in workbook) return workbook;
		output = workbook.bytes;
	}

	const { sha256 } = docFileBytes(output);
	const artifact = documentTemplateArtifact.parse({
		kind: "document_template",
		deal_id,
		deal_name: facts.name,
		template_key: template.key,
		format,
		sha256,
		preview_href: `/api/engine/doc/turns/${turnId}/skill-artifact/${sha256}`,
		name: input.name ?? template.file_name,
		document_kind: input.document_kind ?? template.file_kind ?? "other",
		unfilled_slots,
		...(input.supersedes_id && { supersedes_id: input.supersedes_id }),
	});
	if (
		state.skill_artifact &&
		sortedHash(state.skill_artifact) !== sortedHash(artifact)
	)
		throw new Error("Stage a changed artifact in a new turn");
	const key = `doc-skills/${turnId}/${sha256}`;
	const put = await bucket.put(key, output, {
		httpMetadata: { contentType: templateMime[format] },
		onlyIf: { etagDoesNotMatch: "*" },
		sha256,
	});
	if (put === null) {
		const existing = await bucket.get(key);
		if (
			!existing ||
			docFileBytes(Buffer.from(await new Response(existing.body).arrayBuffer()))
				.sha256 !== sha256
		)
			return { status: 409 as const, error: "target_changed" as const };
	}
	state.skill_artifact = artifact;
	return artifact;
}
