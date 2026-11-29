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
import { afterEach, beforeEach, mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
	hasManagedPolicy,
	readDocLinkConfig,
	runDocLink,
} from "../scripts/doc-link.ts";
import { backends, type LinkOutcome } from "../scripts/doc-link-backends.ts";
import { docCatalogReport } from "./doc-models.ts";
import { macDocPrompt } from "./doc-prompt.ts";

beforeEach(() => mock.timers.enable({ apis: ["setInterval"] }));
afterEach(() => mock.timers.reset());

const credential = "x".repeat(43);
const engine = "https://engine.example.test";
const claude = fileURLToPath(
	new URL("./fixtures/fake-doc-claude.ts", import.meta.url).href,
);
const codex = fileURLToPath(
	new URL("./fixtures/fake-doc-codex.ts", import.meta.url).href,
);
const firstClaim = "8b97c249-aee2-46a1-9cfb-3c5b9f9d84b6";
const secondClaim = "876f42ed-1b39-4d13-a5c8-af599539907a";
const context = { kind: "deal", id: "c0a0d936-615b-45ec-924c-f61550a68354" };
const history = [
	{ question: "Prior question", answer: { text: "Prior answer" } },
];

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

for (const provider of ["claude", "codex"] as const) {
	test(`${provider} traces deal follow-up, exact reply and filing through MCP`, async (t) => {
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
							next_steps: [{ what: "Confirm the tour", due_on: "2026-12-01" }],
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
					prompt: macDocPrompt,
					allowTools: false,
					chat: {
						url: `http://127.0.0.1:${address.port}/api/engine/doc/mcp`,
						claimId: firstClaim,
						credential,
					},
					beforePrompt: async () => true,
				},
			);
			if (failed) throw failed;
			assert.equal(outcome.kind, "answered");
			assert.equal(cursor, next.reads.length + 1);
		}
	});
}

const shortDraft = {
	key: "draft_length",
	label: "Draft length",
	scope: "personal",
	value: "short",
	value_label: "Short",
};

function claimed(
	question: string,
	claimId = firstClaim,
	until = 120_000,
	options?: {
		run_with?: import("./doc-models.ts").DocChoice;
		preference_details?: object[];
	},
) {
	return Response.json({
		kind: "turn",
		claim_id: claimId,
		claim_until: new Date(until).toISOString(),
		conversation_id: "c687fcb1-1872-4e5c-a2d2-078d1d937188",
		turn: {
			id: "17e83432-f8ab-46d8-b904-339734768ddd",
			question,
			position: 2,
			context,
		},
		history,
		preference_details: [],
		...options,
	});
}

function summaryClaim(subject: string, until = 120_000) {
	return Response.json({
		kind: "email_summary",
		claim_id: firstClaim,
		claim_until: new Date(until).toISOString(),
		activity_id: context.id,
		subject,
		body: "The tour is Thursday.",
	});
}

function splitClaim(body: string) {
	return Response.json({
		kind: "email_split",
		claim_id: firstClaim,
		claim_until: new Date(120_000).toISOString(),
		activity_id: context.id,
		subject: "Thursday",
		body,
	});
}

const status = (code: number) => new Response(null, { status: code });

type Reply = Response | "drop" | { reply: Response; now: number };

function managedSettingsIn(directory: string) {
	return {
		directory,
		preferences: [join(directory, "com.anthropic.claudecode.plist")],
		cache: join(directory, "remote-settings.json"),
	};
}

async function runLink(
	replies: Reply[],
	binary = claude,
	directory?: string,
	backend: "claude" | "codex" = "claude",
	claimMcpAvailable = true,
) {
	let now = 60_000;
	const maxWaits = replies.length;
	let waits = 0;
	const requests: Request[] = [];
	await runDocLink(
		backend === "claude"
			? { engine, claude: binary, credential }
			: { engine, backend, binary, credential },
		{
			...(directory
				? {
						managedSettings: managedSettingsIn(directory),
						managedCodexPolicy: [join(directory, "requirements.toml")],
					}
				: {}),
			now: () => now,
			wait: async () => {
				assert.ok(
					++waits <= maxWaits,
					"Doc link stopped consuming scripted replies",
				);
				now += 2_000;
			},
			async fetch(url, init) {
				const request = new Request(url, init);
				const path = new URL(request.url).pathname;
				if (path.endsWith("/mcp"))
					return claimMcpAvailable
						? Response.json({
								id: 1,
								result: { serverInfo: { name: "doctorcre-doc" } },
							})
						: status(503);
				if (
					path.endsWith("/result") &&
					z
						.object({ kind: z.literal("started") })
						.safeParse(await request.clone().json()).success
				)
					return status(204);
				requests.push(request);
				const reply = replies.shift();
				if (reply === "drop") throw new TypeError("connection dropped");
				if (reply instanceof Response) return reply;
				if (!reply) return status(401);
				now = reply.now;
				return reply.reply;
			},
		},
	);
	assert.equal(replies.length, 0);
	for (const request of requests) {
		assert.equal(request.method, "POST");
		assert.equal(request.headers.get("Authorization"), `Bearer ${credential}`);
		assert.equal(request.headers.get("Doc-Link-Prompt-Boundary"), "3");
		assert.equal(request.headers.get("Cookie"), null);
		assert.equal(request.redirect, "error");
		if (new URL(request.url).pathname.endsWith("/claim"))
			assert.equal(request.headers.get("Doc-Link-Backend"), backend);
	}
	return Promise.all(
		requests.map(async (request) => {
			const body: unknown = request.body ? await request.json() : null;
			const path = new URL(request.url).pathname;
			if (path.endsWith("/claim")) {
				const { providers } = docCatalogReport.parse(body);
				assert.deepEqual(
					providers.map(({ provider }) => provider),
					[backend],
				);
			}
			return {
				path: new URL(request.url).pathname,
				readiness: request.headers.get("Doc-Link-Readiness"),
				mailReadiness:
					JSON.parse(request.headers.get("Doc-Link-Work-Readiness") ?? "null")
						?.mail ?? null,
				work: request.headers.get("Doc-Link-Work"),
				body: path.endsWith("/claim") ? null : body,
			};
		}),
	);
}

const link = (...replies: Reply[]) => runLink(replies);

const poll = (
	readiness: string | null,
	mailReadiness: string | null = readiness,
) => ({
	path: "/api/engine/doc/link/claim",
	readiness,
	mailReadiness,
	work:
		mailReadiness === "ready" ? "judgment, email_split, introduction" : null,
	body: null,
});
const result = (body: unknown) => ({
	path: "/api/engine/doc/link/result",
	readiness: null,
	mailReadiness: null,
	work: null,
	body,
});
const answered = (claimId: string) =>
	result({
		claim_id: claimId,
		kind: "answered",
		answer: {
			kind: "answer",
			text: "The requested record is open.",
			sources: ["deal:example"],
			proposal: null,
		},
	});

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
	const [claim, completion, next] = await runLink(
		[
			claimed("Inspect", firstClaim, 120_000, {
				preference_details: [shortDraft],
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
		"mcp__doc__find,mcp__doc__read,mcp__doc__mail_priorities,mcp__doc__read_mail,mcp__doc__read_playbook,mcp__doc__read_guidance,mcp__doc__propose_save,mcp__doc__validate_answer",
		"--system-prompt",
		"<fixed prompt>",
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
		turn: { question: "Inspect", context },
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
		"judgment, email_split, introduction",
	);
	assert.equal(requests[1]?.headers.get("Doc-Link-Work"), null);
	assert.equal(errors.mock.calls.length, 1);
	assert.match(
		String(errors.mock.calls[0]?.arguments[0]),
		/managed Claude Code settings/i,
	);
});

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

const judgment = (outcome: object) =>
	result({ claim_id: firstClaim, kind: "judgment", outcome });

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

for (const backend of ["claude", "codex"] as const) {
	test(`${backend} completes every job kind and keeps engine result validation`, async (t) => {
		await using directory = await mkdtempDisposable(
			join(process.cwd(), ".scratch."),
		);
		const binary = join(
			directory.path,
			backend === "codex" ? "partner-config" : "claude.ts",
		);
		if (backend === "codex") {
			await symlink(codex, binary);
			await writeFile(
				join(directory.path, "config.toml"),
				'sandbox_mode = "danger-full-access"\n[features]\nshell_tool = true\n',
			);
			const previous = process.env.CODEX_HOME;
			process.env.CODEX_HOME = directory.path;
			t.after(() => {
				if (previous === undefined) delete process.env.CODEX_HOME;
				else process.env.CODEX_HOME = previous;
			});
		} else {
			await copyFile(claude, binary);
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
				result: { facts: [{ destination, text: mail.body, quote: mail.body }] },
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

test("Codex never submits a partial turn as an answer", async () => {
	assert.deepEqual(
		await runLink(
			[claimed("Interrupted"), status(204)],
			codex,
			undefined,
			"codex",
		),
		[
			poll("ready"),
			result({ claim_id: firstClaim, kind: "failed" }),
			poll("ready"),
		],
	);
});

for (const [question, kind] of [
	["Expired sign-in", "signed_out"],
	["Plan limit", "plan_limited"],
] as const) {
	test(`Codex releases work after ${kind}`, async () => {
		assert.deepEqual(
			await runLink(
				[claimed(question), status(204)],
				codex,
				undefined,
				"codex",
			),
			[
				poll("ready"),
				result({ claim_id: firstClaim, kind }),
				poll(kind, "ready"),
			],
		);
	});
}

for (const variant of ["signed-out", "api-key", "business", "unsupported"]) {
	test(`Codex cannot claim work with ${variant}`, async () => {
		await using directory = await mkdtempDisposable(
			join(process.cwd(), ".scratch."),
		);
		const binary = join(directory.path, variant);
		await symlink(codex, binary);
		const requests: Request[] = [];
		const paused = Symbol("polling paused");
		const expectedReadiness = variant === "unsupported" ? null : "signed_out";
		await assert.rejects(
			runDocLink(
				{ backend: "codex", binary, engine, credential },
				{
					now: () => 60_000,
					wait: async () => {
						throw paused;
					},
					fetch: async (url, init) => {
						requests.push(new Request(url, init));
						return status(204);
					},
				},
			),
			(error) => error === paused,
		);
		assert.equal(
			requests.some((request) => request.headers.has("Doc-Link-Work")),
			false,
		);
		assert.deepEqual(
			requests.map((request) => request.headers.get("Doc-Link-Readiness")),
			[expectedReadiness],
		);
	});
}

for (const [variant, chat, mail] of [
	["chat-probe-fails", null, "ready"],
	["mail-probe-fails", "ready", null],
	["malformed-config", null, null],
] as const) {
	test(`Codex reports each work kind when ${variant}`, async (t) => {
		await using directory = await mkdtempDisposable(
			join(process.cwd(), ".scratch."),
		);
		const binary = join(directory.path, variant);
		await symlink(codex, binary);
		const errors = t.mock.method(console, "error", () => {});
		if (variant === "malformed-config") {
			await writeFile(join(directory.path, "config.toml"), "[features\n");
			const previous = process.env.CODEX_HOME;
			process.env.CODEX_HOME = directory.path;
			t.after(() => {
				if (previous === undefined) delete process.env.CODEX_HOME;
				else process.env.CODEX_HOME = previous;
			});
		}
		const requests = await runLink([status(401)], binary, undefined, "codex");
		assert.deepEqual(requests, [poll(chat, mail)]);
		const reason =
			"Codex could not check your settings. Fix or reset them, then rerun setup.";
		assert.deepEqual(
			errors.mock.calls.map((call) => String(call.arguments[0])).sort(),
			[
				...(chat ? [] : [`Doc chat: ${reason}`]),
				...(mail ? [] : [`Doc mail: ${reason}`]),
			],
		);
	});
}

for (const [variant, claim, expected] of [
	["doc-mcp-offline", null, [poll(null, "ready")]],
	[
		"doc-mcp-drops",
		claimed("Question"),
		[
			poll("ready"),
			result({ claim_id: firstClaim, kind: "startup_failed" }),
			poll(null, "ready"),
		],
	],
	[
		"mail-startup-fails",
		summaryClaim("Tour"),
		[poll("ready"), judgment({ kind: "startup_failed" }), poll("ready", null)],
	],
] as const) {
	test(`Codex leaves the other kind ready when ${variant}`, async (t) => {
		await using directory = await mkdtempDisposable(
			join(process.cwd(), ".scratch."),
		);
		const binary = join(directory.path, variant);
		await symlink(codex, binary);
		const errors = t.mock.method(console, "error", () => {});
		const replies = claim ? [claim, status(204), status(401)] : [status(401)];
		assert.deepEqual(
			await runLink(
				replies,
				binary,
				undefined,
				"codex",
				variant !== "doc-mcp-drops",
			),
			expected,
		);
		assert.equal(errors.mock.calls.length, 1);
		assert.match(
			String(errors.mock.calls[0]?.arguments[0]),
			variant === "mail-startup-fails"
				? /^Doc mail: .*settings/
				: /^Doc chat: .*engine connection/,
		);
	});
}

for (const disconnectsAfterPrompt of [false, true]) {
	test(`Claude preserves the execution boundary when Doc MCP disconnects ${disconnectsAfterPrompt ? "after" : "before"} the prompt`, async (t) => {
		await using directory = await mkdtempDisposable(
			join(process.cwd(), ".scratch."),
		);
		const binary = join(directory.path, "claude.ts");
		const action = join(directory.path, "action.log");
		await copyFile(claude, binary);
		await writeFile(
			join(directory.path, "user-settings.json"),
			JSON.stringify({
				fixtureAction: true,
				fixtureDisconnected: !disconnectsAfterPrompt,
				fixtureDisconnectsAfterPrompt: disconnectsAfterPrompt,
			}),
		);
		t.mock.method(console, "error", () => {});
		assert.deepEqual(
			await runLink([claimed("Question"), status(204), status(401)], binary),
			[
				poll("ready"),
				disconnectsAfterPrompt
					? answered(firstClaim)
					: result({ claim_id: firstClaim, kind: "startup_failed" }),
				poll(null, "ready"),
			],
		);
		assert.equal(
			await readFile(action, "utf8").catch(() => ""),
			disconnectsAfterPrompt ? "ran\n" : "",
		);
	});
}

test("Codex treats startup failure after prompt release as a terminal result", async (t) => {
	await using directory = await mkdtempDisposable(
		join(process.cwd(), ".scratch."),
	);
	const binary = join(directory.path, "doc-mcp-drops");
	await symlink(codex, binary);
	t.mock.method(console, "error", () => {});
	assert.deepEqual(
		await runLink(
			[claimed("Question"), status(204), status(401)],
			binary,
			undefined,
			"codex",
		),
		[
			poll("ready"),
			result({ claim_id: firstClaim, kind: "failed" }),
			poll(null, "ready"),
		],
	);
});

test("Codex config needs an absolute binary path", async () => {
	await using directory = await mkdtempDisposable(
		join(process.cwd(), ".scratch."),
	);
	const path = join(directory.path, "config.json");
	const config = { engine, credential, backend: "codex", binary: codex };
	await writeFile(path, JSON.stringify(config), { mode: 0o600 });
	assert.deepEqual(await readDocLinkConfig(path), config);
	await writeFile(path, JSON.stringify({ ...config, binary: "codex" }));
	await assert.rejects(
		readDocLinkConfig(path),
		/could not read its configuration/,
	);
});

test("Doc reports both model catalogs and runs chat with the claimed provider and effort", async () => {
	const runWith = {
		provider: "codex",
		model: "example-codex",
		effort: "high",
	} as const;
	let polls = 0;
	let credited: unknown;
	await runDocLink(
		{
			engine,
			credential,
			default_backend: "claude",
			backends: [
				{ backend: "codex", binary: codex },
				{ backend: "claude", binary: claude },
			],
		},
		{
			now: () => 60_000,
			wait: async () => {},
			async fetch(url, init) {
				const request = new Request(url, init);
				const path = new URL(request.url).pathname;
				if (path.endsWith("/mcp"))
					return Response.json({
						id: 1,
						result: { serverInfo: { name: "doctorcre-doc" } },
					});
				const body: unknown = await request.json();
				if (path.endsWith("/result")) {
					const data = z
						.object({ kind: z.string(), provider: z.string().optional() })
						.parse(body);
					if (data.kind === "answered") credited = data.provider;
					return status(204);
				}
				if (polls++) return status(401);
				assert.equal(request.headers.get("Doc-Link-Backend"), "claude");
				const { providers } = docCatalogReport.parse(body);
				assert.deepEqual(providers, [
					{
						provider: "codex",
						readiness: "ready",
						mail_readiness: null,
						resets_at: null,
						models: [
							{
								id: "example-codex",
								label: "Example Codex",
								efforts: ["high"],
							},
						],
					},
					{
						provider: "claude",
						readiness: "ready",
						mail_readiness: "ready",
						resets_at: null,
						models: [
							{
								id: "example-claude",
								label: "Example Claude",
								efforts: ["medium"],
							},
						],
					},
				]);
				return claimed("Use chosen model", firstClaim, 120_000, {
					run_with: runWith,
					preference_details: [
						{
							key: "deal_comparison_format",
							label: "Deal comparison format",
							scope: "team",
							value: "one_section_per_deal",
							value_label: "One section per deal",
						},
					],
				});
			},
		},
	);
	assert.equal(polls, 2);
	assert.equal(credited, "codex");
});

for (const [backend, policy] of [
	["claude", "managed-settings.json"],
	["codex", "requirements.toml"],
] as const) {
	test(`Doc leaves both ${backend} queues available for backup when isolation is unavailable`, async (t) => {
		await using directory = await mkdtempDisposable(
			join(process.cwd(), ".scratch."),
		);
		await writeFile(join(directory.path, policy), "{}");
		t.mock.method(console, "error", () => {});
		const requests = await runLink(
			[status(204)],
			backend === "codex" ? codex : claude,
			directory.path,
			backend,
		);
		assert.deepEqual(requests, [poll(null, null), poll(null, null)]);
	});
}

test("Codex pauses when its isolation catalog is missing or altered", async () => {
	await using directory = await mkdtempDisposable(
		join(process.cwd(), ".scratch."),
	);
	const catalog = join(directory.path, "catalog.json");
	for (const invalid of [undefined, "{", '{"models":[]}']) {
		if (invalid !== undefined) await writeFile(catalog, invalid);
		const paused = Symbol("polling paused");
		const work: (string | null)[] = [];
		await assert.rejects(
			runDocLink(
				{ backend: "codex", binary: codex, engine, credential },
				{
					codexCatalog: catalog,
					fetch: async (_url, init) => {
						work.push(new Headers(init?.headers).get("Doc-Link-Work"));
						return status(204);
					},
					now: () => 60_000,
					wait: async () => {
						throw paused;
					},
				},
			),
			(error) => error === paused,
		);
		assert.deepEqual(work, [null]);
	}
});

for (const [question, reset] of [
	["Plan limit with reset", Date.UTC(1970, 0, 2, 16, 40)],
	["Plan limit", 360_000],
] as const) {
	test(`Codex waits to reclaim work after ${question}`, async () => {
		assert.deepEqual(
			await runLink(
				[
					claimed(question),
					status(204),
					{ reply: status(204), now: reset - 60_000 },
					{ reply: status(204), now: reset },
					status(204),
				],
				codex,
				undefined,
				"codex",
			),
			[
				poll("ready"),
				result({ claim_id: firstClaim, kind: "plan_limited" }),
				poll("plan_limited", "ready"),
				poll("plan_limited", "ready"),
				poll("ready"),
				poll("ready"),
			],
		);
	});
}

for (const backend of ["claude", "codex"] as const) {
	test(`${backend} cannot dispatch an unsupported native write`, async () => {
		await using directory = await mkdtempDisposable(
			join(process.cwd(), ".scratch."),
		);
		const binary = join(directory.path, "runner.ts");
		await copyFile(backend === "claude" ? claude : codex, binary);
		const requests = await runLink(
			[claimed("Write synthetic marker"), status(204)],
			binary,
			join(directory.path, "managed"),
			backend,
		);
		assert.deepEqual(requests, [
			poll("ready"),
			answered(firstClaim),
			poll("ready"),
		]);
		await assert.rejects(readFile(join(directory.path, "unsupported.log")), {
			code: "ENOENT",
		});
	});
}
