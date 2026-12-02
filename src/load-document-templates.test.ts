import assert from "node:assert/strict";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { loadDocumentTemplates } from "../scripts/load-document-templates.ts";
import { docFileBytes } from "./doc-file-binding.ts";
import { packOpenXml } from "./doc-workbook.ts";
import { copyTest } from "./test-copy.ts";

const { db, setup, cleanup } = copyTest();
before(setup);
after(cleanup);

const office =
	"http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const xlsx = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const docx = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const mime = "application/vnd.openxmlformats-officedocument.";

function fixture(format: "docx" | "xlsx") {
	const document = format === "docx";
	const main = document ? "word/document.xml" : "xl/workbook.xml";
	const type = document ? "wordprocessingml.document" : "spreadsheetml.sheet";
	const rels = (content: string) =>
		`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${content}</Relationships>`;
	return packOpenXml(
		new Map(
			Object.entries({
				"[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
			<Override PartName="/${main}" ContentType="${mime}${type}.main+xml"/>
			${document ? "" : `<Override PartName="/xl/worksheets/sheet.xml" ContentType="${mime}spreadsheetml.worksheet+xml"/>`}
		</Types>`,
				"_rels/.rels": rels(
					`<Relationship Id="rId1" Type="${office}/officeDocument" Target="${main}"/>`,
				),
				[main]: document
					? `<w:document xmlns:w="${docx}"><w:body/></w:document>`
					: `<workbook xmlns="${xlsx}" xmlns:r="${office}"><sheets><sheet name="Example" sheetId="1" r:id="rId1"/></sheets></workbook>`,
				...(!document && {
					"xl/worksheets/sheet.xml": `<worksheet xmlns="${xlsx}"><sheetData/></worksheet>`,
					"xl/_rels/workbook.xml.rels": rels(
						`<Relationship Id="rId1" Type="${office}/worksheet" Target="worksheets/sheet.xml"/>`,
					),
				}),
			}).map(([part, contents]) => [part, Buffer.from(contents)]),
		),
	);
}

test("the offline loader validates every archive before side effects and converges on a repeat import", async () => {
	await using folder = await mkdtempDisposable(
		join(tmpdir(), "example-templates-"),
	);
	const binary = { docx: fixture("docx"), xlsx: fixture("xlsx") };
	await writeFile(
		join(folder.path, "manifest.json"),
		JSON.stringify([
			{
				key: "example_word",
				name: "Example Word",
				file_name: "Example.docx",
				role: "letter",
				schema_spec: { clauses: [] },
			},
			{
				key: "example_excel",
				name: "Example Excel",
				file_name: "Example.xlsx",
				role: "loi",
			},
		]),
	);
	await writeFile(join(folder.path, "Example.docx"), binary.docx);
	await writeFile(join(folder.path, "Example.xlsx"), "not a ZIP");
	const bucket = new Map<
		string,
		{ bytes: Buffer; contentType: string; sha256: string }
	>();
	const put = async (
		key: string,
		bytes: Buffer,
		metadata: { contentType: string; sha256: string },
	) => {
		const existing = bucket.get(key);
		if (existing) assert.deepEqual(existing, { bytes, ...metadata });
		else bucket.set(key, { bytes, ...metadata });
	};
	const records = () =>
		db.query<{
			format: "docx" | "xlsx";
			r2_key: string;
			sha256: string;
			bytes: number;
			changed_by_job: string;
		}>(
			"select key, format, r2_key, sha256, bytes, schema_spec, changed_by_job, changed_at from next.company_document_template order by key",
		);
	await assert.rejects(
		loadDocumentTemplates(db, put, folder.path),
		/Invalid xlsx template: example_excel/,
	);
	assert.equal(bucket.size, 0);
	assert.deepEqual((await records()).rows, []);

	await writeFile(join(folder.path, "Example.xlsx"), binary.xlsx);
	assert.deepEqual(await loadDocumentTemplates(db, put, folder.path), {
		changed: ["example_excel", "example_word"],
	});
	const first = (await records()).rows;
	assert.equal(first.length, 2);
	for (const { format, r2_key, sha256, bytes, changed_by_job } of first) {
		assert.ok(format === "docx" || format === "xlsx");
		const { sha256: expected, byte_count } = docFileBytes(binary[format]);
		assert.equal(sha256, expected);
		assert.equal(bytes, byte_count);
		assert.equal(r2_key, `company-templates/${expected}`);
		assert.equal(changed_by_job, "old_system");
		assert.deepEqual(bucket.get(r2_key), {
			bytes: binary[format],
			sha256: expected,
			contentType:
				mime +
				(format === "docx"
					? "wordprocessingml.document"
					: "spreadsheetml.sheet"),
		});
	}
	assert.deepEqual(await loadDocumentTemplates(db, put, folder.path), {
		changed: [],
	});
	assert.equal(bucket.size, 2);
	assert.deepEqual((await records()).rows, first);
});
