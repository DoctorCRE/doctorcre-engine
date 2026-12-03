import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import { Refusal, refuse } from "./answer.ts";
import { docFileBytes } from "./doc-file-binding.ts";
import {
	draftFromFileTemplate,
	fileTemplateInput,
	isCompleteWordDocument,
	templateMime,
} from "./doc-file-templates.ts";
import {
	type DocSkillBindings,
	fileDocTemplateArtifact,
	openDocSkillArtifact,
	skillEdits,
} from "./doc-skill-results.ts";
import { openXmlPackage, openXmlPart, packOpenXml } from "./doc-workbook.ts";
import { nextTransaction, setNextReadViewer } from "./next-connection.ts";
import type { NextSaveEnv } from "./next-door.ts";
import { SaveRefusal } from "./save.ts";
import { connectionString, db, other, owner, sharedDeal } from "./test-doc.ts";

const wordNs = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const packageRels =
	"http://schemas.openxmlformats.org/package/2006/relationships";
const officeRels =
	"http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const wordPart = "word/document.xml";
const headerPart = "word/header1.xml";
const mimePrefix =
	"application/vnd.openxmlformats-officedocument.wordprocessingml.";
const relationshipXml = (body: string) =>
	`<Relationships xmlns="${packageRels}">${body}</Relationships>`;
const paragraph = (body: string) => `<w:p>${body}</w:p>`;
const run = (text: string, style = "") =>
	`<w:r>${style}<w:t>${text}</w:t></w:r>`;
const documentXml = (body: string) =>
	`<w:document xmlns:w="${wordNs}"><w:body>${body}<w:sectPr/></w:body></w:document>`;
const word = (document: string, extra: Record<string, string> = {}) =>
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

function bucketMemory() {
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
	};
	return {
		files,
		bindings: { DEAL_DOCUMENTS: bucket } satisfies DocSkillBindings,
	};
}

async function recordTemplate(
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
		insert into company_document_template (key, name, file_name, format, role, r2_key, sha256, bytes, schema_spec)
		select $1, 'Example template', 'Example Letter.' || $6, $6, 'loi', $2, $3, $4, $5 from stamp
	`,
		[key, objectKey, sha256, byte_count, schema, format],
	);
	return objectKey;
}

async function approvedClause(
	templateKey: string,
	slug: string,
	notes: string,
) {
	const item = randomUUID();
	await db.query("begin");
	try {
		await db.query("select set_config('engine.job', 'old_system', true)");
		await db.query(
			"insert into knowledge_concept (slug, label, definition, kind) values ($1, $1, 'Example definition', 'clause')",
			[slug],
		);
		await db.query(
			"insert into knowledge_item (id, kind) values ($1, 'company_rule')",
			[item],
		);
		await db.query(
			"insert into knowledge_revision (item_id, title, notes, gate_on) values ($1, 'Example clause', $2, array['document_draft'])",
			[item, notes],
		);
		await db.query(
			"insert into knowledge_source (item_id, version, locator) values ($1, 1, 'Example source')",
			[item],
		);
		await db.query(
			"insert into knowledge_scope (item_id, version, concept) values ($1, 1, $2)",
			[item, slug],
		);
		await db.query(
			"insert into knowledge_revision_topic (item_id, version, topic) values ($1, 1, 'deal_follow_up')",
			[item],
		);

		await db.query(
			"insert into knowledge_concept_link (concept, knowledge_item_id, enforcement) values ($1, $2, 'mandatory_read')",
			[slug, item],
		);
		await db.query(
			"insert into knowledge_concept_link (concept, document_template_key, enforcement) values ($1, $2, 'advisory')",
			[slug, templateKey],
		);
		await db.query(
			"select set_config('engine.user_id', $1, true), set_config('engine.job', '', true)",
			[owner],
		);
		await db.query(
			"select decide_knowledge_revision($1, 1, 'draft', 'proposed', null, null)",
			[item],
		);
		await db.query(
			"select decide_knowledge_revision($1, 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day())",
			[item],
		);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
	return { item_id: item, version: 1, title: "Example clause", concept: slug };
}

type TemplateArtifact = Extract<
	Awaited<ReturnType<typeof draftFromFileTemplate>>,
	{ kind: "document_template" }
>;

async function saveProposal(turnId: string, artifact: TemplateArtifact) {
	await db.query(
		`with conversation as (
		insert into doc_conversation (owner_user_id) values ($1) returning id
	) insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state, answer)
		select $2, id, $1, 1, gen_random_uuid(), 'example', 'Example question', 'answered', $3 from conversation`,
		[
			owner,
			turnId,
			{ kind: "answer", text: "Example draft", proposal: artifact },
		],
	);
}

function artifactDownload(href: string, bindings: DocSkillBindings) {
	const session = async (id: string) => {
		const {
			rows: [user],
		} = await db.query<{ slug: string }>(
			"select slug from app_user where id = $1",
			[id],
		);
		assert.ok(user);
		return user;
	};
	const app = new Hono<NextSaveEnv & { Bindings: DocSkillBindings }>()
		.use(async (c, next) => {
			c.set("stamp", {
				user: (await session(c.req.header("Example-Viewer") ?? owner)).slug,
			});
			await next();
		})
		.get(
			"/api/engine/doc/turns/:id/skill-artifact/:sha256",
			openDocSkillArtifact,
		)
		.onError((error, c) =>
			error instanceof SaveRefusal
				? refuse(c, error.refusal)
				: c.json({ error: error.message }, 500),
		);
	return (viewer = owner) =>
		app.request(
			href,
			{ headers: { "Example-Viewer": viewer } },
			{
				DATABASE_WRITER: { connectionString },
				...bindings,
			},
		);
}

test("Word package validation refuses missing, external, DTD, and oversized XML parts", async () => {
	assert.equal(
		await isCompleteWordDocument(word(documentXml(paragraph(run("Example"))))),
		true,
	);
	assert.equal(await isCompleteWordDocument(word("<wrong/>")), false);
	assert.equal(
		await isCompleteWordDocument(
			word(documentXml(""), {
				"word/_rels/document.xml.rels": relationshipXml(
					`<Relationship Id="rId1" Type="${officeRels}/image" Target="https://example.invalid/external" TargetMode="External"/>`,
				),
			}),
		),
		false,
	);
	assert.equal(
		await isCompleteWordDocument(
			word(documentXml(""), {
				"word/styles.xml":
					'<!DOCTYPE s [<!ENTITY injected "Example">]><s>&injected;</s>',
			}),
		),
		false,
	);
	assert.equal(
		await isCompleteWordDocument(
			word(documentXml(paragraph(run(" ".repeat(16 * 1024 * 1024))))),
		),
		false,
	);
});

test("Word rejects an unsafe entry path", async () => {
	assert.equal(
		await isCompleteWordDocument(
			word(documentXml(""), { "word/../part.xml": "<example/>" }),
		),
		false,
	);
});

test("Word drafting gates the read, coalesces split runs, injects clauses, and downloads and files the staged bytes", async () => {
	const {
		ref: { id: dealId },
	} = await sharedDeal("Example & Dental");
	await db.query(`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into document_kind (slug, label) select 'loi', 'Example LOI' from stamp on conflict do nothing`);
	const turnId = randomUUID();
	const { files, bindings } = bucketMemory();
	const redBold =
		'<w:rPr><w:b/><w:color w:val="FF0000"/><w:highlight w:val="red"/></w:rPr>';
	const keepStyle = '<w:rPr><w:i/><w:color w:val="123456"/></w:rPr>';
	const wordBytes = word(
		documentXml(
			paragraph(
				run("Before [[FI", redBold) +
					run("LL: Tenant = deal.name]]") +
					run(" after", keepStyle),
			) +
				paragraph(run("[[FILL: Su") + run("ite number]]")) +
				paragraph(run("[[CLA") + run("USE: example_security]]", keepStyle)) +
				paragraph(run("Additional Clauses")) +
				paragraph(run("End of form")),
		),
		{
			[headerPart]: `<w:hdr xmlns:w="${wordNs}">${paragraph(run("[[FILL: Amount]]"))}</w:hdr>`,
			"word/_rels/document.xml.rels": relationshipXml(
				`<Relationship Id="rId1" Type="${officeRels}/header" Target="header1.xml"/>`,
			),
		},
	);
	const input = fileTemplateInput.parse({
		template_key: "example_letter",
		deal_id: dealId,
		values: { Amount: 0 },
		clause_keys: ["example_due_date"],
	});
	await recordTemplate(files, input.template_key, wordBytes, {
		clauses: ["example_security"],
		clauses_section: "Additional Clauses",
	});
	const required = await approvedClause(
		input.template_key,
		"example_security",
		"Example security & access.",
	);
	await approvedClause(
		input.template_key,
		"example_due_date",
		"Example due date.",
	);
	const state: Parameters<typeof draftFromFileTemplate>[2]["state"] = {};
	let allowed = false;
	let readRule = false;
	const draft = () =>
		nextTransaction(connectionString, "read", async (tx) => {
			await setNextReadViewer(tx, owner);
			return draftFromFileTemplate(tx, input, {
				turnId,
				bindings,
				state,
				canReadDeal: (id) => allowed && id === dealId,
				missingRules: async (_db, target) => {
					assert.deepEqual(target, {
						deal_id: dealId,
						template_key: input.template_key,
						concepts: ["example_due_date", "example_security"],
					});
					return readRule ? [] : [required];
				},
			});
		});
	assert.deepEqual(await draft(), { status: 404, error: "not_found" });
	allowed = true;
	assert.deepEqual(await draft(), {
		status: 422,
		error: "mandatory_rules_unread",
		missing_rules: [required],
	});
	assert.deepEqual(state, {});
	readRule = true;
	const artifact = await draft();
	assert.ok("kind" in artifact);
	assert.deepEqual(artifact, {
		kind: "document_template",
		deal_id: dealId,
		deal_name: "Example & Dental",
		template_key: input.template_key,
		format: "docx",
		sha256: artifact.sha256,
		preview_href: `/api/engine/doc/turns/${turnId}/skill-artifact/${artifact.sha256}`,
		name: "Example Letter.docx",
		document_kind: "loi",
		unfilled_slots: [{ label: "Suite number" }],
	});
	assert.deepEqual(state, { knowledge_reads: 1, skill_artifact: artifact });
	const stagedKey = `doc-skills/${turnId}/${artifact.sha256}`;
	const staged = files.get(stagedKey);
	assert.ok(staged);
	assert.equal(await isCompleteWordDocument(staged.data), true);
	const parts = openXmlPackage(staged.data);
	const document = (await openXmlPart(parts?.get(wordPart))).toString();
	assert.match(
		document,
		/Before <\/w:t><\/w:r><w:r><w:rPr><w:b\/><\/w:rPr><w:t xml:space="preserve">Example &amp; Dental<\/w:t>/,
	);
	assert.ok(document.includes(run(" after", keepStyle)));
	assert.ok(
		document.includes(
			'<w:rPr><w:color w:val="C00000"/></w:rPr><w:t xml:space="preserve">[[FILL: Suite number]]</w:t>',
		),
	);
	assert.match(document, /Example security &amp; access\./);
	assert.match(document, /Additional Clauses.*Example due date\..*End of form/);
	assert.match(
		(await openXmlPart(parts?.get(headerPart))).toString(),
		/>0<\/w:t>/,
	);

	await saveProposal(turnId, artifact);
	const get = artifactDownload(artifact.preview_href, bindings);
	assert.equal((await get(other)).status, 404);
	const download = await get();
	assert.equal(download.status, 200, await download.clone().text());
	assert.equal(download.headers.get("Content-Type"), templateMime.docx);
	assert.equal(
		download.headers.get("Content-Disposition"),
		"attachment; filename*=UTF-8''Example%20Letter.docx",
	);
	assert.equal(download.headers.get("Cache-Control"), "private, no-store");
	assert.equal(download.headers.get("X-Content-Type-Options"), "nosniff");
	assert.deepEqual(Buffer.from(await download.arrayBuffer()), staged.data);

	const edits = skillEdits.parse({
		kind: "document_template",
		deal_id: dealId,
		sha256: artifact.sha256,
	});
	assert.equal(edits.kind, "document_template");
	if (edits.kind !== "document_template")
		throw new Error("Expected template filing edits");
	const file = (target = edits) =>
		nextTransaction(connectionString, "save", async (tx) => {
			await setNextReadViewer(tx, owner);
			return fileDocTemplateArtifact(tx, bindings, turnId, target);
		});
	const changed = (error: unknown) =>
		error instanceof SaveRefusal &&
		error.refusal instanceof Refusal &&
		error.refusal.error === "target_changed";
	await assert.rejects(file({ ...edits, deal_id: randomUUID() }), changed);
	files.set(stagedKey, { ...staged, data: Buffer.from("changed") });
	assert.equal((await get()).status, 409);
	await assert.rejects(file(), changed);
	files.set(stagedKey, staged);
	Object.assign(globalThis, {
		FixedLengthStream: class extends TransformStream {
			constructor(_length: number) {
				super();
			}
		},
	});
	const filed = await file();
	assert.deepEqual(filed, await file());
	assert.equal(filed.kind, "document_template");
	assert.equal(filed.deal_id, dealId);
	const {
		rows: [saved],
	} = await db.query(
		"select deal_id, name, content_type, sha256, changed_by_user_id from document where id = $1",
		[filed.document_id],
	);
	assert.deepEqual(saved, {
		deal_id: dealId,
		name: artifact.name,
		content_type: templateMime.docx,
		sha256: artifact.sha256,
		changed_by_user_id: owner,
	});
});

test("Word drafts refuse same-length replaced template bytes before staging", async () => {
	const {
		ref: { id: dealId },
	} = await sharedDeal("Example deal");
	const { files, bindings } = bucketMemory();
	const bytes = word(documentXml(paragraph(run("Template"))));
	const key = await recordTemplate(files, "changed_letter", bytes);
	const tampered = Buffer.from(bytes);
	tampered[0] = 0;
	files.set(key, {
		data: tampered,
		httpMetadata: { contentType: templateMime.docx },
	});
	const state = {};
	assert.deepEqual(
		await nextTransaction(connectionString, "read", async (tx) => {
			await setNextReadViewer(tx, owner);
			return draftFromFileTemplate(
				tx,
				{ deal_id: dealId, template_key: "changed_letter" },
				{
					bindings,
					turnId: randomUUID(),
					state,
					canReadDeal: () => true,
					missingRules: async () => [],
				},
			);
		}),
		{ status: 409, error: "target_changed" },
	);
	assert.equal(files.size, 1);
	assert.deepEqual(state, { knowledge_reads: 1 });
});

test("Excel drafting returns a formula refusal without staging and serves the successful workbook as an attachment", async () => {
	const spreadsheet =
		"http://schemas.openxmlformats.org/spreadsheetml/2006/main";
	const xlsx = packOpenXml(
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
	const {
		ref: { id: dealId },
	} = await sharedDeal("Example workbook deal");
	const { files, bindings } = bucketMemory();
	const key = "example_grid";
	await recordTemplate(
		files,
		key,
		xlsx,
		{ cells: { "deal.name": { cell: "A1" } } },
		"xlsx",
	);
	const turnId = randomUUID();
	const state: Parameters<typeof draftFromFileTemplate>[2]["state"] = {};
	const draft = (values: Record<string, number>) =>
		nextTransaction(connectionString, "read", async (tx) => {
			await setNextReadViewer(tx, owner);
			return draftFromFileTemplate(
				tx,
				{ template_key: key, deal_id: dealId, values },
				{
					turnId,
					bindings,
					state,
					canReadDeal: () => true,
					missingRules: async () => [],
				},
			);
		});
	assert.deepEqual(await draft({ "Summary!B10": 4 }), {
		status: 422,
		error: "formula_cell_protected",
		sheet: "Summary",
		cell: "B10",
	});
	assert.equal(files.size, 1);
	assert.equal(state.skill_artifact, undefined);
	const artifact = await draft({ B4: 4 });
	assert.ok("kind" in artifact);
	assert.equal(artifact.format, "xlsx");
	await saveProposal(turnId, artifact);
	const response = await artifactDownload(artifact.preview_href, bindings)();
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("Content-Type"), templateMime.xlsx);
	assert.equal(
		response.headers.get("Content-Disposition"),
		"attachment; filename*=UTF-8''Example%20Letter.xlsx",
	);
	const parts = openXmlPackage(Buffer.from(await response.arrayBuffer()));
	const sheet = (
		await openXmlPart(parts?.get("xl/worksheets/sheet.xml"))
	).toString();
	assert.match(sheet, /Example workbook deal/);
	assert.match(sheet, /<c r="B4" s="1"><v>4<\/v><\/c>/);
	assert.match(sheet, /<f>SUM\(B4:B9\)<\/f>/);

	const invalid = Buffer.from(
		"Example invalid workbook with the expected digest",
	);
	const { sha256 } = docFileBytes(invalid);
	const invalidTurn = randomUUID();
	files.set(`doc-skills/${invalidTurn}/${sha256}`, {
		data: invalid,
		httpMetadata: { contentType: templateMime.xlsx },
	});
	await saveProposal(invalidTurn, { ...artifact, sha256 });
	await assert.rejects(
		nextTransaction(connectionString, "save", async (tx) => {
			await setNextReadViewer(tx, owner);
			return fileDocTemplateArtifact(tx, bindings, invalidTurn, {
				kind: "document_template",
				deal_id: dealId,
				sha256,
			});
		}),
		(error: unknown) =>
			error instanceof SaveRefusal && error.refusal.error === "target_changed",
	);
});
