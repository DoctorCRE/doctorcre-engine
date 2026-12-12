import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { loadNextSection, withSnapshot } from "../scripts/test-database.ts";
import { docFileBytes } from "./doc-file-binding.ts";
import {
	documentTemplateArtifact,
	isCompleteWordDocument,
	templateMime,
} from "./doc-file-templates.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { docLinkPromptBoundary } from "./doc-prompt.ts";
import { claimDocWork } from "./doc-queue.ts";
import type { DocSkillBindings } from "./doc-skill-results.ts";
import {
	isCompleteWorkbook,
	openXmlPackage,
	openXmlPart,
	packOpenXml,
} from "./doc-workbook.ts";
import { readSchema } from "./test-copy.ts";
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
	sameNameDeal,
	send,
	setupDocMcpFixture,
	tool,
} from "./test-doc-mcp.ts";
import worker from "./worker.ts";

const concept = "sample_plan_review";
const alias = "drawing signoff";
const topic = "compliance_and_policy";
const ruleTitle = "Example Plan Release Rule";
const rule = randomUUID();
const draft = randomUUID();
const declined = randomUUID();
const lesson = randomUUID();
const followUp = randomUUID();
const replyPlaybook = randomUUID();
const filingPlaybook = randomUUID();
const filing = randomUUID();
const filingMail = randomUUID();
const local = randomUUID();
const corporate = randomUUID();
const dealSource = `deal:${deal}`;
const mailSource = `email:${mail}`;
const ruleSource = `knowledge:${rule}:1`;

async function seed() {
	await db.query(await readSchema("add-doc-preferences.sql"));
	await db.query(`begin; set local engine.job = 'old_system';
		insert into phase (slug, label)
		select phase, phase from unnest(array['research', 'site_selection', 'negotiation', 'legal', 'due_diligence', 'closing']) phase;
		insert into deal_kind (slug, label) values ('lease', 'Lease');
		update deal set kind = 'lease' where id = '${deal}';
		select seed_knowledge_workflows();
		insert into knowledge_concept (slug, label, definition, kind)
		values ('${concept}', 'Plan review', 'Verify a drawing before release.', 'term');
		insert into knowledge_concept_synonym (alias, concept) values ('${alias}', '${concept}');
		insert into role (slug, label) values ('vendor', 'Vendor');
		insert into party (id, kind, name) values ('${local}', 'company', 'Z Example Fabrication');
		insert into party_role (party_id, role) values ('${local}', 'vendor');
		insert into corporate_vendor (id, slug, name, mvp, source)
		values ('${corporate}', 'example-fabrication', 'A Example Fabrication', true, 'example-directory');
		insert into activity (id, kind, happened_at) values ('${filingMail}', 'email', '2026-01-09T16:00Z');
		insert into email (activity_id, message_id, sender, subject, body)
		values ('${filingMail}', 'sample-filing@example.test', 'host@example.test', 'Example floor plan', 'Please file the floor plan.');
		insert into email_mailbox (activity_id, user_id) values ('${filingMail}', '${owner}');
		insert into activity_about (activity_id, party_id) values ('${filingMail}', '${owner}');
		select set_config('engine.job', 'mail_capture', true), set_config('engine.user_id', '${owner}', true);
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id)
		values ('${filing}', 'file_to_deal', '${filingMail}', 'email', 'Please file the floor plan.', 'mail_capture', '${deal}');
		select set_config('engine.job', '', true);
		insert into doc_preference (key, scope, owner_user_id, value, changed_by_user_id) values
			('draft_length', 'personal', '${owner}', 'short', '${owner}'),
			('deal_comparison_format', 'team', null, 'one_section_per_deal', '${owner}');
		insert into knowledge_item (id, kind) values
			('${rule}', 'company_rule'), ('${draft}', 'company_rule'), ('${declined}', 'company_rule'),
			('${lesson}', 'lesson'), ('${followUp}', 'playbook'), ('${replyPlaybook}', 'playbook'), ('${filingPlaybook}', 'playbook');
		insert into knowledge_revision (item_id, title, notes, gate_on) values
			('${rule}', '${ruleTitle}', 'Check the signed drawing before releasing it.', array['advisory']),
			('${draft}', 'Example Unapproved Plan Rule', 'Draft treatment for drawing release.', array['advisory']),
			('${declined}', 'Example Declined Plan Rule', 'Declined treatment for drawing release.', array['advisory']),
			('${lesson}', 'Example Drawing Lesson', 'A sample drawing was sent too early.', '{}'),
			('${followUp}', 'Example Deal Workflow Playbook', 'Check the next step and recent activity.', '{}'),
			('${replyPlaybook}', 'Example Reply Playbook', 'Check the exact message before drafting.', '{}'),
			('${filingPlaybook}', 'Example Filing Playbook', 'Open the exact review before filing.', '{}');
		insert into knowledge_source (item_id, version, locator, observed_on)
		select id, 1, 'Example handbook', date '2025-09-14' from knowledge_item where kind <> 'workflow';
		insert into knowledge_scope (item_id, version, concept)
		select id, 1, '${concept}' from knowledge_item where kind in ('company_rule', 'lesson');
		insert into knowledge_revision_topic (item_id, version, topic)
		select id, 1, '${topic}' from knowledge_item where kind in ('company_rule', 'lesson');
		insert into knowledge_revision_topic (item_id, version, topic) values
			('${followUp}', 1, 'deal_follow_up'), ('${replyPlaybook}', 1, 'email_reply'), ('${filingPlaybook}', 1, 'email_filing');
		select decide_knowledge_revision('${lesson}', 1, 'draft', 'reference');
		select decide_knowledge_revision(id, 1, 'draft', 'proposed') from knowledge_item where id not in ('${lesson}', '${draft}');
		select decide_knowledge_revision('${declined}', 1, 'proposed', 'declined');
		select decide_knowledge_revision(id, 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day())
		from knowledge_item where id not in ('${lesson}', '${draft}', '${declined}');
		commit;`);
	await db.query(await readSchema("enforce-workflow-proposal-key.sql"));
}

async function start(
	t: TestContext,
	ownerId: string,
	question: string,
	context: object | null = null,
) {
	const {
		rows: [turn],
	} = await db.query<{ id: string }>(
		`with chat as (insert into doc_conversation (owner_user_id) values ($1) returning id)
		insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash, question, context, state)
		select id, $1, 1, gen_random_uuid(), 'example', $2, $3, 'queued' from chat returning id`,
		[ownerId, question, context],
	);
	assert.ok(turn);
	t.after(() =>
		db.query(
			"update doc_turn set state = 'failed', claim_id = null, claim_until = null, claim_state = null where id = $1 and state in ('queued', 'working')",
			[turn.id],
		),
	);
	const { credential } = await issue(ownerId);
	const work = await docLinkOwnerTransaction(connectionString, ownerId, (tx) =>
		claimDocWork(tx, ownerId, "mac"),
	);
	assert.equal(work?.kind, "turn");
	assert.equal(work.turn.id, turn.id);
	const headers = { "Doc-Link-Prompt-Boundary": docLinkPromptBoundary };
	return {
		id: turn.id,
		preferences: work.preference_details,
		request: (bindings: DocSkillBindings = {}) =>
			send(credential, work.claim_id, headers, bindings),
		finish: (answer: object) =>
			worker.request(
				"/api/engine/doc/link/result",
				{
					method: "POST",
					headers: {
						...headers,
						Authorization: `Bearer ${credential}`,
						"Content-Type": "application/json",
					},
					body: JSON.stringify({
						claim_id: work.claim_id,
						kind: "answered",
						answer,
					}),
				},
				env(),
			),
	};
}

function answer(text: string, sources: string[], proposal: unknown = null) {
	return { kind: "answer", text, sources, proposal };
}

async function readDeal(request: ReturnType<typeof send>) {
	await tool(request, "find", { query: deal, kind: "deal" });
	return tool(request, "read", { source: dealSource });
}

async function finish(
	turn: Awaited<ReturnType<typeof start>>,
	payload: object,
) {
	const response = await turn.finish(payload);
	assert.equal(response.status, 204, await response.text());
	const {
		rows: [saved],
	} = await db.query<{
		answer: unknown;
		state: string;
		confirmation_key: string | null;
	}>("select answer, state, confirmation_key from doc_turn where id = $1", [
		turn.id,
	]);
	assert.ok(saved);
	assert.equal(saved.state, "answered");
	assert.equal(saved.confirmation_key, null);
	return saved.answer;
}

async function businessRows() {
	const tables = [
		"activity",
		"activity_about",
		"deal",
		"next_step",
		"proposal",
		"reply_draft",
		"doc_email_draft",
		"reply_draft_release",
		"document",
		"doc_preference",
		"save_receipt",
	];
	const rows = tables
		.map(
			(table) =>
				`select '${table}' as table_name, jsonb_agg(to_jsonb(t) order by to_jsonb(t)) as data from ${table} t`,
		)
		.join(" union all ");
	return (await db.query(`${rows} order by table_name`)).rows;
}

const wordPart = "word/document.xml";
const sheetPart = "xl/worksheets/sheet.xml";
const wordNs = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const spreadsheetNs =
	"http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const officeRels =
	"http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const rel = (type: string, target: string) =>
	`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${officeRels}/${type}" Target="${target}"/></Relationships>`;

function templateBytes(format: "docx" | "xlsx") {
	const main = format === "docx" ? wordPart : "xl/workbook.xml";
	const parts = {
		"[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
			<Override PartName="/${main}" ContentType="${templateMime[format]}.main+xml"/>
			${format === "xlsx" ? `<Override PartName="/${sheetPart}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` : ""}
		</Types>`,
		"_rels/.rels": rel("officeDocument", main),
		...(format === "docx"
			? {
					[wordPart]: `<w:document xmlns:w="${wordNs}"><w:body><w:p><w:r><w:t>[[FILL: Deal = deal.name]]</w:t></w:r></w:p></w:body></w:document>`,
				}
			: {
					[main]: `<workbook xmlns="${spreadsheetNs}" xmlns:r="${officeRels}"><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/></sheets></workbook>`,
					"xl/_rels/workbook.xml.rels": rel(
						"worksheet",
						"worksheets/sheet.xml",
					),
					[sheetPart]: `<worksheet xmlns="${spreadsheetNs}"><sheetData>
					<row r="1"><c r="A1"><v>0</v></c></row>
					<row r="2"><c r="A2"><f>A1*2</f><v>0</v></c></row>
				</sheetData></worksheet>`,
				}),
	};
	return packOpenXml(
		new Map(
			Object.entries(parts).map(([path, xml]) => [path, Buffer.from(xml)]),
		),
	);
}

async function calibrate(t: TestContext, template?: string) {
	try {
		await setupDocMcpFixture(template);
		await seed();

		await t.test("aliases, approval and historical lessons", async (t) => {
			const turn = await start(t, owner, "Find the rule for drawing signoff.");
			const request = turn.request();
			const expected = [
				{
					item_id: rule,
					version: 1,
					evidence_label: "approved_knowledge",
					concepts: [concept],
				},
				{
					item_id: lesson,
					version: 1,
					evidence_label: "historical_lesson",
					concepts: [concept],
				},
			];
			for (const filters of [
				{ query: "What covers drawing-signoff?" },
				{ concept },
			]) {
				const result = await tool(request, "search_knowledge", {
					...filters,
					topic,
				});
				assert.equal(result.cards.length, 2);
				assert.partialDeepStrictEqual(result.cards, expected);
			}
			const hidden = await tool(request, "read_knowledge_items", {
				item_ids: [draft, declined, lesson],
			});
			assert.deepEqual(hidden.unavailable_ids, [draft, declined]);
			assert.equal(hidden.items.length, 1);
			assert.partialDeepStrictEqual(hidden.items[0], {
				item_id: lesson,
				status: "reference",
				evidence_label: "historical_lesson",
				snapshot_date: "2025-09-14",
			});
			await tool(request, "read_knowledge_items", { item_ids: [rule] });
			await finish(
				turn,
				answer("Check the signed drawing before releasing it.", [ruleSource]),
			);
		});

		await t.test(
			"advisory gate clears after the exact rule is read",
			async (t) => {
				const turn = await start(
					t,
					owner,
					"How should we handle the drawing signoff?",
					{ kind: "deal", id: deal },
				);
				const request = turn.request();
				await readDeal(request);
				const payload = answer(
					"Check the signed drawing before releasing it.",
					[dealSource],
				);
				const refusal = {
					status: 422,
					error: "mandatory_advisory_rules_unread",
					missing_rules: [
						{ item_id: rule, version: 1, title: ruleTitle, concept },
					],
				};
				assert.deepEqual(
					JSON.parse(await tool(request, "validate_answer", payload, true)),
					refusal,
				);
				await tool(request, "search_knowledge", { query: alias, topic });
				const blocked = await turn.finish(payload);
				assert.equal(blocked.status, 422);
				assert.deepEqual(await blocked.json(), refusal);
				await tool(request, "read_knowledge_items", { item_ids: [rule] });
				const resolved = answer(payload.text, [dealSource, ruleSource]);
				await tool(request, "validate_answer", resolved);
				assert.partialDeepStrictEqual(await finish(turn, resolved), {
					sources: [
						{ ref: { kind: "deal", id: deal } },
						{ ref: { kind: "knowledge", id: rule }, version: 1 },
					],
				});
			},
		);

		await t.test("routine lookup and S4 deal follow-up", async (t) => {
			const context = { kind: "deal", id: deal };
			const workflow = { ...context, workflow: "deal_follow_up" };
			for (const [question, picked] of [
				["Who owns this deal and what phase is it in?", context],
				["What should I follow up on for this deal?", workflow],
			] as const) {
				const before = await businessRows();
				const turn = await start(t, owner, question, picked);
				const request = turn.request();
				if ("workflow" in picked) {
					await tool(request, "find", { kind: "deal", query: deal });
					const premature = await turn.finish(
						answer("Review the floor plan.", [dealSource]),
					);
					assert.equal(premature.status, 422);
					assert.partialDeepStrictEqual(await premature.json(), {
						error: "follow_up_requires_read",
					});
				}
				assert.partialDeepStrictEqual(
					await tool(request, "read", { source: dealSource }),
					{
						owner: "Example One",
						phase: "pending",
						next_steps: [
							{ what: "Review the floor plan", due_on: "2026-12-14" },
						],
					},
				);
				const sources = [dealSource];
				const expectedPins: { item_id: string; version: number }[] = [];
				if ("workflow" in picked) {
					const playbook = await tool(request, "read_playbook", {
						topic: "deal_follow_up",
						deal_id: deal,
					});
					assert.partialDeepStrictEqual(playbook, {
						playbooks: [
							{
								playbook: {
									item_id: followUp,
									version: 1,
									title: "Example Deal Workflow Playbook",
								},
							},
						],
						workflow: {
							title: "Standard lease workflow",
							version: 1,
							evidence_label: "approved_workflow",
						},
					});
					sources.push(
						`knowledge:${followUp}:1`,
						`knowledge:${playbook.workflow.item_id}:1`,
					);
					expectedPins.push(
						{ item_id: followUp, version: 1 },
						{ item_id: playbook.workflow.item_id, version: 1 },
					);
				}
				const text =
					"workflow" in picked
						? "Review the floor plan by December 14, 2026."
						: "Example One owns the deal. It is pending.";
				const payload = answer(text, sources);
				assert.partialDeepStrictEqual(
					await tool(request, "validate_answer", payload),
					{ proposal: null },
				);
				await finish(turn, payload);
				const pins = await db.query(
					"select item_id, version from doc_knowledge_revision where turn_id = $1",
					[turn.id],
				);
				assert.deepEqual(new Set(pins.rows), new Set(expectedPins));
				assert.deepEqual(await businessRows(), before);
			}
		});

		await t.test(
			"a save cites the exact target at validation and completion",
			async (t) => {
				const before = await businessRows();
				const turn = await start(
					t,
					owner,
					"Add the ramp note to the pending lease.",
				);
				const request = turn.request();
				await readDeal(request);
				const [otherDeal] = await tool(request, "find", {
					kind: "deal",
					query: sameNameDeal,
				});
				await tool(request, "read", { source: otherDeal.source });
				const note = {
					kind: "note",
					text: "The west entrance needs a ramp.",
					source: dealSource,
				};
				const proposal = await tool(request, "propose_save", note);
				const wrong = answer(
					"Review the ramp note.",
					[otherDeal.source],
					proposal,
				);
				const refusal = {
					status: 422,
					error: "proposal_target_not_cited",
					missing_keys: [dealSource],
				};
				assert.deepEqual(
					JSON.parse(await tool(request, "validate_answer", wrong, true)),
					refusal,
				);
				const rejected = await turn.finish(wrong);
				assert.equal(rejected.status, 422);
				assert.deepEqual(await rejected.json(), refusal);
				const conflicting = { ...note, target: otherDeal };
				assert.equal(
					JSON.parse(await tool(request, "propose_save", conflicting, true))
						.error,
					"ambiguous_proposal_target",
				);
				const corrected = await tool(request, "validate_answer", {
					...wrong,
					sources: [dealSource],
				});
				assert.deepEqual(await finish(turn, corrected), corrected);
				assert.deepEqual(await businessRows(), before);
			},
		);

		await t.test(
			"a picked record reads directly, and a search hit alone cannot support outreach",
			async (t) => {
				const turn = await start(
					t,
					owner,
					"Draft a request for the floor plan.",
					{ kind: "deal", id: deal },
				);
				const request = turn.request();
				assert.equal(
					await tool(request, "read", { source: `deal:${sameNameDeal}` }),
					null,
				);
				await tool(request, "find", { kind: "deal", query: deal });
				const draft = {
					kind: "new_email",
					source: dealSource,
					recipients: ["buyer@example.test"],
					subject: "Floor plan",
					body: "Could you send the latest floor plan?",
				};
				const refusal = {
					status: 422,
					error: "record_read_required",
					missing_keys: [dealSource],
				};
				assert.deepEqual(
					JSON.parse(await tool(request, "propose_save", draft, true)),
					refusal,
				);
				const payload = answer(
					"Review the floor plan request.",
					[dealSource],
					draft,
				);
				assert.deepEqual(await (await turn.finish(payload)).json(), refusal);
				await tool(request, "read", { source: dealSource });
				const malformed = {
					...payload,
					proposal: {
						...draft,
						recipients: [
							{ name: "Example buyer", email: "buyer@example.test" },
						],
					},
				};
				const correctedField = {
					status: 422,
					error: "invalid_answer_shape",
					fields: ["proposal.recipients.0"],
				};
				assert.deepEqual(
					JSON.parse(await tool(request, "validate_answer", malformed, true)),
					correctedField,
				);
				const response = await turn.finish(malformed);
				assert.equal(response.status, 422);
				assert.deepEqual(await response.json(), correctedField);
				await finish(turn, payload);
			},
		);

		await t.test(
			"Doc can read the exact record in the composer without a name search",
			async (t) => {
				for (const context of [
					{ kind: "deal", id: deal },
					{ kind: "client", id: client },
				]) {
					const turn = await start(t, owner, "Who owns this?", context);
					const source = `${context.kind}:${context.id}`;
					const facts = await tool(turn.request(), "read", { source });
					assert.partialDeepStrictEqual(facts, { ref: context, source });
					await finish(turn, answer(facts.owner, [source]));
				}
			},
		);

		await t.test(
			"a comparison requires both detailed reads, even if search supplied the keys",
			async (t) => {
				const records = [deal, sameNameDeal].map((id) => ({
					kind: "deal",
					id,
				}));
				const turn = await start(t, owner, "Compare their status.", {
					kind: "comparison",
					records,
				});
				const request = turn.request();
				await readDeal(request);
				const partial = await turn.finish(
					answer("Only one is pending.", [dealSource]),
				);
				assert.equal(partial.status, 422);
				const correction = await partial.json();
				assert.partialDeepStrictEqual(correction, {
					error: "comparison_sources_required",
				});
				assert.ok(!JSON.stringify(correction).includes(sameNameDeal));
				const [otherDeal] = await tool(request, "find", {
					kind: "deal",
					query: sameNameDeal,
				});
				const payload = answer("One lease is pending. The other closed.", [
					dealSource,
					otherDeal.source,
				]);
				assert.deepEqual(
					JSON.parse(await tool(request, "validate_answer", payload, true)),
					{
						status: 422,
						error: "record_read_required",
						missing_keys: [otherDeal.source],
					},
				);
				await tool(request, "read", { source: otherDeal.source });
				await finish(turn, payload);
			},
		);

		await t.test(
			"invalid shapes and source keys identify the field without echoing untrusted input",
			async (t) => {
				const turn = await start(t, owner, "Who owns the pending lease?");
				const request = turn.request();
				const bad = await turn.finish({
					kind: "answer",
					text: "",
					sources: [],
				});
				assert.equal(bad.status, 422);
				assert.deepEqual(await bad.json(), {
					status: 422,
					error: "invalid_answer_shape",
					fields: ["text"],
				});
				const facts = await readDeal(request);
				const unread = await turn.finish(
					answer(facts.owner, ["invented private text"]),
				);
				assert.equal(unread.status, 422);
				assert.partialDeepStrictEqual(await unread.json(), {
					error: "unread_record_citation",
					fields: ["sources.0"],
				});
				await finish(turn, answer(facts.owner, [dealSource]));
			},
		);

		await t.test("local vendors precede the corporate directory", async (t) => {
			const turn = await start(t, owner, "Find fabrication vendors.");
			const result = await tool(turn.request(), "find_vendors", {
				query: "Example Fabrication",
			});
			assert.equal(result.length, 2);
			assert.partialDeepStrictEqual(result, [
				{ network: "local", ref: { kind: "vendor", id: local } },
				{
					network: "corporate_directory",
					ref: { kind: "corporate_vendor", id: corporate },
				},
			]);
			await finish(
				turn,
				answer("The local vendor is first.", [
					`vendor:${local}`,
					`corporate_vendor:${corporate}`,
				]),
			);
		});

		await t.test("Word and Excel drafts preserve formulas", async (t) => {
			const before = await businessRows();
			const files = new Map<string, Buffer>();
			const bindings = {
				DEAL_DOCUMENTS: {
					async head(key) {
						const bytes = files.get(key);
						return bytes ? { size: bytes.length } : null;
					},
					async get(key) {
						const bytes = files.get(key);
						return bytes
							? { body: new Blob([new Uint8Array(bytes)]).stream() }
							: null;
					},
					async put(key, data, options) {
						assert.ok(!files.has(key));
						const bytes =
							data instanceof Uint8Array
								? Buffer.from(data)
								: Buffer.from(await new Response(data).arrayBuffer());
						assert.equal(docFileBytes(bytes).sha256, options.sha256);
						files.set(key, bytes);
						return {};
					},
					async delete(keys) {
						for (const key of [keys].flat()) files.delete(key);
					},
				},
			} satisfies DocSkillBindings;
			for (const format of ["docx", "xlsx"] as const) {
				const bytes = templateBytes(format);
				const { sha256, byte_count } = docFileBytes(bytes);
				const key = `company-templates/${sha256}`;
				const template_key = `example_${format}`;
				files.set(key, bytes);
				await db.query(
					`with stamp as (select set_config('engine.job', 'old_system', true))
					insert into company_document_template (key, name, file_name, format, role, r2_key, sha256, bytes)
					select $1, 'Example template', 'Example.' || $2, $2, 'loi', $3, $4, $5 from stamp`,
					[template_key, format, key, sha256, byte_count],
				);
				const turn = await start(
					t,
					owner,
					`Draft the example ${format} file.`,
					{
						kind: "deal",
						id: deal,
					},
				);
				const request = turn.request(bindings);
				await readDeal(request);
				const args = { template_key, deal_id: deal };
				if (format === "xlsx") {
					const count = files.size;
					assert.deepEqual(
						JSON.parse(
							await tool(
								request,
								"draft_from_file_template",
								{
									...args,
									values: { "Summary!A2": 99 },
								},
								true,
							),
						),
						{
							status: 422,
							error: "formula_cell_protected",
							sheet: "Summary",
							cell: "A2",
						},
					);
					assert.equal(files.size, count);
				}
				const artifact = documentTemplateArtifact.parse(
					await tool(request, "draft_from_file_template", {
						...args,
						...(format === "xlsx" && { values: { "Summary!A1": 21 } }),
					}),
				);
				assert.partialDeepStrictEqual(artifact, {
					format,
					deal_id: deal,
					template_key,
					unfilled_slots: [],
				});
				const staged = files.get(`doc-skills/${turn.id}/${artifact.sha256}`);
				assert.ok(staged);
				const packageParts = openXmlPackage(staged);
				assert.ok(packageParts);
				if (format === "docx") {
					assert.ok(await isCompleteWordDocument(staged));
					const xml = (
						await openXmlPart(packageParts.get(wordPart))
					).toString();
					assert.match(xml, /<w:t[^>]*>Example Cedar Lease<\/w:t>/);
					assert.doesNotMatch(xml, /\[\[FILL:/);
				} else {
					assert.ok(await isCompleteWorkbook(staged));
					const xml = (
						await openXmlPart(packageParts.get(sheetPart))
					).toString();
					assert.match(xml, /<c r="A1"><v>21<\/v><\/c>/);
					assert.match(xml, /<c r="A2"><f>A1\*2<\/f><v>0<\/v><\/c>/);
				}
				await finish(
					turn,
					answer("Review the staged file.", [dealSource], artifact),
				);
			}
			assert.deepEqual(await businessRows(), before);
		});

		await t.test("S5 reply proposal and S7 claim preferences", async (t) => {
			const before = await businessRows();
			const turn = await start(t, owner, "Draft a reply confirming the tour.", {
				kind: "email",
				id: mail,
				workflow: "email_reply",
			});
			assert.deepEqual(
				turn.preferences.map(({ key, scope, value }) => ({
					key,
					scope,
					value,
				})),
				[
					{
						key: "deal_comparison_format",
						scope: "team",
						value: "one_section_per_deal",
					},
					{ key: "draft_length", scope: "personal", value: "short" },
				],
			);
			const request = turn.request();
			assert.partialDeepStrictEqual(
				await tool(request, "read_mail", { activity_id: mail }),
				{
					source: mailSource,
					subject: "Tour confirmation",
				},
			);
			assert.partialDeepStrictEqual(
				await tool(request, "read_playbook", { topic: "email_reply" }),
				{
					playbooks: [{ playbook: { item_id: replyPlaybook, version: 1 } }],
				},
			);
			const draft = {
				kind: "reply_draft",
				source: mailSource,
				subject: "Re: Tour confirmation",
				body: "See you at 3 PM.",
				basis: {
					reason: "The message gives the tour time as 3 PM.",
					evidence: [
						{ kind: "email", id: mail },
						{ kind: "knowledge", id: replyPlaybook, version: 1 },
					],
				},
			};
			assert.partialDeepStrictEqual(
				await tool(request, "propose_save", draft),
				{
					kind: draft.kind,
					target: { ref: { kind: "email", id: mail } },
					body: draft.body,
				},
			);
			assert.deepEqual(await businessRows(), before);
			assert.partialDeepStrictEqual(
				await finish(
					turn,
					answer(
						"Review this reply.",
						[mailSource, `knowledge:${replyPlaybook}:1`],
						draft,
					),
				),
				{
					proposal: {
						kind: draft.kind,
						target: { ref: { kind: "email", id: mail } },
						body: draft.body,
					},
				},
			);
			const second = await start(t, other, "Find fabrication vendors.");
			assert.deepEqual(
				second.preferences.map(({ key, scope, value }) => ({
					key,
					scope,
					value,
				})),
				[
					{
						key: "deal_comparison_format",
						scope: "team",
						value: "one_section_per_deal",
					},
					{ key: "draft_length", scope: "personal", value: "standard" },
				],
			);
			await tool(second.request(), "find_vendors", {
				query: "Example Fabrication",
			});
			await finish(
				second,
				answer("The local vendor is first.", [`vendor:${local}`]),
			);
			assert.deepEqual(await businessRows(), before);
		});

		await t.test("S6 opens the exact pending filing review", async (t) => {
			const before = await businessRows();
			const turn = await start(
				t,
				owner,
				"Open the review to file this email.",
				{
					kind: "email",
					id: filingMail,
					workflow: "email_filing",
					proposal_id: filing,
				},
			);
			const request = turn.request();
			assert.partialDeepStrictEqual(
				await tool(request, "read_playbook", { topic: "email_filing" }),
				{
					playbooks: [{ playbook: { item_id: filingPlaybook, version: 1 } }],
				},
			);
			const preview = await tool(request, "read_mail", {
				activity_id: filingMail,
				deal_id: deal,
			});
			const reviewHref = `/inbox/card/suggestion%3A${filing}`;
			assert.partialDeepStrictEqual(preview, {
				proposal_id: filing,
				deal_id: deal,
				href: reviewHref,
				source: `filing_review:${filing}`,
			});
			assert.partialDeepStrictEqual(
				await finish(
					turn,
					answer("Open the filing review in Home.", [preview.source]),
				),
				{
					sources: [
						{ ref: { kind: "filing_review", id: filing }, href: reviewHref },
					],
					proposal: null,
				},
			);
			assert.deepEqual(await businessRows(), before);
		});
	} finally {
		await cleanup();
	}
}

test("Doc harness calibration", async (t) => {
	if (process.env.TEST_COPY_SNAPSHOT) await calibrate(t);
	else
		await withSnapshot(async (url, name) => {
			await loadNextSection(url);
			await calibrate(t, name);
		});
});
