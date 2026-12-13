import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import type { Transaction } from "kysely";
import { Refusal, refuse } from "./answer.ts";
import { docFileBytes, docFilingTask } from "./doc-file-binding.ts";
import {
	draftFromFileTemplate,
	fileTemplateInput,
	isCompleteWordDocument,
	templateMime,
} from "./doc-file-templates.ts";
import { docLinkOwnerTransaction, docLinkPresence } from "./doc-link.ts";
import { docLinkPromptBoundary } from "./doc-prompt.ts";
import {
	type DocSkillBindings,
	fileDocTemplateArtifact,
	openDocSkillArtifact,
	readDocSkillBytes,
	skillEdits,
	storeDocSkillFile,
} from "./doc-skill-results.ts";
import { openXmlPackage, openXmlPart } from "./doc-workbook.ts";
import { nextTransaction, setNextReadViewer } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import type { NextSaveEnv } from "./next-door.ts";
import { SaveRefusal } from "./save.ts";
import {
	addApprovals,
	connectionString,
	db,
	docClientRequest,
	issue,
	openTransactions,
	other,
	owner,
	sharedDeal,
} from "./test-doc.ts";
import {
	bucketMemory,
	documentXml,
	headerPart,
	officeRels,
	paragraph,
	recordTemplate,
	relationshipXml,
	run,
	word,
	wordNs,
	wordPart,
	workbook,
} from "./test-doc-file-templates.ts";
import worker from "./worker.ts";

const readAsOwner = <T>(run: (tx: Transaction<DB>) => Promise<T>) =>
	nextTransaction(connectionString, "read", async (tx) => {
		await setNextReadViewer(tx, owner);
		return run(tx);
	});

Object.assign(globalThis, {
	FixedLengthStream: class extends TransformStream {
		constructor(_length: number) {
			super();
		}
	},
});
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
	// Simulate the mandatory reads that precede the saved template proposal.
	await db.query(
		`insert into doc_knowledge_revision (turn_id, item_id, version)
		select distinct $1::uuid, r.item_id, r.version from knowledge_revision r
		join knowledge_concept_link k on k.knowledge_item_id = r.item_id
		join knowledge_concept_link t on t.concept = k.concept
		where t.document_template_key = $2 and r.status = 'approved'`,
		[turnId, artifact.template_key],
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

function seedLoiDocumentKind() {
	return db.query(`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into document_kind (slug, label) select 'loi', 'Example LOI' from stamp on conflict do nothing`);
}

test("Word drafting gates the read, coalesces split runs, injects clauses, and downloads and files the staged bytes", async () => {
	const {
		ref: { id: dealId },
	} = await sharedDeal("Example & Dental");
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
		draftFromFileTemplate(readAsOwner, input, {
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
	const file = async (target = edits) => {
		const [artifact] = await Promise.allSettled([
			readDocSkillBytes(bindings, turnId, target.sha256),
		]);
		const stored = await storeDocSkillFile(
			connectionString,
			{ user: "joe" },
			artifact,
			turnId,
			target,
		);
		return nextTransaction(connectionString, "save", async (tx) => {
			await setNextReadViewer(tx, owner);
			return fileDocTemplateArtifact(tx, artifact, stored, turnId, target);
		});
	};
	const changed = (error: unknown) =>
		error instanceof SaveRefusal &&
		error.refusal instanceof Refusal &&
		error.refusal.error === "target_changed";
	await assert.rejects(file({ ...edits, deal_id: randomUUID() }), changed);
	files.set(stagedKey, { ...staged, data: Buffer.from("changed") });
	assert.equal((await get()).status, 409);
	await assert.rejects(file(), changed);
	files.set(stagedKey, staged);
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
		await draftFromFileTemplate(
			readAsOwner,
			{ deal_id: dealId, template_key: "changed_letter" },
			{
				bindings,
				turnId: randomUUID(),
				state,
				canReadDeal: () => true,
				missingRules: async () => [],
			},
		),
		{ status: 409, error: "target_changed" },
	);
	assert.equal(files.size, 1);
	assert.deepEqual(state, { knowledge_reads: 1 });
});

test("template drafts read and stage R2 objects after the read transaction closes", async () => {
	const {
		ref: { id: dealId },
	} = await sharedDeal("Example storage deal");
	const { files, bindings } = bucketMemory();
	const bytes = word(documentXml(paragraph(run("Template"))));
	await recordTemplate(files, "closed_letter", bytes);
	const bucket = bindings.DEAL_DOCUMENTS;
	const open: number[] = [];
	const observe =
		<A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
		async (...args: A) => {
			open.push((await openTransactions()) ?? -1);
			return call(...args);
		};
	bucket.get = observe(bucket.get.bind(bucket));
	bucket.put = observe(bucket.put.bind(bucket));
	const artifact = await draftFromFileTemplate(
		readAsOwner,
		{ deal_id: dealId, template_key: "closed_letter" },
		{
			bindings,
			turnId: randomUUID(),
			state: {},
			canReadDeal: () => true,
			missingRules: async () => [],
		},
	);
	assert.ok("kind" in artifact);
	assert.deepEqual(open, [0, 0]);
});

test("Excel drafting returns a formula refusal without staging and serves the successful workbook as an attachment", async () => {
	const xlsx = workbook();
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
		draftFromFileTemplate(
			readAsOwner,
			{ template_key: key, deal_id: dealId, values },
			{
				turnId,
				bindings,
				state,
				canReadDeal: () => true,
				missingRules: async () => [],
			},
		);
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
	const [invalidArtifact] = await Promise.allSettled([
		readDocSkillBytes(bindings, invalidTurn, sha256),
	]);
	const invalidEdits = {
		kind: "document_template" as const,
		deal_id: dealId,
		sha256,
	};
	const invalidStore = await storeDocSkillFile(
		connectionString,
		{ user: "joe" },
		invalidArtifact,
		invalidTurn,
		invalidEdits,
	);
	assert.equal(invalidStore, undefined);
	await assert.rejects(
		nextTransaction(connectionString, "save", async (tx) => {
			await setNextReadViewer(tx, owner);
			return fileDocTemplateArtifact(
				tx,
				invalidArtifact,
				invalidStore,
				invalidTurn,
				invalidEdits,
			);
		}),
		(error: unknown) =>
			error instanceof SaveRefusal && error.refusal.error === "target_changed",
	);
});

test("Excel comparison drafting fills computed cells, blanks unknown costs and keeps formulas", async () => {
	const {
		ref: { id: dealId },
	} = await sharedDeal("Example comparison deal");
	const { files, bindings } = bucketMemory();
	const key = "example_comparison";
	await recordTemplate(
		files,
		key,
		workbook(),
		{
			cells: {
				"lease_a.scheduledBaseRent": { cell: "B4" },
				"lease_a.opex": { cell: "B5" },
				"lease_a.total_cost": { cell: "B6" },
			},
		},
		"xlsx",
	);
	const comparison = {
		horizon_months: 12,
		options: [
			{
				id: "lease_a",
				label: "Example lease",
				kind: "lease",
				relocates: false,
				filed: {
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
				},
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
	};
	assert.equal(
		fileTemplateInput.safeParse({
			template_key: key,
			deal_id: dealId,
			comparison: {
				...comparison,
				options: [...comparison.options, ...comparison.options],
			},
		}).success,
		false,
	);
	const input = fileTemplateInput.parse({
		template_key: key,
		deal_id: dealId,
		comparison,
	});
	const turnId = randomUUID();
	const artifact = await draftFromFileTemplate(readAsOwner, input, {
		turnId,
		bindings,
		state: {},
		canReadDeal: () => true,
		missingRules: async () => [],
	});
	assert.ok("kind" in artifact);
	const staged = files.get(`doc-skills/${turnId}/${artifact.sha256}`);
	assert.ok(staged);
	const sheet = (
		await openXmlPart(
			openXmlPackage(staged.data)?.get("xl/worksheets/sheet.xml"),
		)
	).toString();
	assert.match(sheet, /<c r="B4" s="1"><v>60000<\/v><\/c>/);
	assert.match(sheet, /<c r="B5"\/>/);
	assert.match(sheet, /<c r="B6"\/>/);
	assert.match(sheet, /<f>SUM\(B4:B9\)<\/f>/);
});

async function localTemplateFixture({ inaccessible = false } = {}) {
	await addApprovals();
	await seedLoiDocumentKind();
	const deal_id = inaccessible ? randomUUID() : (await sharedDeal()).ref.id;
	const turn = randomUUID();
	const bytes = word(documentXml(paragraph(run("Example exact file"))));
	const { sha256, byte_count } = docFileBytes(bytes);
	const name = "Example exact file.docx";
	const { bindings, files } = bucketMemory();
	const staged = `doc-skills/${turn}/${sha256}`;
	const stored = {
		data: bytes,
		httpMetadata: { contentType: templateMime.docx },
	};
	files.set(staged, stored);
	await saveProposal(turn, {
		kind: "document_template",
		deal_id,
		deal_name: "Example combined filing",
		template_key: "example_letter",
		format: "docx",
		sha256,
		preview_href: `/api/engine/doc/turns/${turn}/skill-artifact/${sha256}`,
		name,
		document_kind: "loi",
		unfilled_slots: [],
	});
	const credential = await issue(owner);
	const alternate = await issue(other);
	const root = "/fixture/Example Folder";
	const identity = { device: "1", inode: "2" };
	const root_revision = randomUUID();
	const {
		rows: [macLink],
	} = await db.query<{ id: string }>(
		`update doc_link set last_seen_at = now(), local_folder = $2
		where owner_user_id = $1 returning id`,
		[
			owner,
			{
				canonical_root: root,
				root_identity: identity,
				root_revision,
				status: "ready",
			},
		],
	);
	assert.ok(macLink);
	const link_id = macLink.id;
	const partner = docClientRequest("joe", connectionString, bindings);
	const sendMac = (command: object, token = credential) =>
		worker.request(
			"/api/engine/doc/link/file-write",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${token}`,
					"Doc-Link-Prompt-Boundary": docLinkPromptBoundary,
				},
				body: JSON.stringify(command),
			},
			{ ...bindings, DATABASE_WRITER: { connectionString } },
		);
	async function review(mode: "local_only" | "both", client = partner) {
		const response = await client(`/turns/${turn}/local-filing`, {
			mode,
			path: name,
			sha256,
		});
		assert.equal(response.status, 201, await response.clone().text());
		const { operation_id } = await response.json<{ operation_id: string }>();
		const statusPath = `/local-filing/${operation_id}`;
		const probe = docFilingTask.parse(
			await (await sendMac({ kind: "next_filing" })).json(),
		);
		assert.equal(probe.kind, "probe");
		assert.equal(probe.operation_id, operation_id);
		const ids = { operation_id, claim_id: probe.claim_id };
		const target = {
			link_id,
			root_revision,
			relative_path: name,
			canonical_target: `${root}/${name}`,
			root_identity: identity,
			parent_identity: identity,
			intent: { kind: "create", expected: "absent" },
		};
		assert.equal(
			(await sendMac({ kind: "probe_result", ...ids, result: target })).status,
			204,
		);
		const { approval_id } = await (await client(statusPath)).json<{
			approval_id: string;
		}>();
		return { operation_id, statusPath, ids, target, approval_id };
	}
	return {
		turn,
		deal_id,
		bytes,
		sha256,
		byte_count,
		name,
		bindings,
		files,
		staged,
		stored,
		alternate,
		identity,
		macLink,
		partner,
		sendMac,
		review,
	};
}

test("local template filing reads stored bytes with no client transaction open", async () => {
	const { bindings, bytes, partner, sendMac, review } =
		await localTemplateFixture();
	const bucket = bindings.DEAL_DOCUMENTS;
	const get = bucket.get.bind(bucket);
	const open: (number | undefined)[] = [];
	bucket.get = async (key) => {
		open.push(await openTransactions());
		return get(key);
	};
	const { statusPath, ids, approval_id } = await review("local_only");
	const decision = { decision: "approve", idempotency_key: randomUUID() };
	const path = `/approvals/${approval_id}/decision`;
	assert.equal((await partner(path, decision)).status, 200);
	assert.equal((await partner(path, decision)).status, 200);
	for (const response of [
		await partner(`${statusPath}/download`),
		await sendMac({ kind: "local_bytes", ...ids }),
	]) {
		assert.equal(response.status, 200);
		assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
	}
	assert.equal(
		(await sendMac({ kind: "authorize_local", ...ids })).status,
		200,
	);
	assert.deepEqual(
		open,
		[0, 0, 0, 0, 0],
		"start, approval, two downloads, authorization",
	);
});

test("concurrent template starts reuse the operation committed during the stored file read", async () => {
	const { bindings, name, partner, sha256, turn } =
		await localTemplateFixture();
	const path = `/turns/${turn}/local-filing`;
	const input = { mode: "local_only", path: name, sha256 };
	const bucket = bindings.DEAL_DOCUMENTS;
	const get = bucket.get.bind(bucket);
	let earlier: Response | undefined;
	bucket.get = async (key) => {
		bucket.get = get;
		if ((await openTransactions()) === 0) earlier = await partner(path, input);
		return get(key);
	};
	const later = await partner(path, input);
	assert.equal(earlier?.status, 201);
	assert.equal(later.status, 201);
	const started = await earlier?.json<{ operation_id: string }>();
	assert.deepEqual(await later.json(), started);
	assert.deepEqual(
		(
			await db.query("select id from doc_local_filing where turn_id = $1", [
				turn,
			])
		).rows,
		[{ id: started?.operation_id }],
	);
});

test("a folder change during the stored file read refuses the template start", async () => {
	const { bindings, name, partner, sha256, turn } =
		await localTemplateFixture();
	const bucket = bindings.DEAL_DOCUMENTS;
	const get = bucket.get.bind(bucket);
	bucket.get = async (key) => {
		if ((await openTransactions()) === 0)
			await db.query(
				`update doc_link set local_folder = local_folder || jsonb_build_object('root_revision', $2::uuid)
				where owner_user_id = $1`,
				[owner, randomUUID()],
			);
		return get(key);
	};
	const response = await partner(`/turns/${turn}/local-filing`, {
		mode: "local_only",
		path: name,
		sha256,
	});
	assert.equal(response.status, 409);
	assert.equal(
		(await response.json<{ error: string }>()).error,
		"target_changed",
	);
	assert.deepEqual(
		(
			await db.query("select id from doc_local_filing where turn_id = $1", [
				turn,
			])
		).rows,
		[],
	);
});

test("local template approval checks that the claim survived the stored file read", async () => {
	const { bindings, partner, review, sendMac } = await localTemplateFixture();
	const { operation_id, approval_id, ids } = await review("local_only");
	const bucket = bindings.DEAL_DOCUMENTS;
	const get = bucket.get.bind(bucket);
	bucket.get = async (key) => {
		bucket.get = get;
		if ((await openTransactions()) === 0)
			await db.query(
				"update doc_local_filing set expires_at = clock_timestamp() where id = $1",
				[operation_id],
			);
		return get(key);
	};
	const response = await partner(`/approvals/${approval_id}/decision`, {
		decision: "approve",
		idempotency_key: randomUUID(),
	});
	assert.equal(response.status, 409);
	assert.equal(
		(await response.json<{ error: string }>()).error,
		"doc_approval_expired",
	);
	assert.equal(
		(await sendMac({ kind: "authorize_local", ...ids })).status,
		404,
	);
	assert.deepEqual(
		(
			await db.query(
				"select decision from doc_approval_request where id = $1",
				[approval_id],
			)
		).rows,
		[{ decision: null }],
	);
});

for (const kind of ["authorize_local", "local_bytes"] as const) {
	test(`the Mac cannot complete ${kind} when the grant is revoked during the stored file read`, async () => {
		const { bindings, partner, review, sendMac } = await localTemplateFixture();
		const { approval_id, ids, operation_id } = await review("local_only");
		const approved = await partner(`/approvals/${approval_id}/decision`, {
			decision: "approve",
			idempotency_key: randomUUID(),
		});
		assert.equal(approved.status, 200);
		const bucket = bindings.DEAL_DOCUMENTS;
		const get = bucket.get.bind(bucket);
		let revoked: Response | undefined;
		bucket.get = async (key) => {
			if ((await openTransactions()) === 0)
				revoked = await partner(`/grants/${approval_id}/revoke`, {
					idempotency_key: randomUUID(),
				});
			return get(key);
		};
		assert.equal((await sendMac({ kind, ...ids })).status, 404);
		assert.equal(revoked?.status, 200);
		assert.deepEqual(
			(
				await db.query(
					"select execution_id from doc_local_filing where id = $1",
					[operation_id],
				)
			).rows,
			[{ execution_id: null }],
		);
	});
}

test("combined filing commits the Deal before local authorization and retries only the Mac leg", async () => {
	const {
		turn,
		deal_id,
		bytes,
		sha256,
		byte_count,
		name,
		bindings,
		files,
		staged,
		stored,
		alternate,
		identity,
		macLink,
		partner,
		sendMac,
		review,
	} = await localTemplateFixture();
	const { operation_id, statusPath, ids, approval_id } = await review("both");
	assert.equal((await sendMac({ kind: "local_bytes", ...ids })).status, 404);
	assert.equal(
		(await sendMac({ kind: "authorize_local", ...ids })).status,
		404,
	);
	assert.equal(
		(await docClientRequest("dell", connectionString, bindings)(statusPath))
			.status,
		404,
	);
	const confirmation = {
		idempotency_key: randomUUID(),
		edits: {
			kind: "document_template",
			deal_id,
			sha256,
			mode: "both",
			approval_id,
		},
	};
	const confirmPath = `/turns/${turn}/confirmation`;
	const wrong = await partner(confirmPath, {
		...confirmation,
		idempotency_key: randomUUID(),
		edits: { ...confirmation.edits, deal_id: randomUUID() },
	});
	assert.equal(wrong.status, 409, await wrong.clone().text());
	assert.equal((await wrong.json<{ error: string }>()).error, "target_changed");
	assert.deepEqual(
		(await (await partner(statusPath)).json<{ local: unknown }>()).local,
		{ state: "blocked_by_deal" },
	);
	assert.equal((await sendMac({ kind: "next_filing" })).status, 204);
	const saved = await partner(confirmPath, confirmation);
	assert.equal(saved.status, 200, await saved.clone().text());
	const { result } = await saved.json<{
		result: { operation_id: string; document_id: string };
	}>();
	assert.equal(result.operation_id, operation_id);
	assert.deepEqual(
		(
			await (
				await partner(confirmPath, confirmation)
			).json<{ result: unknown }>()
		).result,
		result,
	);
	assert.equal(
		(await sendMac({ kind: "local_bytes", ...ids }, alternate)).status,
		404,
	);
	assert.equal(
		(await sendMac({ kind: "local_bytes", ...ids, claim_id: randomUUID() }))
			.status,
		404,
	);
	files.delete(staged);
	assert.equal(
		(await sendMac({ kind: "authorize_local", ...ids })).status,
		404,
	);
	files.set(staged, { ...stored, data: Buffer.alloc(byte_count) });
	assert.equal(
		(await sendMac({ kind: "authorize_local", ...ids })).status,
		404,
	);
	files.delete(staged);
	assert.equal((await sendMac({ kind: "local_bytes", ...ids })).status, 404);
	assert.equal(
		(await sendMac({ kind: "artifact_unavailable", ...ids })).status,
		204,
	);
	const bucket = bindings.DEAL_DOCUMENTS;
	const get = bucket.get.bind(bucket);
	const reads: { key: string; open: number | undefined }[] = [];
	bucket.get = async (key) => {
		reads.push({ key, open: await openTransactions() });
		return get(key);
	};
	assert.deepEqual(
		Buffer.from(await (await partner(`${statusPath}/download`)).arrayBuffer()),
		bytes,
	);
	bucket.get = get;
	assert.deepEqual(reads, [
		{ key: staged, open: 0 },
		{ key: `sha256/${sha256}`, open: 0 },
	]);
	const failed = await (await partner(statusPath)).json<{
		deal: { document_id: string };
		local: unknown;
	}>();
	assert.equal(failed.deal.document_id, result.document_id);
	assert.deepEqual(failed.local, {
		state: "failed",
		reason: "artifact_unavailable",
	});
	files.set(staged, stored);
	assert.equal((await partner(`${statusPath}/retry`, {})).status, 200);
	assert.deepEqual(
		Buffer.from(
			await (await sendMac({ kind: "local_bytes", ...ids })).arrayBuffer(),
		),
		bytes,
	);
	const permit = await sendMac({ kind: "authorize_local", ...ids });
	assert.equal(permit.status, 200, await permit.clone().text());
	const { execution_id } = await permit.json<{ execution_id: string }>();
	assert.equal(
		(await sendMac({ kind: "authorize_local", ...ids })).status,
		404,
	);
	const receipt = {
		operation_id,
		link_id: macLink.id,
		relative_path: name,
		sha256,
		byte_count,
		saved_at: "2026-01-01T00:00:00Z",
		identity,
	};
	const ack = {
		kind: "local_result",
		...ids,
		execution_id,
		outcome: { receipt },
	};
	const pending = await sendMac({
		...ack,
		outcome: { reason: "receipt_pending" },
	});
	assert.equal(pending.status, 204);
	const unrebound = await (
		await partner(`${statusPath}/retry`, { path: "Second destination.docx" })
	).json<{
		target: { relative_path: string };
		local: unknown;
	}>();
	assert.equal(unrebound.target.relative_path, name);
	assert.deepEqual(unrebound.local, {
		state: "pending",
		reason: "receipt_pending",
	});
	const recover = docFilingTask.parse(
		await (await sendMac({ kind: "next_filing" })).json(),
	);
	assert.equal(
		recover.kind === "local_filing" && recover.execution_id,
		execution_id,
	);
	const failure = { ...ack, outcome: { reason: "write_failed" } };
	assert.equal((await sendMac(failure)).status, 204);
	assert.equal(
		(await sendMac({ ...ack, execution_id: randomUUID() })).status,
		404,
	);
	assert.equal((await sendMac(ack)).status, 204);
	assert.equal((await sendMac(ack)).status, 204);
	assert.equal((await sendMac(failure)).status, 204);
	const final = await (await partner(`${statusPath}/retry`, {})).json<{
		deal: unknown;
		local: unknown;
	}>();
	assert.deepEqual(final.deal, failed.deal);
	assert.deepEqual(final.local, { state: "saved", receipt });
	assert.deepEqual(
		(await db.query("select id from document where deal_id = $1", [deal_id]))
			.rows,
		[{ id: result.document_id }],
	);
});

test("local-only preview loss refuses approval while denial and exact decision replay work", async () => {
	const {
		turn,
		sha256,
		name,
		files,
		staged,
		stored,
		partner,
		sendMac,
		review,
	} = await localTemplateFixture();
	const { operation_id, statusPath, ids, approval_id } =
		await review("local_only");
	const start = await partner(`/turns/${turn}/local-filing`, {
		mode: "local_only",
		path: name,
		sha256,
	});
	assert.equal(start.status, 201);
	assert.deepEqual(await start.json(), { operation_id });
	const path = `/approvals/${approval_id}/decision`;
	const approval = { decision: "approve", idempotency_key: randomUUID() };
	files.delete(staged);
	assert.equal((await partner(path, approval)).status, 409);
	files.set(staged, { ...stored, data: Buffer.alloc(stored.data.length) });
	assert.equal((await partner(path, approval)).status, 409);
	assert.equal(
		(await sendMac({ kind: "authorize_local", ...ids })).status,
		404,
	);
	assert.deepEqual(
		(await (await partner(statusPath)).json<{ local: unknown }>()).local,
		{ state: "review" },
	);
	files.delete(staged);
	const denial = { decision: "deny", idempotency_key: randomUUID() };
	const denied = await partner(path, denial);
	assert.equal(denied.status, 200);
	assert.deepEqual(await denied.json(), {
		result: { id: approval_id, decision: "deny", operation_id },
	});
	assert.deepEqual(await (await partner(path, denial)).json(), {
		replayed: true,
		result: { id: approval_id, decision: "deny", operation_id },
	});

	files.set(staged, stored);
	const again = await review("local_only");
	assert.equal(again.operation_id, operation_id);
	const newPath = `/approvals/${again.approval_id}/decision`;
	const approved = await partner(newPath, approval);
	assert.equal(approved.status, 200);
	const receipt = await approved.json<object>();
	files.delete(staged);
	assert.deepEqual(await (await partner(newPath, approval)).json(), {
		replayed: true,
		...receipt,
	});
	assert.equal(
		(await sendMac({ kind: "authorize_local", ...again.ids })).status,
		404,
	);
});

test("a Deal refusal persists the blocked local leg with the Deal-only response", async (t) => {
	for (const scenario of ["access", "storage", "commit", "digest"] as const) {
		await t.test(scenario, async () => {
			const {
				turn,
				deal_id,
				sha256,
				bindings,
				files,
				partner,
				sendMac,
				review,
			} = await localTemplateFixture({
				inaccessible: scenario === "access",
			});
			const { ids, statusPath, approval_id } = await review("both");
			const path = `/turns/${turn}/confirmation`;
			const edits = {
				kind: "document_template",
				deal_id,
				sha256: scenario === "digest" ? "0".repeat(64) : sha256,
			};
			if (scenario === "storage") {
				bindings.DEAL_DOCUMENTS.put = async () => {
					throw Error("Fixture R2 failure");
				};
			}
			if (scenario === "commit") {
				await db.query(`
					create function reject_test_filing() returns trigger language plpgsql as
					$$ begin raise exception 'Fixture commit failure'; end $$;
					create constraint trigger reject_test_filing after insert on document
						deferrable initially deferred for each row execute function reject_test_filing();
				`);
			}
			try {
				const deal = await partner(path, {
					idempotency_key: randomUUID(),
					edits,
				});
				const both = await partner(path, {
					idempotency_key: randomUUID(),
					edits: { ...edits, mode: "both", approval_id },
				});
				const expected =
					scenario === "digest" ? 409 : scenario === "access" ? 404 : 503;
				assert.equal(deal.status, expected);
				assert.equal(both.status, deal.status);
				const error = (await both.json<{ error: string }>()).error;
				assert.equal(error, (await deal.json<{ error: string }>()).error);
				if (scenario === "digest") assert.equal(error, "target_changed");
				assert.deepEqual(
					(await (await partner(statusPath)).json<{ local: unknown }>()).local,
					{ state: "blocked_by_deal" },
				);
				assert.equal((await sendMac({ kind: "next_filing" })).status, 204);
				assert.equal(
					(await sendMac({ kind: "authorize_local", ...ids })).status,
					404,
				);
				assert.deepEqual(
					(
						await db.query("select id from document where deal_id = $1", [
							deal_id,
						])
					).rows,
					[],
				);
				assert.equal(
					files.has(`sha256/${sha256}`),
					scenario !== "storage" && scenario !== "digest",
				);
			} finally {
				if (scenario === "commit")
					await db.query("drop function reject_test_filing() cascade");
			}
		});
	}
});

test("an expired blocked Deal filing can obtain a fresh review and save both destinations", async () => {
	const { turn, deal_id, sha256, bindings, partner, sendMac, review } =
		await localTemplateFixture();
	const first = await review("both");
	const path = `/turns/${turn}/confirmation`;
	const confirm = (approval_id: string) =>
		partner(path, {
			idempotency_key: randomUUID(),
			edits: {
				kind: "document_template",
				deal_id,
				sha256,
				mode: "both",
				approval_id,
			},
		});
	const { put } = bindings.DEAL_DOCUMENTS;
	bindings.DEAL_DOCUMENTS.put = async () => {
		throw Error("Fixture R2 failure");
	};
	assert.equal((await confirm(first.approval_id)).status, 503);
	assert.deepEqual(
		(await (await partner(first.statusPath)).json<{ local: unknown }>()).local,
		{ state: "blocked_by_deal" },
	);
	bindings.DEAL_DOCUMENTS.put = put;
	await db.query(
		"update doc_local_filing set expires_at = clock_timestamp() where id = $1",
		[first.operation_id],
	);
	const expired = await confirm(first.approval_id);
	assert.equal(expired.status, 409);
	assert.equal(
		(await expired.json<{ error: string }>()).error,
		"doc_approval_expired",
	);
	const declined = await partner(`/approvals/${first.approval_id}/decision`, {
		decision: "deny",
		idempotency_key: randomUUID(),
	});
	assert.equal(declined.status, 409);
	assert.equal(
		(await declined.json<{ error: string }>()).error,
		"doc_approval_expired",
	);
	assert.deepEqual(
		(await (await partner(first.statusPath)).json<{ local: unknown }>()).local,
		{ state: "failed", reason: "claim_superseded" },
	);
	const fresh = await review("both");
	assert.equal(fresh.operation_id, first.operation_id);
	assert.notEqual(fresh.approval_id, first.approval_id);
	assert.equal(
		(await sendMac({ kind: "authorize_local", ...fresh.ids })).status,
		404,
	);
	const saved = await confirm(fresh.approval_id);
	assert.equal(saved.status, 200, await saved.clone().text());
	assert.equal(
		(await sendMac({ kind: "authorize_local", ...fresh.ids })).status,
		200,
	);
});

test("Deal filing writes the template to R2 only after approval and outside the save", async () => {
	const { turn, deal_id, sha256, partner, bindings, files } =
		await localTemplateFixture();
	const bucket = bindings.DEAL_DOCUMENTS;
	const open: number[] = [];
	const observe =
		<A extends [string, ...unknown[]], R>(call: (...args: A) => Promise<R>) =>
		async (...args: A) => {
			if (args[0].startsWith("sha256/"))
				open.push((await openTransactions()) ?? -1);
			return call(...args);
		};
	bucket.head = observe(bucket.head.bind(bucket));
	bucket.put = observe(bucket.put.bind(bucket));
	const path = `/turns/${turn}/confirmation`;
	const edits = { kind: "document_template", deal_id, sha256 };
	const wrong = await partner(path, {
		idempotency_key: randomUUID(),
		edits: { ...edits, deal_id: randomUUID() },
	});
	assert.equal(wrong.status, 409);
	assert.equal((await wrong.json<{ error: string }>()).error, "target_changed");
	const stranger = await docClientRequest(
		"dell",
		connectionString,
		bindings,
	)(path, { idempotency_key: randomUUID(), edits });
	assert.equal(stranger.status, 404);
	assert.deepEqual(open, [], "a refused filing touches no stored file");
	const saved = await partner(path, { idempotency_key: randomUUID(), edits });
	assert.equal(saved.status, 200, await saved.clone().text());
	assert.ok(files.has(`sha256/${sha256}`));
	assert.deepEqual(
		open,
		[0, 0, 0],
		"the filing stores and checks the file with no transaction open",
	);
});

test("Deal-only confirmation retires an open combined review without authorizing the Mac", async () => {
	const { turn, deal_id, sha256, partner, sendMac, review } =
		await localTemplateFixture();
	const { ids, statusPath, approval_id } = await review("both");
	const path = `/turns/${turn}/confirmation`;
	const edits = { kind: "document_template", deal_id, sha256 };
	const deal = { idempotency_key: randomUUID(), edits };
	const saved = await partner(path, deal);
	assert.equal(saved.status, 200, await saved.clone().text());
	const receipt = await saved.json<{ result: { document_id: string } }>();
	const combined = await partner(path, {
		idempotency_key: randomUUID(),
		edits: { ...edits, mode: "both", approval_id },
	});
	assert.equal(combined.status, 409);
	assert.equal(
		(await combined.json<{ error: string }>()).error,
		"already_confirmed",
	);
	const status = await (await partner(statusPath)).json<{
		local: unknown;
		deal: unknown;
	}>();
	assert.deepEqual(status.local, {
		state: "failed",
		reason: "already_confirmed",
	});
	assert.equal(status.deal, null);
	assert.deepEqual(await (await partner(path, deal)).json(), {
		...receipt,
		replayed: true,
	});
	assert.deepEqual(
		(await db.query("select id from document where deal_id = $1", [deal_id]))
			.rows,
		[{ id: receipt.result.document_id }],
	);
	assert.equal((await sendMac({ kind: "next_filing" })).status, 204);
	assert.equal(
		(await sendMac({ kind: "authorize_local", ...ids })).status,
		404,
	);
});

test("an idle live Mac can review a template while a disconnected Mac cannot start it", async () => {
	const { turn, sha256, name, review, bindings } = await localTemplateFixture();
	await db.query(
		"update doc_link set last_seen_at = now() - interval '1 minute' where owner_user_id = $1",
		[owner],
	);
	let online = false;
	const LIVE_CHANNEL = {
		getByName() {
			return {
				async fetch(request: Request) {
					return new Response(null, {
						status: request.method === "HEAD" && !online ? 404 : 204,
					});
				},
			};
		},
	};
	const presence = () =>
		docLinkOwnerTransaction(connectionString, owner, (tx) =>
			docLinkPresence(tx, owner, { liveChannel: LIVE_CHANNEL }),
		);
	const partner = docClientRequest("joe", connectionString, {
		...bindings,
		LIVE_CHANNEL,
	});
	assert.equal((await presence()).connected, false);
	assert.equal(
		(
			await partner(`/turns/${turn}/local-filing`, {
				mode: "local_only",
				path: name,
				sha256,
			})
		).status,
		409,
	);
	online = true;
	assert.equal((await presence()).connected, true);
	await review("local_only", partner);
});
