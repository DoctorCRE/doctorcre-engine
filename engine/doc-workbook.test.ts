import assert from "node:assert/strict";
import { test } from "node:test";
import {
	compareOptions,
	comparisonCellValues,
	type FiledTerms,
} from "../shared/option-comparison.ts";
import {
	isCompleteWorkbook,
	openXmlPackage,
	openXmlPart,
	packOpenXml,
	populateWorkbook,
} from "./doc-workbook.ts";

const workbookPart = "xl/workbook.xml";
const sheetPart = "xl/worksheets/intro.xml";
const sheetNs = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const relNs =
	"http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const rel = (content: string) =>
	`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${content}</Relationships>`;
const worksheet = (data: string) =>
	`<x:worksheet xmlns:x="${sheetNs}">${data}</x:worksheet>`;

function workbook(
	data: string,
	calc = "",
	auxiliary: Record<string, string | Buffer> = {},
) {
	return packOpenXml(
		new Map(
			Object.entries({
				"[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
			<Default Extension="custom" ContentType="application/example+xml"/>
			<Default Extension="drawing" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/>
			<Default Extension="bin" ContentType="application/octet-stream"/>
			<Default Extension="preview" ContentType="application/vnd.example.vml-preview"/>
			<Override PartName="/XL/data.part" ContentType="application/octet-stream"/>
			<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
			<Override PartName="/${sheetPart}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
			<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
		</Types>`,
				"_rels/.rels": rel(
					`<Relationship Id="rId1" Type="${relNs}/officeDocument" Target="${workbookPart}"/>`,
				),
				[workbookPart]: `<workbook xmlns="${sheetNs}" xmlns:r="${relNs}"><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/><sheet name="Details" sheetId="2" r:id="rId2"/></sheets>${calc}<extLst/></workbook>`,
				"xl/_rels/workbook.xml.rels": rel(
					`<Relationship Id="rId1" Type="${relNs}/worksheet" Target="worksheets/intro.xml"/><Relationship Id="rId2" Type="${relNs}/worksheet" Target="/xl/worksheets/sheet2.xml"/>`,
				),
				[sheetPart]: worksheet(data),
				"xl/worksheets/sheet2.xml": worksheet("<x:sheetData/>"),
				...auxiliary,
			}).map(([name, part]) => [
				name,
				typeof part === "string" ? Buffer.from(part) : part,
			]),
		),
	);
}
const formula =
	'<x:c r="B10" s="2"><x:f t="shared" si="0">SUM(B4:B9)</x:f><x:v>0</x:v></x:c>';
const data =
	'<x:dimension ref="B4:D10"/><x:sheetData><x:row r="4"><x:c r="B4" s="4"/><x:c r="D4"><x:v>9</x:v></x:c></x:row><x:row r="9"/>' +
	`<x:row r="10">${formula}</x:row></x:sheetData>`;

test("Excel refuses all writes when a mapped or direct target contains a formula", async () => {
	for (const [key, cells] of [
		["Summary!B10", {}],
		["B10", {}],
		["amount", { amount: { cell: "b10" } }],
	] as const) {
		assert.deepEqual(
			await populateWorkbook(workbook(data), { B4: 21, [key]: 40 }, cells),
			{
				status: 422,
				error: "formula_cell_protected",
				sheet: "Summary",
				cell: "B10",
			},
		);
	}
});

test("Excel preserves styles and formulas, writes ordered cells and sets calculation on open", async () => {
	const result = await populateWorkbook(
		workbook(data, '<calcPr calcId="191029" fullCalcOnLoad="0"/>'),
		{
			amount: 14.75,
			"Summary!C4": ' A & <B> " ',
			B5: true,
			A2: 1,
			B9: null,
			"Details!A1": "Case",
		},
		{ amount: { sheet: "Summary", cell: "B4" } },
	);
	assert.ok("bytes" in result);
	assert.equal(await isCompleteWorkbook(result.bytes), true);
	const parts = openXmlPackage(result.bytes);
	const summary = (await openXmlPart(parts?.get(sheetPart))).toString();
	assert.ok(summary.includes(formula));
	assert.match(summary, /<x:dimension ref="A2:D10"\/>/);
	assert.ok(summary.includes('<x:c r="B4" s="4"><x:v>14.75</x:v></x:c>'));
	assert.ok(
		summary.includes(
			'<x:c r="C4" t="inlineStr"><x:is><x:t xml:space="preserve"> A &amp; &lt;B&gt; &quot; </x:t></x:is></x:c><x:c r="D4"><x:v>9</x:v></x:c>',
		),
	);
	assert.ok(
		summary.includes(
			'<x:row r="5"><x:c r="B5" t="b"><x:v>1</x:v></x:c></x:row><x:row r="9"><x:c r="B9"/></x:row>',
		),
	);
	assert.match(
		(await openXmlPart(parts?.get(workbookPart))).toString(),
		/<calcPr calcId="191029" fullCalcOnLoad="1"\/>/,
	);
	assert.match(
		(await openXmlPart(parts?.get("xl/worksheets/sheet2.xml"))).toString(),
		/<x:row r="1"><x:c r="A1" t="inlineStr">/,
	);
});

test("Excel adds calcPr before trailing workbook elements", async () => {
	const result = await populateWorkbook(workbook(data), {}, {});
	assert.ok("bytes" in result);
	assert.match(
		(
			await openXmlPart(openXmlPackage(result.bytes)?.get(workbookPart))
		).toString(),
		/<\/sheets><calcPr fullCalcOnLoad="1"\/><extLst\/>/,
	);
});

test("Excel rejects DTDs in auxiliary XML, relationship and drawing parts", async () => {
	for (const name of [
		"xl/styles.xml",
		"xl/worksheets/_rels/intro.xml.rels",
		"xl/drawings/comments.vml",
		"xl/drawings/comments.drawing",
		"xl/auxiliary/example.part",
		"xl/auxiliary/example.custom",
	]) {
		assert.equal(
			await isCompleteWorkbook(workbook(data, "", { [name]: "<example/>" })),
			true,
		);
		assert.equal(
			await isCompleteWorkbook(
				workbook(data, "", { [name]: "<!DOCTYPE example><example/>" }),
			),
			false,
			name,
		);
	}
});

test("Excel scans BOM-encoded VML drawings for DTDs", async () => {
	for (const [doctype, valid] of [
		["", true],
		["<!DOCTYPE xml>", false],
	] as const) {
		const drawing = `<?xml version="1.0" encoding="UTF-16"?>${doctype}<xml xmlns:v="urn:schemas-microsoft-com:vml"><v:shape/></xml>`;
		const utf16le = Buffer.from(`\uFEFF${drawing}`, "utf16le");
		const utf16be = Buffer.from(utf16le).swap16();
		for (const [encoding, part] of Object.entries({ utf16le, utf16be })) {
			assert.equal(
				await isCompleteWorkbook(
					workbook(data, "", { "xl/drawings/comments.vml": part }),
				),
				valid,
				`${encoding} VML ${doctype || "without a DTD"}`,
			);
		}
	}
});

test("Excel leaves declared binary parts beginning with a markup byte intact", async () => {
	assert.equal(
		await isCompleteWorkbook(
			workbook(data, "", { "xl/data.bin": Buffer.from([0x3c, 0x61, 0xff]) }),
		),
		true,
	);
});

test("Excel recognizes binary content types with uppercase extensions", async () => {
	assert.equal(
		await isCompleteWorkbook(
			workbook(data, "", { "xl/data.BIN": Buffer.from([0x3c, 0x61, 0xff]) }),
		),
		true,
	);
});

test("Excel recognizes binary content type overrides with different part name casing", async () => {
	assert.equal(
		await isCompleteWorkbook(
			workbook(data, "", { "xl/DATA.part": Buffer.from([0x3c, 0x61, 0xff]) }),
		),
		true,
	);
});

test("Excel leaves unrelated VML-named binary content types intact", async () => {
	assert.equal(
		await isCompleteWorkbook(
			workbook(data, "", { "xl/data.preview": Buffer.from([0x00]) }),
		),
		true,
	);
});

test("Excel validates XML content types and leaves binary parts intact", async () => {
	const contents = "Example non-XML content";
	assert.equal(
		await isCompleteWorkbook(
			workbook(data, "", { "xl/data.custom": contents }),
		),
		false,
	);
	assert.equal(
		await isCompleteWorkbook(workbook(data, "", { "xl/data.bin": contents })),
		true,
	);
});

test("Excel rejects unsafe entry paths", async () => {
	for (const name of [
		"../part.xml",
		"xl/../part.xml",
		"/part.xml",
		"xl\\part.xml",
		"C:part.xml",
		"part\0.xml",
	])
		assert.equal(
			await isCompleteWorkbook(workbook(data, "", { [name]: "<example/>" })),
			false,
			JSON.stringify(name),
		);
});

test("Excel comparison values leave protected formulas identical and unknown costs blank", async () => {
	const terms: FiledTerms = {
		rentableSf: 2000,
		rentBasis: "nnn",
		baseRentPerSfYr: 30,
		nnnPerSfYr: null,
		escalationPct: 0,
		freeRentMonths: 2,
		tiPerSf: 0,
		termMonths: 12,
		occupancyStart: null,
		purchasePrice: null,
	};
	const [result] = compareOptions(
		[
			{
				id: "lease_a",
				label: "Example lease",
				kind: "lease",
				relocates: false,
				filed: terms,
				assumptions: {
					approved: true,
					relocationCost: null,
					financing: null,
					closingCostPct: null,
					ownerOpexPerSfYr: null,
					exitAppreciationPctYr: null,
					sellingCostPct: null,
				},
			},
		],
		12,
	);
	assert.ok(result);
	const values = comparisonCellValues([result]);
	assert.equal(values["lease_a.scheduledBaseRent"], 60000);
	assert.equal(values["lease_a.freeRentAbatement"], -10000);
	assert.equal(values["lease_a.opex"], null);
	assert.equal(values["lease_a.total_cost"], null);
	const populated = await populateWorkbook(workbook(data), values, {
		"lease_a.scheduledBaseRent": { cell: "B4" },
		"lease_a.opex": { cell: "B5" },
		"lease_a.total_cost": { cell: "B6" },
	});
	assert.ok("bytes" in populated);
	const parts = openXmlPackage(populated.bytes);
	const summary = (await openXmlPart(parts?.get(sheetPart))).toString();
	assert.ok(summary.includes(formula));
	assert.ok(summary.includes('<x:c r="B4" s="4"><x:v>60000</x:v></x:c>'));
	assert.ok(summary.includes('<x:c r="B5"/>'));
	assert.ok(summary.includes('<x:c r="B6"/>'));
	assert.doesNotMatch(summary, /r="B[56]"[^>]*><x:v>/);
});
