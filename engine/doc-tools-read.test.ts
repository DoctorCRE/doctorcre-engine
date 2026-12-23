import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { type TestContext, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import type { Transaction } from "kysely";
import { docSourceKey } from "./doc-continuity.ts";
import { hideMailReviewLink } from "./doc-mail.ts";
import type { DB } from "./next-database.d.ts";
import type { DocPublication } from "./ontology/connections.ts";

const leafReads = {
	"./doc-attention.ts": ["readDocAttention"],
	"./doc-mail.ts": [
		"readDocMailPriorities",
		"searchDocMail",
		"readDocFiling",
		"readDocMail",
	],
	"./doc-knowledge.ts": ["readDocKnowledge"],
	"./doc-reads.ts": [
		"findDocDocuments",
		"readDocDealBoard",
		"readDocCriticalDates",
		"readDocCalendarMeetings",
		"readDocLeases",
		"readDocOpportunityWeek",
		"readDocOpportunity",
		"readDocUnpaidInvoices",
	],
	"./territory-radar/doc-tool.ts": ["searchTerritoryRadar"],
	"./lead-management/doc-tool.ts": ["searchLeadReservoir"],
} as const;

type ReadName = (typeof leafReads)[keyof typeof leafReads][number];
type Tx = Transaction<DB>;
type Query = (name: ReadName, args: unknown[]) => unknown;
const fixtureModule = dataModule("export const queries = new WeakMap()");
const { queries }: { queries: WeakMap<Tx, Query> } = await import(
	fixtureModule
);

function dataModule(code: string) {
	return `data:text/javascript,${encodeURIComponent(code)}`;
}

// Keep the real schemas and replace only database reads made by the registrar.
async function loadRegistrar() {
	const registrar = new URL("./doc-tools-read.ts", import.meta.url).href;
	const fixtures = new Map(
		Object.entries(leafReads).map(([path, exports]) => [
			path,
			dataModule(
				[
					`export * from ${JSON.stringify(new URL(path, import.meta.url).href)};`,
					`import { queries } from ${JSON.stringify(fixtureModule)};`,
					...exports.map(
						(name) =>
							`export const ${name} = (db, ...args) => queries.get(db)("${name}", args);`,
					),
				].join("\n"),
			),
		]),
	);
	const hooks = registerHooks({
		resolve(specifier, context, nextResolve) {
			const url = context.parentURL === registrar && fixtures.get(specifier);
			return url
				? { url, shortCircuit: true }
				: nextResolve(specifier, context);
		},
	});
	try {
		return await import("./doc-tools-read.ts");
	} finally {
		hooks.deregister();
	}
}

const { registerDocReadTools } = await loadRegistrar();
type Deps = Parameters<typeof registerDocReadTools>[1];

const partnerId = "00000000-0000-4000-8000-000000000001";
const dealId = "00000000-0000-4000-8000-00000000000a";
const mailId = "00000000-0000-4000-8000-00000000000b";
const otherId = "00000000-0000-4000-8000-00000000000c";
const proposalId = "00000000-0000-4000-8000-00000000000d";
const itemId = "00000000-0000-4000-8000-00000000000e";
const dateRange = { from: "2026-12-01", to: "2026-12-07" };
const deal = { kind: "deal", id: dealId } as const;
const email = { kind: "email", id: mailId } as const;
const mail = {
	ref: email,
	label: "Example email",
	href: "/inbox/card/example",
};
const mailKey = `email:${mailId}`;
const filing = {
	ref: { kind: "filing_review", id: proposalId } as const,
	label: "Example filing",
	href: "/inbox/card/example-filing",
	activity_id: mailId,
};
const filingKey = `filing_review:${proposalId}`;
const partner = "example-partner";
const portalOrigin = "https://portal.example.test";
const readOnly = { readOnlyHint: true };

async function harness(
	t: TestContext,
	overrides: Partial<Deps> = {},
	responses: Partial<Record<ReadName, unknown>> = {},
) {
	const server = new McpServer({ name: "read tools", version: "1" });
	const client = new Client({ name: "read tools test", version: "1" });
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	t.after(() => Promise.all([client.close(), server.close()]));

	const db = {} as Tx;
	const state = overrides.state ?? { reads: 0, sources: {} };
	const load = t.mock.fn<Query>((name) => {
		assert.ok(Object.hasOwn(responses, name), `Unexpected read ${name}`);
		return responses[name];
	});
	queries.set(db, load);
	const observe = t.mock.fn();
	const bind = t.mock.fn();
	const incomplete = t.mock.fn();
	const rememberGuidanceFacts = t.mock.fn();
	const recordOntology = t.mock.fn();
	const readReplyDeals = t.mock.fn(async (_db: Tx) => [dealId]);

	const deps: Deps = {
		partner,
		partnerId,
		portalOrigin,
		state,
		ownerDb: undefined,
		selected: undefined,
		filingProposal: undefined,
		hideMailReviewLink,
		sourceFor: (claim, key) => claim.sources[String(key)],
		canReadDeal: () => false,
		readReplyDeals,
		readClearedAttention: async () => assert.fail("Unexpected Home notes read"),
		rememberGuidanceFacts,
		recordOntology,
		registerDocumentRead: () => {
			server.registerTool("read_document_text", {}, () => ({ content: [] }));
		},
		read: async (run) => ({
			structuredContent: {
				value: await run(db, {
					remember(record) {
						const source = docSourceKey(record.ref);
						state.sources[source] = record;
						return { ...record, source };
					},
					observe,
					bind,
					incomplete,
				}),
			},
			content: [],
		}),
		readKnowledge: (run, options) => {
			assert.deepEqual(options, { optional: true });
			return deps.read(run);
		},
		readPage: async (input, run) => {
			assert.deepEqual(input.limit, 2);
			assert.deepEqual(input.offset, 1);
			return { content: [], structuredContent: { value: await run(db) } };
		},
		...overrides,
	};
	registerDocReadTools(server, deps);
	await server.connect(serverTransport);
	await client.connect(clientTransport);

	async function call(name: string, args: Record<string, unknown> = {}) {
		return CallToolResultSchema.parse(
			await client.callTool({ name, arguments: args }),
		);
	}
	async function read(name: string, args?: Record<string, unknown>) {
		const result = await call(name, args);
		assert.ok(!result.isError, JSON.stringify(result.content));
		return result.structuredContent?.value;
	}
	return {
		client,
		call,
		read,
		state,
		db,
		load,
		observe,
		bind,
		incomplete,
		readReplyDeals,
		rememberGuidanceFacts,
		recordOntology,
	};
}

const registrations = [
	["attention_summary", readOnly, {}, { deal_id: dealId }],
	["mail_priorities", undefined, {}, { limit: 1 }],
	["search_mail", readOnly, { query: "planning" }, { deal_id: "not-a-uuid" }],
	["read_document_text", undefined, {}, {}],
	["find_documents", readOnly, { limit: 20 }, { limit: 21 }],
	["read_mail", undefined, { activity_id: mailId }, { body_limit: 16_001 }],
	["read_playbook", undefined, {}, { playbook_id: "not-a-uuid" }],
	["read_guidance", undefined, {}, { cursor: "not-a-uuid" }],
	[
		"search_territory_radar",
		readOnly,
		{ query: "planning" },
		{ since_days: 366 },
	],
	["search_lead_reservoir", readOnly, {}, { since_days: 0 }],
	["list_deals", readOnly, {}, { workspace: "unknown" }],
	["list_critical_dates", readOnly, dateRange, { from: "2026-12-08" }],
	["list_calendar_meetings", readOnly, dateRange, { to: "2027-02-01" }],
	["list_leases_ending", readOnly, {}, { offset: -1 }],
	["list_lease_decisions", readOnly, {}, { limit: 0 }],
	["list_weekly_opportunities", readOnly, {}, { limit: 26 }],
	[
		"read_opportunity",
		readOnly,
		{ source: `lead:${itemId}` },
		{ source: "a".repeat(65) },
	],
	["list_unpaid_invoices", readOnly, {}, { limit: 1.5 }],
] as const;

test("registers all read tools in order with their annotations and strict inputs", async (t) => {
	const { client, call, load } = await harness(t);
	const { tools } = await client.listTools();
	assert.deepEqual(
		tools.map(({ name, annotations }) => [name, annotations]),
		registrations.map(([name, annotations]) => [name, annotations]),
	);
	for (const [name, , valid, invalid] of registrations) {
		if (name === "read_document_text") continue;
		for (const args of [
			{ ...valid, unknown_field: true },
			{ ...valid, ...invalid },
		]) {
			const result = await call(name, args);
			assert.equal(result.isError, true, name);
			assert.match(
				JSON.stringify(result.content),
				/Input validation error/,
				name,
			);
		}
	}
	assert.equal(load.mock.callCount(), 0);
});

test("attention_summary returns exact citations and marks evidence incomplete", async (t) => {
	const record = { ref: deal, label: "Example deal", href: "/deals/example" };
	const ownerDb = {} as Tx;
	const cleared = new Set([docSourceKey(deal)]);
	const readClearedAttention = t.mock.fn(
		async (_db: Tx, _at: string) => cleared,
	);
	const { read, state, load, incomplete } = await harness(
		t,
		{ ownerDb, readClearedAttention },
		{
			readDocAttention: {
				items: [{ record, reason: "Due today" }],
				total: 21,
				unavailable_sources: ["mail"],
			},
		},
	);
	const source = `deal:${dealId}`;
	assert.deepEqual(await read("attention_summary"), {
		items: [{ ...record, source, reason: "Due today" }],
		total: 21,
		unavailable_sources: ["mail"],
	});
	assert.deepEqual(state.sources, { [source]: record });
	assert.equal(incomplete.mock.callCount(), 1);
	const args = load.mock.calls[0]?.arguments[1];
	assert.deepEqual(args?.slice(0, 2), [partnerId, partner]);
	assert.deepEqual(readClearedAttention.mock.calls[0]?.arguments, [
		ownerDb,
		args?.[2],
	]);
	assert.deepEqual(args?.slice(3), [cleared, ownerDb]);
});

test("mail_priorities marks the review only when there are priorities", async (t) => {
	const empty = await harness(t, {}, { readDocMailPriorities: [] });
	assert.deepEqual(await empty.read("mail_priorities"), []);
	assert.equal(empty.state.saw_mail_priority_review, undefined);
	const pending = await harness(
		t,
		{},
		{
			readDocMailPriorities: [{ record: mail, priority: "Due" }],
		},
	);
	assert.deepEqual(await pending.read("mail_priorities"), [
		{ ...mail, source: mailKey, priority: "Due" },
	]);
	assert.equal(pending.state.saw_mail_priority_review, true);
	assert.deepEqual(pending.load.mock.calls[0]?.arguments, [
		"readDocMailPriorities",
		[partnerId],
	]);
});

test("search_mail appends activity IDs and strips review links from the answer", async (t) => {
	const state = { reads: 0, sources: {}, searched_mail: [otherId] };
	const { read, load } = await harness(
		t,
		{ state },
		{
			searchDocMail: [{ record: mail, activity_id: mailId }],
		},
	);
	assert.deepEqual(await read("search_mail", { query: "planning" }), [
		{ ...mail, href: "", source: mailKey, activity_id: mailId },
	]);
	assert.deepEqual(state.searched_mail, [otherId, mailId]);
	assert.deepEqual(state.sources, { [mailKey]: mail });
	assert.deepEqual(load.mock.calls[0]?.arguments, [
		"searchDocMail",
		[partnerId, { query: "planning", limit: 10 }],
	]);
});

test("read_mail returns a filing preview with the existing citation and bound email", async (t) => {
	const existing = { ...filing, label: "Previously cited filing" };
	const { read, load, state, bind, incomplete } = await harness(
		t,
		{
			filingProposal: proposalId,
			state: { reads: 0, sources: { [filingKey]: existing } },
		},
		{
			readDocFiling: { kind: "preview", record: filing, deal_id: dealId },
		},
	);
	assert.deepEqual(
		await read("read_mail", {
			activity_id: mailId.toUpperCase(),
			deal_id: dealId.toUpperCase(),
			body_offset: 10_000_000,
			body_limit: 16_000,
		}),
		{ ...existing, source: filingKey, deal_id: dealId },
	);
	assert.deepEqual(load.mock.calls[0]?.arguments, [
		"readDocFiling",
		[
			partnerId,
			mailId,
			proposalId,
			dealId,
			{
				bodyOffset: 10_000_000,
				bodyLimit: 16_000,
			},
		],
	]);
	assert.equal(state.filing, true);
	assert.equal(state.choices, undefined);
	assert.deepEqual(
		bind.mock.calls.map(({ arguments: args }) => args),
		[[filingKey, [email]]],
	);
	assert.equal(incomplete.mock.callCount(), 1);
});

test("read_mail binds filing reviews and sets choices only for multiple reviews", async (t) => {
	const second = { ...filing, ref: { kind: "filing_review", id: otherId } };
	for (const records of [[filing], [filing, second]]) {
		const { read, state, bind, incomplete } = await harness(
			t,
			{},
			{
				readDocFiling: {
					kind: "email",
					record: mail,
					status: "pending",
					reviews: records.map((record) => ({
						record,
						proposal_id: record.ref.id,
					})),
				},
			},
		);
		assert.deepEqual(
			await read("read_mail", {
				activity_id: mailId,
				workflow: "email_filing",
			}),
			{
				...mail,
				href: "",
				source: mailKey,
				status: "pending",
				reviews: records.map((record) => ({
					...record,
					source: docSourceKey(record.ref),
					proposal_id: record.ref.id,
				})),
			},
		);
		assert.deepEqual(state.choices, records.length > 1 ? records : undefined);
		assert.deepEqual(
			bind.mock.calls.map(({ arguments: args }) => args),
			records.map(({ ref }) => [docSourceKey(ref), [email]]),
		);
		assert.equal(incomplete.mock.callCount(), 1);
	}
});

test("read_mail refuses mismatched filing context before the database read", async (t) => {
	for (const overrides of [
		{ state: { reads: 0, sources: {}, reply_email: otherId } },
		{ filingProposal: otherId },
	]) {
		const { read, state, load, incomplete } = await harness(t, overrides);
		assert.equal(
			await read("read_mail", {
				activity_id: mailId,
				proposal_id: proposalId,
			}),
			null,
		);
		assert.equal(state.filing, true);
		assert.equal(load.mock.callCount(), 0);
		assert.equal(incomplete.mock.callCount(), 0);
	}
});

test("read_mail removes vanished filing citations and keeps them for a failed deal preview", async (t) => {
	for (const deal_id of [undefined, dealId]) {
		const sources = { [mailKey]: mail, [filingKey]: filing };
		const { read, state } = await harness(
			t,
			{
				state: { reads: 0, sources: { ...sources } },
			},
			{ readDocFiling: null },
		);
		assert.equal(
			await read("read_mail", {
				activity_id: mailId,
				proposal_id: proposalId.toUpperCase(),
				...(deal_id && { deal_id }),
			}),
			null,
		);
		assert.deepEqual(state.sources, deal_id ? sources : {});
	}
});

test("read_mail remembers exact mail, observes its deal and verifies its thread", async (t) => {
	const state = { reads: 0, sources: {}, searched_mail: [mailId] };
	const facts = {
		deal_id: dealId,
		body: "Example body",
		other_messages: [{ activity_id: otherId }],
	};
	const {
		read,
		load,
		observe,
		state: claim,
	} = await harness(
		t,
		{ state },
		{
			readDocMail: { record: mail, ...facts },
		},
	);
	assert.deepEqual(
		await read("read_mail", {
			activity_id: mailId.toUpperCase(),
			body_offset: 0,
		}),
		{
			...mail,
			href: "",
			source: mailKey,
			...facts,
		},
	);
	assert.deepEqual(claim.exact_mail, { [mailId]: { deal_id: dealId } });
	assert.deepEqual(
		observe.mock.calls.map(({ arguments: args }) => args),
		[[deal], [{ kind: "email", id: otherId }, true]],
	);
	assert.deepEqual(load.mock.calls[0]?.arguments, [
		"readDocMail",
		[
			partnerId,
			mailId,
			{
				showThread: true,
				searched: true,
				bodyOffset: 0,
				bodyLimit: undefined,
			},
		],
	]);
});

test("read_mail removes vanished exact mail and suppresses the thread for replies", async (t) => {
	const { read, state, load } = await harness(
		t,
		{
			state: {
				reads: 0,
				sources: { [mailKey]: mail },
				reply_email: mailId,
				exact_mail: { [mailId]: { deal_id: dealId } },
			},
		},
		{ readDocMail: null },
	);
	assert.equal(await read("read_mail", { activity_id: mailId }), null);
	assert.deepEqual(state.sources, {});
	assert.deepEqual(state.exact_mail, {});
	assert.deepEqual(load.mock.calls[0]?.arguments, [
		"readDocMail",
		[
			partnerId,
			mailId,
			{
				showThread: false,
				searched: false,
				bodyOffset: undefined,
				bodyLimit: undefined,
			},
		],
	]);
});

test("knowledge tools refuse unread deals and restart an inaccessible guidance page", async (t) => {
	const { read, state, load, readReplyDeals } = await harness(t);
	assert.deepEqual(await read("read_playbook", { deal_id: dealId }), {
		status: "unavailable",
	});
	assert.deepEqual(
		await read("read_guidance", { deal_id: dealId, topic: "email_reply" }),
		{ status: "unavailable" },
	);
	assert.deepEqual(
		await read("read_guidance", { deal_id: dealId, cursor: itemId }),
		{ status: "restart" },
	);
	assert.equal(state.knowledge_pages, undefined);
	assert.equal(readReplyDeals.mock.callCount(), 0);
	assert.equal(load.mock.callCount(), 0);
});

test("read_playbook allows the exact reply deal and observes ambiguous choices", async (t) => {
	const choices = [
		{ item_id: itemId, version: 2 },
		{ item_id: otherId, version: 1 },
	];
	const result = { playbooks: [{ choices }] };
	const { read, load, observe, db, readReplyDeals, recordOntology } =
		await harness(
			t,
			{},
			{
				readDocKnowledge: result,
			},
		);
	assert.deepEqual(
		await read("read_playbook", {
			deal_id: dealId.toUpperCase(),
			topic: "email_reply",
			playbook_id: itemId.toUpperCase(),
		}),
		result,
	);
	assert.deepEqual(readReplyDeals.mock.calls[0]?.arguments, [db]);
	assert.deepEqual(load.mock.calls[0]?.arguments[1].slice(0, 2), [
		{ deal_id: dealId, topic: "email_reply" },
		{ kind: "playbook", playbook_id: itemId },
	]);
	assert.deepEqual(
		observe.mock.calls.map(({ arguments: args }) => args),
		choices.map(({ item_id: id, version }) => [
			{ kind: "knowledge", id, version },
		]),
	);
	assert.deepEqual(
		recordOntology.mock.calls.map(({ arguments: args }) => args),
		[[[]]],
	);
});

function publication(
	key: "deal_follow_up_playbook" | "deal_follow_up_guidance",
) {
	const definition = {
		release_key: "example",
		kind: "relationship",
		key,
		version: 1,
	} as const;
	const path: DocPublication["paths"][number] = {
		key,
		relationship: {
			...definition,
			label: "Example",
			definition: "Example path",
		},
		concepts: [],
		read_key: key,
		source: "deal",
		target: "knowledge",
		minimum: 0,
		maximum: null,
		selector: {},
	};
	return { ontology: { release_key: "example", paths: [path] }, definition };
}

for (const kind of ["playbook", "guidance"] as const) {
	test(`read_${kind} attaches published path evidence and records its binding`, async (t) => {
		const path = `deal_follow_up_${kind}` as const;
		const { ontology, definition } = publication(path);
		const item = { item_id: itemId, version: 2, sources: [{ id: otherId }] };
		const guidance = {
			...item,
			amount: "25",
			unit: "usd",
			overrides: [{ id: proposalId }],
		};
		const result =
			kind === "playbook"
				? { playbooks: [{ playbook: item }] }
				: { guidance: [guidance] };
		const {
			read,
			state,
			load,
			incomplete,
			rememberGuidanceFacts,
			recordOntology,
		} = await harness(
			t,
			{
				state: { reads: 0, sources: {}, ontology_publication: ontology },
				canReadDeal: (id) => id === dealId,
			},
			{ readDocKnowledge: result },
		);
		assert.deepEqual(
			await read(`read_${kind}`, {
				deal_id: dealId,
				topic: "deal_follow_up",
				...(kind === "guidance" && { cursor: proposalId }),
			}),
			{ ...result, path_evidence: [definition] },
		);
		assert.deepEqual(
			recordOntology.mock.calls.map(({ arguments: args }) => args),
			[
				[
					[
						{
							definition,
							binding: {
								kind: "path",
								path,
								start: dealId,
								targets: [{ id: itemId, version: 2 }, { id: otherId }],
							},
						},
					],
				],
			],
		);
		if (kind === "guidance") {
			assert.deepEqual(state.knowledge_pages, {});
			assert.deepEqual(load.mock.calls[0]?.arguments[1][1], {
				kind,
				cursor: proposalId,
				pages: state.knowledge_pages,
			});
			assert.deepEqual(rememberGuidanceFacts.mock.calls[0]?.arguments, [
				[guidance],
			]);
			assert.equal(incomplete.mock.callCount(), 1);
		}
	});
}

test("guidance with no overrides keeps evidence complete and reuses page state", async (t) => {
	const pages = {
		[itemId]: { signature: "example", after: { item_id: itemId, version: 1 } },
	};
	const { read, load, incomplete } = await harness(
		t,
		{
			state: { reads: 0, sources: {}, knowledge_pages: pages },
		},
		{
			readDocKnowledge: {
				guidance: [{ item_id: itemId, version: 1, sources: [] }],
			},
		},
	);
	await read("read_guidance", { cursor: itemId });
	assert.equal(incomplete.mock.callCount(), 0);
	const query = load.mock.calls[0]?.arguments[1][1];
	assert.ok(query && typeof query === "object" && "pages" in query);
	assert.equal(query.pages, pages);
});

test("read_opportunity accepts exact lead and client sources and returns the cited brief", async (t) => {
	const lead = { kind: "lead", id: itemId } as const;
	const client = { kind: "client", id: itemId } as const;
	const rejected = await harness(t, { selected: deal });
	assert.equal(
		await rejected.read("read_opportunity", { source: `deal:${dealId}` }),
		null,
	);
	assert.equal(rejected.load.mock.callCount(), 0);
	for (const ref of [lead, client]) {
		const key = docSourceKey(ref);
		const citation = { ref, label: "Example practice", href: "/example" };
		const { read, load, state } = await harness(
			t,
			ref === lead
				? { selected: lead }
				: {
						state: { reads: 0, sources: { [key]: citation } },
					},
			{
				readDocOpportunity: {
					brief: { headline: "Example opportunity" },
					citation,
				},
			},
		);
		assert.equal(
			await read("read_opportunity", { source: `lead:${otherId}` }),
			null,
		);
		assert.deepEqual(await read("read_opportunity", { source: key }), {
			...citation,
			source: key,
			brief: { headline: "Example opportunity" },
		});
		assert.deepEqual(
			load.mock.calls.map(({ arguments: args }) => args),
			[["readDocOpportunity", [partnerId, ref]]],
		);
		assert.deepEqual(state.sources, { [key]: citation });
	}
});

test("radar uses the publication date when available and labels the detection date otherwise", async (t) => {
	const items = [
		{
			id: itemId,
			source_name: "Gazette",
			published_at: "2026-12-01T00:00:00Z",
			detected_at: "2026-12-03T00:00:00Z",
			source_url: "https://example.test/1",
		},
		{
			id: otherId,
			source_name: "Register",
			published_at: null,
			detected_at: "2026-12-04T00:00:00Z",
			source_url: "https://example.test/2",
		},
	];
	const { read, load } = await harness(t, {}, { searchTerritoryRadar: items });
	assert.deepEqual(
		await read("search_territory_radar", { query: "planning" }),
		{
			items: items.map((item, index) => ({
				...item,
				source: `territory_radar_item:${item.id}`,
				ref: { kind: "territory_radar_item", id: item.id },
				href: item.source_url,
				label:
					index === 0
						? "Gazette · 2026-12-01"
						: "Register · detected 2026-12-04",
			})),
		},
	);
	assert.deepEqual(load.mock.calls[0]?.arguments, [
		"searchTerritoryRadar",
		[partnerId, { query: "planning", since_days: 90, limit: 10 }],
	]);
});

test("document search cites its hits and lead search returns the reservoir result", async (t) => {
	const record = {
		ref: { kind: "document", id: itemId },
		label: "Example.pdf",
		href: "/deals/example",
	};
	const reservoir = { total: 1, items: [{ id: otherId }] };
	const { read, load } = await harness(
		t,
		{},
		{
			findDocDocuments: [{ record, text_review: "readable" }],
			searchLeadReservoir: reservoir,
		},
	);
	assert.deepEqual(
		await read("find_documents", { deal_id: dealId.toUpperCase() }),
		[{ ...record, source: `document:${itemId}`, text_review: "readable" }],
	);
	assert.deepEqual(
		await read("search_lead_reservoir", { state: "FL" }),
		reservoir,
	);
	assert.deepEqual(
		load.mock.calls.map(({ arguments: args }) => args),
		[
			["findDocDocuments", [{ deal_id: dealId, limit: 10 }]],
			["searchLeadReservoir", [{ state: "FL" }]],
		],
	);
});

test("paginated tools delegate the page and load the corresponding view", async (t) => {
	const page = { limit: 2, offset: 1 };
	const dates = { ...dateRange, ...page };
	const routes = [
		[
			"list_deals",
			{ ...page, workspace: "team" },
			"readDocDealBoard",
			[partner, "team", portalOrigin],
		],
		["list_critical_dates", dates, "readDocCriticalDates", [partnerId, dates]],
		[
			"list_calendar_meetings",
			dates,
			"readDocCalendarMeetings",
			[partnerId, dates],
		],
		["list_leases_ending", dates, "readDocLeases", ["ending", dates]],
		["list_lease_decisions", dates, "readDocLeases", ["decisions", dates]],
		["list_weekly_opportunities", page, "readDocOpportunityWeek", [partnerId]],
		["list_unpaid_invoices", page, "readDocUnpaidInvoices", []],
	] as const;
	const result = { items: [] };
	const { read, load } = await harness(
		t,
		{},
		Object.fromEntries(routes.map(([, , query]) => [query, result])),
	);
	for (const [name, input] of routes)
		assert.deepEqual(await read(name, input), result);
	assert.deepEqual(
		load.mock.calls.map(({ arguments: args }) => args),
		routes.map(([, , query, args]) => [query, args]),
	);
});
