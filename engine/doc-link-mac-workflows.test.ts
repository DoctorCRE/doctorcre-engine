import assert from "node:assert/strict";
import { mkdtempDisposable } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { describe, type TestContext, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { z } from "zod";
import { watchDocProgress } from "../scripts/doc-link.ts";
import { backends, type LinkOutcome } from "../scripts/doc-link-backends.ts";
import {
	docPublicationInput,
	macDocPrompt,
	withDocPublicationInstructions,
} from "./doc-prompt.ts";
import {
	askDoc,
	claim,
	connectionString,
	db,
	expire,
	issue,
	mac,
	owner,
} from "./test-doc.ts";
import {
	claude,
	codex,
	context,
	credential,
	engine,
	firstClaim,
	link,
	status,
} from "./test-doc-link.ts";

function progressClock(
	t: TestContext,
	reply: () => Response | Promise<Response>,
) {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const posts: unknown[] = [];
	const progress = watchDocProgress(
		{ engine, claude, credential },
		firstClaim,
		async (_, init) => {
			posts.push(JSON.parse(String(init?.body)));
			return reply();
		},
	);
	t.after(progress.stop);
	return { posts, progress };
}

test("Doc sends the first partial answer immediately and polls without repeating it", async (t) => {
	let cancel = false;
	const { posts, progress } = progressClock(t, () => Response.json({ cancel }));
	const text = "🦷".repeat(8_000);
	progress.onProgress("\0");
	assert.equal(posts.length, 0);
	progress.onProgress(text + "x".repeat(1_000));
	assert.deepEqual(posts, [{ claim_id: firstClaim, text }]);
	await setImmediate();
	for (let tick = 1; tick <= 10; tick++) {
		progress.onProgress(text + tick);
		t.mock.timers.tick(1_000);
		await setImmediate();
		assert.equal(posts.length, tick + 1);
		assert.deepEqual(posts.at(-1), { claim_id: firstClaim, text: null });
	}
	progress.onProgress("Updated");
	t.mock.timers.tick(1_000);
	await setImmediate();
	assert.deepEqual(posts.at(-1), { claim_id: firstClaim, text: "Updated" });
	assert.equal(progress.signal.aborted, false);
	cancel = true;
	t.mock.timers.tick(1_000);
	await setImmediate();
	assert.deepEqual(posts.at(-1), { claim_id: firstClaim, text: null });
	assert.equal(progress.signal.aborted, true);
});

test("unacknowledged text stays on the normal poll schedule after the first post", async (t) => {
	const { posts, progress } = progressClock(
		t,
		() => new Response(null, { status: 503 }),
	);
	progress.onProgress("Reading");
	await setImmediate();
	progress.onProgress("Reading more");
	assert.equal(posts.length, 1);
	t.mock.timers.tick(1_000);
	await setImmediate();
	t.mock.timers.tick(1_000);
	assert.deepEqual(posts.slice(1), [
		{ claim_id: firstClaim, text: "Reading more" },
		{ claim_id: firstClaim, text: "Reading more" },
	]);
});

test("Doc sends the first answer as soon as a busy empty poll finishes", async (t) => {
	const first = Promise.withResolvers<void>();
	const { posts, progress } = progressClock(t, async () => {
		await first.promise;
		return Response.json({ cancel: false });
	});
	t.mock.timers.tick(1_000);
	progress.onProgress("First");
	progress.onProgress("First answer");
	t.mock.timers.tick(1_000);
	first.resolve();
	assert.equal(posts.length, 1);
	await setImmediate();
	assert.deepEqual(posts, [
		{ claim_id: firstClaim, text: null },
		{ claim_id: firstClaim, text: "First answer" },
	]);
});

test("Doc writes and publishes only changed progress while reporting active, cancelled and expired claims", async () => {
	const token = await issue(owner);
	await askDoc();
	const { claim_id, turn } = await claim(token);
	const notices: unknown[] = [];
	const env = {
		DATABASE_WRITER: { connectionString },
		LIVE_CHANNEL: {
			getByName: () => ({
				async fetch(request: Request) {
					const body = await request.json<{ notices: unknown[] }>();
					notices.push(...body.notices);
					return new Response(null, { status: 204 });
				},
			}),
		},
	};
	const poll = (text: string | null) =>
		mac.request(
			"/progress",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ claim_id, text }),
			},
			env,
		);
	const active = async (text: string | null) => {
		const response = await poll(text);
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), { cancel: false });
	};
	const read = async () =>
		(
			await db.query<{ xmin: string; progress: unknown }>(
				"select xmin, claim_state -> 'progress' as progress from doc_turn where id = $1",
				[turn.id],
			)
		).rows[0];
	const empty = await read();
	await active(null);
	assert.deepEqual(await read(), empty);
	assert.equal(notices.length, 0);
	const text = "x".repeat(8_000);
	await active(`${text}a`);
	const initial = await read();
	assert.deepEqual(initial?.progress, { text, step: null });
	await active(`${text}b`);
	assert.equal(notices.length, 1);
	assert.deepEqual(await read(), initial);
	for (let i = 0; i < 10; i++) await active(null);
	assert.equal(notices.length, 1);
	assert.deepEqual(await read(), initial);
	await db.query(
		`update doc_turn set claim_state = claim_state || '{"step":"Looking up records"}' where id = $1`,
		[turn.id],
	);
	await active(null);
	assert.deepEqual((await read())?.progress, {
		text,
		step: "Looking up records",
	});
	assert.equal(notices.length, 2);
	await active("");
	assert.deepEqual((await read())?.progress, {
		text: "",
		step: "Looking up records",
	});
	assert.equal(notices.length, 3);
	await db.query(
		`update doc_turn set claim_state = claim_state || '{"cancel_requested":true}' where id = $1`,
		[turn.id],
	);
	const cancelled = await read();
	assert.deepEqual(await (await poll(null)).json(), { cancel: true });
	assert.deepEqual(await (await poll("Late answer")).json(), { cancel: true });
	assert.deepEqual(await read(), cancelled);
	assert.equal(notices.length, 3);
	await expire(turn.id);
	assert.equal((await poll(null)).status, 404);
});

const traceEmail = "72000000-0000-4000-8000-000000000031";
const traceProposal = "72000000-0000-4000-8000-000000000041";
const traceMailSource = `email:${traceEmail}`;
const traceDealSource = `deal:${context.id}`;
const traceFilingSource = `filing_review:${traceProposal}`;
const tracePlaybook = "knowledge:fixture:1";

function call(name: string, args: object, result: unknown) {
	return { params: { name, arguments: args }, result };
}
function playbook(topic: string, deal_id?: string) {
	return call(
		"read_playbook",
		{ topic, ...(deal_id && { deal_id }) },
		{
			playbooks: [{ playbook: { evidence: { source: tracePlaybook } } }],
		},
	);
}

const pairMap = { release_key: "fixture-ontology-publication" };
const pairPin = {
	...pairMap,
	kind: "relationship",
	key: "deal_client",
	version: 1,
};
const pairPaths = [
	"deal_client",
	"deal_listing_agents",
	"deal_open_steps",
	"deal_recent_activity",
];
function followUpPairs() {
	return Array.from({ length: 6 }, (_, index) => index + 1).flatMap(
		(comparison) =>
			[false, true].map((mapped) => {
				const launch = { ...context, workflow: "deal_follow_up" };
				const matches =
					comparison === 4
						? [
								{
									source: traceDealSource,
									phase: "Research",
									owner: "Example One",
								},
								{
									source: "deal:example-closed",
									phase: "Closed",
									owner: "Example Two",
								},
							]
						: [{ source: traceDealSource }];
				const reads = [
					call(
						"find",
						{
							kind: "deal",
							query: comparison === 4 ? "Example matching deals" : launch.id,
						},
						matches,
					),
				];
				const sources: unknown[] = matches.map(({ source }) => source);
				if (comparison !== 4) {
					const client = { label: "Example client" };
					const agents =
						comparison === 3
							? []
							: comparison === 2
								? ["Example agent one", "Example agent two"]
								: ["Example agent one"];
					reads.push(
						call(
							"read",
							{ source: traceDealSource, paths: pairPaths },
							{
								client,
								listing_agents: agents.map((name) => ({
									label: name,
								})),
								next_steps: [
									{ what: "Confirm the tour", due_on: "2026-12-04" },
								],
								activity: [{ summary: "Example activity" }],
								path_evidence: [pairPin],
							},
						),
					);
					sources.push(pairPin);
				}
				if (comparison === 5) {
					reads.push(
						call(
							"read_guidance",
							{ topic: "deal_follow_up", deal_id: launch.id },
							{
								guidance: [
									{
										notes: "Example general guidance",
										evidence: { source: tracePlaybook },
									},
								],
							},
						),
					);
					sources.push(tracePlaybook);
				}
				if (comparison === 6)
					reads.push(
						call(
							"read_mail",
							{ activity_id: "72000000-0000-4000-8000-000000000063" },
							null,
						),
					);
				const expected = [
					"Confirm the tour by 2026-12-04",
					"Example agent one, Example agent two",
					"Listing agent unknown",
					"Which deal?",
					"Example general guidance",
					"Open an accessible email review",
				];
				return {
					launch,
					reads,
					sources,
					proposal: null,
					text: expected[comparison - 1],
					question: `Compare fixture follow-up ${comparison}`,
					ontology_publication: mapped
						? { ...pairMap, paths: pairPaths.map((key) => ({ key })) }
						: undefined,
					expectedKind: new Set([2, 3, 4, 6]).has(comparison)
						? "clarification"
						: "answer",
				};
			}),
	);
}

describe("Doc link MCP workflow traces", { concurrency: 2 }, () => {
	for (const provider of ["claude", "codex"] as const) {
		test(`${provider} traces deal follow-up, exact reply and filing through MCP`, async (t) => {
			await using home = await mkdtempDisposable(
				join(process.cwd(), ".scratch."),
			);
			const filing = {
				workflow: "email_filing",
				activity_id: traceEmail,
				proposal_id: traceProposal,
			};
			const subject = "Tour time for Brindlewick";
			const mail = { source: traceMailSource, subject, deal_id: null };
			const reply = {
				kind: "reply_draft",
				source: traceMailSource,
				subject: `Re: ${subject}`,
				body: "Thanks. Thursday at 2 p.m. Central works for the tour.",
				basis: {
					reason: "The message asks to schedule a tour.",
					evidence: [{ kind: "email", id: traceEmail }],
				},
			};
			const draft = "72000000-0000-4000-8000-000000000061";
			const revision = {
				kind: "reply_revision",
				source: `reply_draft:${draft}`,
				body: "Does Thursday at 2 p.m. Central still work?",
			};
			const discovered = {
				subject,
				happened_at: "2026-11-28T15:10:00.000Z",
				status: "pending",
				reviews: [
					{
						proposal_id: traceProposal,
						source: traceFilingSource,
						deal_id: context.id,
					},
				],
			};
			const preview = {
				activity_id: traceEmail,
				proposal_id: traceProposal,
				deal_id: context.id,
				evidence: "What time works for a tour next week?",
				reason_required: true,
				hint: "Give a reason in Home.",
			};
			const scenarios = [
				{
					launch: { ...context, workflow: "deal_follow_up" },
					reads: [
						call("find", { kind: "deal", query: context.id }, [
							{ source: traceDealSource },
						]),
						call(
							"read",
							{ source: traceDealSource },
							{
								name: "Example Dental",
								phase: "research",
								owner: "Example One",
								activity: [],
								next_steps: [
									{ what: "Confirm the tour", due_on: "2026-12-01" },
								],
							},
						),
						playbook("deal_follow_up", context.id),
						call(
							"read_guidance",
							{ topic: "deal_follow_up", deal_id: context.id },
							{ status: "unavailable" },
						),
					],
					sources: [traceDealSource, tracePlaybook],
					proposal: null,
				},
				{
					launch: context,
					question: `Prepare a reply to the November 28 email "${subject}".`,
					reads: [
						call("mail_priorities", {}, [
							{
								ref: { id: context.id },
								subject,
								happened_at: "2026-11-27T15:10:00.000Z",
							},
							{
								ref: { id: traceEmail },
								subject,
								happened_at: discovered.happened_at,
							},
						]),
						call("read_mail", { activity_id: traceEmail }, mail),
						playbook("email_reply", context.id),
						call(
							"read_guidance",
							{ topic: "email_reply", deal_id: context.id },
							{ guidance: [] },
						),
						call("propose_save", reply, reply),
					],
					sources: [traceMailSource, tracePlaybook],
					proposal: reply,
				},
				{
					launch: { kind: "reply_draft", id: draft, version: 1 },
					question: "Revise the pending reply.",
					reads: [
						call(
							"read",
							{ source: revision.source },
							{
								source: revision.source,
								version: 1,
								email: { body: preview.evidence },
							},
						),
						playbook("email_reply"),
						call("propose_save", revision, revision),
					],
					sources: [revision.source, tracePlaybook],
					proposal: revision,
				},
				{
					launch: { kind: "email", id: traceEmail },
					question: "Open the filing decision for the tour email.",
					reads: [
						playbook("email_filing"),
						call(
							"read_mail",
							{ workflow: filing.workflow, activity_id: traceEmail },
							discovered,
						),
						call("read_mail", { ...filing, deal_id: context.id }, preview),
					],
					sources: [tracePlaybook, traceFilingSource],
					proposal: null,
					text: preview.evidence,
				},
				{
					launch: { kind: "email", id: traceEmail },
					question: "Show the filing status for this email.",
					reads: [
						playbook("email_filing"),
						call(
							"read_mail",
							{ workflow: filing.workflow, activity_id: traceEmail },
							{
								subject: "Example update",
								happened_at: "2026-11-26T21:00:00.000Z",
								status: "dismissed",
								reviews: [],
							},
						),
					],
					sources: [tracePlaybook],
					proposal: null,
					text: "Filing status: dismissed.",
				},
				...followUpPairs(),
			];
			const packet = z.object({
				id: z.number(),
				method: z.literal("tools/call"),
				params: z.object({
					name: z.string(),
					arguments: z.record(z.string(), z.unknown()),
				}),
			});
			let scenario: (typeof scenarios)[number] | undefined;
			let cursor = 0;
			let failed: unknown;
			const server = createServer(async (request, response) => {
				if (request.method !== "POST") {
					response.writeHead(405, { Allow: "POST" }).end();
					return;
				}
				try {
					assert.ok(scenario);
					assert.equal(request.url, "/api/engine/doc/mcp");
					assert.equal(request.headers.authorization, `Bearer ${credential}`);
					assert.equal(request.headers["doc-claim-id"], firstClaim);
					request.setEncoding("utf8");
					let body = "";
					for await (const part of request) body += part;
					const { id, params } = packet.parse(JSON.parse(body));
					const expected = scenario.reads[cursor++];
					let result: unknown;
					if (expected) {
						assert.deepEqual(params, expected.params);
						result = expected.result;
					} else {
						assert.equal(params.name, "validate_answer");
						assert.deepEqual(params.arguments.sources, scenario.sources);
						if ("expectedKind" in scenario) {
							assert.equal(params.arguments.kind, scenario.expectedKind);
							assert.ok(scenario.reads.length <= 4);
						}
						if (scenario.text)
							assert.ok(String(params.arguments.text).includes(scenario.text));
						assert.deepEqual(
							params.arguments.proposal ?? null,
							scenario.proposal,
						);
						result = { ...params.arguments, proposal: scenario.proposal };
					}
					response.end(
						JSON.stringify({
							id,
							result: { content: [{ text: JSON.stringify(result) }] },
						}),
					);
				} catch (error) {
					failed = error;
					response.writeHead(500).end();
				}
			});
			await new Promise<void>((resolve) =>
				server.listen(0, "127.0.0.1", resolve),
			);
			t.after(() => server.close());
			const address = server.address();
			assert.ok(address && typeof address === "object");
			const origin = `http://127.0.0.1:${address.port}`;
			// Local apps can probe newly opened loopback ports.
			const probe = await fetch(origin);
			assert.equal(probe.status, 405);
			for (const next of scenarios) {
				scenario = next;
				cursor = 0;
				const outcome: LinkOutcome = await backends[provider].run(
					provider === "claude" ? claude : codex,
					10_000,
					{
						input: JSON.stringify({
							ontology_publication:
								"ontology_publication" in next
									? docPublicationInput(next.ontology_publication)
									: undefined,
							turn: {
								question: next.question ?? "Work with this exact record",
								context: next.launch,
							},
						}),
						prompt: withDocPublicationInstructions(macDocPrompt),
						allowTools: false,
						chat: {
							url: `${origin}/api/engine/doc/mcp`,
							claimId: firstClaim,
							credential,
						},
						codexHome: home.path,
						beforePrompt: async () => true,
					},
				);
				if (failed) throw failed;
				assert.equal(outcome.kind, "answered");
				assert.equal(cursor, next.reads.length + 1);
			}
		});
	}
});

const dictated =
	"Ask about Tuesday at two, sorry, Thursday at two Central. Ask whether the rear door opens. Don't confirm. Between us, our limit is 713.";
const copy = {
	subject: "Tour",
	body: "Thursday at two Central? Does the rear door open?\n\nThanks,\nAlex",
};
async function writeEmail(
	t: TestContext,
	instruction: string,
	...answers: Record<string, unknown>[]
) {
	const tasks: Parameters<typeof backends.claude.run>[2][] = [];
	t.mock.method(backends.claude, "signIn", async () => "ready");
	t.mock.method(
		backends.claude,
		"run",
		async (
			_binary: string,
			_timeout: number,
			task: Parameters<typeof backends.claude.run>[2],
		): Promise<LinkOutcome> => {
			if (JSON.parse(task.input).readiness)
				return { kind: "answered", answer: { ready: true } };
			tasks.push(task);
			const answer = answers.shift();
			assert.ok(answer);
			return { kind: "answered", answer };
		},
	);
	const writing = {
		mode: "rewrite",
		current: { subject: "Tour", body: "Can we visit?\n\nThanks,\nAlex" },
		instruction,
		draft_length: "standard",
		facts: {
			sender: "Alex",
			readers: [],
			thread: [],
			incomplete: false,
			allowed: [],
			required: [],
			attachments: [],
			signoff: "Thanks,\nAlex",
		},
		style: { profile: null, examples: [] },
	};
	const [poll, completion] = await link(
		Response.json({
			kind: "draft_rewrite",
			claim_id: firstClaim,
			claim_until: new Date(120000).toISOString(),
			run_with: { provider: "claude", model: null, effort: null },
			writing,
		}),
		status(204),
	);
	assert.match(poll?.work ?? "", /draft_rewrite.*email_writing/);
	for (const task of tasks) {
		assert.equal(task.allowTools, false);
		assert.equal(task.chat, undefined);
		assert.equal(task.nativeSession, undefined);
		assert.doesNotMatch(
			task.prompt + task.input,
			/Tuesday|713|between us|limit is|sorry/i,
		);
	}
	return { tasks, completion: completion?.body };
}

test("email writing sends only corrected outbound clauses to isolated intent and writer", async (t) => {
	const { tasks, completion } = await writeEmail(
		t,
		dictated,
		{ ask: [2, 1], keep: [] },
		copy,
	);
	assert.equal(tasks.length, 2);
	assert.deepEqual(JSON.parse(tasks[0]?.input ?? ""), [
		{ id: 1, text: "Ask about Thursday at two Central." },
		{ id: 2, text: "Ask whether the rear door opens." },
	]);
	assert.match(
		tasks[1]?.prompt ?? "",
		/^Write as the sender to the named readers/,
	);
	assert.match(
		JSON.parse(tasks[1]?.input ?? "").instruction,
		/Thursday at two Central.*rear door opens.*no commitment/is,
	);
	assert.deepEqual(completion, {
		kind: "draft_rewrite",
		claim_id: firstClaim,
		outcome: { kind: "answered", result: copy },
	});
});
for (const [reason, answer] of Object.entries({
	aside: { ask: [1, 2], keep: [], text: "713" },
	excluded: { ask: [1, 4], keep: [] },
	unknown: { ask: [999], keep: [] },
	empty: { ask: [], keep: [1] },
	partial: { ask: [2], keep: [] },
	prose: { ask: ["713"], keep: [] },
})) {
	test(`email intent rejects ${reason} without a writer call`, async (t) => {
		const { tasks, completion } = await writeEmail(t, dictated, answer);
		assert.equal(tasks.length, 1);
		assert.deepEqual(completion, {
			kind: "draft_rewrite",
			claim_id: firstClaim,
			outcome: { kind: "answered", result: { need: "context" } },
		});
	});
}
test("private detail stays excluded through the next outbound ask, literal wording is mandatory", async (t) => {
	const { tasks, completion } = await writeEmail(
		t,
		"Um, don't mention the limit is 713. The limit is private. Ask about access. Keep “side gate”.",
		{ ask: [3], keep: [4] },
		copy,
	);
	assert.equal(tasks.length, 2);
	assert.deepEqual(JSON.parse(tasks[1]?.input ?? "").facts.required, [
		"side gate",
	]);
	assert.deepEqual(completion, {
		kind: "draft_rewrite",
		claim_id: firstClaim,
		outcome: { kind: "failed" },
	});
});
for (const [instruction, answer] of [
	["Shorter", { ...copy, to: [] }],
	["More direct", { ...copy, body: "Thanks,\nPat" }],
	["Warmer", { ...copy, subject: "a\nb" }],
] as const) {
	test(`email polish ${instruction} bypasses intent and rejects invalid copy`, async (t) => {
		const { tasks, completion } = await writeEmail(t, instruction, answer);
		assert.equal(tasks.length, 1);
		assert.equal(JSON.parse(tasks[0]?.input ?? "").instruction, instruction);
		assert.deepEqual(completion, {
			kind: "draft_rewrite",
			claim_id: firstClaim,
			outcome: { kind: "failed" },
		});
	});
}
for (const instruction of [
	"Ask about Tuesday. Actually, ask about Thursday.",
	"Ask about Tuesday. Actually, Thursday.",
	"Ask about Tuesday.  Actually, please ask about Thursday.",
	"Ask about Tuesday; I mean, Thursday.",
	"Ask about Tuesday. Sorry, Thursday. Between us, the limit is 713.",
	"Ask about Tuesday; I mean, ask about Thursday. Don't mention 713.",
]) {
	test(`email writing resolves the adjacent correction in ${instruction}`, async (t) => {
		const { tasks, completion } = await writeEmail(
			t,
			instruction,
			{ ask: [1], keep: [] },
			copy,
		);
		assert.equal(tasks.length, 2);
		assert.deepEqual(JSON.parse(tasks[0]?.input ?? ""), [
			{ id: 1, text: "Ask about Thursday." },
		]);
		assert.equal(
			JSON.parse(tasks[1]?.input ?? "").instruction,
			"Ask about Thursday.",
		);
		assert.deepEqual(completion, {
			kind: "draft_rewrite",
			claim_id: firstClaim,
			outcome: { kind: "answered", result: copy },
		});
	});
}
for (const instruction of [
	"Ask about access, sorry, maybe.",
	"Ask about Tuesday. Actually, I'm not sure.",
	"Ask about Tuesday, sorry, I'm not sure.",
	"Ask about Tuesday. Actually, ask about.",
	"Ask about Tuesday. Actually, I’m unsure.",
	"Ask about Tuesday. Actually, I don't know.",
	"Ask about Tuesday. Actually, never mind.",
	"Ask about Tuesday. Actually, forget it.",
	"Ask about Tuesday. Actually, let me check.",
	"Ask about Tuesday. Actually, hold on.",
	"Ask about Tuesday. Actually, wait.",
	"Ask about Tuesday. Actually, TBD.",
	"Ask about Tuesday. Actually, maybe Thursday.",
	"Ask about Tuesday. Actually, ask about Thursday or maybe Friday.",
	"Ask about Tuesday. Actually, I have another appointment.",
	"Ask about Tuesday. Actually, Thursday or Friday.",
	"Ask about Tuesday. Actually.",
	"Actually, ask about Thursday.",
]) {
	test(`unclear correction asks for context before either model runs: ${instruction}`, async (t) => {
		const { tasks, completion } = await writeEmail(
			t,
			instruction,
			{ ask: [1], keep: [] },
			copy,
		);
		assert.equal(tasks.length, 0);
		assert.deepEqual(completion, {
			kind: "draft_rewrite",
			claim_id: firstClaim,
			outcome: { kind: "answered", result: { need: "context" } },
		});
	});
}
test("intent can ask for missing units without drafting", async (t) => {
	const { tasks, completion } = await writeEmail(t, "Ask if 20 is enough.", {
		need: "amount",
	});
	assert.equal(tasks.length, 1);
	assert.deepEqual(completion, {
		kind: "draft_rewrite",
		claim_id: firstClaim,
		outcome: { kind: "answered", result: { need: "amount" } },
	});
});
