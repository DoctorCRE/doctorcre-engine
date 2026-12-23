import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { sql, type Transaction } from "kysely";
import { parseSync } from "oxc-parser";
import { z } from "zod";
import type { Refusal } from "./answer.ts";
import type { projectedShare } from "./doc-reads.ts";
import {
	createDocShareHandlers,
	projectCitedShareMail,
	shareRequest,
	shareView,
} from "./doc-shares.ts";
import type { DB } from "./next-database.d.ts";
import { sortedHash } from "./save.ts";

class TestRejection extends Error {
	readonly status: Refusal["status"];
	readonly error: Refusal["error"];
	readonly fields: string[] | undefined;

	constructor(
		status: Refusal["status"],
		error: Refusal["error"],
		fields?: string[],
	) {
		super(error);
		this.status = status;
		this.error = error;
		this.fields = fields;
	}
}

function testReject(
	status: Refusal["status"],
	error: Refusal["error"],
	fields?: string[],
): never {
	throw new TestRejection(status, error, fields);
}

function jsonContext(body: unknown) {
	return {
		req: {
			json: async () => body,
		},
	};
}

function brokenJsonContext() {
	return {
		req: {
			json: async () => {
				throw new SyntaxError("Unexpected end of JSON input");
			},
		},
	};
}

type ProjectedShare = z.infer<typeof projectedShare>;
type ProjectedTurn = ProjectedShare["turns"][number];

function makeProjectedTurn(
	id: string,
	question: string,
	sources: ProjectedTurn["view"]["answer"]["sources"],
): ProjectedTurn {
	return {
		continuity_sources_complete: true,
		evidence: sources.map(({ ref }) => ref),
		view: {
			id,
			created_at: "2026-06-15T12:00:00.000Z",
			question,
			answer: {
				kind: "answer",
				text: `Answer for ${question}`,
				sources,
				proposal: null,
			},
		},
	};
}

const dummyTx = {} as Transaction<DB>;

test("shareRequest rejects malformed and non-object JSON with 400 invalid_json", async () => {
	const shape = z.strictObject({ count: z.number().int() });

	for (const context of [
		brokenJsonContext(),
		jsonContext(null),
		jsonContext("text"),
		jsonContext(42),
		jsonContext(["item"]),
	]) {
		await assert.rejects(
			() => shareRequest(context, shape, testReject),
			(error: unknown) => {
				assert.ok(error instanceof TestRejection);
				assert.equal(error.status, 400);
				assert.equal(error.error, "invalid_json");
				assert.equal(error.fields, undefined);
				return true;
			},
		);
	}
});

test("shareRequest rejects invalid field values and unrecognized keys with 422 and exact field list", async () => {
	const shape = z.strictObject({
		recipient_user_id: z.string().min(1),
		nested: z.strictObject({ label: z.string().min(1) }),
	});

	await assert.rejects(
		() =>
			shareRequest(
				jsonContext({
					recipient_user_id: "",
					nested: { label: 123 },
					extra_a: true,
					extra_b: "x",
				}),
				shape,
				testReject,
			),
		(error: unknown) => {
			assert.ok(error instanceof TestRejection);
			assert.equal(error.status, 422);
			assert.equal(error.error, "invalid_field_value");
			assert.deepEqual(error.fields, [
				"recipient_user_id",
				"nested.label",
				"extra_a",
				"extra_b",
			]);
			return true;
		},
	);

	await assert.rejects(
		() =>
			shareRequest(
				jsonContext({
					recipient_user_id: "ok",
					nested: { label: "ok" },
					unexpected: 1,
				}),
				shape,
				testReject,
			),
		(error: unknown) => {
			assert.ok(error instanceof TestRejection);
			assert.equal(error.status, 422);
			assert.equal(error.error, "invalid_field_value");
			assert.deepEqual(error.fields, ["unexpected"]);
			return true;
		},
	);
});

test("shareRequest returns parsed and transformed payload when valid", async () => {
	const shape = z.strictObject({
		id: z.string().transform((value) => value.toLowerCase()),
		flag: z.boolean(),
	});

	const parsed = await shareRequest(
		jsonContext({ id: "ABCDEF", flag: true }),
		shape,
		testReject,
	);
	assert.deepEqual(parsed, { id: "abcdef", flag: true });
});

test("shareView unwraps turns, marks read_only, preserves withheld_turn_count, and normalizes id case in review_token", () => {
	const turn1 = makeProjectedTurn(
		"11111111-1111-4111-8111-111111111111",
		"Summarize lease status",
		[
			{
				ref: { kind: "deal", id: "22222222-2222-4222-8222-222222222222" },
				label: "Oak Clinic Lease",
				href: "/deals/22222222-2222-4222-8222-222222222222",
			},
		],
	);
	const turn2 = makeProjectedTurn(
		"33333333-3333-4333-8333-333333333333",
		"List open items",
		[],
	);
	const projected: ProjectedShare = {
		turns: [turn1, turn2],
		withheld_turn_count: 2,
	};
	const lowerId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
	const upperId = lowerId.toUpperCase();
	const recipient = "44444444-4444-4444-8444-444444444444";

	const viewLower = shareView(lowerId, recipient, projected);
	const viewUpper = shareView(upperId, recipient, projected);
	const viewForReader = shareView(lowerId, null, projected);

	assert.equal(viewLower.read_only, true);
	assert.equal(viewLower.withheld_turn_count, 2);
	assert.deepEqual(viewLower.turns, [turn1.view, turn2.view]);
	assert.equal(viewLower.review_token, viewUpper.review_token);
	assert.equal(
		viewLower.review_token,
		sortedHash({
			id: lowerId,
			recipient,
			turns: [turn1.view, turn2.view],
			withheld_turn_count: 2,
		}),
	);
	assert.notEqual(viewLower.review_token, viewForReader.review_token);
});

test("projectCitedShareMail keeps all turns when cited emails are readable and caches repeated email lookups", async () => {
	const emailA = "11111111-1111-4111-8111-111111111111";
	const emailB = "22222222-2222-4222-8222-222222222222";
	const dealId = "33333333-3333-4333-8333-333333333333";
	const recipient = "44444444-4444-4444-8444-444444444444";

	const approved: ProjectedShare = {
		turns: [
			makeProjectedTurn("55555555-5555-4555-8555-555555555555", "First", [
				{
					ref: { kind: "deal", id: dealId },
					label: "Oak Clinic",
					href: `/deals/${dealId}`,
				},
				{ ref: { kind: "email", id: emailA }, label: "Thread A", href: "" },
				{
					ref: { kind: "email", id: emailA },
					label: "Thread A again",
					href: "",
				},
			]),
			makeProjectedTurn("66666666-6666-4666-8666-666666666666", "Second", [
				{ ref: { kind: "email", id: emailA }, label: "Thread A", href: "" },
				{ ref: { kind: "email", id: emailB }, label: "Thread B", href: "" },
			]),
		],
		withheld_turn_count: 1,
	};

	const calls: Array<{ recipient: string; id: string }> = [];
	const result = await projectCitedShareMail(
		dummyTx,
		approved,
		recipient,
		async (tx, owner, id) => {
			assert.equal(tx, dummyTx);
			calls.push({ recipient: owner, id });
			return { id };
		},
	);

	assert.equal(result, approved);
	assert.equal(result.turns.length, 2);
	assert.equal(result.withheld_turn_count, 1);
	assert.deepEqual(calls, [
		{ recipient, id: emailA },
		{ recipient, id: emailB },
	]);
});

test("projectCitedShareMail slices at the first turn citing an unreadable email and increments withheld_turn_count", async () => {
	const readableEmail = "11111111-1111-4111-8111-111111111111";
	const hiddenEmail = "22222222-2222-4222-8222-222222222222";
	const laterEmail = "33333333-3333-4333-8333-333333333333";
	const recipient = "44444444-4444-4444-8444-444444444444";

	const turn0 = makeProjectedTurn(
		"55555555-5555-4555-8555-555555555555",
		"Turn 0",
		[
			{
				ref: { kind: "email", id: readableEmail },
				label: "Readable",
				href: "",
			},
		],
	);
	const turn1 = makeProjectedTurn(
		"66666666-6666-4666-8666-666666666666",
		"Turn 1",
		[
			{ ref: { kind: "email", id: readableEmail }, label: "Cached", href: "" },
			{ ref: { kind: "email", id: hiddenEmail }, label: "Private", href: "" },
		],
	);
	const turn2 = makeProjectedTurn(
		"77777777-7777-4777-8777-777777777777",
		"Turn 2",
		[{ ref: { kind: "email", id: laterEmail }, label: "Unvisited", href: "" }],
	);

	const calls: string[] = [];
	const result = await projectCitedShareMail(
		dummyTx,
		{ turns: [turn0, turn1, turn2], withheld_turn_count: 3 },
		recipient,
		async (_tx, _owner, id) => {
			calls.push(id);
			return id === readableEmail ? { id } : undefined;
		},
	);

	assert.deepEqual(result, {
		turns: [turn0],
		withheld_turn_count: 5,
	});
	assert.deepEqual(calls, [readableEmail, hiddenEmail]);
});

test("createDocShareHandlers validates route UUIDs and share request schemas before opening a transaction", async () => {
	let transactCalls = 0;
	const handlers = createDocShareHandlers({
		reject: testReject,
		transact: async () => {
			transactCalls += 1;
			throw new Error("transact should not be called");
		},
		lockChat: async () => {},
		withoutCapabilities: (context) => context,
		branchHistory: () => sql``,
		turnsOnBranch: sql``,
		actingUser: sql<string>`null::uuid`,
	});

	const validId = "11111111-1111-4111-8111-111111111111";
	const dummyContext = (body: unknown) =>
		jsonContext(body) as unknown as Parameters<typeof handlers.shareList>[0];

	for (const call of [
		() => handlers.shareList(dummyContext({}), "not-a-uuid"),
		() => handlers.previewOrCreateShare(dummyContext({}), "not-a-uuid", false),
		() => handlers.readOrContinueShare(dummyContext({}), "not-a-uuid", false),
		() => handlers.revokeShare(dummyContext({}), "not-a-uuid"),
	]) {
		await assert.rejects(call, (error: unknown) => {
			assert.ok(error instanceof TestRejection);
			assert.equal(error.status, 404);
			assert.equal(error.error, "not_found");
			return true;
		});
	}

	await assert.rejects(
		() =>
			handlers.previewOrCreateShare(
				dummyContext({ recipient_user_id: "bad-uuid" }),
				validId,
				false,
			),
		(error: unknown) => {
			assert.ok(error instanceof TestRejection);
			assert.equal(error.status, 422);
			assert.equal(error.error, "invalid_field_value");
			assert.deepEqual(error.fields, ["recipient_user_id"]);
			return true;
		},
	);

	await assert.rejects(
		() =>
			handlers.previewOrCreateShare(
				dummyContext({
					recipient_user_id: validId,
					review_token: "not-hex",
				}),
				validId,
				true,
			),
		(error: unknown) => {
			assert.ok(error instanceof TestRejection);
			assert.equal(error.status, 422);
			assert.equal(error.error, "invalid_field_value");
			assert.deepEqual(error.fields, ["review_token"]);
			return true;
		},
	);

	await assert.rejects(
		() =>
			handlers.readOrContinueShare(
				dummyContext({ review_token: "A".repeat(64) }),
				validId,
				true,
			),
		(error: unknown) => {
			assert.ok(error instanceof TestRejection);
			assert.equal(error.status, 422);
			assert.equal(error.error, "invalid_field_value");
			assert.deepEqual(error.fields, ["review_token"]);
			return true;
		},
	);

	await assert.rejects(
		() => handlers.revokeShare(dummyContext({ extra: true }), validId),
		(error: unknown) => {
			assert.ok(error instanceof TestRejection);
			assert.equal(error.status, 422);
			assert.equal(error.error, "invalid_field_value");
			assert.deepEqual(error.fields, ["extra"]);
			return true;
		},
	);

	assert.equal(transactCalls, 0);
});

test("doc-shares has no transitive runtime import back to doc", () => {
	const entry = fileURLToPath(new URL("./doc-shares.ts", import.meta.url));
	const doc = fileURLToPath(new URL("./doc.ts", import.meta.url));
	const visited = new Set<string>();
	const queue = [entry];

	while (queue.length) {
		const current = queue.pop();
		if (!current || visited.has(current)) continue;
		visited.add(current);
		const source = readFileSync(current, "utf8");
		const { module } = parseSync(current, source);
		const specifiers = [
			...module.staticImports
				.filter(
					({ entries }) =>
						entries.length === 0 || entries.some((item) => !item.isType),
				)
				.map(({ moduleRequest }) => moduleRequest.value),
			...module.staticExports
				.flatMap(({ entries }) => entries)
				.flatMap(({ isType, moduleRequest }) =>
					!isType && moduleRequest ? [moduleRequest.value] : [],
				),
			...module.dynamicImports.flatMap(({ moduleRequest }) => {
				const raw = source.slice(moduleRequest.start, moduleRequest.end);
				const match = /^["'](\.[^"']+)["']$/.exec(raw);
				return match?.[1] ? [match[1]] : [];
			}),
		];
		for (const specifier of specifiers) {
			if (!specifier.startsWith(".")) continue;
			const target = fileURLToPath(new URL(specifier, pathToFileURL(current)));
			if (!visited.has(target)) queue.push(target);
		}
	}

	assert.equal(visited.has(doc), false);
});
