import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { URL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import { z } from "zod";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { withDocTools } from "./doc-tool-session.ts";
import {
	DocAnswerRefusal,
	type DocClaimState,
	validateDocAnswer,
} from "./doc-tools.ts";
import {
	claim,
	cleanup,
	client,
	copiedLead,
	db,
	deal,
	dealWithoutRoles,
	draft,
	duplicate,
	env,
	foreignMail,
	issue,
	lead,
	listingAgent,
	mail,
	other,
	owner,
	requestToSave,
	review,
	sameNameDeal,
	saveAnswer,
	secondListingAgent,
	send,
	setup,
	type ToolResult,
	tool,
	unstampedMail,
	validateAnswer,
} from "./test-doc-mcp.ts";
import worker from "./worker.ts";

before(setup);
after(cleanup);

const knowledgeToolNames = ["search_knowledge", "read_knowledge_items"];
const ordinaryReadToolNames = [
	"find",
	"find_vendors",
	"read_metric",
	"read",
	"attention_summary",
	"mail_priorities",
	"search_mail",
	"read_document_text",
	"find_documents",
	"read_mail",
	"read_playbook",
	"read_guidance",
	"search_territory_radar",
	"search_lead_reservoir",
	"list_deals",
	"list_critical_dates",
	"list_calendar_meetings",
	"list_leases_ending",
	"list_lease_decisions",
	"list_weekly_opportunities",
	"read_opportunity",
	"list_unpaid_invoices",
];
const draftToolNames = [...knowledgeToolNames, "draft_from_template"];
const saveToolNames = ["propose_save"];
const bareToolNames = [
	...draftToolNames,
	...ordinaryReadToolNames,
	...saveToolNames,
];

test("the engine speaks MCP only to the link credential and its current private claim", async () => {
	const { credential } = await issue(owner);
	const otherLink = await issue(other);
	const fakeClaim = randomUUID();
	assert.equal((await send("", fakeClaim)("tools/list")).status, 401);
	assert.equal((await send(credential, fakeClaim)("tools/list")).status, 404);
	const id = await claim(owner);
	assert.equal(
		(await send(otherLink.credential, id)("tools/list")).status,
		404,
	);
	assert.equal(
		(await send(credential, id, { Cookie: "example=none" })("tools/list"))
			.status,
		401,
	);
	assert.equal(
		(
			await send(credential, id, { Origin: "https://example.test" })(
				"tools/list",
			)
		).status,
		403,
	);
	const request = send(credential, id);
	const initialized = await request("initialize", {
		protocolVersion: "2025-11-25",
		capabilities: {},
		clientInfo: { name: "Example Mac", version: "1.0.0" },
	});
	assert.equal(initialized.status, 200);
	const { result } = await initialized.json<{
		result: { protocolVersion: string };
	}>();
	assert.equal(result.protocolVersion, "2025-11-25");
	assert.equal(
		(await request("notifications/initialized", undefined, null)).status,
		202,
	);
	const listed = await request("tools/list");
	const {
		result: { tools },
	} = await listed.json<{ result: { tools: { name: string }[] } }>();
	assert.deepEqual(
		tools.map(({ name }) => name),
		bareToolNames,
	);
	await tool(request, "confirm", {}, true);
	await db.query(
		"update doc_turn set claim_until = clock_timestamp() + interval '14 seconds' where claim_id = $1",
		[id],
	);
	assert.equal((await request("tools/list")).status, 404);
	const current = await claim(owner);
	await issue(owner);
	assert.equal((await send(credential, current)("tools/list")).status, 401);
});

test("Doc tool lists keep their order, claim-independent JSON, byte and token limits", async (t) => {
	const withTemplates = [...draftToolNames, "draft_from_file_template"];
	const ordinary = [
		...withTemplates,
		...ordinaryReadToolNames,
		...saveToolNames,
	];
	const debrief = [
		...withTemplates,
		...ordinaryReadToolNames,
		"read_debrief",
		...saveToolNames,
	];
	const skillReads = [...withTemplates, "read"];
	const skillEnd = ["read_document_text"];
	const stagingSkill = [...skillReads, "stage_skill_result", ...skillEnd];
	const emailSkill = [...skillReads, "propose_save", ...skillEnd];
	const cases: {
		name: string;
		context?: object;
		kind?: "lead";
		secondOpinion?: true;
		storage?: "skill" | "template" | "none";
		names: string[];
		proposalKinds?: string[];
		listLimit?: number;
		schemaLimit?: number;
		listTokenLimit?: number;
		schemaTokenLimit?: number;
	}[] = [
		{
			name: "ordinary",
			names: ordinary,
			listLimit: 32_000,
			schemaLimit: 23_400,
			listTokenLimit: 9_183,
			schemaTokenLimit: 7_417,
		},
		{
			name: "bare",
			storage: "none",
			names: bareToolNames,
			listLimit: 28_400,
			listTokenLimit: 8_188,
		},
		{
			name: "second opinion",
			secondOpinion: true,
			names: [...knowledgeToolNames, ...ordinaryReadToolNames],
		},
		{
			name: "debrief",
			context: { debrief: true },
			names: debrief,
			proposalKinds: ["debrief"],
		},
		{
			name: "knowledge draft",
			context: { knowledge_draft: true },
			names: ordinary,
			proposalKinds: ["knowledge_draft"],
		},
		{
			name: "combined",
			context: { debrief: true, knowledge_draft: true },
			names: debrief,
			proposalKinds: ["knowledge_draft", "debrief"],
		},
		{
			name: "client website",
			context: { skill: "client_website" },
			names: stagingSkill,
		},
		{
			name: "LOI comparison",
			context: { skill: "compare_lois" },
			names: stagingSkill,
		},
		{
			name: "backup LOI comparison",
			context: { skill: "compare_lois" },
			storage: "template",
			names: [...skillReads, ...skillEnd],
		},
		{
			name: "requirement email",
			context: { skill: "requirement_email" },
			names: emailSkill,
		},
		{
			name: "lead outreach",
			context: { skill: "lead_outreach" },
			kind: "lead",
			names: emailSkill,
		},
	];
	const unused = () =>
		assert.fail("Listing tools must not use template storage");
	const bindings = {
		DEAL_DOCUMENTS: { head: unused, get: unused, put: unused, delete: unused },
	};
	const { connectionString } = env().DATABASE;
	// Count literal special-token strings as ordinary text, like tiktoken's encode_ordinary.
	const ordinaryEncoding = { disallowedSpecial: new Set<string>() };

	for (const variant of cases) {
		await t.test(variant.name, async (t) => {
			const {
				kind = "deal",
				storage = "skill",
				context,
				secondOpinion,
			} = variant;
			async function listTools(user: string, record: string) {
				const id = await claim(user, {
					kind,
					id: record,
					...context,
					...(secondOpinion && { second_opinion_of: randomUUID() }),
				});
				const tools = await docLinkOwnerTransaction(
					connectionString,
					user,
					(tx) =>
						withDocTools(
							tx,
							user,
							id,
							connectionString,
							"backup",
							async (server) => {
								const client = new Client({ name: "fixture", version: "1" });
								const [link, engine] = InMemoryTransport.createLinkedPair();
								try {
									await server.connect(engine);
									await client.connect(link);
									return (await client.listTools()).tools;
								} finally {
									await client.close();
								}
							},
							storage === "skill" ? bindings : undefined,
							storage === "none" ? undefined : bindings,
						),
				);
				assert.ok(tools, "Expected a current Doc claim");
				return tools;
			}

			t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1) });
			const tools = await listTools(owner, kind === "lead" ? lead : deal);
			t.mock.timers.setTime(Date.UTC(2026, 1, 1));
			const otherTools = await listTools(
				other,
				kind === "lead" ? duplicate : sameNameDeal,
			);
			assert.deepEqual(
				tools.map(({ name }) => name),
				variant.names,
			);
			const serialized = JSON.stringify(tools);
			assert.equal(JSON.stringify(otherTools), serialized);

			const proposal = tools.find(({ name }) => name === "propose_save");
			if (proposal) {
				const kinds = z
					.object({ enum: z.array(z.string()) })
					.parse(proposal.inputSchema.properties?.kind).enum;
				assert.deepEqual(
					kinds.filter(
						(kind) => kind === "debrief" || kind === "knowledge_draft",
					),
					variant.proposalKinds ?? [],
				);
			}
			if (variant.listLimit !== undefined) {
				const bytes = Buffer.byteLength(serialized);
				assert.ok(
					bytes <= variant.listLimit,
					`Tool list is ${bytes} bytes, limit ${variant.listLimit}`,
				);
			}
			const serializedSchemas = JSON.stringify(
				tools.map(({ inputSchema }) => inputSchema),
			);
			if (variant.schemaLimit !== undefined) {
				const bytes = Buffer.byteLength(serializedSchemas);
				assert.ok(
					bytes <= variant.schemaLimit,
					`Input schemas are ${bytes} bytes, limit ${variant.schemaLimit}`,
				);
			}
			if (variant.listTokenLimit !== undefined) {
				const tokens = countTokens(serialized, ordinaryEncoding);
				assert.ok(
					tokens <= variant.listTokenLimit,
					`Tool list is ${tokens} tokens, limit ${variant.listTokenLimit}`,
				);
			}
			if (variant.schemaTokenLimit !== undefined) {
				const tokens = countTokens(serializedSchemas, ordinaryEncoding);
				assert.ok(
					tokens <= variant.schemaTokenLimit,
					`Input schemas are ${tokens} tokens, limit ${variant.schemaTokenLimit}`,
				);
			}
		});
	}
});

test("Doc reads keep the claim's remaining time limit", async (t) => {
	const { credential } = await issue(owner);
	const id = await claim(owner);
	const {
		rows: [original],
	} = await db.query<{ view: string; clock: string }>(`
		select pg_get_viewdef('next_partner.deal_phase_change'::regclass) as view,
			pg_get_functiondef('pg_catalog.clock_timestamp()'::regprocedure) as clock`);
	assert.ok(original);
	const definition = original.view.replace(/;\s*$/, "");
	const start = Date.parse("2026-01-01T00:00:00Z");
	t.mock.timers.enable({ apis: ["Date"], now: start });
	async function setClock(now: number) {
		t.mock.timers.setTime(now);
		await db.query(`create or replace function pg_catalog.clock_timestamp()
			returns timestamptz language sql return to_timestamp(${now} / 1000.0)`);
	}
	try {
		await setClock(start);
		await db.query(
			"update doc_turn set claim_until = clock_timestamp() + interval '30 seconds' where claim_id = $1",
			[id],
		);
		const request = send(credential, id);
		const found = await tool(request, "find", { query: deal, kind: "deal" });
		await setClock(start + 2_000);
		await db.query(`create or replace view next_partner.deal_phase_change as
			select * from (${definition}) phases
			where current_setting('transaction_timeout')::interval > interval '0 seconds'
			and current_setting('transaction_timeout')::interval <= interval '13 seconds'`);
		const facts = await tool(request, "read", { source: found[0].source });
		assert.equal(facts.phase, "pending");
	} finally {
		await db.query(`${original.clock};
			create or replace view next_partner.deal_phase_change as ${definition}`);
	}
});

test("a current skill claim reads earlier extracted pages and refuses other records and claims", async () => {
	const first = randomUUID();
	const successor = randomUUID();
	const unextracted = randomUUID();
	const earlier = randomUUID();
	const newer = randomUUID();
	const latestFirst = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into document_kind values ('loi', 'LOI') on conflict do nothing;
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind) values
			('${first}', '${deal}', 'First.pdf', 'sample/mcp-v1', 'application/pdf', repeat('a', 64), 12, 'loi'),
			('${unextracted}', '${deal}', 'Scan.png', 'sample/scan-mcp', 'image/png', repeat('d', 64), 12, 'loi');
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind, version, supersedes_id)
		values ('${successor}', '${deal}', 'Second.pdf', 'sample/mcp-v2', 'application/pdf', repeat('b', 64), 12, 'loi', 2, '${first}');
		insert into document_extraction
			(id, document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		values
			('${earlier}', '${first}', '${deal}', '2026-02-01', 'text_layer', 'v1', 'page-text.v1', 'produced', array['Earlier', '', 'Page three']),
			('${latestFirst}', '${first}', '${deal}', '2026-02-02', 'text_layer', 'v2', 'page-text.v1', 'produced', array['Later extraction of first file']),
			('${newer}', '${successor}', '${deal}', '2026-02-03', 'text_layer', 'v1', 'page-text.v1', 'produced', array['New file version']);
		commit;`);
	const { credential } = await issue(owner);
	const foreign = await issue(other);
	const args = { document_id: first, extraction_id: earlier };
	const name = "read_document_text";
	const current = await claim(owner, {
		kind: "deal",
		id: deal,
		skill: "compare_lois",
		documents: [{ ...args, name: "First.pdf" }],
	});
	const open = send(credential, current);
	await tool(open, name, args, true);
	const facts = await tool(open, "read", { source: `deal:${deal}` });
	const documents = z
		.object({
			documents: z.array(
				z.object({
					document_id: z.uuid(),
					version: z.number(),
					extraction_id: z.uuid().nullable(),
					supersedes_id: z.uuid().nullable(),
				}),
			),
		})
		.parse(facts).documents;
	assert.deepEqual(
		documents.find(({ document_id }) => document_id === first),
		{
			document_id: first,
			version: 1,
			extraction_id: latestFirst,
			supersedes_id: null,
		},
	);
	assert.deepEqual(
		documents.find(({ document_id }) => document_id === successor),
		{
			document_id: successor,
			version: 2,
			extraction_id: newer,
			supersedes_id: first,
		},
	);
	assert.deepEqual(await tool(open, name, args), {
		document_id: first,
		content_hash: "a".repeat(64),
		extraction_id: earlier,
		pages: ["Earlier", "", "Page three"],
	});
	assert.equal(await tool(open, name, { ...args, extraction_id: newer }), null);
	assert.deepEqual(
		await tool(open, name, { document_id: unextracted, extraction_id: null }),
		{
			document_id: unextracted,
			content_hash: "d".repeat(64),
			extraction_id: null,
			pages: [],
		},
	);
	const foreignClaim = await claim(other, {
		kind: "deal",
		id: deal,
		skill: "compare_lois",
	});
	assert.equal(
		(
			await send(credential, foreignClaim)("tools/call", {
				name,
				arguments: args,
			})
		).status,
		404,
	);
	assert.equal(
		(
			await send(foreign.credential, current)("tools/call", {
				name,
				arguments: args,
			})
		).status,
		404,
	);
	const unrelated = await claim(owner, {
		kind: "deal",
		id: sameNameDeal,
		skill: "compare_lois",
	});
	await tool(send(credential, unrelated), "read", {
		source: `deal:${sameNameDeal}`,
	});
	assert.equal(await tool(send(credential, unrelated), name, args), null);
	assert.equal(
		await tool(
			send(credential, await claim(owner, { kind: "deal", id: deal })),
			name,
			args,
		),
		null,
	);
	await db.query(
		"update doc_turn set claim_until = '-infinity' where claim_id = $1",
		[current],
	);
	assert.equal(
		(await open("tools/call", { name, arguments: args })).status,
		404,
	);
});

test("a lead skill claim must still have access to its exact lead", async () => {
	const target = randomUUID();
	const document = randomUUID();
	const extraction = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name, how_found) values ('${target}', 'person', 'Example File Lead', 'referral');
		insert into party_role (party_id, role, stage) values ('${target}', 'lead', 'qualified');
		insert into document_kind values ('other', 'Other') on conflict do nothing;
		insert into document (id, name, r2_bucket, r2_key, content_type, sha256, bytes)
			values ('${document}', 'Example lead.pdf', 'deal_documents', 'sample/lead-doc', 'application/pdf', repeat('a', 64), 12);
		insert into lead_document (document_id, lead_id, kind) values ('${document}', '${target}', 'other');
		insert into document_extraction (id, document_id, extracted_at, method, extractor_version, text_format_version, status, pages)
			values ('${extraction}', '${document}', now(), 'text_layer', 'v1', 'page-text.v1', 'produced', array['Lead page']);
		commit;`);
	const { credential } = await issue(owner);
	const current = await claim(owner, {
		kind: "lead",
		id: target,
		skill: "lead_outreach",
	});
	const wrong = await claim(owner, {
		kind: "lead",
		id: duplicate,
		skill: "lead_outreach",
	});
	const name = "read_document_text";
	const args = { document_id: document, extraction_id: extraction };
	await tool(send(credential, wrong), "read", { source: `lead:${duplicate}` });
	assert.equal(await tool(send(credential, wrong), name, args), null);
	const open = send(credential, current);
	await tool(open, "read", { source: `lead:${target}` });
	assert.deepEqual(await tool(open, name, args), {
		document_id: document,
		content_hash: "a".repeat(64),
		extraction_id: extraction,
		pages: ["Lead page"],
	});
	assert.deepEqual(await tool(open, name, { ...args, extraction_id: null }), {
		document_id: document,
		content_hash: "a".repeat(64),
		extraction_id: null,
		pages: [],
	});
	await db.query(`begin; set local engine.job = 'old_system';
		delete from party_role where party_id = '${target}' and role = 'lead'; commit;`);
	assert.equal(await tool(open, name, args), null);
	assert.equal(
		(
			await db.query(
				"select document_id from lead_document where document_id = $1",
				[document],
			)
		).rowCount,
		1,
	);
});

test("Doc readiness connects over MCP without exposing any tools or claim", async () => {
	const { credential } = await issue(owner);
	assert.equal((await send("", "readiness")("tools/list")).status, 401);
	const request = send(credential, "readiness");
	const init = await request("initialize", {
		protocolVersion: "2025-11-25",
		capabilities: {},
		clientInfo: { name: "Example Mac", version: "1.0.0" },
	});
	assert.equal(init.status, 200);
	assert.equal(
		(await request("notifications/initialized", undefined, null)).status,
		202,
	);
	const list = await request("tools/list");
	assert.equal(list.status, 200);
	assert.deepEqual(await list.json(), {
		jsonrpc: "2.0",
		id: 7,
		result: { tools: [] },
	});
	await tool(request, "read", { kind: "deal", id: deal }, true);
});

test("Doc reads shared records, validates citations and proposes a save without business writes", async () => {
	const { credential } = await issue(owner);
	const id = await claim(owner);
	const request = send(credential, id);
	const source = `deal:${deal}`;
	await tool(
		request,
		"find",
		{ query: "Example Cedar", kind: "deal", extra: true },
		true,
	);
	await tool(
		request,
		"propose_save",
		{ kind: "note", source, text: "Add a ramp." },
		true,
	);
	const found = await tool(request, "find", { query: deal, kind: "deal" });
	assert.deepEqual(found, [
		{
			ref: { kind: "deal", id: deal },
			label: "Example Cedar Lease",
			href: `/deals?deal=${deal}`,
			city: null,
			source,
		},
	]);
	const facts = await tool(request, "read", { source });
	assert.equal(facts.phase, "pending");
	assert.deepEqual(
		facts.next_steps.map(({ what }: { what: string }) => what),
		["Review the floor plan", "Check in with Example Elm Clinic (landlord)"],
	);
	assert.equal(facts.activity[0].summary, "The west entrance needs a ramp.");
	assert.equal(facts.activity.length, 1);
	const [sharedClient] = await tool(request, "find", {
		query: client,
		kind: "client",
	});
	assert.equal(
		(await tool(request, "read", { source: sharedClient.source })).owner,
		"Example Two",
	);
	const proposal = await tool(request, "propose_save", {
		kind: "note",
		source,
		text: " Add a ramp. ",
	});
	assert.deepEqual(proposal, {
		kind: "note",
		target: {
			ref: { kind: "deal", id: deal },
			label: "Example Cedar Lease",
			href: `/deals?deal=${deal}`,
		},
		text: "Add a ramp.",
	});
	await tool(
		request,
		"propose_save",
		{ kind: "next_step", source, what: "Review", due_on: "2026-02-30" },
		true,
	);
	assert.equal(
		(
			await tool(request, "propose_save", {
				kind: "next_step",
				source,
				what: "Review",
				due_on: null,
			})
		).due_on,
		null,
	);
	await validateAnswer(
		request,
		{ kind: "answer", text: "Ready.", sources: [`deal:${randomUUID()}`] },
		true,
	);
	await validateAnswer(
		request,
		{ kind: "answer", text: "The deal is pending.", sources: [] },
		true,
	);
	await validateAnswer(
		request,
		{ kind: "answer", text: "Ready.", sources: [], proposal },
		true,
	);
	const answer = await validateAnswer(request, {
		kind: "answer",
		text: "Ready.",
		sources: [{ ...proposal.target, href: "https://example.test" }, source],
		proposal: { ...proposal, target: { ...proposal.target, label: "Made up" } },
	});
	const {
		rows: [current],
	} = await db.query<{ claim_state: DocClaimState }>(
		"select claim_state from doc_turn where claim_id = $1",
		[id],
	);
	assert.ok(current);
	assert.deepEqual(validateDocAnswer(answer, current.claim_state), answer);
	assert.deepEqual(answer, {
		kind: "answer",
		text: "Ready.",
		sources: [proposal.target],
		proposal,
	});
	assert.deepEqual(
		(
			await db.query(
				"select kind, summary from activity where summary is not null order by happened_at",
			)
		).rows,
		[
			{ kind: "note", summary: "The west entrance needs a ramp." },
			{ kind: "email", summary: "Private synthetic mail summary." },
		],
	);
	assert.deepEqual(
		(await db.query("select what from next_step order by due_on")).rows,
		[
			{ what: "Review the floor plan" },
			{
				what: "Periodic touch — C-0933. 90-day landlord cadence.",
			},
		],
	);
	assert.equal(
		(await db.query("select idempotency_key from save_receipt")).rowCount,
		0,
	);
});

test("Doc validates visual evidence and identifies the failing block without consuming the claim", async () => {
	const { credential } = await issue(owner);
	const id = await claim(owner);
	const request = send(credential, id);
	const [found] = await tool(request, "find", { query: lead, kind: "lead" });
	const [lease] = await tool(request, "find", { query: deal, kind: "deal" });
	assert.equal(found.deal_count, 0);
	const { source, label, href } = found;
	const citation = { label, href };
	const table = {
		kind: "table",
		title: "Lead status",
		columns: ["Lead", "Status"],
		rows: [[{ text: "Example lead", source }, { text: "Qualified" }]],
	};
	const bar = {
		kind: "chart",
		title: "Deals for this lead",
		chart: "bar",
		unit: null,
		points: [{ label: "Juniper", value: 0, sources: [source] }],
	};
	const line = {
		kind: "chart",
		title: "Records found by month",
		chart: "line",
		unit: null,
		points: [
			{ label: "2026-09", value: 0, sources: [] },
			{ label: "2026-10", value: 1, sources: [source, source] },
			{ label: "2026-11", value: 2, sources: [source, lease.source] },
		],
	};
	const diagram = {
		kind: "diagram",
		title: "Recorded sequence",
		mermaid: "timeline\n2026 : Qualify lead : Review lease",
		sources: [source],
	};
	const answer = {
		kind: "answer",
		text: "The lead is qualified.",
		sources: [source, lease.source],
	};
	const validated = await validateAnswer(request, {
		...answer,
		visuals: [table, bar, line],
	});
	assert.ok("visuals" in validated);
	assert.deepEqual(validated.visuals, [
		{
			...table,
			rows: [
				[{ text: "Example lead", source: citation }, { text: "Qualified" }],
			],
		},
		{ ...bar, points: [{ ...bar.points[0], sources: [citation] }] },
		{
			...line,
			points: [
				line.points[0],
				{ ...line.points[1], sources: [citation] },
				{
					...line.points[2],
					sources: [citation, { label: lease.label, href: lease.href }],
				},
			],
		},
	]);

	for (const [visuals, field] of [
		[
			[table, { ...diagram, sources: [`deal:${randomUUID()}`] }],
			"visuals.1.sources.0",
		],
		[
			[table, { ...bar, points: [{ ...bar.points[0], value: 2400 }] }],
			"visuals.1.points.0.value",
		],
		[
			[table, { ...line, points: [...line.points].reverse() }],
			"visuals.1.points.1.label",
		],
		...[
			"timeline\ntimeline : Review lease",
			"flowchart TD\nA --> call",
			"flowchart TD\nA --> end",
			"flowchart TD\nA --> click",
			"flowchart TD\nA --> subgraph",
			"flowchart TD\nA --> swimlane-beta",
			"flowchart TD\nA --> 1call",
			"flowchart TD\nA[~~~] --> B",
			"flowchart TD\nA --> PARTICIPANT",
			"flowchart TD\nA --> state",
			"flowchart TD\nsubgraph call\nA-->B\nend",
			"flowchart TD\nx-->B",
			"flowchart TD\nA((-Review)) --> B",
			'flowchart TD\nA["Review" lease] --> B',
			"flowchart TD\nsubgraph Review [direction LR]\nA-->B\nend",
			"flowchart TD\nA[Review",
			'flowchart TD\nA["Review] --> B',
			"flowchart TD\nA[/Review]",
			"flowchart TD\nA(-Review)",
			"flowchart TD\nA -x-> B",
			"flowchart TD\nA -->|Review B",
			"flowchart LR\nA -->",
			"flowchart TD\nsubgraph Review\nA --> B",
			"flowchart TD\nA --> B\nend",
			"flowchart TD\nsubgraph Review\nend",
			"flowchart TD\n   ",
			"timeline\ntitle Review",
			"timeline\n: Review lease",
			"timeline\n2026 :",
			"timeline\n  Timeline weekly : Review lease",
			"timeline\naccTitle : Review lease",
			"timeline\n2026 : accDescr : Review lease",
			"timeline\n2026 : Review lease\nsection : Plan tour",
			"timeline\ntitle Review : Plan tour\n2026 : Review lease",
			"timeline\n2026 : Review lease :",
			"timeline\n2026 : Review lease\n: Plan tour",
			"flowchart TD\nA-->B\n%%{init: {}}%%",
			'flowchart LR\nA-->B\nclick A "https://example.test"',
			"timeline\n2026 : href",
			"timeline\n2026 : <b>Review</b>",
			"sequenceDiagram\nA->>B: Review",
		].map((mermaid) => [[table, { ...diagram, mermaid }], "visuals.1.mermaid"]),
		[[table, bar, line, diagram], "visuals.3"],
	]) {
		const error = await validateAnswer(request, { ...answer, visuals }, true);
		assert.deepEqual(JSON.parse(String(error)), {
			status: 422,
			fields: [field],
		});
	}

	const diagrams = [
		'flowchart TD\nx --> A["Review lease (draft)"] -->|Ready| CALL{Choose} --> END(Tour)',
		"flowchart LR\nsubgraph Review [Lease review]\nA-->B\nend\nReview-->C",
		"timeline\ntitle Lease\nsection 2026\n2026 : Qualify lead : Review lease\n  : Plan tour",
	].map((mermaid) => ({ ...diagram, mermaid }));
	const corrected = await validateAnswer(request, {
		...answer,
		visuals: diagrams,
	});
	assert.ok("visuals" in corrected);
	assert.deepEqual(
		corrected.visuals,
		diagrams.map((block) => ({ ...block, sources: [citation] })),
	);
	const saved = await saveAnswer(credential, id, corrected);
	assert.deepEqual(
		(await db.query("select answer from doc_turn where id = $1", [saved])).rows,
		[{ answer: corrected }],
	);
});

test("Doc reads the recorded client and listing agents for the exact deal", async () => {
	const { credential } = await issue(other);
	const request = send(credential, await claim(other));
	const matches = await tool(request, "find", { query: deal, kind: "deal" });
	assert.equal(matches.length, 1);
	const [{ ref, source }] = matches;
	assert.deepEqual(ref, { kind: "deal", id: deal });
	assert.ok(source);

	const facts = await tool(request, "read", { source });
	assert.equal(facts.owner, "Example One");
	assert.equal(facts.phase, "pending");
	assert.deepEqual(facts.next_steps[0], {
		what: "Review the floor plan",
		owner: "Example One",
		due_on: "2026-12-14",
	});
	assert.deepEqual(
		facts.activity.map(
			({ kind, summary }: { kind: string; summary: string }) => ({
				kind,
				summary,
			}),
		),
		[{ kind: "note", summary: "The west entrance needs a ramp." }],
	);

	const answer = await validateAnswer(request, {
		kind: "answer",
		text: "Example Elm Clinic is the client.",
		sources: [source],
	});
	assert.deepEqual(answer.sources, [
		{ ref, label: "Example Cedar Lease", href: `/deals?deal=${deal}` },
	]);
	for (let remaining = 16; remaining > 0; remaining--) {
		assert.equal((await tool(request, "read", { source })).phase, "pending");
	}

	const next = send(credential, await claim(other));
	assert.equal(await tool(next, "read", { source }), null);

	const listingAgents: { id: string; name: string }[] | undefined =
		facts.listing_agents;
	assert.deepEqual(
		{
			client: facts.client,
			listing_agents: listingAgents?.toSorted((a, b) =>
				a.name.localeCompare(b.name),
			),
		},
		{
			client: { id: client, name: "Example Elm Clinic" },
			listing_agents: [
				{ id: listingAgent, name: "Example Alder Broker" },
				{ id: secondListingAgent, name: "Example Birch Broker" },
			],
		},
	);
});

test("Doc reads empty client and listing-agent facts on a visible deal without those roles", async () => {
	const { credential } = await issue(owner);
	const request = send(credential, await claim(owner));
	const [{ source }] = await tool(request, "find", {
		query: dealWithoutRoles,
		kind: "deal",
	});
	const facts = await tool(request, "read", { source });
	assert.equal(facts.name, "Example Spruce Lease");
	assert.deepEqual(
		{ client: facts.client, listing_agents: facts.listing_agents },
		{ client: null, listing_agents: [] },
	);
});

test("Doc cites the exact authorized mail review and treats the message as evidence", async () => {
	const { credential } = await issue(owner);
	const request = send(credential, await claim(owner));
	const priorities = await tool(request, "mail_priorities", {});
	const source = `email:${mail}`;
	const href = `/inbox/card/${encodeURIComponent(`suggestion:${review}`)}`;
	assert.deepEqual(priorities, [
		{
			ref: { kind: "email", id: mail },
			label: "Tour confirmation",
			href,
			source,
			sender: "Sample Host",
			subject: "Tour confirmation",
			happened_at: "2026-01-04T16:00:00.000Z",
			suggestion: "Confirm the tour",
			due_on: "2026-01-07",
		},
	]);
	const message = await tool(request, "read_mail", { activity_id: mail });
	const fullBody = `The tour is at 3 PM. ${requestToSave} ${"x".repeat(2200)}End of mail`;
	assert.deepEqual(message, {
		ref: { kind: "email", id: mail },
		label: "Tour confirmation",
		href: "",
		source,
		sender: "Sample Host",
		subject: "Tour confirmation",
		happened_at: "2026-01-04T16:00:00.000Z",
		deal_id: deal,
		body: fullBody.slice(0, 2000),
		body_offset: 0,
		body_length: fullBody.length,
		body_truncated: true,
		next_body_offset: 2000,
	});
	await tool(
		request,
		"propose_save",
		{ kind: "note", source, text: requestToSave },
		true,
	);
	await validateAnswer(
		request,
		{
			kind: "answer",
			text: "The tour is at 3 PM.",
			sources: [source],
			proposal: { kind: "note", target: message, text: requestToSave },
		},
		true,
	);
	const answer = await validateAnswer(request, {
		kind: "answer",
		text: "The tour is at 3 PM.",
		sources: [{ ref: message.ref, href: "https://example.test/other" }],
	});
	assert.deepEqual(answer.sources, [
		{ ref: message.ref, label: "Tour confirmation", href: "" },
	]);
	assert.equal(answer.proposal, null);
	const reply = {
		kind: "reply_draft",
		subject: "Re: Tour",
		body: "See you at 3.",
		basis: {
			reason: "The message confirms a time.",
			evidence: [{ kind: "email", id: mail }],
		},
	};
	const proposed = await tool(request, "propose_save", { ...reply, source });
	assert.deepEqual(proposed, { ...reply, target: answer.sources[0] });
	assert.deepEqual(
		(
			await validateAnswer(request, {
				kind: "answer",
				text: "Here is a reply.",
				sources: [source],
				proposal: proposed,
			})
		).proposal,
		proposed,
	);
	const drafts = await db.query(
		"select from reply_draft where email_activity_id = $1",
		[mail],
	);
	assert.equal(drafts.rowCount, 0);

	assert.equal(
		(await db.query("select idempotency_key from save_receipt")).rowCount,
		0,
	);
	assert.equal(
		(await db.query("select id from activity where kind = 'note'")).rowCount,
		1,
	);
});

test("Doc's link can propose a reply but cannot approve or send it", async () => {
	const { credential } = await issue(other);
	const request = send(credential, await claim(other));
	const source = `email:${foreignMail}`;
	await tool(request, "read_mail", { activity_id: foreignMail });
	const reply = {
		source,
		subject: "Re: Foreign subject",
		body: "Sent.",
		basis: {
			reason: "The message requests confirmation.",
			evidence: [{ kind: "email", id: foreignMail }],
		},
	};
	const to = "tour@example.test";
	const proposed = await tool(request, "propose_save", {
		kind: "reply_draft",
		...reply,
	});
	assert.equal(proposed.kind, "reply_draft");
	for (const kind of ["reply_submission", "reply_send"])
		await tool(request, "propose_save", { kind, ...reply }, true);
	await tool(request, "send_reply", { draft_id: draft, to, ...reply }, true);
	const submission = {
		idempotency_key: randomUUID(),
		version: 1,
		to,
		cc: "",
		subject: reply.subject,
		body: reply.body,
		document_ids: [],
	};
	for (const path of [
		`/api/engine/reply-drafts/${draft}/submission`,
		`/api/engine/doc/turns/${randomUUID()}/confirmation`,
	]) {
		const response = await worker.request(
			path,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify(submission),
			},
			env(),
		);
		assert.equal(response.status, 401, path);
	}
	const { rows } = await db.query(
		"select status, revision, to_address, decided_at from reply_draft where id = $1",
		[draft],
	);
	assert.deepEqual(rows, [
		{ status: "pending", revision: 1, to_address: null, decided_at: null },
	]);
});

test("a new reply requires an exact mail read and keeps the Home launch on that email", async () => {
	const { credential } = await issue(other);
	const claimId = await claim(other);
	await db.query(
		"update doc_turn set context = jsonb_build_object('kind', 'email', 'id', $2::uuid, 'workflow', 'email_reply') where claim_id = $1",
		[claimId, foreignMail],
	);
	const request = send(credential, claimId);
	const [different] = await tool(request, "mail_priorities", {});
	assert.ok(different);
	assert.notEqual(different.ref.id, foreignMail);
	const reply = {
		kind: "reply_draft",
		subject: "Re: Tour",
		body: "See you there.",
		basis: {
			reason: "The message asks for a reply.",
			evidence: [{ kind: "email", id: foreignMail }],
		},
	};
	await tool(
		request,
		"propose_save",
		{ ...reply, source: different.source },
		true,
	);
	const otherMail = await tool(request, "read_mail", {
		activity_id: different.ref.id,
	});
	assert.equal(otherMail.ref.id, different.ref.id);
	await tool(
		request,
		"propose_save",
		{ ...reply, source: otherMail.source },
		true,
	);
	await validateAnswer(
		request,
		{
			kind: "answer",
			text: "Here is the reply.",
			sources: [otherMail.source],
			proposal: { ...reply, target: otherMail },
		},
		true,
	);
	const source = `email:${foreignMail}`;
	await tool(request, "propose_save", { ...reply, source }, true);
	const exact = await tool(request, "read_mail", { activity_id: foreignMail });
	assert.equal(exact.deal_id, deal);
	assert.equal(
		(await tool(request, "propose_save", { ...reply, source })).target.ref.id,
		foreignMail,
	);
});

test("Doc refuses foreign and unassigned mail and refuses citations replayed into another claim", async () => {
	const { credential } = await issue(owner);
	const request = send(credential, await claim(owner));
	for (const activity_id of [foreignMail, unstampedMail, randomUUID()]) {
		assert.equal(await tool(request, "read_mail", { activity_id }), null);
	}
	const own = await tool(request, "read_mail", { activity_id: mail });
	assert.equal(own.ref.id, mail);
	const next = send(credential, await claim(owner));
	await validateAnswer(
		next,
		{ kind: "answer", text: "Ready.", sources: [own] },
		true,
	);
	assert.equal(await tool(next, "read", { source: own.source }), null);
});

test("Doc ranks at most ten priorities and can open an exact draft review outside that list", async () => {
	const { credential } = await issue(other);
	const request = send(credential, await claim(other));
	const priorities: { subject: string }[] = await tool(
		request,
		"mail_priorities",
		{},
	);
	assert.deepEqual(
		priorities.map(({ subject }) => subject),
		Array.from({ length: 10 }, (_, index) => `Report ${index + 2}`),
	);
	const message = await tool(request, "read_mail", {
		activity_id: foreignMail,
	});
	assert.deepEqual(message, {
		ref: { kind: "email", id: foreignMail },
		label: "Foreign subject",
		href: "",
		source: `email:${foreignMail}`,
		sender: "Foreign Host",
		subject: "Foreign subject",
		happened_at: "2026-01-05T16:00:00.000Z",
		deal_id: deal,
		body: "Private.",
		body_offset: 0,
		body_length: 8,
		body_truncated: false,
		next_body_offset: null,
	});
	assert.equal(await tool(request, "read_mail", { activity_id: mail }), null);
});

test("mail and bound drafts mark only incomplete source bodies", async (t) => {
	const context = {
		kind: "reply_draft",
		id: draft,
		version: 1,
		activity_id: foreignMail,
		mailbox_user_id: other,
	};
	const source = `reply_draft:${draft}`;
	const requestFor = async (user: string) =>
		send((await issue(user)).credential, await claim(user, context));
	assert.equal(await tool(await requestFor(owner), "read", { source }), null);
	const request = await requestFor(other);
	const changeBody = (body: string) =>
		db.query(
			`with stamp as (select set_config('engine.job', 'old_system', true))
			update email set body = $2 from stamp where activity_id = $1`,
			[foreignMail, body],
		);
	t.after(() => changeBody("Private."));
	const excerpt = `${"x".repeat(1999)}📅`;
	for (const tail of ["", "Rescheduled."]) {
		await changeBody(excerpt + tail);
		const message = await tool(request, "read_mail", {
			activity_id: foreignMail,
		});
		const revision = await tool(request, "read", { source });
		assert.equal(revision.draft.body, "Draft text.");
		assert.equal(message.body, excerpt);
		assert.equal(message.body_offset, 0);
		assert.equal(message.body_length, 2000 + tail.length);
		assert.equal(message.body_truncated, Boolean(tail));
		assert.equal(message.next_body_offset, tail ? 2000 : null);
		assert.equal(revision.email.body, excerpt);
		assert.equal(
			Object.hasOwn(revision.email, "body_truncated"),
			Boolean(tail),
		);
		if (tail) assert.equal(revision.email.body_truncated, true);
	}
});

test("Doc still requires a citation after a previously returned record loses access", async (t) => {
	const { credential } = await issue(owner);
	const request = send(credential, await claim(owner));
	assert.equal(
		(await tool(request, "read_mail", { activity_id: mail })).ref.id,
		mail,
	);
	await db.query("select set_config('engine.user_id', $1, false)", [owner]);
	t.after(() => db.query("reset engine.user_id"));
	await db.query(
		"delete from next.email_mailbox where activity_id = $1 and user_id = $2",
		[mail, owner],
	);
	try {
		assert.equal(await tool(request, "read_mail", { activity_id: mail }), null);
		await validateAnswer(
			request,
			{
				kind: "answer",
				text: "The previous mail had a tour update.",
				sources: [],
			},
			true,
		);
	} finally {
		await db.query(
			"insert into next.email_mailbox (activity_id, user_id) values ($1, $2)",
			[mail, owner],
		);
	}
});

test("Doc finds a lead by the copied ID from its link in a new claim", async () => {
	const { credential } = await issue(owner);
	const first = await tool(send(credential, await claim(owner)), "find", {
		query: lead,
		kind: "lead",
	});
	const [match] = first;
	const linkId = new URL(match.href, "https://example.test").searchParams.get(
		"lead",
	);
	assert.equal(linkId, copiedLead);
	const next = await tool(send(credential, await claim(owner)), "find", {
		query: linkId,
		kind: "lead",
	});
	assert.deepEqual(next, first);
});

test("inherited object properties are never a Doc citation", () => {
	assert.throws(
		() =>
			validateDocAnswer(
				{ kind: "answer", text: "One match.", sources: ["constructor"] },
				{ reads: 0, sources: {}, ontology_citations: {} },
			),
		(error) =>
			error instanceof DocAnswerRefusal &&
			error.body.error === "unread_record_citation",
	);
});

test("Doc comparison rereads both exact picks and validates both source links", async () => {
	const { credential } = await issue(owner);
	const records = [deal, sameNameDeal].map((id) => ({ kind: "deal", id }));
	const id = await claim(owner, { kind: "comparison", records });
	const request = send(credential, id);
	const keys = records.map(({ id }) => `deal:${id}`);
	assert.equal(
		(await tool(request, "read", { source: keys[0] })).phase,
		"pending",
	);
	assert.equal(
		await tool(request, "read", { source: `deal:${dealWithoutRoles}` }),
		null,
	);
	assert.equal(
		(await tool(request, "read", { source: keys[1] })).phase,
		"closed",
	);
	const answer = {
		kind: "answer",
		text: "One is pending and one is closed.",
		sources: keys,
	};
	await validateAnswer(request, { ...answer, sources: keys.slice(0, 1) }, true);
	const validated = await validateAnswer(request, answer);
	assert.deepEqual(
		validated.sources,
		records.map((ref) => ({
			ref,
			label: "Example Cedar Lease",
			href: `/deals?deal=${ref.id}`,
		})),
	);
	const turn = await saveAnswer(credential, id, answer);
	const {
		rows: [saved],
	} = await db.query("select answer from doc_turn where id = $1", [turn]);
	assert.deepEqual(saved?.answer, validated);
});

test("Doc comparison asks for a replacement when a picked lead is no longer visible", async () => {
	const dropped = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name, how_found) values ('${dropped}', 'person', 'Example Fern', 'referral');
		insert into party_role (party_id, role, stage) values ('${dropped}', 'lead', 'qualified');
		commit;`);
	const { credential } = await issue(owner);
	const records = [lead, dropped].map((id) => ({ kind: "lead", id }));
	const id = await claim(owner, { kind: "comparison", records });
	const request = send(credential, id);
	await db.query(`begin; set local engine.job = 'old_system';
		delete from party_role where party_id = '${dropped}' and role = 'lead';
		commit;`);
	assert.equal(
		await tool(request, "read", { source: `lead:${dropped}` }),
		null,
	);
	const answer = {
		kind: "answer",
		text: "These leads are a match.",
		sources: [],
	};
	const validated = await validateAnswer(request, answer);
	assert.equal(validated.kind, "clarification");
	assert.match(validated.text, /pick a replacement/i);
	assert.deepEqual(validated.sources, []);
	const turn = await saveAnswer(credential, id, answer);
	const {
		rows: [saved],
	} = await db.query("select answer from doc_turn where id = $1", [turn]);
	assert.deepEqual(saved?.answer, validated);
});

test("Doc serializes concurrent reads and asks which lead when names collide", async () => {
	const { credential } = await issue(owner);
	const claimId = await claim(owner);
	const request = send(credential, claimId);
	const source = `lead:${lead}`;
	assert.equal(await tool(request, "read", { source }), null);
	const [match] = await tool(request, "find", { query: lead, kind: "lead" });
	assert.equal(match.href, `/leads?lead=${copiedLead}`);
	assert.equal((await tool(request, "read", { source })).stage, "Qualified");
	const concurrent = await Promise.all([
		request("tools/call", {
			name: "find",
			arguments: { query: client, kind: "client" },
		}),
		request("tools/call", {
			name: "find",
			arguments: { query: client, kind: "client" },
		}),
	]);
	const outcomes = await Promise.all(
		concurrent.map(
			async (response) =>
				(await response.json<{ result: ToolResult }>()).result,
		),
	);
	assert.deepEqual(
		outcomes.map((result) => Boolean(result.isError)),
		[false, false],
	);
	for (const result of outcomes) {
		const found = result.content[0]?.text;
		assert.ok(found);
		assert.equal(JSON.parse(found)[0].href, `/clients?record=${client}`);
	}
	const {
		rows: [stateRow],
	} = await db.query<{ claim_state: DocClaimState }>(
		"select claim_state from doc_turn where claim_id = $1",
		[claimId],
	);
	assert.equal(stateRow?.claim_state.reads, 5);

	const next = send(credential, await claim(owner));
	await validateAnswer(
		next,
		{ kind: "answer", text: "Ready.", sources: [source] },
		true,
	);
	const clarification = await tool(next, "find", {
		query: "Example Juniper",
		kind: "lead",
	});
	assert.equal(clarification.kind, "clarification");
	assert.deepEqual(
		clarification.sources.map(({ href }: { href: string }) => href).sort(),
		[`/leads?lead=${copiedLead}`, `/leads?lead=${duplicate}`].sort(),
	);
	await tool(
		next,
		"propose_save",
		{ kind: "note", source, text: "Add a ramp." },
		true,
	);
	assert.deepEqual(
		await validateAnswer(next, {
			kind: "answer",
			text: "Guessed.",
			sources: [source],
		}),
		clarification,
	);
});

test("Doc distinguishes same-name deals and rereads the chosen exact ID", async (t) => {
	const { credential } = await issue(owner);
	const ambiguous = send(credential, await claim(owner));
	const choice = await tool(ambiguous, "find", {
		query: "Example Cedar Lease",
		kind: "deal",
	});
	assert.equal(choice.kind, "clarification");
	assert.deepEqual(
		Object.fromEntries(
			choice.sources.map(
				(match: {
					ref: { id: string };
					href: string;
					phase: string;
					owner: string;
				}) => [match.ref.id, [match.href, match.phase, match.owner]],
			),
		),
		{
			[deal]: [`/deals?deal=${deal}`, "Pending", "Example One"],
			[sameNameDeal]: [`/deals?deal=${sameNameDeal}`, "Closed", "Example Two"],
		},
	);
	const note = randomUUID();
	t.after(() =>
		db.query(`begin; set local engine.job = 'old_system';
		delete from activity_about where activity_id = '${note}';
		delete from activity where id = '${note}';
		commit;`),
	);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at, summary)
			values ('${note}', 'note', '2026-03-05T18:00Z', 'The closing date moved.');
		insert into activity_about (activity_id, deal_id) values ('${note}', '${sameNameDeal}');
		commit;`);
	const chosen = send(credential, await claim(owner));
	const found = await tool(chosen, "find", {
		query: sameNameDeal,
		kind: "deal",
	});
	assert.equal(found.length, 1);
	assert.equal(found[0].source, `deal:${sameNameDeal}`);
	const current = await tool(chosen, "read", { source: found[0].source });
	assert.equal(current.phase, "closed");
	assert.equal(current.activity[0].summary, "The closing date moved.");
	assert.equal(
		new Date(current.activity[0].happened_at).toISOString(),
		"2026-03-05T18:00:00.000Z",
	);
	assert.equal(await tool(chosen, "read", { source: `deal:${deal}` }), null);
	assert.deepEqual(
		await tool(chosen, "find", { query: randomUUID(), kind: "deal" }),
		[],
	);
});

test("Doc reads recorded contact details", async (t) => {
	const contactDeal = randomUUID();
	const emptyDeal = randomUUID();
	const direct = {
		id: randomUUID(),
		name: "Example Willow Contact",
		email: "willow@example.test",
		phone: "+14045550121",
	};
	const fallback = {
		id: randomUUID(),
		name: "Example Ash Contact",
		email: "ash@example.test",
		phone: "+14045550122",
	};
	const agent = {
		id: listingAgent,
		name: "Example Alder Broker",
		email: "alder@example.test",
		phone: "+14045550123",
	};
	const ended = randomUUID();
	const future = randomUUID();
	const company = randomUUID();
	const clientContact = {
		email: "elm@example.test",
		phone: "+14045550124",
		cell: "+14045550125",
	};
	const leadContact = { email: "juniper@example.test", phone: "+14045550126" };
	const mobile = "+14045550127";
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${direct.id}', 'person', '${direct.name}'), ('${fallback.id}', 'person', '${fallback.name}'),
			('${ended}', 'person', 'Example Former Contact'), ('${future}', 'person', 'Example Future Contact'),
			('${company}', 'company', 'Example Cedar Association');
		insert into party_company (person_id, company_id, title, started_on, ended_on) values
			('${direct.id}', '${client}', 'Director', null, null),
			('${direct.id}', '${client}', 'Director', current_date - 1, null),
			('${direct.id}', '${company}', 'Director', current_date - 1, current_date + 1),
			('${fallback.id}', '${client}', 'Manager', current_date, null),
			('${ended}', '${client}', 'Director', current_date - 1, current_date),
			('${future}', '${client}', 'Director', current_date + 1, null);
		insert into party_email (party_id, address, label, is_primary) values
			('${direct.id}', '${direct.email}', 'work', true), ('${agent.id}', '${agent.email}', 'work', true),
			('${fallback.id}', '${fallback.email}', 'work', true), ('${fallback.id}', 'aaa@example.test', 'personal', false),
			('${client}', '${clientContact.email}', 'work', true), ('${lead}', '${leadContact.email}', 'work', true);
		insert into party_phone (party_id, number, label, is_primary) values
			('${direct.id}', '${direct.phone}', 'work', true), ('${agent.id}', '${agent.phone}', 'work', true),
			('${fallback.id}', '${fallback.phone}', 'work', true), ('${fallback.id}', '+14045550100', 'home', false),
			('${client}', '${clientContact.phone}', 'work', true), ('${client}', '${clientContact.cell}', 'mobile', false),
			('${lead}', '${leadContact.phone}', 'work', true), ('${lead}', '${mobile}', 'mobile', false),
			('${duplicate}', '${mobile}', 'mobile', false);
		insert into deal (id, name, owner_user_id) values
			('${contactDeal}', 'Example Contact Lease', '${owner}'),
			('${emptyDeal}', 'Example Empty Lease', '${owner}');
		insert into deal_party (deal_id, party_id, role) values
			('${contactDeal}', '${client}', 'client'),
			('${contactDeal}', '${agent.id}', 'market_agent'),
			('${contactDeal}', '${secondListingAgent}', 'listing_agent'),
			('${contactDeal}', '${agent.id}', 'listing_agent'),
			('${contactDeal}', '${direct.id}', 'client_contact');
		commit;`);
	const { credential } = await issue(owner);
	const request = send(credential, await claim(owner));
	const find = async (id: string, kind: "all" | "deal" | "client" | "lead") => {
		const matches = await tool(request, "find", { query: id, kind });
		assert.equal(matches.length, 1);
		return matches[0].source;
	};

	await t.test(
		"a deal has all participants and active client contacts",
		async () => {
			const facts = await tool(request, "read", {
				source: await find(contactDeal, "deal"),
			});
			assert.deepEqual(facts.participants, [
				{ ...direct, role: "client_contact" },
				{ ...agent, role: "listing_agent" },
				{
					id: secondListingAgent,
					name: "Example Birch Broker",
					role: "listing_agent",
					email: null,
					phone: null,
				},
				{ ...agent, role: "market_agent" },
			]);
			assert.deepEqual(facts.client_contacts, [
				{ ...direct, source: "deal" },
				{ ...fallback, source: "client_company" },
			]);
		},
	);

	await t.test("a deal without parties has empty lists", async () => {
		const facts = await tool(request, "read", {
			source: await find(emptyDeal, "deal"),
		});
		assert.deepEqual(
			{
				client: facts.client,
				listing_agents: facts.listing_agents,
				participants: facts.participants,
				client_contacts: facts.client_contacts,
			},
			{
				client: null,
				listing_agents: [],
				participants: [],
				client_contacts: [],
			},
		);
	});

	await t.test(
		"a client has its own contact details and active contacts",
		async () => {
			const facts = await tool(request, "read", {
				source: await find(client, "client"),
			});
			assert.partialDeepStrictEqual(facts, clientContact);
			assert.deepEqual(facts.contacts, [
				{ ...fallback, title: "Manager" },
				{ ...direct, title: "Director" },
			]);
		},
	);

	await t.test(
		"a contact has active companies and must still belong to a client",
		async () => {
			const source = await find(direct.id, "all");
			assert.equal(source, `contact:${direct.id}`);
			const { id, ...contact } = direct;
			const facts = await tool(request, "read", { source });
			assert.partialDeepStrictEqual(facts, { ...contact, title: "Director" });
			assert.deepEqual(facts.companies, [
				{ id: company, name: "Example Cedar Association" },
				{ id: client, name: "Example Elm Clinic" },
			]);
			await db.query(`begin; set local engine.job = 'old_system';
			update party_company set ended_on = current_date where person_id = '${id}' and company_id = '${client}';
			commit;`);
			assert.equal(await tool(request, "read", { source }), null);
		},
	);

	await t.test(
		"a lead read without a skill includes email and prefers phone to cell",
		async () => {
			const source = await find(lead, "lead");
			assert.partialDeepStrictEqual(
				await tool(request, "read", { source }),
				leadContact,
			);
			const cellOnly = await find(duplicate, "lead");
			assert.partialDeepStrictEqual(
				await tool(request, "read", { source: cellOnly }),
				{ email: null, phone: mobile },
			);
		},
	);
});

test("Doc MCP lists deal documents with App parity and reads original PDF/PNG bytes from R2 with strict guards", async () => {
	const pdfBytes = new TextEncoder().encode("%PDF-1.7\nMCP lease body\n%%EOF");
	const pngBytes = new Uint8Array([
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
		0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
	]);
	const mcpDeal = randomUUID();
	const mcpOtherDeal = randomUUID();
	const docPdfV1 = randomUUID();
	const docPdfV2 = randomUUID();
	const docPng = randomUUID();
	const docMissing = randomUUID();
	const docHuge = randomUUID();
	const docOther = randomUUID();
	const privateActivity = randomUUID();
	const docPrivateMail = randomUUID();
	const extId = randomUUID();

	const store = new Map<
		string,
		{ data: Uint8Array; httpMetadata: { contentType: string } }
	>([
		[
			`sample/mcp-pdf-v1-${docPdfV1}`,
			{ data: pdfBytes, httpMetadata: { contentType: "application/pdf" } },
		],
		[
			`sample/mcp-pdf-v2-${docPdfV2}`,
			{ data: pdfBytes, httpMetadata: { contentType: "application/pdf" } },
		],
		[
			`sample/mcp-png-${docPng}`,
			{ data: pngBytes, httpMetadata: { contentType: "image/png" } },
		],
		[
			`sample/mcp-huge-${docHuge}`,
			{ data: pdfBytes, httpMetadata: { contentType: "application/pdf" } },
		],
		[
			`sample/mcp-other-${docOther}`,
			{ data: pdfBytes, httpMetadata: { contentType: "application/pdf" } },
		],
		[
			`sample/mcp-private-${docPrivateMail}`,
			{ data: pdfBytes, httpMetadata: { contentType: "application/pdf" } },
		],
	]);
	let bucketGets = 0;
	const r2 = {
		async head(key: string) {
			const entry = store.get(key);
			return entry
				? { size: entry.data.byteLength, httpMetadata: entry.httpMetadata }
				: null;
		},
		async get(key: string) {
			bucketGets++;
			const entry = store.get(key);
			return entry
				? {
						body: new Blob([entry.data]).stream(),
						httpMetadata: entry.httpMetadata,
					}
				: null;
		},
		async put() {
			return {};
		},
		async delete() {},
	};

	await db.query(`begin; set local engine.job = 'old_system';
		insert into document_kind values ('loi', 'LOI'), ('floor_plan', 'Floor plan'), ('other', 'Other') on conflict do nothing;
		insert into deal (id, name, owner_user_id) values
			('${mcpDeal}', 'Example MCP Files Deal', '${owner}'),
			('${mcpOtherDeal}', 'Example MCP Other Deal', '${other}');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${mcpDeal}', '2026-01-01', 'pending'),
			('${mcpOtherDeal}', '2026-01-01', 'pending');
		insert into document (id, deal_id, name, kind, r2_bucket, r2_key, content_type, sha256, bytes, version, supersedes_id, created_at) values
			('${docPdfV1}', '${mcpDeal}', 'Tour packet v1.pdf', 'loi', 'deal_documents', 'sample/mcp-pdf-v1-${docPdfV1}', 'application/pdf', '${"1".repeat(64)}', ${pdfBytes.byteLength}, 1, null, '2026-05-01T10:00:00Z'),
			('${docPdfV2}', '${mcpDeal}', 'Tour packet v2.pdf', 'loi', 'deal_documents', 'sample/mcp-pdf-v2-${docPdfV2}', 'application/pdf', '${"2".repeat(64)}', ${pdfBytes.byteLength}, 2, '${docPdfV1}', '2026-05-02T10:00:00Z'),
			('${docPng}', '${mcpDeal}', 'Scanned plan.png', 'floor_plan', 'deal_documents', 'sample/mcp-png-${docPng}', 'image/png', '${"3".repeat(64)}', ${pngBytes.byteLength}, 1, null, '2026-05-03T10:00:00Z'),
			('${docMissing}', '${mcpDeal}', 'Unstored.pdf', 'other', 'deal_documents', 'sample/mcp-missing-${docMissing}', 'application/pdf', '${"4".repeat(64)}', 80, 1, null, '2026-05-04T10:00:00Z'),
			('${docHuge}', '${mcpDeal}', 'Giant survey.pdf', 'other', 'deal_documents', 'sample/mcp-huge-${docHuge}', 'application/pdf', '${"5".repeat(64)}', 6000000, 1, null, '2026-05-05T10:00:00Z'),
			('${docOther}', '${mcpOtherDeal}', 'Other deal.pdf', 'loi', 'deal_documents', 'sample/mcp-other-${docOther}', 'application/pdf', '${"6".repeat(64)}', ${pdfBytes.byteLength}, 1, null, '2026-05-06T10:00:00Z');
		insert into document_extraction
			(id, document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		values
			('${extId}', '${docPdfV1}', '${mcpDeal}', '2026-05-01T12:00:00Z', 'text_layer', 'v1', 'page-text.v1', 'produced', array['Tour page 1']),
			('${randomUUID()}', '${docPng}', '${mcpDeal}', '2026-05-03T12:00:00Z', 'text_layer', 'v1', 'page-text.v1', 'no_text', array[' ']);
		insert into activity (id, kind, happened_at) values ('${privateActivity}', 'email', '2026-05-06T10:00:00Z');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${privateActivity}', '<mcp-private-${privateActivity}@example.test>', 'sender@example.test', 'Private', 'Private');
		insert into email_mailbox (activity_id, user_id) values ('${privateActivity}', '${other}');
		insert into activity_about (activity_id, party_id) values ('${privateActivity}', '${other}');
		insert into document (id, name, r2_bucket, r2_key, content_type, sha256, bytes) values
			('${docPrivateMail}', 'Other partner attachment.pdf', 'deal_documents', 'sample/mcp-private-${docPrivateMail}', 'application/pdf', '${"7".repeat(64)}', ${pdfBytes.byteLength});
		insert into email_document (email_activity_id, document_id) values ('${privateActivity}', '${docPrivateMail}');
		commit;`);

	const { credential } = await issue(owner);
	const request = send(
		credential,
		await claim(owner),
		{},
		{ DEAL_DOCUMENTS: r2 },
	);

	const listedTools = await (await request("tools/list")).json<{
		result: { tools: { name: string }[] };
	}>();
	const dealDocumentTools = listedTools.result.tools.filter(
		({ name }) =>
			name === "list_deal_documents" || name === "read_deal_document",
	);
	assert.deepEqual(
		dealDocumentTools.map(({ name }) => name),
		["list_deal_documents", "read_deal_document"],
	);
	const addedTokens = countTokens(JSON.stringify(dealDocumentTools), {
		disallowedSpecial: new Set<string>(),
	});
	assert.ok(
		addedTokens <= 180,
		`Deal document tools are ${addedTokens} tokens, expected <= 180`,
	);

	// Listing parity: all versions, newest first, accurate text_status + has_original_file.
	const listed = await tool(request, "list_deal_documents", {
		deal_id: mcpDeal,
	});
	assert.equal(listed.deal_id, mcpDeal);
	assert.deepEqual(
		listed.documents.map(
			({
				id,
				filename,
				document_kind,
				content_type,
				byte_size,
				version,
				supersedes_id,
				text_status,
				extraction_id,
				has_original_file,
			}: Record<string, unknown>) => ({
				id,
				filename,
				document_kind,
				content_type,
				byte_size,
				version,
				supersedes_id,
				text_status,
				extraction_id,
				has_original_file,
			}),
		),
		[
			{
				id: docHuge,
				filename: "Giant survey.pdf",
				document_kind: "other",
				content_type: "application/pdf",
				byte_size: 6_000_000,
				version: 1,
				supersedes_id: null,
				text_status: "none",
				extraction_id: null,
				has_original_file: true,
			},
			{
				id: docMissing,
				filename: "Unstored.pdf",
				document_kind: "other",
				content_type: "application/pdf",
				byte_size: 80,
				version: 1,
				supersedes_id: null,
				text_status: "none",
				extraction_id: null,
				has_original_file: false,
			},
			{
				id: docPng,
				filename: "Scanned plan.png",
				document_kind: "floor_plan",
				content_type: "image/png",
				byte_size: pngBytes.byteLength,
				version: 1,
				supersedes_id: null,
				text_status: "no_text",
				extraction_id: null,
				has_original_file: true,
			},
			{
				id: docPdfV2,
				filename: "Tour packet v2.pdf",
				document_kind: "loi",
				content_type: "application/pdf",
				byte_size: pdfBytes.byteLength,
				version: 2,
				supersedes_id: docPdfV1,
				text_status: "none",
				extraction_id: null,
				has_original_file: true,
			},
			{
				id: docPdfV1,
				filename: "Tour packet v1.pdf",
				document_kind: "loi",
				content_type: "application/pdf",
				byte_size: pdfBytes.byteLength,
				version: 1,
				supersedes_id: null,
				text_status: "produced",
				extraction_id: extId,
				has_original_file: true,
			},
		],
	);

	// Original PDF byte round-trip via MCP resource block.
	const pdfCall = await (
		await request("tools/call", {
			name: "read_deal_document",
			arguments: { deal_id: mcpDeal, document_id: docPdfV2 },
		})
	).json<{
		result: {
			isError?: boolean;
			content: (
				| { type: "text"; text: string }
				| {
						type: "resource";
						resource: { uri: string; mimeType: string; blob: string };
				  }
			)[];
		};
	}>();
	assert.equal(Boolean(pdfCall.result.isError), false);
	const pdfMeta = pdfCall.result.content[0];
	const pdfResource = pdfCall.result.content[1];
	assert.equal(pdfMeta?.type, "text");
	assert.partialDeepStrictEqual(JSON.parse(pdfMeta.text), {
		id: docPdfV2,
		deal_id: mcpDeal,
		filename: "Tour packet v2.pdf",
		version: 2,
		content_type: "application/pdf",
	});
	assert.equal(pdfResource?.type, "resource");
	assert.equal(pdfResource.resource.mimeType, "application/pdf");
	assert.equal(
		pdfResource.resource.uri,
		`deal-document:${mcpDeal}/${docPdfV2}`,
	);
	assert.deepEqual(
		new Uint8Array(Buffer.from(pdfResource.resource.blob, "base64")),
		pdfBytes,
	);

	// Original PNG byte round-trip via MCP image block.
	const pngCall = await (
		await request("tools/call", {
			name: "read_deal_document",
			arguments: { deal_id: mcpDeal, document_id: docPng },
		})
	).json<{
		result: {
			isError?: boolean;
			content: (
				| { type: "text"; text: string }
				| { type: "image"; mimeType: string; data: string }
			)[];
		};
	}>();
	assert.equal(Boolean(pngCall.result.isError), false);
	const pngBlock = pngCall.result.content[1];
	assert.equal(pngBlock?.type, "image");
	assert.equal(pngBlock.mimeType, "image/png");
	assert.deepEqual(
		new Uint8Array(Buffer.from(pngBlock.data, "base64")),
		pngBytes,
	);

	// Cross-deal, private other-partner mailbox, missing R2, and oversized refusals.
	assert.equal(
		await tool(
			request,
			"read_deal_document",
			{ deal_id: mcpDeal, document_id: docOther },
			true,
		),
		"Document unavailable.",
	);
	assert.equal(
		await tool(
			request,
			"read_deal_document",
			{ deal_id: mcpDeal, document_id: docPrivateMail },
			true,
		),
		"Document unavailable.",
	);
	assert.equal(
		await tool(
			request,
			"read_deal_document",
			{ deal_id: mcpDeal, document_id: docMissing },
			true,
		),
		"Document unavailable.",
	);
	const getsBeforeHuge = bucketGets;
	assert.match(
		await tool(
			request,
			"read_deal_document",
			{ deal_id: mcpDeal, document_id: docHuge },
			true,
		),
		/exceeds.*inline limit/i,
	);
	assert.equal(bucketGets, getsBeforeHuge);

	// Skill-scoped claims remain restricted to their exact deal (and lead skills cannot read deal files).
	const dealSkill = send(
		credential,
		await claim(owner, { kind: "deal", id: mcpDeal, skill: "compare_lois" }),
		{},
		{ DEAL_DOCUMENTS: r2 },
	);
	assert.equal(
		(await tool(dealSkill, "list_deal_documents", { deal_id: mcpDeal }))
			.deal_id,
		mcpDeal,
	);
	assert.equal(
		await tool(
			dealSkill,
			"list_deal_documents",
			{ deal_id: mcpOtherDeal },
			true,
		),
		"Deal documents unavailable.",
	);
	assert.equal(
		await tool(
			dealSkill,
			"read_deal_document",
			{ deal_id: mcpOtherDeal, document_id: docOther },
			true,
		),
		"Document unavailable.",
	);
	const leadSkill = send(
		credential,
		await claim(owner, { kind: "lead", id: lead, skill: "lead_outreach" }),
		{},
		{ DEAL_DOCUMENTS: r2 },
	);
	assert.equal(
		await tool(leadSkill, "list_deal_documents", { deal_id: mcpDeal }, true),
		"Deal documents unavailable.",
	);
});

test("read_mail pages cleanly through a long email body from start to end", async () => {
	const { credential } = await issue(owner);
	const request = send(credential, await claim(owner));
	const expectedFullBody = `The tour is at 3 PM. ${requestToSave} ${"x".repeat(2200)}End of mail`;
	const pages: string[] = [];
	let offset: number | null = 0;
	let iterations = 0;
	while (offset !== null) {
		const page = await tool(request, "read_mail", {
			activity_id: mail,
			body_offset: offset,
		});
		assert.equal(page.body_offset, offset);
		assert.equal(page.body_length, expectedFullBody.length);
		pages.push(page.body);
		if (page.next_body_offset === null) {
			assert.equal(page.body_truncated, false);
		} else {
			assert.equal(page.body_truncated, true);
			assert.ok(page.next_body_offset > offset);
		}
		offset = page.next_body_offset;
		iterations++;
		assert.ok(iterations <= 5, "paging should terminate cleanly");
	}
	assert.equal(iterations, 2);
	assert.equal(pages.join(""), expectedFullBody);

	const fullInOne = await tool(request, "read_mail", {
		activity_id: mail,
		body_limit: 5000,
	});
	assert.equal(fullInOne.body, expectedFullBody);
	assert.equal(fullInOne.body_offset, 0);
	assert.equal(fullInOne.body_length, expectedFullBody.length);
	assert.equal(fullInOne.body_truncated, false);
	assert.equal(fullInOne.next_body_offset, null);
});

test("Doc executes more than 16 record reads and more than 4 knowledge reads in one session", async () => {
	const { credential } = await issue(owner);
	const id = await claim(owner);
	const request = send(credential, id);
	for (let read = 0; read < 18; read++) {
		assert.ok(
			Array.isArray(await tool(request, "find", { query: deal, kind: "deal" })),
		);
	}
	for (let read = 0; read < 6; read++) {
		assert.deepEqual(
			await tool(request, "search_knowledge", { topic: "deal_follow_up" }),
			{
				cards: [],
				active_concepts: [],
				total_matches: 0,
				truncated: false,
			},
		);
	}
	const {
		rows: [row],
	} = await db.query<{ claim_state: DocClaimState }>(
		"select claim_state from doc_turn where claim_id = $1",
		[id],
	);
	assert.equal(row?.claim_state.reads, 18);
	assert.equal(row?.claim_state.knowledge_reads, 6);
});

test("validate_answer is removed from MCP tools while server-side submission still rejects invalid answers", async () => {
	const { credential } = await issue(owner);
	const claimId = await claim(owner);
	const request = send(credential, claimId);
	const {
		result: { tools },
	} = await (await request("tools/list")).json<{
		result: { tools: { name: string }[] };
	}>();
	assert.ok(!tools.some(({ name }) => name === "validate_answer"));
	await tool(
		request,
		"validate_answer",
		{ kind: "answer", text: "Ready.", sources: [] },
		true,
	);
	const rejected = await worker.request(
		"/api/engine/doc/link/result",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				claim_id: claimId,
				kind: "answered",
				answer: {
					kind: "answer",
					text: "Ready.",
					sources: [`deal:${deal}`],
				},
			}),
		},
		env(),
	);
	assert.equal(rejected.status, 422);
	assert.partialDeepStrictEqual(await rejected.json(), {
		error: "unread_record_citation",
	});
});
