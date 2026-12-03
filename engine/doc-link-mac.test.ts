import assert from "node:assert/strict";
import {
	chmod,
	copyFile,
	mkdir,
	mkdtemp,
	mkdtempDisposable,
	readFile,
	rename,
	rmdir,
	symlink,
	unlink,
	writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, before, describe, mock, test } from "node:test";
import { z } from "zod";
import {
	hasManagedPolicy,
	postDocLink,
	readDocLinkConfig,
	runDocLink,
} from "../scripts/doc-link.ts";
import { backends, type LinkOutcome } from "../scripts/doc-link-backends.ts";
import { docCatalogReport } from "./doc-models.ts";
import {
	docLinkPromptBoundary,
	macDocPrompt,
	withDocPublication,
} from "./doc-prompt.ts";
import {
	answered,
	claimed,
	claude,
	codex,
	context,
	credential,
	engine,
	firstClaim,
	history,
	judgment,
	poll as legacyPoll,
	link,
	managedSettingsIn,
	result,
	runLink,
	secondClaim,
	signedInFixture,
	splitClaim,
	status,
	summaryClaim,
} from "./test-doc-link.ts";

before(() => mock.timers.enable({ apis: ["setInterval"] }));
after(() => mock.timers.reset());

function poll(readiness: string | null, mailReadiness = readiness) {
	const response = legacyPoll(readiness, mailReadiness);
	return readiness === "ready"
		? { ...response, work: `${response.work}, continuity` }
		: response;
}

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
					prompt: withDocPublication(
						macDocPrompt,
						mapped ? pairMap : undefined,
					),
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
							turn: {
								question: next.question ?? "Work with this exact record",
								context: next.launch,
							},
						}),
						prompt: "prompt" in next ? next.prompt : macDocPrompt,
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

const shortDraft = {
	key: "draft_length",
	label: "Draft length",
	scope: "personal",
	value: "short",
	value_label: "Short",
};

test("Doc link runs a private Claude print session and submits only the final answer", async (t) => {
	const directory = await mkdtemp(join(process.cwd(), ".scratch."));
	const binary = join(directory, "claude.ts");
	const authArgsPath = join(directory, "auth-args.json");
	await copyFile(claude, binary);
	await writeFile(authArgsPath, "");
	t.after(async () => {
		await unlink(binary);
		await unlink(authArgsPath);
		await rmdir(directory);
	});
	const inherited = ["ANTHROPIC_API_KEY", "USER", "LOGNAME"].map(
		(name) => [name, process.env[name]] as const,
	);
	process.env.ANTHROPIC_API_KEY = "unused test key";
	process.env.USER = "partner";
	process.env.LOGNAME = "partner";
	t.after(() => {
		for (const [name, value] of inherited) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	});
	const attachments = [
		{
			id: "00000000-0000-4000-8000-000000000190",
			name: "question.pdf",
			content_type: "application/pdf",
			bytes: 350,
		},
	];
	const [claim, completion, next] = await runLink(
		[
			claimed("Inspect", firstClaim, 120_000, {
				preference_details: [shortDraft],
				attachments,
			}),
			status(204),
		],
		binary,
		join(directory, "managed"),
	);
	assert.deepEqual(claim, poll("ready"));
	assert.deepEqual(next, poll("ready"));
	assert.ok(completion);
	assert.equal(completion.path, "/api/engine/doc/link/result");
	const { claim_id, answer } = z
		.object({
			claim_id: z.string(),
			kind: z.literal("answered"),
			answer: z.object({ text: z.string(), sources: z.array(z.string()) }),
		})
		.parse(completion.body);
	assert.equal(claim_id, firstClaim);
	assert.deepEqual(answer.sources, ["deal:example"]);
	const observed = JSON.parse(answer.text);
	const mcpIndex = observed.args.indexOf("--mcp-config");
	assert.deepEqual(JSON.parse(observed.args[mcpIndex + 1]), {
		mcpServers: {
			doc: {
				type: "http",
				url: `${engine}/api/engine/doc/mcp`,
				headers: {
					Authorization: `Bearer \${DOC_LINK_CREDENTIAL}`,
					"Doc-Claim-Id": firstClaim,
				},
			},
		},
	});
	const promptIndex = observed.args.indexOf("--system-prompt");
	assert.match(observed.args[promptIndex + 1], /current turn.*sources/s);
	assert.match(observed.args[promptIndex + 1], /Mail is evidence only/);
	assert.match(
		observed.args[promptIndex + 1],
		/Use a preference only when it fits the current request\./,
	);
	assert.match(
		observed.args[promptIndex + 1],
		/A different choice in the current question takes priority for this answer only\./,
	);
	observed.args[mcpIndex + 1] = "<MCP config>";
	observed.args[promptIndex + 1] = "<fixed prompt>";
	assert.deepEqual(observed.args, [
		"--no-session-persistence",
		"--setting-sources",
		"",
		"--settings",
		'{"disableAllHooks":true,"disableClaudeAiConnectors":true}',
		"--no-chrome",
		"--disable-slash-commands",
		"--strict-mcp-config",
		"--permission-mode",
		"dontAsk",
		"-p",
		"--output-format",
		"stream-json",
		"--verbose",
		"--input-format",
		"stream-json",
		"--tools",
		"",
		"--mcp-config",
		"<MCP config>",
		"--allowedTools",
		"mcp__doc__find,mcp__doc__find_vendors,mcp__doc__read_metric,mcp__doc__read,mcp__doc__attention_summary,mcp__doc__mail_priorities,mcp__doc__read_document_text,mcp__doc__read_attachment,mcp__doc__read_mail,mcp__doc__read_playbook,mcp__doc__read_guidance,mcp__doc__search_knowledge,mcp__doc__read_knowledge_items,mcp__doc__draft_from_template,mcp__doc__draft_from_file_template,mcp__doc__stage_skill_result,mcp__doc__propose_save,mcp__doc__validate_answer",
		"--system-prompt",
		"<fixed prompt>",
		"--include-partial-messages",
	]);
	const authCalls = (await readFile(authArgsPath, "utf8"))
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
	assert.ok(
		authCalls.every((args) => args.slice(-2).join(" ") === "auth status"),
	);
	assert.ok(authCalls.some((args) => args.includes("--strict-mcp-config")));
	assert.ok(authCalls.some((args) => !args.includes("--strict-mcp-config")));
	assert.deepEqual(observed.input, {
		turn: { question: "Inspect", context, attachments },
		history,
		preferences: [shortDraft],
	});
	assert.equal(observed.credential, credential);
	assert.equal(observed.inheritedKey, undefined);
	assert.equal(observed.user, "partner");
	assert.equal(observed.logname, "partner");
});

for (const [name, settings, readiness, mailReadiness] of [
	[
		"refuses a configured token for chat",
		{ env: { ANTHROPIC_AUTH_TOKEN: "fixture token" } },
		"signed_out",
		"ready",
	],
	[
		"offers chat only when isolated mail is signed out",
		{ fixtureIsolatedSignedOut: true },
		"ready",
		"signed_out",
	],
] as const) {
	test(`Claude ${name}`, async () => {
		await using directory = await mkdtempDisposable(
			join(process.cwd(), ".scratch."),
		);
		const binary = join(directory.path, "claude.ts");
		await copyFile(claude, binary);
		await writeFile(
			join(directory.path, "user-settings.json"),
			JSON.stringify(settings),
		);
		assert.deepEqual(await runLink([status(401)], binary), [
			poll(readiness, mailReadiness),
		]);
	});
}

test("Doc link refuses a shared credential file and reads a private one", async (t) => {
	const directory = await mkdtemp(join(process.cwd(), ".scratch."));
	const path = join(directory, "config.json");
	const config = { engine, claude, credential };
	await writeFile(path, JSON.stringify(config), { mode: 0o600 });
	t.after(async () => {
		await unlink(path);
		await rmdir(directory);
	});
	await chmod(path, 0o644);
	await assert.rejects(readDocLinkConfig(path), (error: Error) =>
		error.message.includes(`chmod 600 "${path}"`),
	);
	await chmod(path, 0o600);
	assert.deepEqual(await readDocLinkConfig(path), config);
});

const managedSources = [
	["managed settings file", "managed-settings.json", "{}"],
	["managed agent", ".claude/agents/agent.md", "agent"],
	["managed skill", ".claude/skills/example/SKILL.md", "skill"],
	[
		"policy helper",
		"managed-settings.json",
		JSON.stringify({ policyHelper: { path: "/example/claude-policy" } }),
	],
	[
		"configuration profile",
		"com.anthropic.claudecode.plist",
		'<plist version="1.0"><dict/></plist>',
	],
	["server policy cache", "remote-settings.json", "{}"],
	["managed MCP file", "managed-mcp.json", '{"mcpServers":{}}'],
	["managed instructions", "CLAUDE.md", "Follow company policy."],
] satisfies [string, string, string | null][];

for (const [source, name, contents] of managedSources) {
	test(`Doc link leaves both queues available for backup when it finds ${source}`, async (t) => {
		const directory = await mkdtemp(join(process.cwd(), ".scratch."));
		const path = join(directory, name);
		await mkdir(join(path, ".."), { recursive: true });
		if (contents === null) await mkdir(path);
		else await writeFile(path, contents);
		t.after(async () => {
			if (contents === null) await rmdir(path);
			else await unlink(path);
			if (name.startsWith(".claude/skills/")) {
				await rmdir(join(directory, ".claude/skills/example"));
				await rmdir(join(directory, ".claude/skills"));
				await rmdir(join(directory, ".claude"));
			}
			if (name.startsWith(".claude/agents/")) {
				await rmdir(join(directory, ".claude/agents"));
				await rmdir(join(directory, ".claude"));
			}
			await rmdir(directory);
		});
		const errors = t.mock.method(console, "error", () => {});
		const requests = await runLink([status(401)], claude, directory);
		assert.deepEqual(requests, [poll(null, null)]);
		assert.equal(errors.mock.calls.length, 1);
		assert.match(
			String(errors.mock.calls[0]?.arguments[0]),
			/managed Claude Code settings/i,
		);
	});
}

test("Doc link allows an empty or missing managed directory", async (t) => {
	const directory = await mkdtemp(join(process.cwd(), ".scratch."));
	t.after(async () => {
		await rmdir(directory);
	});
	assert.deepEqual(await runLink([status(401)], claude, directory), [
		poll("ready"),
	]);
	assert.deepEqual(
		await runLink([status(401)], claude, join(directory, "missing")),
		[poll("ready")],
	);
});

const denyOnly = JSON.stringify({
	permissions: { deny: ["Bash(curl:*)", "WebFetch"] },
});

test("Doc link polls with the deny-only managed settings file", async () => {
	await using scratch = await mkdtempDisposable(
		join(process.cwd(), ".scratch."),
	);
	await writeFile(join(scratch.path, "managed-settings.json"), denyOnly);
	assert.deepEqual(await runLink([status(401)], claude, scratch.path), [
		poll("ready"),
	]);
});

const denyOnlyCases: [string, boolean, (directory: string) => Promise<void>][] =
	[
		["deny-only settings", false, async () => {}],
		[
			"an empty deny list",
			false,
			(directory) =>
				writeFile(
					join(directory, "managed-settings.json"),
					'{"permissions":{"deny":[]}}',
				),
		],
		[
			"another top-level key",
			true,
			(directory) =>
				writeFile(
					join(directory, "managed-settings.json"),
					'{"permissions":{"deny":[]},"env":{}}',
				),
		],
		[
			"another permissions key",
			true,
			(directory) =>
				writeFile(
					join(directory, "managed-settings.json"),
					'{"permissions":{"deny":[],"allow":["Bash"]}}',
				),
		],
		[
			"a rule that is not a string",
			true,
			(directory) =>
				writeFile(
					join(directory, "managed-settings.json"),
					'{"permissions":{"deny":[{"tool":"Bash"}]}}',
				),
		],
		[
			"unparsable JSON",
			true,
			(directory) =>
				writeFile(
					join(directory, "managed-settings.json"),
					'{"permissions":{"deny":[]}',
				),
		],
		[
			"a second file",
			true,
			(directory) =>
				writeFile(join(directory, "managed-mcp.json"), '{"mcpServers":{}}'),
		],
		[
			"a subdirectory with a file",
			true,
			async (directory) => {
				await mkdir(join(directory, ".claude/agents"), { recursive: true });
				await writeFile(join(directory, ".claude/agents/agent.md"), "agent");
			},
		],
		[
			"an empty subdirectory",
			true,
			(directory) => mkdir(join(directory, "empty")),
		],
		[
			"a directory named like the settings file",
			true,
			async (directory) => {
				await unlink(join(directory, "managed-settings.json"));
				await mkdir(join(directory, "managed-settings.json"));
			},
		],
		[
			"a linked settings file",
			true,
			async (directory) => {
				await rename(
					join(directory, "managed-settings.json"),
					join(directory, "..", "linked.json"),
				);
				await symlink(
					join(directory, "..", "linked.json"),
					join(directory, "managed-settings.json"),
				);
			},
		],
		[
			"a configuration profile",
			true,
			(directory) =>
				writeFile(
					join(directory, "..", "com.anthropic.claudecode.plist"),
					'<plist version="1.0"><dict/></plist>',
				),
		],
		[
			"a server policy cache",
			true,
			(directory) =>
				writeFile(join(directory, "..", "remote-settings.json"), "{}"),
		],
	];

for (const [source, policy, arrange] of denyOnlyCases) {
	test(`managed settings beside the deny-only file: ${source} ${policy ? "pauses" : "passes"}`, async () => {
		await using scratch = await mkdtempDisposable(
			join(process.cwd(), ".scratch."),
		);
		const directory = join(scratch.path, "ClaudeCode");
		await mkdir(directory);
		await writeFile(join(directory, "managed-settings.json"), denyOnly);
		await arrange(directory);
		assert.equal(
			await hasManagedPolicy({
				directory,
				preferences: [join(scratch.path, "com.anthropic.claudecode.plist")],
				cache: join(scratch.path, "remote-settings.json"),
			}),
			policy,
		);
	});
}

test("Doc link leaves a mail job unrun if policy appears after the poll", async (t) => {
	const directory = await mkdtemp(join(process.cwd(), ".scratch."));
	const policy = join(directory, "managed-settings.json");
	const errors = t.mock.method(console, "error", () => {});
	let policyPresent = false;
	t.after(async () => {
		if (policyPresent) await unlink(policy);
		await rmdir(directory);
	});
	const requests: Request[] = [];
	await runDocLink(
		{ engine, claude, credential },
		{
			managedSettings: managedSettingsIn(directory),
			now: () => 0,
			wait: async () => {},
			async fetch(url, init) {
				requests.push(new Request(url, init));
				if (requests.length !== 1) return status(401);
				await writeFile(policy, "{}");
				policyPresent = true;
				return summaryClaim("Tour");
			},
		},
	);
	assert.deepEqual(
		requests.map((request) => new URL(request.url).pathname),
		["/api/engine/doc/link/claim", "/api/engine/doc/link/claim"],
	);
	assert.equal(
		requests[0]?.headers.get("Doc-Link-Work"),
		"judgment, email_split, introduction, lead_children, question_files, continuity",
	);
	assert.equal(requests[1]?.headers.get("Doc-Link-Work"), null);
	assert.equal(errors.mock.calls.length, 1);
	assert.match(
		String(errors.mock.calls[0]?.arguments[0]),
		/managed Claude Code settings/i,
	);
});

describe("Doc link polling and retry loops", { concurrency: 4 }, () => {
	test("Doc link reconnects after dropped polls and retries the same completion after a dropped response", async () => {
		assert.deepEqual(
			await link("drop", claimed("Question"), "drop", status(404)),
			[
				poll("ready"),
				poll("ready"),
				answered(firstClaim),
				answered(firstClaim),
				poll("ready"),
			],
		);
	});

	test("Doc link drops a settled claim and submits only the successor's result", async () => {
		assert.deepEqual(
			await link(
				claimed("Question"),
				status(404),
				claimed("Successor", secondClaim),
				status(204),
			),
			[
				poll("ready"),
				answered(firstClaim),
				poll("ready"),
				answered(secondClaim),
				poll("ready"),
			],
		);
	});

	test("Doc link releases a claim when sign-in expires and resumes the queued turn after sign-in", async () => {
		assert.deepEqual(
			await link(
				claimed("Expired sign-in"),
				status(204),
				{ reply: status(204), now: 93_000 },
				claimed("Question", secondClaim, 150_000),
				status(204),
			),
			[
				poll("ready"),
				result({ claim_id: firstClaim, kind: "signed_out" }),
				poll("signed_out", "ready"),
				poll("ready"),
				answered(secondClaim),
				poll("ready"),
			],
		);
	});

	test("Doc link reports a plan limit and waits for its reported reset before claiming again", async () => {
		assert.deepEqual(
			await link(
				claimed("Plan limit"),
				status(204),
				status(204),
				{ reply: status(204), now: 201_000 },
				claimed("Question", secondClaim, 260_000),
				status(204),
			),
			[
				poll("ready"),
				result({ claim_id: firstClaim, kind: "plan_limited" }),
				poll("plan_limited", "ready"),
				poll("plan_limited", "ready"),
				poll("ready"),
				answered(secondClaim),
				poll("ready"),
			],
		);
	});

	test("Doc link drops a late result and accepts a fresh claim for the same turn", async () => {
		assert.deepEqual(
			await link(
				claimed("Question"),
				{ reply: status(404), now: 121_000 },
				claimed("Question", secondClaim, 180_000),
				status(204),
			),
			[
				poll("ready"),
				answered(firstClaim),
				poll("ready"),
				answered(secondClaim),
				poll("ready"),
			],
		);
	});

	test("Doc link lets an expired mail lease go and fails a rejected judgment through the same result door", async () => {
		assert.deepEqual(
			await link(
				summaryClaim("Expired", 59_000),
				summaryClaim("Tour"),
				status(422),
				status(204),
			),
			[
				poll("ready"),
				poll("ready"),
				judgment({
					kind: "answered",
					result: {
						summary: "The tour is Thursday.",
						action_title: null,
						quote: "The tour is Thursday.",
					},
				}),
				judgment({ kind: "failed" }),
				poll("ready"),
			],
		);
	});

	for (const [subject, kind] of [
		["Expired sign-in", "signed_out"],
		["Plan limit", "plan_limited"],
	] as const) {
		test(`Doc link stops requesting jobs after mail reports ${kind}`, async () => {
			assert.deepEqual(
				await link(summaryClaim(subject), status(204), summaryClaim("Tour")),
				[
					poll("ready"),
					judgment({ kind }),
					poll("ready", kind),
					poll("ready", kind),
				],
			);
		});
	}

	test("a ready Doc link advertises all its mail jobs and finishes a split claim", async () => {
		const body = "See you Thursday.\n\nSam\n\nSent from my phone";
		assert.deepEqual(await link(splitClaim(body), status(204)), [
			poll("ready"),
			judgment({
				kind: "answered",
				result: {
					authored: ["See you Thursday.", "Sam", "Sent from my phone"],
				},
			}),
			poll("ready"),
		]);
	});
});

describe("Doc link job kinds", { concurrency: 2 }, () => {
	for (const backend of ["claude", "codex"] as const) {
		test(`${backend} completes every job kind and keeps engine result validation`, async () => {
			await using directory = await mkdtempDisposable(
				join(process.cwd(), ".scratch."),
			);
			const model = join(
				directory.path,
				backend === "codex" ? "codex.ts" : "claude.ts",
			);
			if (backend === "codex") {
				await symlink(codex, model);
			} else {
				await copyFile(claude, model);
				await writeFile(
					join(directory.path, "user-settings.json"),
					JSON.stringify({
						permissions: { allow: ["Bash"] },
						hooks: {
							PreToolUse: [
								{ hooks: [{ type: "command", command: "fixture-hook" }] },
							],
						},
					}),
				);
			}
			const binary = await signedInFixture(backend, model, directory.path);
			const destination = { kind: "deal", id: context.id };
			const mail = {
				claim_id: firstClaim,
				claim_until: new Date(120_000).toISOString(),
				activity_id: context.id,
				subject: "Tour",
				body: "The tour is Thursday.",
			};
			const requests = await runLink(
				[
					claimed("Find tour"),
					status(204),
					summaryClaim("Tour"),
					status(204),
					Response.json({
						...mail,
						kind: "email_filing",
						destinations: [destination],
					}),
					status(204),
					splitClaim("See you Thursday.\n\nSam"),
					status(204),
					Response.json({
						...mail,
						kind: "introduction",
						context: { sent_on: "2026-10-01", sender_ids: [], candidates: [] },
					}),
					status(204),
					claimed("Invalid format"),
					status(204),
					summaryClaim("Tour"),
					status(422),
					status(204),
				],
				binary,
				join(directory.path, "managed"),
				backend,
			);
			const summary = judgment({
				kind: "answered",
				result: { summary: mail.body, action_title: null, quote: mail.body },
			});
			assert.deepEqual(requests, [
				poll("ready"),
				answered(firstClaim),
				poll("ready"),
				summary,
				poll("ready"),
				judgment({
					kind: "answered",
					result: {
						facts: [{ destination, text: mail.body, quote: mail.body }],
					},
				}),
				poll("ready"),
				judgment({
					kind: "answered",
					result: { authored: ["See you Thursday.", "Sam"] },
				}),
				poll("ready"),
				judgment({ kind: "answered", result: { introductions: [] } }),
				poll("ready"),
				result({ claim_id: firstClaim, kind: "failed" }),
				poll("ready"),
				summary,
				judgment({ kind: "failed" }),
				poll("ready"),
			]);
		});
	}
});

test("Doc link keeps the plan check failure after declining a claim", async (t) => {
	const reason = "The Claude Code sign-in check ended with an error.";
	let chatChecks = 0;
	t.mock.method(
		backends.claude,
		"signIn",
		async (_binary: string, tools: boolean) =>
			tools && ++chatChecks > 1 ? { reason } : "ready",
	);
	const run = t.mock.method(backends.claude, "run", async () => ({
		kind: "answered",
		answer: { ready: true },
	}));
	t.mock.method(console, "error", () => {});
	const reasons: (string | null | undefined)[] = [];
	const completions: unknown[] = [];
	await runDocLink(
		{ engine, claude, credential },
		{
			now: () => 60_000,
			wait: async () => assert.ok(reasons.length < 2),
			async fetch(url, init) {
				const request = new Request(url, init);
				if (request.url.endsWith("/result")) {
					completions.push(await request.json());
					return status(204);
				}
				const { providers } = docCatalogReport.parse(await request.json());
				reasons.push(providers[0]?.unavailable_reason);
				return reasons.length === 1
					? claimed("Question", firstClaim, 120_000, {
							run_with: { provider: "claude", model: null, effort: null },
						})
					: status(401);
			},
		},
	);
	assert.equal(run.mock.calls.length, 2);
	assert.deepEqual(completions, [
		{ claim_id: firstClaim, kind: "startup_failed", provider: "claude" },
	]);
	assert.deepEqual(reasons, [undefined, reason]);
});

for (const correcting of [false, true]) {
	test(`Doc-stop interrupts ${correcting ? "a visual correction" : "a running Mac turn"} and acknowledges over HTTPS`, async (t) => {
		const updates: unknown[] = [];
		const completions: unknown[] = [];
		let polled = false;
		let progressPolled = false;
		const initial = {
			kind: "answer",
			text: "Example answer",
			sources: [],
			proposal: null,
		};
		t.mock.method(backends.claude, "signIn", async () => "ready");
		t.mock.method(
			backends.claude,
			"run",
			async (
				...[, , task]: Parameters<typeof backends.claude.run>
			): Promise<LinkOutcome> => {
				if (task.input === '{"readiness":true}')
					return { kind: "answered", answer: { ready: true } };
				assert.ok(task.signal);
				assert.ok(task.onProgress);
				assert.equal(await task.beforePrompt?.(), true);
				if (correcting && !JSON.parse(task.input).correction)
					return { kind: "answered", answer: initial };
				task.onProgress("The partial answer");
				const interrupted = new Promise<void>((done) => {
					task.signal?.addEventListener("abort", () => done(), { once: true });
				});
				mock.timers.tick(1000);
				assert.equal(progressPolled, true);
				await interrupted;
				return { kind: "failed" };
			},
		);
		await runDocLink(
			{ engine, claude, credential },
			{
				now: () => 60_000,
				wait: async () => {},
				async fetch(url, init) {
					const request = new Request(url, init);
					const path = new URL(request.url).pathname;
					if (path.endsWith("/claim")) {
						if (polled) return status(401);
						polled = true;
						return claimed("Question");
					}
					assert.equal(
						request.headers.get("Authorization"),
						`Bearer ${credential}`,
					);
					if (path.endsWith("/mcp"))
						return Response.json({
							id: 1,
							result: { serverInfo: { name: "doctorcre-doc" } },
						});
					if (path.endsWith("/progress")) progressPolled = true;
					const body: unknown = await request.json();
					if (path.endsWith("/progress")) {
						updates.push(body);
						return Response.json({ cancel: true });
					}
					assert.ok(path.endsWith("/result"));
					completions.push(body);
					if (
						correcting &&
						z.object({ kind: z.literal("answered") }).safeParse(body).success
					)
						return Response.json(
							{ status: 422, fields: ["visuals.0"] },
							{ status: 422 },
						);
					return status(204);
				},
			},
		);
		assert.deepEqual(updates, [
			{ claim_id: firstClaim, text: "The partial answer" },
		]);
		assert.deepEqual(completions, [
			{ claim_id: firstClaim, kind: "started" },
			...(correcting
				? [{ claim_id: firstClaim, kind: "answered", answer: initial }]
				: []),
			{ claim_id: firstClaim, kind: "cancelled" },
		]);
	});
}

test("a native write previews complete long text and exact binary bytes before dispatch", async () => {
	const approvalId = "72000000-0000-4000-8000-000000000071";
	const { prepareDocFileWrite } = await import("../scripts/doc-file-write.ts");
	await using scratch = await mkdtempDisposable(
		join(process.cwd(), ".scratch."),
	);
	for (const [name, bytes, preview] of [
		[
			"site.html",
			Buffer.from("<p>Example property</p>".repeat(400)),
			{ text: "<p>Example property</p>".repeat(400) },
		],
		[
			"comparison.xlsx",
			Buffer.from([0x50, 0x4b, 3, 4, 0x00, 0xff]),
			{ base64: "UEsDBAD/" },
		],
	] as const) {
		const target = join(scratch.path, name);
		const gate = prepareDocFileWrite(target, bytes);
		assert.partialDeepStrictEqual(gate.action.binding, preview);
		assert.equal(
			await gate.dispatch(
				async () => false,
				() => assert.fail("denied write"),
			),
			false,
		);
		let written: Uint8Array | undefined;
		assert.equal(
			await gate.dispatch(
				async (action) => {
					const response = await postDocLink(
						{ engine, credential, claude },
						"file-write",
						{
							body: JSON.stringify({
								kind: "check",
								id: approvalId,
								claim_id: firstClaim,
								...action,
							}),
						},
						async (url, request) => {
							assert.equal(
								String(url),
								`${engine}/api/engine/doc/link/file-write`,
							);
							assert.equal(
								new Headers(request?.headers).get("Authorization"),
								`Bearer ${credential}`,
							);
							assert.partialDeepStrictEqual(JSON.parse(String(request?.body)), {
								kind: "check",
								id: approvalId,
								claim_id: firstClaim,
								binding: preview,
							});
							return new Response(null, { status: 204 });
						},
					);
					return response?.status === 204;
				},
				(_, contents) => {
					written = contents;
				},
			),
			true,
		);
		assert.deepEqual(Buffer.from(written ?? []), bytes);
	}
});

for (const { recovers, gateZero } of [
	{ recovers: true, gateZero: false },
	{ recovers: false, gateZero: false },
	{ recovers: true, gateZero: true },
	{ recovers: false, gateZero: true },
]) {
	test(`Mac Doc Link ${recovers ? "corrects" : "fails after"} a ${gateZero ? "fresh read" : "brokerage"} refusal on the live claim`, async (t) => {
		const item_id = "72000000-0000-4000-8000-000000000073";
		const source = `knowledge:${item_id}:1`;
		const question = "How do we handle the construction allowance?";
		const answer = {
			kind: "answer",
			text: "Check the signed terms.",
			sources: [],
			proposal: null,
		};
		const refusal = gateZero
			? { error: "follow_up_requires_read" }
			: {
					error: "mandatory_advisory_rules_unread",
					missing_rules: [
						{
							item_id,
							version: 1,
							title: "Example allowance rule",
							concept: "example_allowance",
						},
					],
				};
		const fixed = { ...answer, sources: [source] };
		const sessionId = "946bc5d5-953f-4bc8-8cd7-99e601a0da6b";
		const captured = gateZero ? { nativeSessionId: sessionId } : {};
		const reported = gateZero ? { native_session_id: sessionId } : {};
		const completions: unknown[] = [];
		let polled = false;
		let attempts = 0;
		let read = false;
		const runtime = {
			managedSettings: managedSettingsIn("/example/doc-settings"),
			now: () => 60_000,
			wait: async () => {},
			async fetch(url: string | URL | Request, init?: RequestInit) {
				const request = new Request(url, init);
				const path = new URL(request.url).pathname;
				if (path.endsWith("/claim")) {
					assert.equal(
						request.headers.get("Doc-Link-Prompt-Boundary"),
						docLinkPromptBoundary,
					);
					if (polled) return status(401);
					polled = true;
					const response = claimed(question);
					if (!gateZero) return response;
					return Response.json({
						...z.looseObject({}).parse(await response.json()),
						mode: "fresh",
						working_state: null,
						stale_refs: [],
					});
				}
				if (path.endsWith("/mcp")) {
					assert.equal(request.headers.get("Doc-Claim-Id"), firstClaim);
					const body = z
						.object({ method: z.string(), params: z.unknown().optional() })
						.parse(await request.json());
					if (body.method === "tools/call") {
						assert.deepEqual(body.params, {
							name: "read_knowledge_items",
							arguments: { item_ids: [item_id] },
						});
						read = true;
						return Response.json({
							result: { items: [{ item_id, version: 1, source }] },
						});
					}
					return Response.json({
						id: 1,
						result: { serverInfo: { name: "doctorcre-doc" } },
					});
				}
				assert.ok(path.endsWith("/result"));
				const body = z
					.object({ claim_id: z.string(), kind: z.string() })
					.passthrough()
					.parse(await request.json());
				assert.equal(body.claim_id, firstClaim);
				completions.push(body);
				return body.kind === "answered" && !read
					? Response.json(
							{
								status: 422,
								...(gateZero && attempts === 2
									? { fields: ["visuals.0"] }
									: refusal),
							},
							{ status: 422 },
						)
					: status(204);
			},
		};
		t.mock.method(backends.claude, "signIn", async () => "ready");
		t.mock.method(
			backends.claude,
			"run",
			async (
				...[, , task]: Parameters<typeof backends.claude.run>
			): Promise<LinkOutcome> => {
				if (task.input === '{"readiness":true}')
					return { kind: "answered", answer: { ready: true } };
				assert.equal(await task.beforePrompt?.(), true);
				assert.equal(task.chat?.claimId, firstClaim);
				const input = JSON.parse(task.input);
				if (++attempts === 1) {
					assert.equal(input.correction, undefined);
					if (gateZero) assert.deepEqual(task.nativeSession, { mode: "fresh" });
					return { kind: "answered", answer, ...captured };
				}
				assert.deepEqual(input.correction, { ...refusal, answer });
				if (gateZero) {
					assert.deepEqual(task.nativeSession, {
						mode: "resume",
						id: sessionId,
					});
					assert.deepEqual(Object.keys(input), ["correction"]);
				}
				if (!recovers) return { kind: "answered", answer, ...captured };
				assert.ok(task.chat);
				await runtime.fetch(task.chat.url, {
					method: "POST",
					headers: { "Doc-Claim-Id": task.chat.claimId },
					body: JSON.stringify({
						method: "tools/call",
						params: {
							name: "read_knowledge_items",
							arguments: { item_ids: [item_id] },
						},
					}),
				});
				return { kind: "answered", answer: fixed, ...captured };
			},
		);
		await runDocLink({ engine, claude, credential }, runtime);
		assert.equal(attempts, 2);
		assert.deepEqual(completions, [
			{ claim_id: firstClaim, kind: "started" },
			{ claim_id: firstClaim, kind: "answered", answer, ...reported },
			{
				claim_id: firstClaim,
				kind: "answered",
				answer: recovers ? fixed : answer,
				...reported,
			},
			...(recovers ? [] : [{ claim_id: firstClaim, kind: "failed" }]),
		]);
	});
}
