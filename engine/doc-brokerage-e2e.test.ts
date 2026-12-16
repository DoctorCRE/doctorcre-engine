import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import {
	approveKnowledgeBatch,
	type BatchApprovalManifest,
	canonicalRevisionSha256,
} from "../scripts/approve-knowledge-batch.ts";
import { loadDocumentTemplates } from "../scripts/load-document-templates.ts";
import { docFileBytes } from "./doc-file-binding.ts";
import {
	documentTemplateArtifact,
	isCompleteWordDocument,
	templateMime,
} from "./doc-file-templates.ts";
import { docLinkPromptBoundary } from "./doc-prompt.ts";
import type { DocSkillBindings } from "./doc-skill-results.ts";
import type { DocClaimState } from "./doc-tools.ts";
import {
	isCompleteWorkbook,
	openXmlPackage,
	openXmlPart,
	packOpenXml,
} from "./doc-workbook.ts";
import { withPartnerAuth } from "./partner-auth.ts";
import { approveOnSharedMail, readSchema } from "./test-copy.ts";
import {
	cleanup,
	client,
	connectionString,
	db,
	deal,
	env,
	issue,
	mail,
	other,
	owner,
	send,
	setup,
	type ToolResult,
} from "./test-doc-mcp.ts";
import { exampleReplySender } from "./test-worker.ts";
import worker, { partnerApp } from "./worker.ts";

const cash = randomUUID();
const closing = randomUUID();
const brand = randomUUID();
const bank = randomUUID();
const planner = randomUUID();
const contact = randomUUID();
const note = randomUUID();
const staff = randomUUID();
const managed = randomUUID();
const legacy = randomUUID();
const legacyMail = randomUUID();
const clauseDoc = randomUUID();
const extraction = randomUUID();
const clauseDraft = randomUUID();
const clauseHash = "d".repeat(64);
const today = "2026-12-01";
const dealName = "Dr. Example's Metro Deal";
const gateTitle = "Competing LOI Submission & Document Gate Rule";
const advisoryTitle = "Example Partner Financing & Allowance Advisory Rule";
const lenderTitle = "Example Practice Bank 100% Dental Snapshot";
const snapshotDate = "2026-10-15";
const templateName = "Request for Proposal / LOI";
const fill = "[[FILL: Tenant improvement allowance]]";
const clause = "Example landlord grants a limited exclusive use.";
const dealKey = `deal:${deal}`;
const k = (id: string) => `knowledge:${id}:1`;
const href = (id: string) => `/api/engine/knowledge/${id}/1`;
const api = "/api/engine";
const origin = "https://app.example.test";
const approvalFields = {
	recipients: ["broker@example.test"],
	subject: "Example LOI",
	body: "Example draft",
};

function memoryBucket() {
	const objects = new Map<
		string,
		{ bytes: Buffer<ArrayBuffer>; contentType: string }
	>();
	const put = async (
		key: string,
		bytes: Buffer,
		metadata: { contentType: string; sha256: string },
	) => {
		assert.equal(docFileBytes(bytes).sha256, metadata.sha256);
		const previous = objects.get(key);
		if (previous) {
			assert.deepEqual(previous, { bytes, contentType: metadata.contentType });
			return null;
		}
		objects.set(key, {
			bytes: Buffer.from(bytes),
			contentType: metadata.contentType,
		});
		return {};
	};
	const bindings = {
		DEAL_DOCUMENTS: {
			async head(key) {
				const file = objects.get(key);
				return file
					? {
							size: file.bytes.length,
							httpMetadata: { contentType: file.contentType },
						}
					: null;
			},
			async get(key) {
				const file = objects.get(key);
				return file ? { body: new Blob([file.bytes]).stream() } : null;
			},
			async put(key, data, { httpMetadata, sha256 }) {
				const bytes =
					data instanceof Uint8Array
						? Buffer.from(data)
						: Buffer.from(await new Response(data).arrayBuffer());
				return put(key, bytes, {
					contentType: httpMetadata.contentType,
					sha256,
				});
			},
			async delete(keys) {
				for (const key of [keys].flat()) objects.delete(key);
			},
		},
	} satisfies DocSkillBindings;
	return { objects, put, bindings };
}

const workbookPart = "xl/workbook.xml";
const sheetPart = "xl/worksheets/sheet.xml";
const wordPart = "word/document.xml";
const spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const office =
	"http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const rel = (type: string, target: string) =>
	`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${office}/${type}" Target="${target}"/></Relationships>`;
const run = (text: string) =>
	`<w:r><w:rPr><w:color w:val="C00000"/></w:rPr><w:t>${text}</w:t></w:r>`;
const cells = Object.fromEntries(
	Array.from({ length: 6 }, (_, i) => [`Summary!B${i + 4}`, (i + 1) * 100]),
);
function templateBytes(format: "xlsx" | "docx") {
	const isWord = format === "docx";
	const main = isWord ? wordPart : workbookPart;
	const parts = {
		"[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
			<Override PartName="/${main}" ContentType="${templateMime[format]}.main+xml"/>
			${isWord ? "" : `<Override PartName="/${sheetPart}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`}
			</Types>`,
		"_rels/.rels": rel("officeDocument", main),
		...(isWord
			? {
					[wordPart]: `<w:document xmlns:w="${word}"><w:body>
				<w:p>${run("[[FILL: Proposed ")}${run("TI allowance]]")}</w:p>
				<w:p>${run("[[FILL: Suite ")}${run("number]]")}</w:p>
				<w:p>${run("[[CLAUSE: loi_")}${run("exclusivity_clause]]")}</w:p>
				</w:body></w:document>`,
				}
			: {
					[workbookPart]: `<workbook xmlns="${spreadsheet}" xmlns:r="${office}"><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/></sheets></workbook>`,
					"xl/_rels/workbook.xml.rels": rel(
						"worksheet",
						"worksheets/sheet.xml",
					),
					[sheetPart]: `<worksheet xmlns="${spreadsheet}"><sheetData>
				${Object.keys(cells)
					.map((key) => {
						const cell = key.slice(8);
						return `<row r="${cell.slice(1)}"><c r="${cell}"><v>0</v></c></row>`;
					})
					.join("")}
				<row r="10"><c r="B10"><f>SUM(B4:B9)</f><v>0</v></c></row></sheetData></worksheet>`,
				}),
	};
	return packOpenXml(
		new Map(Object.entries(parts).map(([key, xml]) => [key, Buffer.from(xml)])),
	);
}

async function seed() {
	await db.query(`begin; ${await readSchema("copy-deal-files.sql")} commit;`);
	await db.query(`
		begin; set local engine.job = 'old_system';
		create or replace function next.knowledge_business_day() returns date language sql stable return date '${today}';
		insert into party (id, kind, name) values
			('${staff}', 'person', 'Example Staff'), ('${brand}', 'company', 'Example Partner Group'),
			('${bank}', 'company', 'Example Practice Bank'), ('${planner}', 'company', 'Example Space Planners'),
			('${contact}', 'person', 'Taylor Example');
		insert into app_user (id, slug) values ('${staff}', 'staff_non_partner');
		insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing;
		insert into party_role (party_id, role) values ('${bank}', 'vendor'), ('${planner}', 'vendor');
		insert into vendor_loan_program (party_id, loan_program) values ('${bank}', 'Example Dental 100%');
		insert into party_company (person_id, company_id) values ('${contact}', '${planner}');
		insert into party_email (party_id, address, label, is_primary)
		values ('${contact}', 'taylor@example-planners.test', 'work', true),
			('${other}', 'copy@example.test', 'work', true);
		insert into client_brand (location_id, brand_id, started_on) values ('${client}', '${brand}', '2026-01-01');
		update party set name = 'Example Dental' where id = '${client}';
		insert into practice_stage (slug, label) values ('established', 'Established') on conflict do nothing;
		update party_role set practice_stage = 'established' where party_id = '${client}' and role = 'client';
		insert into phase values ('negotiation', 'Negotiation'), ('due_diligence', 'Due diligence'), ('closing', 'Closing') on conflict do nothing;
		insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase') on conflict do nothing;
		insert into deal_reason values ('relocation', 'Relocation'), ('start_up', 'Start-up') on conflict do nothing;
		insert into market (name) values ('Example Metro');
		insert into market_county (market_id, county_fips) select id, '01001' from market where name = 'Example Metro';
		update deal set name = 'Dr. Example''s Metro Deal', kind = 'lease', reason = 'relocation',
			market_id = (select id from market where name = 'Example Metro') where id = '${deal}';
		insert into deal (id, name, owner_user_id, kind, reason) values
			('${cash}', 'Example Startup Purchase', '${owner}', 'purchase', 'start_up'),
			('${closing}', 'Example Closing Lease', '${owner}', 'lease', null);
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${deal}', '2026-02-01', 'negotiation'), ('${cash}', '2026-02-01', 'due_diligence'), ('${closing}', '2026-02-01', 'closing');
		with properties as (
			insert into property (address) values ('100 Example Medical Pkwy'), ('200 Example Oak Blvd') returning id
		), options as (
			insert into deal_property (deal_id, property_id) select '${deal}', id from properties returning property_id
		)
		insert into offer (deal_id, property_id, round, from_party_id, from_role, offered_at, status)
		select '${deal}', property_id, row_number() over (order by property_id), '${client}', 'client', '2026-11-10', 'countered'
		from options;
		insert into activity (id, kind, happened_at, summary) values
			('${note}', 'note', '2026-10-15', 'Example shared evidence'),
			('${legacyMail}', 'email', '2026-10-15', 'Example reply source');
		insert into activity_about (activity_id, deal_id) values ('${note}', '${deal}');
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${legacyMail}', 'legacy@example.test', 'sender@example.test', 'Example reply source', 'Example email body.');
		insert into activity_about (activity_id, deal_id) values ('${legacyMail}', '${deal}');
		insert into email_mailbox (activity_id, user_id) values ('${legacyMail}', '${owner}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence) values
			('${managed}', '${mail}', '${owner}', 'old_system', 'Example reply', '${fill}', 'Example evidence'),
			('${legacy}', '${legacyMail}', '${owner}', 'old_system', 'Example reply', '${fill}', 'Example evidence');
		update email_template set name = '${templateName}' where key = 'rfp_loi';
		insert into email_template_variant (template_key, space, source_file) values
			('rfp_loi', 'existing', 'Example Existing.emltpl'), ('rfp_loi', 'new_construction', 'Example New.emltpl'),
			('financials', null, 'Example Financials.emltpl'), ('closing_documents', null, 'Example Closing.emltpl'),
			('lease_execution', null, 'Example Execution.emltpl'), ('vendor_meeting_request', null, 'Example Vendor.emltpl'),
			('due_diligence_timeline', null, 'Example Timeline.emltpl');
		insert into email_template_part (variant_id, field, position, kind, text, label, fills_from, options)
		select v.id, p.field, p.position, p.kind, p.text, p.label, p.fills_from, p.options
		from email_template_variant v cross join (values
			('subject', 0, 'fill', null, 'Deal', 'deal.name', null),
			('body', 0, 'text', 'Hello ', null, null, null),
			('body', 1, 'fill', null, 'Client', 'party.client.name', null),
			('body', 2, 'text', E',\\n\\nTerm: ', null, null, null),
			('body', 3, 'choose', null, null, null, array['5-year initial term', '10-year initial term']),
			('body', 4, 'text', E'.\\nAllowance: ', null, null, null),
			('body', 5, 'fill', null, 'Tenant improvement allowance', null, null),
			('body', 6, 'text', E'.\\n\\nBest,\\nExample Partner', null, null, null)
		) as p(field, position, kind, text, label, fills_from, options) where v.template_key = 'rfp_loi';
		insert into email_template_part (variant_id, field, position, kind, label, fills_from)
		select v.id, p.field, p.position, 'fill', p.label, p.source
		from email_template_variant v cross join (values
			('subject', 0, 'Vendor name', 'party.vendor.name'),
			('body', 0, 'Vendor first name', 'party.vendor.first_name'),
			('body', 1, 'Vendor email', 'party.vendor.email')
		) as p(field, position, label, source) where v.template_key = 'vendor_meeting_request';
		insert into email_template_part (variant_id, field, position, kind, text)
		select id, 'body', 0, 'text', template_key from email_template_variant
		where template_key in ('financials', 'closing_documents', 'lease_execution');
		insert into email_template_part (variant_id, field, position, kind, text)
		select id, field, 0, 'text', wording from email_template_variant
		cross join (values ('subject', 'Example timeline'), ('body', 'Please review the due diligence timeline.')) as part(field, wording)
		where template_key = 'due_diligence_timeline';
		insert into document (id, deal_id, name, r2_key, r2_bucket, content_type, sha256, bytes, kind)
		values ('${clauseDoc}', '${deal}', 'Example Clause.pdf', 'sha256/${clauseHash}', 'deal_documents', 'application/pdf', '${clauseHash}', 120, 'loi');
		insert into document_extraction (id, document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		values ('${extraction}', '${clauseDoc}', '${deal}', '2026-11-10', 'text_layer', 'v1', 'page-text.v1', 'produced', array['Example clause evidence.']);
		commit;
		create temporary table knowledge_inventory_input (document jsonb not null);
		create temporary table knowledge_ontology_input (document jsonb not null);
	`);
}

const tiScope = { concept: "ti_allowance", phase: "negotiation" };
const tiLink = { concept: "ti_allowance", enforcement: "advisory" };
const benchmark = {
	kind: "rule_of_thumb",
	measure: "space_per_operatory",
	unit: "square_feet_per_operatory",
	amount: 120,
};
const corpus = {
	old: {
		...benchmark,
		title: "Example Metro TI Allowance v1",
		scopes: [tiScope],
		concept_links: [tiLink],
	},
	standard: {
		...benchmark,
		title: "Example Metro TI Allowance Standard v2",
		notes:
			"Buildout allowance financing.\n## Shell Allowance\nExample shell.\n## Turnkey Allowance\nExample turnkey.",
		scopes: [tiScope],
		concept_links: [tiLink],
		supersedes: [{ source_key: "old", child_key: "old" }],
	},
	peer: {
		...benchmark,
		title: "Example Metro Secondary TI Benchmark",
		notes: "Buildout allowance financing.",
		scopes: [tiScope],
		concept_links: [tiLink],
	},
	advisory: {
		kind: "company_rule",
		title: advisoryTitle,
		gate_on: ["advisory"],
		scopes: [{ concept: "example_partner_program" }],
		concept_links: [
			{ concept: "example_partner_program", enforcement: "mandatory_read" },
		],
	},
	gate: {
		kind: "company_rule",
		title: gateTitle,
		notes: clause,
		gate_on: ["email_draft", "document_draft"],
		scopes: [{ concept: "competing_leverage" }],
		concept_links: [
			{ concept: "competing_leverage", enforcement: "mandatory_read" },
			{ concept: "loi_exclusivity_clause", enforcement: "mandatory_read" },
		],
	},
	private: {
		kind: "company_rule",
		title: "Partner A Private Negotiation Note",
		visibility: "private",
		private_to_user_id: owner,
		scopes: [{ deal_id: cash }],
	},
	lender: {
		kind: "lender_term",
		title: lenderTitle,
		notes: "Buildout allowance financing snapshot.",
		observed_on: snapshotDate,
		vendor_party_id: bank,
		loan_program: "Example Dental 100%",
		measure: "ltv",
		unit: "fraction",
		amount: 1,
	},
	mail: {
		kind: "company_rule",
		title: "Email-Sourced TI Escalation Note",
		scopes: [{ deal_id: deal }],
		sources: [{ activity_id: mail }],
	},
	lesson: {
		kind: "lesson",
		title: "Historical Lesson: Verify Shell Delivery Condition",
		notes: "Buildout allowance financing history.",
		observed_on: "2025-11-20",
		historical: true,
	},
};
type Item = keyof typeof corpus;
const ontology = {
	concepts: [
		{
			slug: "example_partner_program",
			label: "Example Partner Program",
			kind: "posture",
		},
		{
			slug: "ti_allowance",
			label: "Tenant Improvement Allowance",
			kind: "term",
		},
		{
			slug: "loi_exclusivity_clause",
			label: "LOI Exclusivity Clause",
			kind: "clause",
		},
	].map((entry) => ({ ...entry, definition: entry.label })),
	synonyms: [
		{ alias: "example partner", concept: "example_partner_program" },
		{ alias: "buildout allowance", concept: "ti_allowance" },
	],
	template_links: [
		{
			concept: "competing_leverage",
			email_template_key: "rfp_loi",
			enforcement: "mandatory_template",
		},
	],
};

const inventory = Object.entries(corpus).map(([key, item]) => ({
	source_key: key,
	source_locator: `Example evidence for ${key}`,
	source_record: { original: key },
	disposition: "copied",
	destinations: [
		{
			child_key: key,
			visibility: "shared",
			notes: "Example brokerage guidance.",
			topics: ["deal_follow_up"],
			sources: [{ activity_id: note }],
			...item,
		},
	],
}));

async function copyInventory(input: typeof inventory) {
	await db.query("truncate pg_temp.knowledge_inventory_input");
	await db.query("insert into pg_temp.knowledge_inventory_input values ($1)", [
		JSON.stringify(input),
	]);
	try {
		await db.query(await readSchema("copy-knowledge.sql"));
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}

const authSecret = randomBytes(32).toString("hex");
const sessions = new Map<string, { Cookie: string; "x-carr-csrf": string }>();

async function signIn() {
	await db.query(await readSchema("partner-auth.sql"));
	await db.query(
		`with partners as (
			insert into doctorcre_auth."user"
				(id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
			select id::text, id, 'Example Partner', id || '@example.test', true, now(), now()
			from unnest($1::uuid[]) as id returning id
		)
		insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
		select id, id, 'google', id, now(), now() from partners`,
		[[owner, other]],
	);
	await withPartnerAuth(
		{ appOrigin: origin, connectionString, secret: authSecret },
		async ({ auth }) => {
			const { internalAdapter } = await auth.$context;
			for (const id of [owner, other]) {
				const session = await internalAdapter.createSession(id);
				const {
					rows: [row],
				} = await db.query<{ csrfToken: string }>(
					'select "csrfToken" from doctorcre_auth.session where id = $1',
					[session.id],
				);
				assert.ok(row);
				const signature = createHmac("sha256", authSecret)
					.update(session.token)
					.digest("base64");
				sessions.set(id, {
					Cookie: `__Host-doctorcre_session=${encodeURIComponent(`${session.token}.${signature}`)}`,
					"x-carr-csrf": row.csrfToken,
				});
			}
		},
	);
}

function browser(
	path: string,
	body?: object,
	partner: string | null = owner,
	bindings: DocSkillBindings = {},
) {
	return partnerApp.request(
		`${origin}${api}${path}`,
		{
			method: body === undefined ? "GET" : "POST",
			headers: {
				...(partner && sessions.get(partner)),
				Origin: origin,
				"Sec-Fetch-Site": "same-origin",
				"Content-Type": "application/json",
			},
			...(body && { body: JSON.stringify(body) }),
		},
		{
			...env(),
			OUTLOOK_REPLY_SENDER: exampleReplySender,
			...bindings,
			PARTNER_AUTH_DATABASE: { connectionString },
			PARTNER_APP_ORIGIN: origin,
			PARTNER_AUTH_SECRET: authSecret,
		},
	);
}

async function status(response: Response, expected: number) {
	assert.equal(response.status, expected, await response.clone().text());
	return response;
}

async function json<T>(
	response: Response | Promise<Response>,
	expected = 200,
): Promise<T> {
	return (await status(await response, expected)).json<T>();
}

async function state(id: string) {
	const {
		rows: [row],
	} = await db.query<{
		state: string;
		claim_id: string | null;
		claim_until: string | null;
		claim_state: DocClaimState | null;
		answer: {
			proposal?: unknown;
			caveats?: unknown;
			sources: {
				ref: { kind: string; id: string };
				version?: number;
				href: string;
				label: string;
			}[];
		} | null;
		share_sources: unknown[] | null;
	}>(
		"select state, claim_id, claim_until, claim_state, answer, share_sources from doc_turn where id = $1",
		[id],
	);
	assert.ok(row);
	return row;
}

async function pools(id: string, reads: number, knowledge_reads: number) {
	const { claim_state } = await state(id);
	assert.ok(claim_state);
	assert.partialDeepStrictEqual(claim_state, { reads, knowledge_reads });
	return claim_state;
}

async function pins(id: string, items: string[]) {
	const { rows } = await db.query(
		"select item_id, version from doc_knowledge_revision where turn_id = $1 order by item_id",
		[id],
	);
	assert.deepEqual(
		rows,
		[...items].sort().map((item_id) => ({ item_id, version: 1 })),
	);
}

async function answered(id: string) {
	const row = await state(id);
	assert.partialDeepStrictEqual(row, {
		state: "answered",
		claim_id: null,
		claim_until: null,
		claim_state: null,
	});
	assert.ok(row.answer);
	return row.answer;
}

type Claim = {
	claim_id: string;
	turn: { id: string };
	run_with?: { provider: string };
};
const answer = (text: string, sources: string[], proposal?: unknown) => ({
	kind: "answer",
	text,
	sources,
	...(proposal !== undefined && { proposal }),
});
const replyFields = {
	to: "sender@example.test",
	cc: "copy@example.test",
	subject: "Example reply",
	document_ids: [],
};
const save = (fields: object) => ({ idempotency_key: randomUUID(), ...fields });

test("Brokerage knowledge synthetic trace S1–S5", async (t) => {
	await setup();
	t.after(cleanup);
	await seed();
	await signIn();
	const {
		rows: [ownerUser],
	} = await db.query<{ slug: string }>(
		"select slug from app_user where id = $1",
		[owner],
	);
	assert.ok(ownerUser);
	const previous = Object.getOwnPropertyDescriptor(
		globalThis,
		"FixedLengthStream",
	);
	Object.defineProperty(globalThis, "FixedLengthStream", {
		configurable: true,
		value: class extends TransformStream<Uint8Array, Uint8Array> {
			constructor(expectedBytes: number) {
				let bytes = 0;
				super({
					transform(chunk, output) {
						bytes += chunk.byteLength;
						output.enqueue(chunk);
					},
					flush() {
						assert.equal(bytes, expectedBytes);
					},
				});
			}
		},
	});
	t.after(() => {
		if (previous)
			Object.defineProperty(globalThis, "FixedLengthStream", previous);
		else Reflect.deleteProperty(globalThis, "FixedLengthStream");
	});
	const bucket = memoryBucket();
	const itemIds = new Map<Item, string>();
	const item = (key: Item) => {
		const id = itemIds.get(key);
		assert.ok(id, `Missing copied item ${key}`);
		return id;
	};
	const manifest = async (
		keys: Item[],
		effective_on = today,
	): Promise<BatchApprovalManifest> => {
		const items: BatchApprovalManifest["items"] = [];
		for (const key of keys) {
			const item_id = item(key);
			const expected_sha256 = await canonicalRevisionSha256(db, item_id, 1);
			assert.ok(expected_sha256);
			items.push({ item_id, version: 1, expected_sha256 });
		}
		return {
			approving_partner: ownerUser.slug,
			effective_on,
			last_checked_on: today,
			items,
		};
	};

	const { credential } = await issue(owner);
	const mac = (
		path: string,
		body?: object,
		boundary: string = docLinkPromptBoundary,
	) =>
		worker.request(
			`${api}/doc/link/${path}`,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Doc-Link-Readiness": "ready",
					"Doc-Link-Prompt-Boundary": boundary,
					"Content-Type": "application/json",
				},
				...(body && { body: JSON.stringify(body) }),
			},
			env(),
		);
	const queue = (
		question: string,
		context?: object,
		conversation_id?: string,
	) =>
		json<{ turn: { id: string }; conversation_id: string }>(
			browser(
				"/doc/turns",
				save({
					question,
					...(context && { context }),
					...(conversation_id && { conversation_id }),
				}),
			),
			202,
		);
	const claimNext = async (turn: string) => {
		const claim = await json<Claim>(await mac("claim"));
		assert.equal(claim.turn.id, turn);
		return claim;
	};
	const launchDealSkill = async (
		skill: "requirement_email" | "compare_lois",
	) => {
		const { conversation_id } = await json<{ conversation_id: string }>(
			browser(`/doc/skill-sessions/deal/${deal}/${skill}`, save({})),
		);
		const {
			turns: [turn],
		} = await json<{ turns: { id: string }[] }>(
			browser(`/doc/conversations/${conversation_id}`),
		);
		assert.ok(turn);
		return claimNext(turn.id);
	};
	const call = async <T>(
		claim: Claim,
		name: string,
		args: object,
		isError = false,
	): Promise<T> => {
		const response = await send(
			credential,
			claim.claim_id,
			undefined,
			bucket.bindings,
		)("tools/call", { name, arguments: args });
		assert.equal(response.headers.get("cache-control"), "no-store");
		const { result } = await json<{ result: ToolResult }>(response);
		assert.equal(
			Boolean(result.isError),
			isError,
			result.content[0]?.text ?? "",
		);
		const text = result.content[0]?.text;
		assert.ok(text);
		return JSON.parse(text ?? "null");
	};
	const refuse = async (
		claim: Claim,
		name: string,
		args: object,
		error: object,
	) => assert.deepEqual(await call(claim, name, args, true), error);
	const complete = (claim: Claim, payload: ReturnType<typeof answer>) =>
		mac("result", {
			claim_id: claim.claim_id,
			kind: "answered",
			answer: payload,
			...(claim.run_with && { provider: claim.run_with.provider }),
		});
	const finish = async (claim: Claim, payload: ReturnType<typeof answer>) => {
		await call(claim, "validate_answer", payload);
		await status(await complete(claim, payload), 204);
		return answered(claim.turn.id);
	};
	const readDeal = async (claim: Claim, id = deal) => {
		await call(claim, "find", {
			query: id === deal ? "Metro Deal" : id,
			kind: "deal",
		});
		return call<{
			brokerage_context: {
				active_concepts: { concept: string }[];
				mandatory_rules: object[];
				mandatory_templates: { kind: string; key: string }[];
			};
		}>(claim, "read", { source: `deal:${id}` });
	};
	const readItems = (claim: Claim, item_ids: string[], deal_id?: string) =>
		call<{
			items: {
				item_id: string;
				version: number;
				status: string;
				evidence_label: string;
				snapshot_date: string | null;
				notes: string | null;
				sources: object[];
			}[];
			unavailable_ids: string[];
		}>(claim, "read_knowledge_items", {
			item_ids,
			...(deal_id && { deal_id }),
		});
	const gateRefusal = () => ({
		status: 422,
		error: "mandatory_rules_unread",
		missing_rules: [
			{
				item_id: item("gate"),
				version: 1,
				title: gateTitle,
				concept: "competing_leverage",
			},
		],
	});
	const templateRefusal = () => ({
		status: 422,
		error: "template_required",
		template_key: "rfp_loi",
		template_name: templateName,
	});
	const report = async (statement: string, parameters: unknown[] = []) =>
		(await db.query(statement, parameters)).rows;
	const ontologyChanges = async () => {
		await db.query("begin; set local role engine");
		try {
			await db.query("select set_config('engine.user_id', $1, true)", [owner]);
			const tables =
				"('knowledge_concept','knowledge_concept_synonym','company_document_template','knowledge_concept_link','knowledge_supersession')";
			const engine = await report(
				`select table_name from next.change where table_name in ${tables}`,
			);
			await db.query("set local role engine_reader");
			const partner = await report(
				`select table_name from next_partner.change where table_name in ${tables}`,
			);
			return [...engine, ...partner];
		} finally {
			await db.query("rollback");
		}
	};

	const receipts = () =>
		report(
			"select knowledge_user_id, knowledge_item_id from save_receipt where verb = 'batch-decide-knowledge-revision' order by knowledge_item_id",
		);
	const releaseRows = () =>
		report(
			"select approved_revision, manifest, doc_email_draft_id, draft_id from reply_draft_release order by draft_id, approved_revision",
		);

	await t.test("R01 copy and replay the corpus", async () => {
		await db.query("insert into pg_temp.knowledge_ontology_input values ($1)", [
			JSON.stringify(ontology),
		]);
		await copyInventory(inventory);
		const copied = await db.query<{
			item_id: string;
			title: string;
			version: number;
			status: string;
			changed_at: string;
			gate_on: string[];
			approved_by_user_id: null;
			effective_on: null;
			search_vector: string;
		}>(
			"select item_id, title, version, status, changed_at, gate_on, approved_by_user_id, effective_on, search_vector from knowledge_revision order by title",
		);
		for (const row of copied.rows) {
			const entry = Object.entries(corpus).find(
				([, item]) => item.title === row.title,
			);
			assert.ok(entry);
			itemIds.set(entry[0] as Item, row.item_id);
			assert.equal(row.version, 1);
			assert.equal(row.status, entry[0] === "lesson" ? "reference" : "draft");
			assert.equal(row.approved_by_user_id, null);
			assert.equal(row.effective_on, null);
			assert.ok(row.search_vector);
			assert.deepEqual(
				row.gate_on,
				"gate_on" in entry[1] ? entry[1].gate_on : [],
			);
		}
		assert.equal(itemIds.size, 9);
		assert.deepEqual(
			await report(
				"select item_id, version, supersedes_item_id from knowledge_supersession",
			),
			[
				{
					item_id: item("standard"),
					version: 1,
					supersedes_item_id: item("old"),
				},
			],
		);
		assert.equal(
			(await report("select slug from knowledge_concept")).length,
			7,
		);
		assert.deepEqual(
			await report(
				"select alias, concept from knowledge_concept_synonym order by alias",
			),
			[...ontology.synonyms].reverse(),
		);
		assert.deepEqual(await ontologyChanges(), []);
		const snapshot = () =>
			report(`select relation, count(*)::int, max(changed_at) from (
			select 'item' as relation, changed_at from knowledge_item
			union all select 'revision', changed_at from knowledge_revision
			union all select 'scope', changed_at from knowledge_scope
			union all select 'concept', changed_at from knowledge_concept
			union all select 'synonym', changed_at from knowledge_concept_synonym
			union all select 'link', changed_at from knowledge_concept_link
			union all select 'supersession', changed_at from knowledge_supersession
		) rows group by relation order by relation`);
		const first = await snapshot();
		await copyInventory(inventory);
		assert.deepEqual(await snapshot(), first);
		await assert.rejects(
			copyInventory(
				inventory.map((row) =>
					row.source_key === "old"
						? { ...row, source_record: { original: "tampered" } }
						: row,
				),
			),
			{ code: "23514" },
		);
		assert.deepEqual(await snapshot(), first);
	});

	await t.test("R02 reject invalid approval manifests", async () => {
		const valid = await manifest(["old", "standard"]);
		const before = await report(
			"select * from knowledge_revision order by item_id",
		);
		const corrupt = "0".repeat(64);
		const expected = valid.items[1]?.expected_sha256;
		assert.ok(expected);
		await assert.rejects(
			approveKnowledgeBatch(connectionString, {
				...valid,
				items: valid.items.map((row, index) =>
					index === 1 ? { ...row, expected_sha256: corrupt } : row,
				),
			}),
			(error: Error) =>
				[item("standard"), "version=1", corrupt, expected].every((part) =>
					error.message.includes(part),
				),
		);
		await assert.rejects(
			approveKnowledgeBatch(connectionString, {
				...valid,
				approving_partner: "staff_non_partner",
			}),
			/partner/i,
		);
		assert.deepEqual(
			await report("select * from knowledge_revision order by item_id"),
			before,
		);
		assert.deepEqual(await receipts(), []);
	});

	await t.test("R03 approve and project revisions", async () => {
		const batches = [
			await manifest(["old"], "2026-06-01"),
			await manifest(["peer"], "2026-09-01"),
			await manifest([
				"standard",
				"advisory",
				"gate",
				"private",
				"lender",
				"mail",
				"lesson",
			]),
		];
		await approveOnSharedMail(db, mail, async () => {
			for (const [index, batch] of batches.entries())
				assert.deepEqual(await approveKnowledgeBatch(connectionString, batch), {
					decided: index === 2 ? 6 : 1,
					already_decided: index === 2 ? 1 : 0,
					approver: owner,
				});
		});
		const revisions = await report(
			"select item_id, status, effective_on::text, last_checked_on::text, approved_by_user_id, changed_by_user_id, changed_by_job from knowledge_revision order by item_id",
		);
		for (const revision of revisions) {
			if (revision.item_id === item("lesson")) {
				assert.partialDeepStrictEqual(revision, {
					status: "reference",
					approved_by_user_id: null,
				});
				continue;
			}
			const batch = batches.find(({ items }) =>
				items.some(({ item_id }) => item_id === revision.item_id),
			);
			assert.ok(batch);
			assert.partialDeepStrictEqual(revision, {
				status: "approved",
				effective_on: batch.effective_on,
				last_checked_on: today,
				approved_by_user_id: owner,
				changed_by_user_id: owner,
				changed_by_job: null,
			});
		}
		const first = await receipts();
		assert.equal(first.length, 8);
		for (const row of first) assert.equal(row.knowledge_user_id, owner);
		for (const batch of batches)
			assert.deepEqual(await approveKnowledgeBatch(connectionString, batch), {
				decided: 0,
				already_decided: batch.items.length,
				approver: owner,
			});
		assert.deepEqual(await receipts(), first);
		for (const key of ["standard", "gate"] as const) {
			const { revision: detail } = await json<{ revision: object }>(
				await browser(`/knowledge/${item(key)}/1`),
			);
			assert.partialDeepStrictEqual(
				detail,
				key === "standard"
					? {
							gate_on: [],
							supersedes: [item("old")],
							scopes: [{ phase: "negotiation", concept: "ti_allowance" }],
						}
					: { gate_on: ["email_draft", "document_draft"], supersedes: [] },
			);
		}
	});

	await t.test("R04 live knowledge, privacy and postures", async () => {
		await db.query("begin; set local role engine");
		try {
			await db.query("select set_config('engine.user_id', $1, true)", [owner]);
			assert.deepEqual(
				await report("select version from current_knowledge_revision($1)", [
					item("old"),
				]),
				[{ version: 1 }],
			);
			assert.deepEqual(
				await report("select version from live_knowledge_revision($1)", [
					item("old"),
				]),
				[],
			);
			assert.deepEqual(
				await report("select version from live_knowledge_revision($1)", [
					item("standard"),
				]),
				[{ version: 1 }],
			);
			assert.deepEqual(
				await report(
					"select * from deal_active_concepts($1) order by concept",
					[deal],
				),
				[
					{
						concept: "competing_leverage",
						label: "Competing leverage",
						kind: "posture",
						matched_by: "structural",
					},
					{
						concept: "example_partner_program",
						label: "Example Partner Program",
						kind: "posture",
						matched_by: "synonym",
					},
				],
			);
			assert.deepEqual(
				await report(
					"select * from deal_active_concepts($1) order by concept",
					[cash],
				),
				[
					{
						concept: "cash_deal_cya",
						label: "Cash purchase protection",
						kind: "posture",
						matched_by: "structural",
					},
					{
						concept: "de_novo_startup",
						label: "De novo start-up",
						kind: "posture",
						matched_by: "structural",
					},
				],
			);
			await db.query("select set_config('engine.user_id', $1, true)", [other]);
			for (const key of ["private", "mail"] as const)
				assert.deepEqual(
					await report("select version from live_knowledge_revision($1)", [
						item(key),
					]),
					[],
				);
		} finally {
			await db.query("rollback");
		}
	});

	const binaries = { xlsx: templateBytes("xlsx"), docx: templateBytes("docx") };
	const grid = {
		key: "example_loi_grid",
		name: "Example LOI Comparison Grid",
		file_name: "example_loi_grid.xlsx",
		role: "comparison_grid",
	};
	const letter = {
		key: "example_loi_letter",
		name: "Example Dental LOI Letter",
		file_name: "example_loi_letter.docx",
		role: "loi",
	};
	await t.test("R05 validate and load both templates", async () => {
		await using folder = await mkdtempDisposable(
			join(tmpdir(), "example-loi-"),
		);
		const templates = [
			{
				...grid,
				schema_spec: {
					cells: Object.fromEntries(
						Object.keys(cells).map((key) => [
							key,
							{ sheet: "Summary", cell: key.slice(8) },
						]),
					),
				},
			},
			{ ...letter, schema_spec: { clauses: ["loi_exclusivity_clause"] } },
		].map((entry) => ({
			...entry,
			phase: "negotiation",
			deal_kind: "lease",
		}));
		await writeFile(
			join(folder.path, "manifest.json"),
			JSON.stringify(templates),
		);
		await writeFile(join(folder.path, letter.file_name), binaries.docx);
		await writeFile(join(folder.path, grid.file_name), "broken");
		await assert.rejects(
			loadDocumentTemplates(db, bucket.put, folder.path),
			/Invalid xlsx template/,
		);
		assert.equal(bucket.objects.size, 0);
		assert.deepEqual(
			await report("select key from company_document_template"),
			[],
		);
		await writeFile(join(folder.path, grid.file_name), binaries.xlsx);
		const invalid = {
			...templates[1],
			schema_spec: { clauses: ["Not a clause key"] },
		};
		await writeFile(
			join(folder.path, "manifest.json"),
			JSON.stringify([templates[0], invalid]),
		);
		let puts = 0;
		await assert.rejects(
			loadDocumentTemplates(
				db,
				async (...args) => {
					puts++;
					return bucket.put(...args);
				},
				folder.path,
			),
			/Invalid document template schema/,
		);
		assert.equal(puts, 0);
		assert.deepEqual(
			await report("select key from company_document_template"),
			[],
		);
		await writeFile(
			join(folder.path, "manifest.json"),
			JSON.stringify(templates),
		);
		assert.deepEqual(await loadDocumentTemplates(db, bucket.put, folder.path), {
			changed: [grid.key, letter.key],
		});
		const first = await report(
			"select * from company_document_template order by key",
		);
		for (const [index, format] of (["xlsx", "docx"] as const).entries()) {
			const bytes = binaries[format];
			const { sha256, byte_count } = docFileBytes(bytes);
			const r2_key = `company-templates/${sha256}`;
			assert.partialDeepStrictEqual(first[index], {
				...templates[index],
				format,
				r2_key,
				sha256,
				bytes: byte_count,
				todo_key: null,
				retired_on: null,
			});
			assert.deepEqual(bucket.objects.get(r2_key), {
				bytes,
				contentType: templateMime[format],
			});
		}
		assert.deepEqual(await loadDocumentTemplates(db, bucket.put, folder.path), {
			changed: [],
		});
		assert.deepEqual(
			await report("select * from company_document_template order by key"),
			first,
		);
		await db.query(`begin; set local engine.job = 'old_system';
			insert into knowledge_concept_link (concept, document_template_key, enforcement)
			values ('competing_leverage', 'example_loi_grid', 'mandatory_template'); commit`);
		assert.deepEqual(await ontologyChanges(), []);
	});

	let conversation = "";
	let advisoryClaim: Claim;
	let advisoryAnswer: ReturnType<typeof answer>;
	const principalConcepts = ["competing_leverage", "example_partner_program"];
	await t.test("R06 plain lookup and outdated Doc link", async () => {
		const first = await queue(`Who owns ${dealName} and what phase is it in?`);
		conversation = first.conversation_id;
		await status(await mac("claim", undefined, "3"), 204);
		assert.equal((await state(first.turn.id)).state, "queued");
		assert.partialDeepStrictEqual(await json<object>(browser("/doc/link")), {
			reason: "Update Doc on this Mac",
			readiness_code: "doc_unavailable",
		});
		const claim = await claimNext(first.turn.id);
		assert.deepEqual((await state(first.turn.id)).claim_state, {
			reads: 0,
			knowledge_reads: 0,
			sources: {},
			prompt_released: false,
		});
		for (const wrong of ["", "x".repeat(43)]) {
			await status(await send(wrong, claim.claim_id)("tools/list"), 401);
		}
		const { result } = await json<{ result: { tools: { name: string }[] } }>(
			await send(
				credential,
				claim.claim_id,
				undefined,
				bucket.bindings,
			)("tools/list"),
		);
		const names = result.tools.map(({ name }) => name);
		for (const name of [
			"search_knowledge",
			"read_knowledge_items",
			"draft_from_template",
			"draft_from_file_template",
		])
			assert.ok(names.includes(name));
		assert.ok(!names.includes("stage_skill_result"));
		const { brokerage_context: context } = await readDeal(claim);
		assert.deepEqual(
			context.active_concepts.map(({ concept }) => concept),
			principalConcepts,
		);
		assert.deepEqual(context.mandatory_rules, [
			{
				...gateRefusal().missing_rules[0],
				gate_on: ["email_draft", "document_draft"],
			},
		]);
		assert.deepEqual(
			context.mandatory_templates.map(({ kind, key }) => ({ kind, key })),
			[
				{ kind: "document", key: grid.key },
				{ kind: "email", key: "rfp_loi" },
			],
		);
		const claimState = await pools(first.turn.id, 2, 0);
		assert.deepEqual(Object.keys(claimState.sources), [dealKey]);
		assert.ok(!Object.hasOwn(claimState, "template_drafts"));
		assert.ok(!Object.hasOwn(claimState, "skill_artifact"));
		const saved = await finish(
			claim,
			answer("Example One owns the deal. It is in negotiation.", [dealKey]),
		);
		assert.deepEqual(saved.sources, [
			{
				ref: { kind: "deal", id: deal },
				label: dealName,
				href: `/deals?deal=${deal}`,
			},
		]);
		assert.ok(!Object.hasOwn(saved, "caveats"));
		assert.equal(saved.proposal, null);
		const ruleSources = await report(
			"select id from knowledge_source where item_id = $1",
			[item("gate")],
		);
		assert.deepEqual(
			new Set((await state(first.turn.id)).share_sources),
			new Set([
				{ kind: "deal", id: deal },
				{ kind: "knowledge", id: item("gate"), version: 1 },
				...ruleSources.map(({ id }) => ({ kind: "knowledge_source", id })),
			]),
		);
		await pins(first.turn.id, []);
		const second = await queue("Who owns the cash purchase?");
		const cashClaim = await claimNext(second.turn.id);
		await readDeal(cashClaim, cash);
		await pools(second.turn.id, 2, 0);
		await finish(cashClaim, answer("Example One owns it.", [`deal:${cash}`]));
	});

	type Card = {
		item_id: string;
		version: number;
		kind: string;
		title: string;
		precedence_tier: string;
		evidence_label: string;
		headings: string[];
		snippet: string;
		effective_on: string | null;
		last_checked_on: string | null;
		observed_on: string | null;
		freshness: { due_on: string; stale: boolean } | null;
		gate_on: string[];
		concepts: string[];
		recency_winner: boolean;
		newer_peer: object | null;
	};
	await t.test("R07 rank uncitable search cards", async () => {
		await db.query(await readSchema("add-doc-shared-chats.sql"));
		const turn = await queue(
			"What buildout allowance, financing snapshot, and example partner rules apply to our competing LOIs?",
			undefined,
			conversation,
		);
		advisoryClaim = await claimNext(turn.turn.id);
		await readDeal(advisoryClaim);
		const result = await call<{
			cards: Card[];
			active_concepts: { concept: string }[];
			total_matches: number;
			truncated: boolean;
		}>(advisoryClaim, "search_knowledge", {
			query: "buildout allowance financing",
			deal_id: deal,
		});
		const { cards } = result;
		assert.ok(cards.length <= 8);
		assert.equal(result.truncated, result.total_matches > 8);
		assert.deepEqual(
			result.active_concepts.map(({ concept }) => concept),
			principalConcepts,
		);
		assert.ok(cards.every(({ item_id }) => item_id !== item("old")));
		const tiers = [
			"partner_override",
			"current_carr_standard",
			"dated_snapshot",
			"historical_lesson",
		];
		const order = cards.map(({ precedence_tier }) =>
			tiers.indexOf(precedence_tier),
		);
		assert.deepEqual(order, [...order].sort());
		const card = (key: Item) => {
			const found = cards.find(({ item_id }) => item_id === item(key));
			assert.ok(found, `Missing card ${key}`);
			assert.deepEqual(Object.keys(found).sort(), [
				"concepts",
				"effective_on",
				"evidence_label",
				"freshness",
				"gate_on",
				"headings",
				"item_id",
				"kind",
				"last_checked_on",
				"newer_peer",
				"observed_on",
				"precedence_tier",
				"recency_winner",
				"snippet",
				"title",
				"version",
			]);
			assert.ok(found.snippet.length <= 240);
			return found;
		};
		const standard = card("standard");
		const peer = card("peer");
		assert.ok(cards.indexOf(standard) < cards.indexOf(peer));
		assert.partialDeepStrictEqual(standard, {
			precedence_tier: "current_carr_standard",
			evidence_label: "approved_knowledge",
			headings: ["Shell Allowance", "Turnkey Allowance"],
			recency_winner: true,
			newer_peer: null,
		});
		assert.partialDeepStrictEqual(peer, {
			recency_winner: false,
			newer_peer: {
				item_id: item("standard"),
				version: 1,
				title: corpus.standard.title,
				effective_on: today,
			},
		});
		const { share_sources } = await state(turn.turn.id);
		for (const item_id of [peer.item_id, standard.item_id])
			assert.ok(
				share_sources?.some((ref) =>
					isDeepStrictEqual(ref, {
						kind: "knowledge",
						id: item_id,
						version: 1,
					}),
				),
			);
		assert.deepEqual(card("advisory").gate_on, ["advisory"]);
		assert.deepEqual(card("gate").gate_on, ["email_draft", "document_draft"]);
		assert.partialDeepStrictEqual(card("lender"), {
			precedence_tier: "dated_snapshot",
			evidence_label: "dated_lender_snapshot",
			observed_on: snapshotDate,
			recency_winner: true,
			newer_peer: null,
		});
		assert.partialDeepStrictEqual(card("lesson"), {
			precedence_tier: "historical_lesson",
			evidence_label: "historical_lesson",
			observed_on: "2025-11-20",
			effective_on: null,
			last_checked_on: null,
			recency_winner: false,
			newer_peer: null,
		});
		assert.deepEqual(Object.keys((await pools(turn.turn.id, 2, 1)).sources), [
			dealKey,
		]);
	});

	await t.test("R08 refuse skim citations", async () => {
		const key = k(item("standard"));
		const error = {
			status: 422,
			error: "unread_knowledge_citation",
			missing_keys: [key],
		};
		const payload = answer("Example TI.", [dealKey, key]);
		await refuse(advisoryClaim, "validate_answer", payload, error);
		assert.deepEqual(
			await json(await complete(advisoryClaim, payload), 422),
			error,
		);
		const request = send(credential, advisoryClaim.claim_id);
		const { result } = await json<{ result: ToolResult }>(
			await request("tools/call", {
				name: "validate_answer",
				arguments: answer("Unread deal.", [`deal:${cash}`]),
			}),
		);
		assert.equal(result.isError, true);
		assert.match(result.content[0]?.text ?? "", /Doc cited an unread record/);
		assert.partialDeepStrictEqual(await state(advisoryClaim.turn.id), {
			state: "working",
			claim_id: advisoryClaim.claim_id,
			answer: null,
		});
		await pins(advisoryClaim.turn.id, []);
	});

	await t.test("R09 refuse unread advisory rules", async () => {
		const response = await complete(
			advisoryClaim,
			answer("Example deal advice.", [dealKey]),
		);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.deepEqual(await json(response, 422), {
			status: 422,
			error: "mandatory_advisory_rules_unread",
			missing_rules: [
				{
					item_id: item("advisory"),
					version: 1,
					title: advisoryTitle,
					concept: "example_partner_program",
				},
			],
		});
		assert.partialDeepStrictEqual(await state(advisoryClaim.turn.id), {
			state: "working",
			claim_id: advisoryClaim.claim_id,
			answer: null,
		});
		await pools(advisoryClaim.turn.id, 2, 1);
		await pins(advisoryClaim.turn.id, []);
	});

	await t.test("R10 read and persist full revisions", async () => {
		const ids = [item("advisory"), item("standard"), item("lender")];
		const first = await readItems(advisoryClaim, ids, deal);
		assert.deepEqual(first.unavailable_ids, []);
		assert.deepEqual(
			first.items.map(({ item_id, version }) => ({ item_id, version })),
			ids.map((item_id) => ({ item_id, version: 1 })),
		);
		assert.partialDeepStrictEqual(first.items[2], {
			evidence_label: "dated_lender_snapshot",
			snapshot_date: snapshotDate,
		});
		assert.ok(
			first.items.every(
				({ notes, sources }) =>
					typeof notes === "string" && sources.length === 1,
			),
		);
		await pools(advisoryClaim.turn.id, 2, 2);
		const next = await readItems(
			advisoryClaim,
			[item("lesson"), item("old")],
			deal,
		);
		assert.deepEqual(next.unavailable_ids, [item("old")]);
		assert.equal(next.items.length, 1);
		assert.partialDeepStrictEqual(next.items[0], {
			item_id: item("lesson"),
			status: "reference",
			evidence_label: "historical_lesson",
			snapshot_date: "2025-11-20",
		});
		const { sources } = await pools(advisoryClaim.turn.id, 2, 3);
		for (const [key, evidence_label, snapshot_date] of [
			["advisory", "approved_knowledge", today],
			["standard", "approved_knowledge", today],
			["lender", "dated_lender_snapshot", snapshotDate],
			["lesson", "historical_lesson", "2025-11-20"],
		] as const) {
			const id = item(key);
			assert.deepEqual(sources[k(id)], {
				ref: { kind: "knowledge", id },
				label: corpus[key].title,
				href: href(id),
				version: 1,
				evidence_label,
				snapshot_date,
			});
			assert.ok(
				Object.values(sources).some(
					(source) =>
						"parent_knowledge_key" in source &&
						source.parent_knowledge_key === k(id),
				),
			);
		}
		assert.ok((await state(advisoryClaim.turn.id)).share_sources);
	});

	await t.test("R11 require the lender caveat", async () => {
		const sources = [
			dealKey,
			...(["advisory", "standard", "lender", "lesson"] as const).map((key) =>
				k(item(key)),
			),
		];
		const error = {
			status: 422,
			error: "dated_snapshot_requires_caveat",
			items: [
				{
					item_id: item("lender"),
					version: 1,
					title: lenderTitle,
					evidence_label: "dated_lender_snapshot",
					snapshot_date: snapshotDate,
				},
			],
		};
		for (const text of [
			"Verify live terms with Example Practice Bank.",
			`Snapshot from ${snapshotDate}.`,
		])
			await refuse(
				advisoryClaim,
				"validate_answer",
				answer(text, sources),
				error,
			);
		assert.deepEqual(
			await json(
				await complete(advisoryClaim, answer("Old snapshot.", sources)),
				422,
			),
			error,
		);
		await pools(advisoryClaim.turn.id, 2, 3);
		advisoryAnswer = answer(
			`Snapshot from ${snapshotDate} — verify live terms with Example Practice Bank.`,
			sources,
		);
	});

	await t.test("R12 save citations and the caveat", async () => {
		const saved = await finish(advisoryClaim, advisoryAnswer);
		assert.deepEqual(saved.caveats, [
			{
				item_id: item("lender"),
				version: 1,
				title: lenderTitle,
				kind: "dated_lender_snapshot",
				snapshot_date: snapshotDate,
				text: `Snapshot from ${snapshotDate} — verify live terms with lender`,
			},
		]);
		const keys = ["advisory", "standard", "lender", "lesson"] as const;
		assert.deepEqual(
			saved.sources.slice(1),
			keys.map((key) => ({
				ref: { kind: "knowledge", id: item(key) },
				label: corpus[key].title,
				href: href(item(key)),
				version: 1,
			})),
		);
		await pins(advisoryClaim.turn.id, keys.map(item));
	});

	type Shared = {
		turns: { id: string; answer: { sources: { href: string }[] } }[];
		review_token: string;
		withheld_turn_count: number;
	};
	await t.test("R13 share the safe prefix", async () => {
		const pending = await queue(
			"What does the example email say?",
			undefined,
			conversation,
		);
		const turn = await claimNext(pending.turn.id);
		const privateRead = await readItems(turn, [item("mail")]);
		assert.equal(privateRead.items[0]?.sources.length, 1);
		await pools(turn.turn.id, 0, 1);
		await finish(
			turn,
			answer("The email records an example escalation.", [k(item("mail"))]),
		);
		await pins(turn.turn.id, [item("mail")]);
		const shareRoute = `/doc/conversations/${conversation}/shares`;
		const recipient = { recipient_user_id: other };
		const preview = await json<Shared>(
			browser(`${shareRoute}/preview`, recipient),
		);
		assert.equal(preview.turns.length, 2);
		assert.equal(preview.withheld_turn_count, 1);
		const { share_id } = await json<{ share_id: string }>(
			browser(shareRoute, {
				...recipient,
				review_token: preview.review_token,
			}),
			201,
		);
		const shared = await json<Shared>(
			browser(`/doc/shares/${share_id}`, undefined, other),
		);
		assert.equal(shared.turns[1]?.id, advisoryClaim.turn.id);
		assert.equal(shared.turns.length, 2);
		assert.equal(shared.withheld_turn_count, 1);
		assert.ok(!JSON.stringify(shared).includes(item("mail")));
		assert.deepEqual(
			shared.turns[1]?.answer.sources.slice(1).map(({ href }) => href),
			(["advisory", "standard", "lender", "lesson"] as const).map((key) =>
				href(item(key)),
			),
		);
		assert.deepEqual(
			await report(
				"select conversation_id, owner_user_id, recipient_user_id from doc_chat_share where id = $1",
				[share_id],
			),
			[
				{
					conversation_id: conversation,
					owner_user_id: owner,
					recipient_user_id: other,
				},
			],
		);
		const membership = async (allow: boolean) => {
			await db.query("begin; set local engine.job = 'old_system'");
			try {
				await db.query(
					allow
						? "insert into email_mailbox (activity_id, user_id) values ($1, $2)"
						: "delete from email_mailbox where activity_id = $1 and user_id = $2",
					[mail, other],
				);
				await db.query("commit");
			} catch (error) {
				await db.query("rollback");
				throw error;
			}
		};
		await membership(true);
		const expanded = await json<Shared>(
			browser(`${shareRoute}/preview`, recipient),
		);
		assert.equal(expanded.turns.length, 3);
		const expandedShare = await json<{ share_id: string }>(
			browser(shareRoute, {
				...recipient,
				review_token: expanded.review_token,
			}),
			201,
		);
		const sharedPath = `/doc/shares/${expandedShare.share_id}`;
		const beforeRevocation = await json<Shared>(
			browser(sharedPath, undefined, other),
		);
		assert.equal(beforeRevocation.turns.length, 3);
		await membership(false);
		const afterRevocation = await json<Shared>(
			browser(sharedPath, undefined, other),
		);
		assert.equal(afterRevocation.turns.length, 2);
		assert.equal(afterRevocation.withheld_turn_count, 1);
		assert.partialDeepStrictEqual(
			await json<object>(
				browser(
					`${sharedPath}/continue`,
					{ review_token: beforeRevocation.review_token },
					other,
				),
				409,
			),
			{ error: "version_conflict" },
		);
	});

	await t.test(
		"share withholds private knowledge observations and their suffix after migration replay",
		async () => {
			await db.query(await readSchema("add-doc-shared-chats.sql"));
			const rule = randomUUID();
			const source = randomUUID();
			await db.query(`begin;
			select set_config('engine.user_id', '${owner}', true);
			insert into knowledge_item (id, kind, private_to_user_id)
			values ('${rule}', 'company_rule', '${owner}');
			insert into knowledge_revision (item_id, version, title, notes, gate_on)
			values ('${rule}', 1, 'Example private auction rule', 'Example rule.', '{deal_save}');
			insert into knowledge_scope (item_id, version, deal_id) values ('${rule}', 1, '${cash}');
			insert into knowledge_source (id, item_id, version, locator)
			values ('${source}', '${rule}', 1, 'Example private guidance');
			insert into knowledge_revision_topic (item_id, version, topic) values ('${rule}', 1, 'deal_follow_up');
			select decide_knowledge_revision('${rule}', 1, 'draft', 'proposed');
			select decide_knowledge_revision('${rule}', 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day());
			commit;`);
			for (const observedBy of ["search", "deal read"] as const) {
				const safe = await queue("Find the closing deal.");
				const safeClaim = await claimNext(safe.turn.id);
				await readDeal(safeClaim, closing);
				await finish(
					safeClaim,
					answer("The example deal is closing.", [`deal:${closing}`]),
				);

				const observed = await queue(
					"Check example guidance.",
					undefined,
					safe.conversation_id,
				);
				const claim = await claimNext(observed.turn.id);
				await call(claim, "find", { query: cash, kind: "deal" });
				const key = `deal:${cash}`;
				const seen =
					observedBy === "search"
						? (
								await call<{ cards: { item_id: string }[] }>(
									claim,
									"search_knowledge",
									{
										deal_id: cash,
										query: "private auction rule",
									},
								)
							).cards
						: (
								await call<{
									brokerage_context: { mandatory_rules: { item_id: string }[] };
								}>(claim, "read", {
									source: key,
								})
							).brokerage_context.mandatory_rules;
				assert.ok(
					seen.some(({ item_id }) => item_id === rule),
					observedBy,
				);
				await refuse(
					claim,
					"validate_answer",
					answer("Example guidance.", [key, k(rule)]),
					{
						status: 422,
						error: "unread_knowledge_citation",
						missing_keys: [k(rule)],
					},
				);
				await finish(claim, answer("I found the example record.", [key]));
				await pins(observed.turn.id, []);
				const { share_sources } = await state(observed.turn.id);
				assert.ok(
					share_sources?.some((ref) =>
						isDeepStrictEqual(ref, { kind: "knowledge", id: rule, version: 1 }),
					),
				);
				assert.ok(
					share_sources?.some((ref) =>
						isDeepStrictEqual(ref, { kind: "knowledge_source", id: source }),
					),
				);

				const suffix = await queue(
					"Check the closing deal again.",
					undefined,
					safe.conversation_id,
				);
				const suffixClaim = await claimNext(suffix.turn.id);
				await readDeal(suffixClaim, closing);
				await finish(
					suffixClaim,
					answer("The example deal is still closing.", [`deal:${closing}`]),
				);

				const shareRoute = `/doc/conversations/${safe.conversation_id}/shares`;
				const recipient = { recipient_user_id: other };
				const preview = await json<Shared>(
					browser(`${shareRoute}/preview`, recipient),
				);
				assert.deepEqual(
					preview.turns.map(({ id }) => id),
					[safe.turn.id],
				);
				assert.equal(preview.withheld_turn_count, 2);
				const { share_id } = await json<{ share_id: string }>(
					browser(shareRoute, {
						...recipient,
						review_token: preview.review_token,
					}),
					201,
				);
				const shared = await json<Shared>(
					browser(`/doc/shares/${share_id}`, undefined, other),
				);
				assert.deepEqual(
					shared.turns.map(({ id }) => id),
					[safe.turn.id],
				);
				assert.equal(shared.withheld_turn_count, 2);
			}
		},
	);

	await t.test(
		"a shared reference lesson requires access to its sole mailbox source",
		async () => {
			const lesson = randomUUID();
			await db.query(`begin;
			select set_config('engine.user_id', '${owner}', true);
			insert into knowledge_item (id, kind) values ('${lesson}', 'lesson');
			insert into knowledge_revision (item_id, version, title, notes)
			values ('${lesson}', 1, 'Example mailbox lesson', 'Example private lesson evidence.');
			insert into knowledge_source (item_id, version, activity_id) values ('${lesson}', 1, '${mail}');
			select decide_knowledge_revision('${lesson}', 1, 'draft', 'reference');
			commit;`);
			await status(await browser(`/knowledge/${lesson}/1`), 200);
			await status(
				await browser(`/knowledge/${lesson}/1`, undefined, other),
				404,
			);
		},
	);

	let emailClaim: Claim;
	const makeEmail = (subject: string, body: string) => ({
		kind: "new_email",
		source: dealKey,
		recipients: approvalFields.recipients,
		subject,
		body,
	});
	const freehand = makeEmail("Example freehand draft", "Example body.");
	const emailAnswer = (proposal: object) =>
		answer("Review this email.", [dealKey, k(item("gate"))], proposal);
	const allProposalPaths = async (
		claim: Claim,
		proposal: object,
		result: object,
		sources = [dealKey],
	) => {
		const payload = answer("Review the draft.", sources, proposal);
		await refuse(claim, "propose_save", proposal, result);
		await refuse(claim, "validate_answer", payload, result);
		assert.deepEqual(await json(await complete(claim, payload), 422), result);
	};
	await t.test("R14 refuse unread rules before drafting", async () => {
		emailClaim = await launchDealSkill("requirement_email");
		await call(emailClaim, "read", { source: dealKey });
		await allProposalPaths(emailClaim, freehand, gateRefusal());
		assert.ok(
			!Object.hasOwn(await pools(emailClaim.turn.id, 1, 0), "template_drafts"),
		);
		assert.deepEqual(await report("select id from doc_email_draft"), []);
	});

	await t.test("R15 require a QuickPart", async () => {
		await readItems(emailClaim, [item("gate")], deal);
		await allProposalPaths(emailClaim, freehand, templateRefusal(), [
			dealKey,
			k(item("gate")),
		]);
		const claimState = await pools(emailClaim.turn.id, 1, 1);
		assert.ok(claimState.sources[k(item("gate"))]);
		assert.ok(!Object.hasOwn(claimState, "template_drafts"));
	});

	type Draft = {
		status: string;
		template: { key: string; name: string };
		subject: string;
		body: string;
		questions?: { axis: string }[];
		unfilled?: object[];
	};
	await t.test("R16 resolve phase, variants and vendor", async () => {
		const needed = await call<Draft>(emailClaim, "draft_from_template", {
			deal_id: deal,
		});
		assert.partialDeepStrictEqual(needed, {
			status: "choose_variant",
			template: { key: "rfp_loi", name: templateName },
			questions: [{ axis: "space" }],
		});
		await allProposalPaths(
			emailClaim,
			freehand,
			{
				...templateRefusal(),
				error: "template_variant_undecided",
				unresolved_axes: ["space"],
			},
			[dealKey, k(item("gate"))],
		);
		const vendor = await call<Draft>(emailClaim, "draft_from_template", {
			event: "partner_asks_to_meet_vendor",
			deal_id: deal,
			vendor_party_id: planner,
		});
		assert.equal(vendor.status, "drafted");
		assert.equal(vendor.subject, "Example Space Planners");
		assert.match(vendor.body, /Taylor.*taylor@example-planners\.test/su);
		assert.deepEqual(
			await report(
				"select party_id from deal_party where deal_id = $1 and party_id = $2",
				[deal, planner],
			),
			[],
		);
		assert.deepEqual(
			(await pools(emailClaim.turn.id, 1, 3)).template_drafts?.rfp_loi,
			{
				template_key: "rfp_loi",
				template_name: templateName,
				status: "choose_variant",
				unresolved_axes: ["space"],
				target: { kind: "deal", id: deal },
			},
		);
	});

	let email: {
		recipients: string[];
		subject: string;
		body: string;
		version: number;
		approval_id: string | null;
	};
	const emailRow = async () => {
		const {
			rows: [row],
		} = await db.query<typeof email>(
			"select recipients::text[], subject, body, version, approval_id from doc_email_draft where id = $1",
			[emailClaim.turn.id],
		);
		assert.ok(row);
		return row;
	};
	const emailRoute = () => `/doc/email-drafts/${emailClaim.turn.id}`;
	await t.test("R17 save the rendered QuickPart", async () => {
		const blocks = {
			after_opening: "We are comparing two Metro options this week.",
			before_signoff:
				"Please share your turnkey construction schedule as well.",
			ps: "Dr. Example can tour Tuesday afternoon.",
		};
		const draft = await call<Draft>(emailClaim, "draft_from_template", {
			deal_id: deal,
			answers: { space: "new_construction" },
			resolved_choices: [{ index: 0, chosen: "10-year initial term" }],
			custom_blocks: blocks,
		});
		assert.equal(draft.status, "drafted");
		assert.deepEqual(draft.body.split("\n\n"), [
			"Hello Example Dental,",
			blocks.after_opening,
			`Term: 10-year initial term.\nAllowance: ${fill}.`,
			blocks.before_signoff,
			"Best,\nExample Partner",
			`P.S. ${blocks.ps}`,
		]);
		assert.deepEqual(draft.unfilled, [
			{ kind: "fill", field: "body", label: "Tenant improvement allowance" },
		]);
		const proposal = makeEmail(draft.subject, draft.body);
		for (const changed of [
			makeEmail("Discarded subject", draft.body),
			makeEmail(draft.subject, "Discarded body"),
		])
			await allProposalPaths(emailClaim, changed, templateRefusal(), [
				dealKey,
				k(item("gate")),
			]);
		await call(
			emailClaim,
			"propose_save",
			makeEmail(` ${draft.subject} `, draft.body.replaceAll("\n", "\r\n")),
		);
		await call(emailClaim, "propose_save", proposal);
		assert.deepEqual(
			(await pools(emailClaim.turn.id, 1, 4)).template_drafts?.rfp_loi,
			{
				template_key: "rfp_loi",
				template_name: templateName,
				status: "drafted",
				target: { kind: "deal", id: deal },
				content: { subject: draft.subject, body: draft.body },
			},
		);
		const overBudget = await json<{ result: ToolResult }>(
			await send(credential, emailClaim.claim_id)("tools/call", {
				name: "search_knowledge",
				arguments: { query: "example" },
			}),
		);
		assert.equal(overBudget.result.isError, true);
		assert.match(
			overBudget.result.content[0]?.text ?? "",
			/Doc knowledge read limit exceeded/u,
		);
		await finish(emailClaim, emailAnswer(proposal));
		await pins(emailClaim.turn.id, [item("gate")]);
		email = await emailRow();
		assert.deepEqual(email, {
			recipients: approvalFields.recipients,
			subject: draft.subject,
			body: draft.body,
			version: 1,
			approval_id: null,
		});
		assert.deepEqual(
			await report(
				"select target_kind, target_id from doc_email_draft where id = $1",
				[emailClaim.turn.id],
			),
			[{ target_kind: "deal", target_id: deal }],
		);
	});

	await t.test(
		"vendor outreach requires the meeting QuickPart only for matched meetings",
		async () => {
			await db.query(`begin; set local engine.job = 'old_system';
		insert into knowledge_concept (slug, label, definition, kind)
		values ('vendor_meeting_request', 'Vendor meeting request', 'A request to meet a vendor.', 'term');
		insert into knowledge_concept_synonym (alias, concept) values ('meet the vendor', 'vendor_meeting_request');
		commit;`);
			const { conversation_id } = await json<{ conversation_id: string }>(
				browser(
					`/doc/skill-sessions/vendor/${planner}/vendor_outreach`,
					save({}),
				),
			);
			const {
				turns: [first],
			} = await json<{ turns: { id: string }[] }>(
				browser(`/doc/conversations/${conversation_id}`),
			);
			assert.ok(first);
			const vendorKey = `vendor:${planner}`;
			const initial = await claimNext(first.id);
			await call(initial, "read", { source: vendorKey });
			await finish(initial, answer("I found the vendor.", [vendorKey]));
			const launch = async (question: string) => {
				const turn = await queue(question, undefined, conversation_id);
				const claim = await claimNext(turn.turn.id);
				await call(claim, "read", { source: vendorKey });
				return claim;
			};
			const proposal = (subject: string, body: string) => ({
				kind: "new_email",
				source: vendorKey,
				recipients: ["taylor@example-planners.test"],
				subject,
				body,
			});
			const quote = await launch("Ask for a quote on space planning.");
			const quoteDraft = proposal(
				"Request for quote",
				"Please send a quote for space planning.",
			);
			await call(quote, "propose_save", quoteDraft);
			await finish(
				quote,
				answer("Review the quote request.", [vendorKey], quoteDraft),
			);

			const meeting = await launch("I'd like to meet the vendor.");
			const required = {
				status: 422,
				error: "template_required",
				template_key: "vendor_meeting_request",
				template_name: "Vendor meeting request",
			};
			await allProposalPaths(meeting, quoteDraft, required, [vendorKey]);
			const wrong = await call<Draft>(meeting, "draft_from_template", {
				event: "partner_asks_to_meet_vendor",
				vendor_party_id: bank,
			});
			assert.equal(wrong.status, "drafted");
			await allProposalPaths(
				meeting,
				proposal(wrong.subject, wrong.body),
				required,
				[vendorKey],
			);
			const rendered = await call<Draft>(meeting, "draft_from_template", {
				event: "partner_asks_to_meet_vendor",
			});
			assert.equal(rendered.status, "drafted");
			const matched = proposal(rendered.subject, rendered.body);
			await call(meeting, "propose_save", matched);
			await finish(
				meeting,
				answer("Review the meeting request.", [vendorKey], matched),
			);
		},
	);

	await t.test(
		"an ordered requirement email uses its earlier new deal's stage and kind",
		async () => {
			const pending = await queue("Prepare a new deal and its email.");
			const claim = await claimNext(pending.turn.id);
			const clientKey = `client:${client}`;
			const cashKey = `deal:${cash}`;
			await call(claim, "find", { query: "Example Dental", kind: "client" });
			await call(claim, "find", { query: cash, kind: "deal" });
			const plan = (kind: string, subject: string, body: string) => ({
				kind: "save_plan",
				lines: [
					{
						line_id: "deal",
						kind: "new_deal",
						client: clientKey,
						fields: {
							name: "Example new deal",
							owner: ownerUser.slug,
							phase: " due_diligence ",
							kind: ` ${kind} `,
						},
					},
					{
						line_id: "email",
						kind: "requirement_email",
						target: { line_id: "deal" },
						fields: { subject, body, recipients: approvalFields.recipients },
					},
				],
			});
			const required = {
				status: 422,
				error: "template_required",
				template_key: "due_diligence_timeline",
				template_name: "Due diligence timeline",
			};
			await call(
				claim,
				"propose_save",
				plan("lease", "Freehand", "Example draft."),
			);
			await allProposalPaths(
				claim,
				plan("purchase", "Freehand", "Example draft."),
				required,
				[clientKey, cashKey],
			);
			const wrong = await call<Draft>(claim, "draft_from_template", {
				deal_id: cash,
			});
			assert.equal(wrong.status, "drafted");
			await allProposalPaths(
				claim,
				plan("purchase", wrong.subject, wrong.body),
				required,
				[clientKey, cashKey],
			);
			const unbound = await call<Draft>(claim, "draft_from_template", {
				template_key: "due_diligence_timeline",
			});
			assert.equal(unbound.status, "drafted");
			await allProposalPaths(
				claim,
				plan("purchase", unbound.subject, unbound.body),
				required,
				[clientKey, cashKey],
			);
			const rendered = await call<Draft>(claim, "draft_from_template", {
				template_key: "due_diligence_timeline",
				line_id: "deal",
			});
			assert.equal(rendered.status, "drafted");
			const matched = plan("purchase", rendered.subject, rendered.body);
			await call(claim, "propose_save", matched);
			await finish(
				claim,
				answer("Review the plan.", [clientKey, cashKey], matched),
			);
		},
	);

	await t.test(
		"an unbound reply binds its selected exact email after two mail reads",
		async () => {
			const pending = await queue("Reply about the example offer.");
			const claim = await claimNext(pending.turn.id);
			await call(claim, "read_mail", { activity_id: mail });
			await call(claim, "read_mail", { activity_id: legacyMail });
			await readItems(claim, [item("gate")], deal);
			assert.equal(
				await call(claim, "draft_from_template", {
					template_key: "rfp_loi",
					email_id: randomUUID(),
				}),
				null,
			);
			const rendered = await call<Draft>(claim, "draft_from_template", {
				template_key: "rfp_loi",
				email_id: legacyMail,
				answers: { space: "new_construction" },
			});
			assert.equal(rendered.status, "drafted");
			const sources = [`email:${mail}`, `email:${legacyMail}`];
			const proposal = (id: string) => ({
				kind: "reply_draft",
				source: `email:${id}`,
				basis: {
					reason: "The message calls for the approved reply template.",
					evidence: [{ kind: "email", id }],
				},
				subject: rendered.subject,
				body: rendered.body,
			});
			await allProposalPaths(claim, proposal(mail), templateRefusal(), sources);
			const reply = proposal(legacyMail);
			await call(claim, "propose_save", reply);
			await finish(claim, answer("Review the reply.", sources, reply));
		},
	);

	const replyPath = (id: string) => `/reply-drafts/${id}/submission`;
	const fillError = (version: number, marker = fill) => ({
		error: "unfilled_template_slots",
		version,
		slots: [{ field: "body", marker }],
	});
	const docApproval = (body = email.body) =>
		save({
			version: email.version,
			cc: replyFields.cc,
			recipients: email.recipients,
			subject: email.subject,
			body,
		});
	const replySubmission = (version: number, isManaged: boolean, body: string) =>
		save({
			...replyFields,
			version,
			body,
			...(isManaged && { delivery_contract: "managed" }),
		});
	await t.test("R18 preserve and fence mailbox slots", async () => {
		await status(
			await browser(
				`${emailRoute()}/edit`,
				save({ version: 1, body: email.body }),
				null,
			),
			401,
		);
		await status(
			await browser(`${emailRoute()}/approval`, docApproval(), other),
			404,
		);
		assert.partialDeepStrictEqual(
			await json<object>(
				browser(replyPath(managed), replySubmission(1, true, fill), other),
				403,
			),
			{ error: "not_mailbox_owner" },
		);
		await status(
			await browser(
				`${emailRoute()}/edit`,
				save({ version: 1, body: `${email.body}\nEdited.` }),
			),
			200,
		);
		email = await emailRow();
		assert.equal(email.version, 2);
		assert.equal(email.approval_id, null);
		assert.ok(email.body.includes(fill));
		assert.partialDeepStrictEqual(
			await json<object>(
				browser(`${emailRoute()}/approval`, docApproval()),
				409,
			),
			fillError(2),
		);
		await status(
			await browser(
				`/reply-drafts/${managed}/edit`,
				save({
					version: 1,
					subject: replyFields.subject,
					body: `Edited. ${fill}`,
				}),
			),
			200,
		);
		assert.partialDeepStrictEqual(
			await json<object>(
				browser(replyPath(managed), replySubmission(2, true, fill)),
				409,
			),
			fillError(2),
		);
		assert.partialDeepStrictEqual(
			await json<object>(
				browser(replyPath(legacy), replySubmission(1, false, fill)),
				409,
			),
			fillError(1),
		);
		assert.partialDeepStrictEqual(
			await json<object>(
				browser(replyPath(legacy), replySubmission(1, false, "[[FILL: broken")),
				409,
			),
			fillError(1, "[[FILL: broken"),
		);
		assert.deepEqual(
			await report("select status from reply_draft where id in ($1, $2)", [
				managed,
				legacy,
			]),
			[{ status: "pending" }, { status: "pending" }],
		);
		assert.deepEqual(await releaseRows(), []);
	});

	await t.test("R19 freeze clean releases", async () => {
		const filled = email.body.replace(fill, "$65.00/RSF");
		await status(
			await browser(`${emailRoute()}/edit`, save({ version: 2, body: filled })),
			200,
		);
		email = await emailRow();
		assert.equal(email.version, 3);
		const approval = docApproval();
		await status(await browser(`${emailRoute()}/approval`, approval), 200);
		email = await emailRow();
		assert.equal(email.version, 4);
		assert.ok(email.approval_id);
		const first = await releaseRows();
		assert.equal(first.length, 1);
		assert.partialDeepStrictEqual(first[0], {
			approved_revision: 4,
			doc_email_draft_id: emailClaim.turn.id,
			manifest: { body: filled },
		});
		await status(await browser(`${emailRoute()}/approval`, approval), 200);
		assert.deepEqual(await releaseRows(), first);
		for (const [id, version, isManaged] of [
			[managed, 2, true],
			[legacy, 1, false],
		] as const) {
			await status(
				await browser(
					replyPath(id),
					replySubmission(version, isManaged, "Allowance $65.00/RSF."),
				),
				200,
			);
		}
		const releases = await releaseRows();
		assert.equal(releases.length, 2);
		for (const row of releases) {
			assert.match(row.manifest.body, /\$65\.00\/RSF/u);
			assert.doesNotMatch(row.manifest.body, /\[\[(?:FILL|CHOOSE):/u);
		}
		assert.deepEqual(
			await report("select status from reply_draft where id in ($1, $2)", [
				managed,
				legacy,
			]),
			[{ status: "approved" }, { status: "approved" }],
		);
		await db.query(
			`with chat as (insert into doc_conversation (owner_user_id) values ($1) returning id),
			turn as (
				insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key, request_hash, question, context, state, answer)
				select $2, id, $1, 1, $2, 'example', 'Draft review', $3, 'answered', $4 from chat returning conversation_id
			)
			insert into doc_email_draft (id, owner_user_id, conversation_id, target_kind, target_id, recipients, subject, body)
			select $2, $1, conversation_id, 'deal', $5, $6, $7, $8 from turn`,
			[
				owner,
				clauseDraft,
				{
					kind: "deal",
					id: deal,
					skill: "clause_comments",
					comments: [
						{
							id: randomUUID(),
							revision: 1,
							document_id: clauseDoc,
							extraction_id: randomUUID(),
							content_hash: clauseHash,
							page: 1,
							start: 0,
							end: 7,
							quote: "Example",
						},
					],
				},
				answer("Review.", [], {
					kind: "new_email",
					target: {
						ref: { kind: "deal", id: deal },
						label: dealName,
						href: `/deals?deal=${deal}`,
					},
					...approvalFields,
				}),
				deal,
				approvalFields.recipients,
				approvalFields.subject,
				approvalFields.body,
			],
		);
		for (const action of ["edit", "approval"]) {
			assert.partialDeepStrictEqual(
				await json<object>(
					browser(
						`/doc/email-drafts/${clauseDraft}/${action}`,
						save({
							version: 1,
							...approvalFields,
							...(action === "approval" && { cc: replyFields.cc }),
						}),
					),
					409,
				),
				{
					error: "draft_changed",
					reason: "destination_unavailable",
					version: 1,
				},
			);
		}
		assert.equal((await releaseRows()).length, 2);
	});

	const templateArgs = (
		template_key: string,
		values: Record<string, string | number>,
	) => ({ template_key, deal_id: deal, values });
	let gridClaim: Claim;
	let gridArtifact: ReturnType<typeof documentTemplateArtifact.parse>;
	let letterClaim: Claim;
	let letterArtifact: ReturnType<typeof documentTemplateArtifact.parse>;
	const stagedKey = (claim: Claim, sha256: string) =>
		`doc-skills/${claim.turn.id}/${sha256}`;
	const stagedBytes = (claim: Claim, artifact: { sha256: string }) => {
		const object = bucket.objects.get(stagedKey(claim, artifact.sha256));
		assert.ok(object);
		assert.equal(docFileBytes(object.bytes).sha256, artifact.sha256);
		return object.bytes;
	};
	const externalArtifact = async (
		claim: Claim,
		template: typeof grid,
		format: "docx" | "xlsx",
		unfilled_slots: { label: string }[],
	) => {
		const { skill_artifact } = await pools(
			claim.turn.id,
			2,
			format === "xlsx" ? 3 : 2,
		);
		const artifact = documentTemplateArtifact.parse(skill_artifact);
		const { sha256 } = artifact;
		assert.deepEqual(artifact, {
			kind: "document_template",
			deal_id: deal,
			deal_name: dealName,
			template_key: template.key,
			format,
			sha256,
			preview_href: `${api}/doc/turns/${claim.turn.id}/skill-artifact/${sha256}`,
			name: template.file_name,
			document_kind: format === "docx" ? "loi" : "other",
			unfilled_slots,
		});
		assert.notEqual(sha256, docFileBytes(binaries[format]).sha256);
		return artifact;
	};
	const finishArtifact = async (
		claim: Claim,
		artifact: typeof gridArtifact,
		include = false,
	) => {
		const payload = answer(
			"Review the staged file.",
			[k(item("gate"))],
			include ? artifact : undefined,
		);
		await refuse(claim, "validate_answer", payload, {
			status: 422,
			error: "proposal_target_not_cited",
			missing_keys: [dealKey],
		});
		const saved = await finish(claim, {
			...payload,
			sources: [dealKey, ...payload.sources],
		});
		assert.deepEqual(saved.proposal, artifact);
		await pins(claim.turn.id, [item("gate")]);
	};
	await t.test("R20 protect spreadsheet formula cells", async () => {
		const turn = await queue(
			`Fill the Example LOI Comparison Grid for ${dealName}.`,
		);
		gridClaim = await claimNext(turn.turn.id);
		await readDeal(gridClaim);
		await refuse(
			gridClaim,
			"draft_from_file_template",
			templateArgs(grid.key, { "Summary!B4": 10 }),
			gateRefusal(),
		);
		await pools(turn.turn.id, 2, 0);
		await readItems(gridClaim, [item("gate")], deal);
		await refuse(
			gridClaim,
			"draft_from_file_template",
			templateArgs(grid.key, { "Summary!B10": 999 }),
			{
				status: 422,
				error: "formula_cell_protected",
				sheet: "Summary",
				cell: "B10",
			},
		);
		const claimState = await pools(turn.turn.id, 2, 2);
		assert.ok(claimState.sources[k(item("gate"))]);
		assert.ok(!Object.hasOwn(claimState, "skill_artifact"));
		assert.ok(
			![...bucket.objects.keys()].some((key) =>
				key.startsWith(`doc-skills/${gridClaim.turn.id}/`),
			),
		);
	});

	await t.test("R21 stage and save the Excel proposal", async () => {
		const result = await call(
			gridClaim,
			"draft_from_file_template",
			templateArgs(grid.key, cells),
		);
		gridArtifact = await externalArtifact(gridClaim, grid, "xlsx", []);
		assert.deepEqual(result, gridArtifact);
		const bytes = stagedBytes(gridClaim, gridArtifact);
		assert.equal(await isCompleteWorkbook(bytes), true);
		const zip = openXmlPackage(bytes);
		assert.ok(zip);
		const sheet = (await openXmlPart(zip.get(sheetPart)))?.toString("utf8");
		assert.ok(sheet);
		for (const [key, value] of Object.entries(cells))
			assert.match(
				sheet,
				new RegExp(`<c r="${key.slice(8)}"[^>]*><v>${value}</v></c>`),
			);
		assert.match(sheet, /<c r="B10"><f>SUM\(B4:B9\)<\/f>/u);
		assert.match(
			(await openXmlPart(zip.get(workbookPart)))?.toString("utf8") ?? "",
			/fullCalcOnLoad="1"/u,
		);
		await finishArtifact(gridClaim, gridArtifact);
	});

	const artifactPath = (artifact: { preview_href: string }) =>
		artifact.preview_href.slice(api.length);
	const checkDownload = async (
		artifact: typeof gridArtifact,
		bytes: Buffer,
	) => {
		const response = await status(
			await browser(artifactPath(artifact), undefined, owner, bucket.bindings),
			200,
		);
		assert.equal(
			response.headers.get("content-type"),
			templateMime[artifact.format],
		);
		assert.match(
			response.headers.get("content-disposition") ?? "",
			/^attachment/u,
		);
		assert.ok(
			response.headers.get("content-disposition")?.includes(artifact.name),
		);
		assert.equal(response.headers.get("cache-control"), "private, no-store");
		assert.equal(response.headers.get("x-content-type-options"), "nosniff");
		assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
	};
	const confirmationBody = ({ kind, deal_id, sha256 }: typeof gridArtifact) =>
		save({ edits: { kind, deal_id, sha256 } });
	const confirm = (claim: Claim, body: object) =>
		json<{ result: { document_id: string }; replayed?: true }>(
			browser(
				`/doc/turns/${claim.turn.id}/confirmation`,
				body,
				owner,
				bucket.bindings,
			),
		);
	const document = (id: string) =>
		report(
			"select id, deal_id, name, sha256, kind from document where sha256 = $1",
			[id],
		);
	const checkDocument = async (artifact: typeof gridArtifact, id: string) =>
		assert.deepEqual(await document(artifact.sha256), [
			{
				id,
				deal_id: deal,
				name: artifact.name,
				sha256: artifact.sha256,
				kind: artifact.document_kind,
			},
		]);
	const fileOnce = async (claim: Claim, artifact: typeof gridArtifact) => {
		assert.deepEqual(await document(artifact.sha256), []);
		const body = confirmationBody(artifact);
		const first = await confirm(claim, body);
		assert.deepEqual(first, {
			result: {
				kind: "document_template",
				deal_id: deal,
				document_id: first.result.document_id,
				href: `${api}/documents/${first.result.document_id}`,
			},
		});
		assert.deepEqual(await confirm(claim, body), { ...first, replayed: true });
		await checkDocument(artifact, first.result.document_id);
	};

	await t.test("R22 download and file Excel once", async () => {
		const path = artifactPath(gridArtifact);
		assert.partialDeepStrictEqual(
			await json<object>(browser(path, undefined, other, bucket.bindings), 404),
			{ error: "not_found" },
		);
		const key = stagedKey(gridClaim, gridArtifact.sha256);
		const original = bucket.objects.get(key);
		assert.ok(original);
		bucket.objects.set(key, { ...original, bytes: Buffer.from("TAMPERED") });
		try {
			assert.partialDeepStrictEqual(
				await json<object>(
					browser(path, undefined, owner, bucket.bindings),
					409,
				),
				{ error: "target_changed" },
			);
		} finally {
			bucket.objects.set(key, original);
		}
		await checkDownload(gridArtifact, original.bytes);
		await fileOnce(gridClaim, gridArtifact);
	});

	await t.test("R23 stage and save the Word proposal", async () => {
		const turn = await queue(
			"Draft the Example Dental LOI Letter with $65.00/RSF TI allowance.",
		);
		letterClaim = await claimNext(turn.turn.id);
		await readDeal(letterClaim);
		await readItems(letterClaim, [item("gate")], deal);
		const result = await call(letterClaim, "draft_from_file_template", {
			...templateArgs(letter.key, {
				"Proposed TI allowance": "$65.00/RSF & TurnkeySpec",
			}),
			clause_keys: ["loi_exclusivity_clause"],
		});
		letterArtifact = await externalArtifact(letterClaim, letter, "docx", [
			{ label: "Suite number" },
		]);
		assert.deepEqual(result, letterArtifact);
		const bytes = stagedBytes(letterClaim, letterArtifact);
		assert.equal(await isCompleteWordDocument(bytes), true);
		const xml = (
			await openXmlPart(openXmlPackage(bytes)?.get(wordPart))
		)?.toString("utf8");
		assert.ok(xml);
		assert.match(
			xml,
			/<w:r>(?:<w:rPr><\/w:rPr>)?<w:t[^>]*>\$65\.00\/RSF &amp; TurnkeySpec<\/w:t><\/w:r>/u,
		);
		assert.match(
			xml,
			/<w:r><w:rPr><w:color w:val="C00000"\s*\/><\/w:rPr><w:t[^>]*>\[\[FILL: Suite number\]\]/u,
		);
		assert.ok(xml.includes(clause));
		assert.ok(!xml.includes("[[CLAUSE:"));
		await finishArtifact(letterClaim, letterArtifact, true);
	});

	await t.test("R24 file Word and verify #1816 routes", async () => {
		await checkDownload(
			letterArtifact,
			stagedBytes(letterClaim, letterArtifact),
		);
		await fileOnce(letterClaim, letterArtifact);
		assert.equal(
			(
				await report(
					"select id from document where deal_id = $1 and id <> $2",
					[deal, clauseDoc],
				)
			).length,
			2,
		);
		const anchor = {
			document_id: clauseDoc,
			content_hash: clauseHash,
			extraction_id: extraction,
			page: 1,
			start: 0,
			end: 7,
			quote: "Example",
		};
		const comments = `/deals/${deal}/documents/${clauseDoc}/comments`;
		await status(
			await browser(
				comments,
				save({
					content_hash: clauseHash,
					extraction_id: extraction,
					page: 1,
					start: 0,
					end: 7,
					quote: "Example",
					comment: "Review example clause.",
				}),
			),
			201,
		);
		await status(await browser(comments, undefined, other), 200);
		const turn = await queue("What does the anchored clause say?", {
			kind: "deal",
			id: deal,
			clause: anchor,
		});
		const claim = await claimNext(turn.turn.id);
		const read = await call<{
			brokerage_context: { active_concepts: object[] };
		}>(claim, "read", { source: dealKey });
		assert.equal(read.brokerage_context.active_concepts.length, 2);
		const text = await call<{ source: string; pages: string[] }>(
			claim,
			"read_document_text",
			{
				document_id: clauseDoc,
				extraction_id: extraction,
			},
		);
		assert.equal(text.source, `document:${clauseDoc}`);
		assert.ok(JSON.stringify(text.pages).includes("Example clause evidence."));
		const response = await send(credential, claim.claim_id)("tools/call", {
			name: "propose_save",
			arguments: { kind: "knowledge_draft", text: "Example v2 draft." },
		});
		const invalid = await json<{ result: ToolResult }>(response);
		assert.equal(invalid.result.isError, true);
		assert.match(
			invalid.result.content[0]?.text ?? "",
			/knowledge_draft|Invalid arguments/u,
		);
		const saved = await finish(
			claim,
			answer("The source records an example clause.", [dealKey, text.source]),
		);
		assert.equal(saved.sources[1]?.ref.kind, "document");
		assert.equal(saved.sources[1]?.ref.id, clauseDoc);
		assert.match(saved.sources[1]?.href ?? "", new RegExp(clauseDoc));
		const history = await json<{ fields: object[] }>(
			browser(`/deals/${deal}/field-history`),
		);
		assert.ok(history.fields.length > 0);
		const visits = `/records/deal/${deal}/visits`;
		const visit = await json<{
			snapshot_receipt: string;
			baseline: boolean;
			record_id: string;
		}>(browser(visits));
		assert.partialDeepStrictEqual(visit, { baseline: true, record_id: deal });
		assert.partialDeepStrictEqual(
			await json<object>(
				browser(visits, save({ snapshot_receipt: visit.snapshot_receipt })),
			),
			{ ok: true, baseline_established: true },
		);
		assert.deepEqual(await ontologyChanges(), []);
		assert.equal((await receipts()).length, 8);
		assert.equal((await releaseRows()).length, 2);
	});

	await t.test(
		"Contract controls for skill staging, closing templates and unauthorized draft inputs",
		async () => {
			const claim = await launchDealSkill("compare_lois");
			const { result } = await json<{ result: { tools: { name: string }[] } }>(
				await send(
					credential,
					claim.claim_id,
					undefined,
					bucket.bindings,
				)("tools/list"),
			);
			assert.ok(result.tools.some(({ name }) => name === "stage_skill_result"));
			await refuse(
				claim,
				"draft_from_file_template",
				templateArgs(grid.key, cells),
				{ status: 404, error: "not_found" },
			);
			await pools(claim.turn.id, 0, 0);
			await call(claim, "read", { source: dealKey });
			await readItems(claim, [item("gate")], deal);
			const artifact = documentTemplateArtifact.parse(
				await call(
					claim,
					"draft_from_file_template",
					templateArgs(grid.key, cells),
				),
			);
			const mismatched = await send(
				credential,
				claim.claim_id,
				undefined,
				bucket.bindings,
			)("tools/call", {
				name: "validate_answer",
				arguments: answer("Review the staged file.", [dealKey], {
					...artifact,
					name: "Other.xlsx",
				}),
			});
			assert.equal(
				(await json<{ result: ToolResult }>(mismatched)).result.isError,
				true,
			);
			await finishArtifact(claim, artifact);
			const closingTurn = await queue("Draft the closing email.");
			const closingClaim = await claimNext(closingTurn.turn.id);
			await readDeal(closingClaim, closing);
			const draft = await call<Draft>(closingClaim, "draft_from_template", {
				deal_id: closing,
			});
			assert.partialDeepStrictEqual(draft, {
				status: "drafted",
				template: { key: "closing_documents" },
			});
			assert.equal(
				await call(closingClaim, "draft_from_template", { deal_id: cash }),
				null,
			);
			await finish(
				closingClaim,
				answer("The closing draft is ready.", [`deal:${closing}`]),
			);
		},
	);

	await t.test(
		"A previously staged grid can file against the standard kinds",
		async () => {
			const turn = await queue("Fill another example workbook.");
			const claim = await claimNext(turn.turn.id);
			await readDeal(claim);
			await readItems(claim, [item("gate")], deal);
			const artifact = documentTemplateArtifact.parse(
				await call(
					claim,
					"draft_from_file_template",
					templateArgs(grid.key, { ...cells, "Summary!B4": 150 }),
				),
			);
			await finishArtifact(claim, artifact);
			await db.query(
				`update doc_turn set answer = jsonb_set(answer #- '{proposal,deal_name}',
			'{proposal,document_kind}', '"comparison_grid"'::jsonb) where id = $1`,
				[turn.turn.id],
			);
			await fileOnce(claim, artifact);
		},
	);
	await t.test(
		"Doc cannot propose a reply to a self note captured by the other partner",
		async () => {
			const source = randomUUID();
			const address = "field-notes@broker.example.test";
			const body = "Call the designer tomorrow.";
			await db.query(`begin; set local engine.job='mail_capture'; set local engine.user_id='${other}';
			insert into party_email(party_id,address,label) values ('${other}','${address}','work');
			insert into activity(id,kind,happened_at) values ('${source}','email',now());
			insert into email(activity_id,message_id,sender,subject,body,authored,history)
				values ('${source}','${source}','${address}','Field notes','${body}','${body}','');
			insert into email_recipient(activity_id,position,address,kind) values ('${source}',0,'${address}','to');
			insert into email_mailbox(activity_id,user_id) values ('${source}','${other}');
			insert into activity_about(activity_id,deal_id) values ('${source}','${deal}');
			set local engine.user_id='${owner}';
			insert into email_mailbox(activity_id,user_id) values ('${source}','${owner}');
			insert into proposal(kind,activity_id,activity_kind,deal_id,what,evidence,proposed_by_job)
				values ('next_step','${source}','email','${deal}','Call the designer','${body}','mail_capture');
			commit`);
			const pending = await queue("Read this field reminder.");
			const claim = await claimNext(pending.turn.id);
			assert.ok(await call(claim, "read_mail", { activity_id: source }));
			const key = `email:${source}`;
			const proposed = {
				kind: "reply_draft",
				source: key,
				subject: "Checking in",
				body: "An invented reply.",
				basis: {
					reason: "Draft a reply to the reminder.",
					evidence: [{ kind: "email", id: source }],
				},
			};
			const result = await call<{ error: string }>(
				claim,
				"validate_answer",
				answer("Review the reply.", [key], proposed),
				true,
			);
			assert.equal(result.error, "reply_evidence_unavailable");
			assert.deepEqual(
				await report("select id from reply_draft where email_activity_id=$1", [
					source,
				]),
				[],
			);
			await finish(claim, answer("Call the designer tomorrow.", [key]));
		},
	);
});
