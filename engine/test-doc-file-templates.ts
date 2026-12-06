import assert from "node:assert/strict";
import { docFileBytes } from "./doc-file-binding.ts";
import { templateMime } from "./doc-file-templates.ts";
import type { DocSkillBindings } from "./doc-skill-results.ts";
import { packOpenXml } from "./doc-workbook.ts";
import { db } from "./test-doc.ts";

export const wordNs =
	"http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const packageRels =
	"http://schemas.openxmlformats.org/package/2006/relationships";
export const officeRels =
	"http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export const wordPart = "word/document.xml";
export const headerPart = "word/header1.xml";
const mimePrefix =
	"application/vnd.openxmlformats-officedocument.wordprocessingml.";
export const relationshipXml = (body: string) =>
	`<Relationships xmlns="${packageRels}">${body}</Relationships>`;
export const paragraph = (body: string) => `<w:p>${body}</w:p>`;
export const run = (text: string, style = "") =>
	`<w:r>${style}<w:t>${text}</w:t></w:r>`;
export const documentXml = (body: string) =>
	`<w:document xmlns:w="${wordNs}"><w:body>${body}<w:sectPr/></w:body></w:document>`;
export const word = (document: string, extra: Record<string, string> = {}) =>
	packOpenXml(
		new Map(
			Object.entries({
				"[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
			<Override PartName="/${wordPart}" ContentType="${mimePrefix}document.main+xml"/>
			<Override PartName="/${headerPart}" ContentType="${mimePrefix}header+xml"/>
		</Types>`,
				"_rels/.rels": relationshipXml(
					`<Relationship Id="rId1" Type="${officeRels}/officeDocument" Target="${wordPart}"/>`,
				),
				[wordPart]: document,
				...extra,
			}).map(([key, xml]) => [key, Buffer.from(xml)]),
		),
	);

export function bucketMemory() {
	const files = new Map<
		string,
		{ data: Buffer; httpMetadata: { contentType: string } }
	>();
	const bucket = {
		async head(key: string) {
			const file = files.get(key);
			return file
				? { size: file.data.length, httpMetadata: file.httpMetadata }
				: null;
		},
		async get(key: string) {
			const file = files.get(key);
			return file ? { body: new Blob([file.data]).stream() } : null;
		},
		async put(
			key: string,
			body: Uint8Array | ReadableStream<Uint8Array>,
			options: {
				httpMetadata: { contentType: string };
				sha256: string;
				onlyIf: { etagDoesNotMatch: "*" };
			},
		) {
			assert.deepEqual(options.onlyIf, { etagDoesNotMatch: "*" });
			if (files.has(key)) return null;
			const data =
				body instanceof Uint8Array
					? Buffer.from(body)
					: Buffer.from(await new Response(body).arrayBuffer());
			assert.equal(docFileBytes(data).sha256, options.sha256);
			files.set(key, { data, httpMetadata: options.httpMetadata });
			return {};
		},
		async delete(keys: string | string[]) {
			for (const key of [keys].flat()) files.delete(key);
		},
	};
	return {
		files,
		bindings: { DEAL_DOCUMENTS: bucket } satisfies DocSkillBindings,
	};
}

export async function recordTemplate(
	files: ReturnType<typeof bucketMemory>["files"],
	key: string,
	bytes: Buffer,
	schema = {},
	format: "docx" | "xlsx" = "docx",
) {
	const { byte_count, sha256 } = docFileBytes(bytes);
	const objectKey = `company-templates/${sha256}`;
	files.set(objectKey, {
		data: bytes,
		httpMetadata: { contentType: templateMime[format] },
	});
	await db.query(
		`
		with stamp as (select set_config('engine.job', 'old_system', true))
		insert into document_kind (slug, label)
		select 'loi', 'Example LOI' from stamp on conflict do nothing
	`,
	);
	await db.query(
		`
		with stamp as (select set_config('engine.job', 'old_system', true))
		insert into company_document_template (key, name, file_name, format, role, r2_key, sha256, bytes, schema_spec)
		select $1, 'Example template', 'Example Letter.' || $6, $6, 'loi', $2, $3, $4, $5 from stamp
	`,
		[key, objectKey, sha256, byte_count, schema, format],
	);
	return objectKey;
}

export function workbook() {
	const spreadsheet =
		"http://schemas.openxmlformats.org/spreadsheetml/2006/main";
	return packOpenXml(
		new Map(
			Object.entries({
				"[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
			<Override PartName="/xl/workbook.xml" ContentType="${templateMime.xlsx}.main+xml"/>
			<Override PartName="/xl/worksheets/sheet.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
		</Types>`,
				"_rels/.rels": relationshipXml(
					`<Relationship Id="rId1" Type="${officeRels}/officeDocument" Target="xl/workbook.xml"/>`,
				),
				"xl/workbook.xml": `<workbook xmlns="${spreadsheet}" xmlns:r="${officeRels}"><sheets>
			<sheet name="Summary" sheetId="1" r:id="rId1"/>
		</sheets></workbook>`,
				"xl/_rels/workbook.xml.rels": relationshipXml(
					`<Relationship Id="rId1" Type="${officeRels}/worksheet" Target="worksheets/sheet.xml"/>`,
				),
				"xl/worksheets/sheet.xml": `<worksheet xmlns="${spreadsheet}"><sheetData>
			<row r="4"><c r="B4" s="1"/></row><row r="10"><c r="B10"><f>SUM(B4:B9)</f><v>0</v></c></row>
		</sheetData></worksheet>`,
			}).map(([name, data]) => [name, Buffer.from(data)]),
		),
	);
}
