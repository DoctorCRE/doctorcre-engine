import assert from "node:assert/strict";
import { after, before, describe, type TestContext, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import expected from "../../docs/territory-radar/expected-results.json" with {
	type: "json",
};
import replay from "../../docs/territory-radar/replay-fixture.json" with {
	type: "json",
};
import { registerDocTools, validateDocAnswer } from "../doc-tools.ts";
import { copyTest } from "../test-copy.ts";

const searchResult = z.object({
	items: z.array(
		z.looseObject({
			id: z.uuid(),
			source: z.string(),
			my_state: z.string().nullable(),
			detected_at: z.iso.datetime(),
		}),
	),
});

for (const step of ["nine_mile", "baldwin_medical"] as const) {
	test(`replays Doc search terms for ${step}`, async () => {
		const { radarSearchTerms } = await import("./doc-tool.ts");
		const query = replay.events.find(
			(event) => event.stage === "doc" && event.step === step,
		)?.inputs.query;
		assert.ok(typeof query === "string");
		assert.equal(
			JSON.stringify(radarSearchTerms({ query })),
			expected[`doc.${step}`],
		);
	});
}

test("Doc answers link only to app paths and this turn's source pages", () => {
	const source = "territory_radar_item:00000000-0000-4000-8000-000000000201";
	const href = "https://records.example.test/agenda/1001";
	const state = {
		reads: 1,
		sources: {
			[source]: {
				ref: { kind: "territory_radar_item", id: source.split(":")[1] ?? "" },
				label: "Example Notices · 2027-01-06",
				href,
			},
		},
	} as const;
	const check = (text: string) =>
		validateDocAnswer({ kind: "answer", text, sources: [source] }, state);
	assert.equal(
		check(`See [the agenda](${href}) and [the deal](/deals?tab=notes).`).text,
		`See [the agenda](${href}) and [the deal](/deals?tab=notes).`,
	);
	for (const link of [
		"https://attacker.example/?d=secret",
		`${href}?leak=1`,
		"mailto:sample@example.test",
		"javascript:example()",
	])
		assert.throws(
			() => check(`Open [this](${link}).`),
			/Link only to app pages or this turn's source pages/,
		);
});

describe("Doc Territory Radar search", () => {
	const fixture = copyTest();
	const { db } = fixture;
	const partner = "00000000-0000-4000-8000-000000000101";
	const other = "00000000-0000-4000-8000-000000000102";
	const sourceUrl = "https://records.example.test/agenda/1001";
	const publishedAt = "2027-01-06T19:00:00.000Z";
	const id = (number: number) =>
		`00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;

	before(async () => {
		await fixture.setup();
		await db.query("set engine.job = 'old_system'");
		await db.query(
			"insert into party (id, kind, name) values ($1, 'person', 'Example Partner A'), ($2, 'person', 'Example Partner B')",
			[partner, other],
		);
		await db.query(
			"insert into app_user (id, slug, is_account_partner) values ($1, 'radar-partner-a', true), ($2, 'radar-partner-b', true)",
			[partner, other],
		);
		await db.query(
			`insert into territory_radar_source (id, name, jurisdiction, adapter, url, params,
				corridors, signal_tier, default_confidence, access, enabled)
			values ('example-radar', 'Example Notices', 'Example County', 'rss', $1, '{}',
				array['pensacola', 'bay'], 4, 'reported', 'open', true)`,
			[sourceUrl],
		);
		await db.query(
			`insert into territory_radar_run
				(id, run_key, collector_version, started_at, finished_at, received_at, request_hash, items_received)
			values ($1, $2, 'example', now(), now(), now(), repeat('a', 64), 6)`,
			[id(301), id(302)],
		);
		await db.query(
			`insert into territory_radar_item
				(id, fingerprint, story_key, source_id, first_run_id, last_run_id, external_id,
				corridor, jurisdiction, category, stage, confidence, signal_tier, relevance,
				title, summary, location_text, source_url, source_name, published_at, detected_at, updated_at)
			select ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
				lpad(n::text, 64, '0'), repeat('b', 64), 'example-radar', $1, $1, n::text,
				corridor, 'Example County', category, 'filed', 'reported', 4, case when n=208 then 0 else 50 end,
				title, summary || ' Site plan', location, $2, 'Example Notices', case when n <> 202 then $3::timestamptz end,
				now() - make_interval(days => age), now()
			from (values
				(201, 'pensacola', 'medical', 'Example Clinic', 'On Lantern Mile', 'Lantern Mile Rd', 1),
				(202, 'pensacola', 'medical', 'Example Health Center', 'Lantern Mile Road', null, 1),
				(203, 'pensacola', 'medical', 'Example Health Pavilion', '', 'Lantern Mile Road', 100),
				(204, 'bay', 'medical', 'Example Surgery Center', '', null, 2),
				(205, 'pensacola', 'retail', 'Baker''s Example Market', '', 'Lantern Mile Road', 2),
				(206, 'pensacola', 'medical', 'Harper’s Example Hospital', '', 'Lantern Avenue', 2),
				(207, 'pensacola', 'medical', 'Hospital football standouts', '', 'Lantern Mile Road', 0),
				(208, 'pensacola', 'medical', 'Clinic expansion', '', 'Lantern Mile Road', 0)
			) as fixtures(n, corridor, category, title, summary, location, age)`,
			[id(301), sourceUrl, publishedAt],
		);
		await db.query(
			`insert into territory_radar_partner_state (item_id, user_id, state, updated_at)
			values ($1, $3, 'watching', now()), ($2, $3, 'dismissed', now()), ($1, $4, 'pinned', now())`,
			[id(201), id(202), partner, other],
		);
	});
	after(fixture.cleanup);

	async function openTools(t: TestContext, partnerId = partner) {
		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();
		const client = new Client({ name: "test", version: "1" });
		const server = new McpServer({ name: "Doc", version: "1" });
		const state = { reads: 0, sources: {} };
		t.after(async () => {
			await client.close();
			await server.close();
		});
		registerDocTools(server, {
			readConnection: fixture.connectionString,
			partner: "radar-partner",
			partnerId,
			draft: undefined,
			state,
			timeout: null,
		});
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		return { client, state };
	}

	async function call(
		client: Client,
		name: string,
		args: Record<string, unknown>,
		error = false,
	): Promise<unknown> {
		const result = await client.callTool({ name, arguments: args });
		assert.equal(
			result.isError === true,
			error,
			JSON.stringify(result.content),
		);
		assert.ok(Array.isArray(result.content));
		const [content] = result.content;
		assert.equal(content?.type, "text");
		return error ? content.text : JSON.parse(content.text);
	}

	async function search(client: Client, filters: Record<string, unknown>) {
		return searchResult.parse(
			await call(client, "search_territory_radar", filters),
		);
	}

	test("expands street forms and matches every term across the drawn fields", async (t) => {
		const { client } = await openTools(t, other);
		for (const query of ["Lantern Mile Rd", "Lantern Mile Road"]) {
			const { items } = await search(client, { query, category: "medical" });
			assert.deepEqual(
				items.map(({ id }) => id),
				[id(202), id(201)],
			);
			assert.deepEqual(
				items.map(({ my_state }) => my_state),
				[null, "pinned"],
			);
			const undated = items[0];
			assert.ok(undated);
			assert.partialDeepStrictEqual(undated, {
				published_at: null,
				label: `Example Notices · detected ${undated.detected_at.slice(0, 10)}`,
			});
		}
		const { items } = await search(client, {
			query: "Example County Notices",
			corridor: "bay",
			category: "medical",
		});
		assert.deepEqual(
			items.map(({ id }) => id),
			[id(204)],
		);
	});

	test("finds a title with either apostrophe however the search spells it", async (t) => {
		const { client } = await openTools(t);
		for (const [name, match] of [
			["Baker", 205],
			["Harper", 206],
		] as const)
			for (const query of [`${name}'s`, `${name}’s`, `${name}s`]) {
				const { items } = await search(client, { query });
				assert.deepEqual(
					items.map((item) => item.id),
					[id(match)],
					query,
				);
			}
	});

	test("applies the partner's own state, time window and newest-first limit", async (t) => {
		const { client } = await openTools(t);
		const query = "Lantern Mile Rd";
		const category = "medical";
		const current = await search(client, { query, category });
		assert.deepEqual(
			current.items.map(({ id, my_state }) => [id, my_state]),
			[[id(201), "watching"]],
		);
		const extended = await search(client, { query, category, since_days: 120 });
		assert.deepEqual(
			extended.items.map(({ id }) => id),
			[id(201), id(203)],
		);
		const recent = await search(client, {
			query,
			category,
			since_days: 120,
			limit: 1,
		});
		assert.deepEqual(
			recent.items.map(({ id }) => id),
			[id(201)],
		);
		const latest = await search(client, { query: "" });
		assert.deepEqual(
			latest.items.map(({ id }) => id),
			[id(201), id(206), id(205), id(204)],
		);
	});

	test("registers a read-only tool and validates an exact dated source citation", async (t) => {
		const { client, state } = await openTools(t);
		const { tools } = await client.listTools();
		const index = tools.findIndex(({ name }) => name === "read_guidance");
		assert.equal(tools[index + 1]?.name, "search_territory_radar");
		assert.equal(tools[index + 1]?.annotations?.readOnlyHint, true);

		const { items } = await search(client, {
			query: "Lantern Mile Rd",
			category: "medical",
		});
		const [item] = items;
		assert.ok(item);
		const ref = { kind: "territory_radar_item", id: id(201) };
		assert.partialDeepStrictEqual(item, {
			source: `${ref.kind}:${ref.id}`,
			ref,
			source_url: sourceUrl,
			published_at: publishedAt,
		});
		const answer = validateDocAnswer(
			{
				kind: "answer",
				text: "Example Clinic was filed, according to Example Notices on January 6, 2027.",
				sources: [item.source],
			},
			state,
		);
		assert.partialDeepStrictEqual(answer, {
			proposal: null,
			sources: [
				{ ref, href: sourceUrl, label: "Example Notices · 2027-01-06" },
			],
		});
		await call(
			client,
			"search_territory_radar",
			{ query: "", since_days: 366 },
			true,
		);
		await call(client, "search_territory_radar", { query: "", limit: 0 }, true);
		await call(
			client,
			"propose_save",
			{
				kind: "note",
				source: item.source,
				text: "Synthetic note",
			},
			true,
		);
	});
});
