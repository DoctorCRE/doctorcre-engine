#!/usr/bin/env node
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { URL } from "node:url";

export async function fixtureWorkflow(turn?: {
	question: string;
	context?: unknown;
}) {
	if (!turn?.context) return;
	const { z } = await import("zod");
	const target = z.object({ id: z.uuid() });
	const workflowContext = z.union([
		target.extend({
			kind: z.literal("deal"),
			workflow: z.literal("deal_follow_up"),
		}),
		target.extend({
			kind: z.literal("email"),
			workflow: z.literal("email_reply"),
		}),
		target.extend({
			kind: z.literal("email"),
			workflow: z.literal("email_filing"),
			proposal_id: z.uuid(),
		}),
		target.extend({
			kind: z.literal("reply_draft"),
			version: z.number().int().positive(),
		}),
	]);
	const recordContext = target.extend({ kind: z.enum(["deal", "email"]) });
	const bound = workflowContext.safeParse(turn.context);
	if (bound.success) {
		const comparison = /^Compare fixture follow-up ([1-6])$/.exec(
			turn.question,
		);
		return bound.data.kind === "deal" && comparison
			? { ...bound.data, comparison: Number(comparison[1]) }
			: bound.data;
	}
	const picked = recordContext.safeParse(turn.context).data;
	if (!picked) return;
	if (
		picked.kind === "deal" &&
		turn.question.startsWith("Prepare a reply to the November 28 email")
	)
		return {
			...picked,
			kind: "deal" as const,
			workflow: "email_reply" as const,
		};
	if (
		picked.kind === "email" &&
		/^(Show the filing status|Open the filing decision)/.test(turn.question)
	)
		return {
			...picked,
			kind: "email" as const,
			workflow: "email_filing" as const,
			proposal_id: undefined,
		};
}
async function workflowTool(endpoint: string, claim: string) {
	const url = new URL(endpoint);
	assert.equal(url.hostname, "127.0.0.1");
	assert.equal(url.pathname, "/api/engine/doc/mcp");
	assert.match(claim, /^[a-f0-9-]{36}$/);
	const credential = process.env.DOC_LINK_CREDENTIAL;
	assert.match(credential ?? "", /^[A-Za-z0-9_-]{43}$/);
	const tls = url.protocol === "https:";
	assert.ok(tls || url.protocol === "http:");
	const { request } = await (tls ? import("node:https") : import("node:http"));
	const ca =
		tls && readFileSync(join(dirname(process.argv[1] ?? "."), "engine-ca.pem"));
	const { z } = await import("zod");
	const envelope = z.object({
		result: z.object({
			isError: z.literal(false).optional(),
			content: z.array(z.object({ text: z.string() })).min(1),
		}),
	});
	return async (name: string, args: object): Promise<unknown> => {
		const body = JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name, arguments: args },
		});
		const payload: unknown = await new Promise((resolve, reject) => {
			const call = request(
				url,
				{
					method: "POST",
					...(ca && { ca }),
					headers: {
						Authorization: `Bearer ${credential}`,
						"Doc-Claim-Id": claim,
						"Content-Type": "application/json",
						"Content-Length": Buffer.byteLength(body),
						Accept: "application/json, text/event-stream",
					},
				},
				async (response) => {
					try {
						assert.equal(response.statusCode, 200, name);
						response.setEncoding("utf8");
						let text = "";
						for await (const chunk of response) text += chunk;
						resolve(JSON.parse(text));
					} catch (error) {
						reject(error);
					}
				},
			);
			call.on("error", reject);
			call.end(body);
		});
		const [result] = envelope.parse(payload).result.content;
		assert.ok(result, name);
		return JSON.parse(result.text);
	};
}

export async function answerContinuity(
	fixture: {
		dealName: string;
		itemId: string;
		text: string;
		refuse?: "first" | "always";
	},
	isCorrection: boolean,
	endpoint: string,
	claim: string,
) {
	const candidate = { kind: "answer", text: fixture.text, sources: [] };
	if (
		fixture.refuse === "always" ||
		(fixture.refuse === "first" && !isCorrection)
	)
		return candidate;
	const tool = await workflowTool(endpoint, claim);
	const { z } = await import("zod");
	const source = z.object({ source: z.string() });
	const [deal] = z
		.array(source.extend({ ref: z.object({ id: z.uuid() }) }))
		.parse(await tool("find", { query: fixture.dealName, kind: "deal" }));
	assert.ok(deal);
	assert.ok(await tool("read", { source: deal.source }));
	const { items } = z
		.object({ items: z.array(z.object({ evidence: source })) })
		.parse(
			await tool("read_knowledge_items", {
				item_ids: [fixture.itemId],
				deal_id: deal.ref.id,
			}),
		);
	assert.equal(items.length, 1);
	return {
		...candidate,
		sources: [deal.source, ...items.map((item) => item.evidence.source)],
	};
}

async function answerFollowUpPair(
	tool: Awaited<ReturnType<typeof workflowTool>>,
	id: string,
	comparison: number,
) {
	const { z } = await import("zod");
	const source = z.object({ source: z.string() });
	const finish = (kind: string, text: string, sources: unknown[]) =>
		tool("validate_answer", { kind, text, sources, proposal: null });
	const matches = z
		.array(
			source.extend({
				phase: z.string().optional(),
				owner: z.string().optional(),
			}),
		)
		.parse(
			await tool("find", {
				kind: "deal",
				query: comparison === 4 ? "Example matching deals" : id,
			}),
		);
	if (comparison === 4) {
		assert.equal(matches.length, 2);
		return finish(
			"clarification",
			matches.map(({ phase, owner }) => `${phase} · ${owner}`).join("; ") +
				". Which deal?",
			matches.map(({ source }) => source),
		);
	}
	const match = matches[0];
	assert.ok(match);
	const facts = z
		.object({
			client: z
				.object({ label: z.string().optional(), name: z.string().optional() })
				.nullable(),
			listing_agents: z.array(
				z.object({ label: z.string().optional(), name: z.string().optional() }),
			),
			next_steps: z.array(z.object({ what: z.string(), due_on: z.string() })),
			activity: z.array(z.object({ summary: z.string() })),
			path_evidence: z.array(z.unknown()).optional(),
		})
		.parse(
			await tool("read", {
				source: match.source,
				paths: [
					"deal_client",
					"deal_listing_agents",
					"deal_open_steps",
					"deal_recent_activity",
				],
			}),
		);
	const sources: unknown[] = [match.source, ...(facts.path_evidence ?? [])];
	if (comparison === 6) {
		assert.equal(
			await tool("read_mail", {
				activity_id: "72000000-0000-4000-8000-000000000063",
			}),
			null,
		);
		return finish(
			"clarification",
			"Open an accessible email review to use it for this reply.",
			sources,
		);
	}
	if (comparison === 5) {
		const guidance = z
			.object({
				guidance: z.array(z.object({ notes: z.string(), evidence: source })),
			})
			.parse(
				await tool("read_guidance", { topic: "deal_follow_up", deal_id: id }),
			);
		assert.equal(guidance.guidance.length, 1);
		return finish(
			"answer",
			[
				...facts.activity.map(({ summary }) => summary),
				...guidance.guidance.map(({ notes }) => notes),
			].join(" "),
			[...sources, ...guidance.guidance.map(({ evidence }) => evidence.source)],
		);
	}
	const agents = facts.listing_agents.map(({ name, label }) => label ?? name);
	const text = [
		facts.client?.label ?? facts.client?.name,
		agents.length ? agents.join(", ") : "Listing agent unknown",
		...facts.next_steps.map(({ what, due_on }) => `${what} by ${due_on}`),
		...(agents.length !== 1 ? ["Which listing agent?"] : []),
	]
		.filter(Boolean)
		.join(". ");
	return finish(
		agents.length === 1 ? "answer" : "clarification",
		text,
		sources,
	);
}

export async function answerWorkflow(
	turn: NonNullable<Awaited<ReturnType<typeof fixtureWorkflow>>>,
	url: string,
	claim: string,
) {
	const tool = await workflowTool(url, claim);
	if ("comparison" in turn && turn.comparison)
		return answerFollowUpPair(tool, turn.id, turn.comparison);
	const { z } = await import("zod");
	const source = z.object({ source: z.string() });
	const evidence = z.object({ evidence: source });
	const sources: string[] = [];
	const knowledge = async (
		topic: string,
		deal_id?: string,
		withGuidance = true,
	) => {
		const filters = { topic, ...(deal_id && { deal_id }) };
		const playbook = z
			.object({
				workflow: evidence.nullish(),
				playbooks: z.array(z.object({ playbook: evidence.optional() })),
			})
			.parse(await tool("read_playbook", filters));
		const primary = playbook.playbooks[0]?.playbook ?? playbook.workflow;
		if (primary) sources.push(primary.evidence.source);
		if (!withGuidance) return;
		const guidance = z
			.object({
				guidance: z.array(evidence).optional(),
				status: z.string().optional(),
			})
			.parse(await tool("read_guidance", filters));
		sources.push(
			...(guidance.guidance ?? []).map(({ evidence }) => evidence.source),
		);
		return guidance.status === "unavailable";
	};
	let text: string;
	let proposal: unknown;
	if (turn.kind === "reply_draft") {
		const draft = source
			.extend({
				version: z.literal(turn.version),
				email: z.object({ body: z.string() }),
			})
			.parse(await tool("read", { source: `reply_draft:${turn.id}` }));
		sources.push(draft.source);
		await knowledge("email_reply", undefined, false);
		proposal = await tool("propose_save", {
			kind: "reply_revision",
			source: draft.source,
			body: "Does Thursday at 2 p.m. Central still work?",
		});
		text = "I prepared a revision to the pending reply.";
	} else if (turn.workflow === "deal_follow_up") {
		const [match] = z
			.array(source)
			.parse(await tool("find", { kind: "deal", query: turn.id }));
		assert.ok(match);
		const facts = z
			.object({
				name: z.string(),
				phase: z.string().nullable(),
				owner: z.string(),
				next_steps: z.array(
					z.object({ what: z.string(), due_on: z.string().nullable() }),
				),
				activity: z.array(
					z.object({ summary: z.string(), happened_at: z.string() }),
				),
			})
			.parse(await tool("read", { source: match.source }));
		sources.push(match.source);
		const unavailable = await knowledge(turn.workflow, turn.id);
		text = [
			`${facts.name} is in ${facts.phase ?? "an unrecorded phase"} and ${facts.owner} owns it.`,
			...facts.activity.map(
				({ summary, happened_at }) =>
					`${happened_at.slice(0, 10)} · ${summary}`,
			),
			...facts.next_steps.map(({ what, due_on }) =>
				due_on ? `${what} by ${due_on}.` : what,
			),
			...(unavailable ? ["Optional guidance was unavailable."] : []),
		].join(" ");
	} else if (turn.workflow === "email_reply") {
		const priorities = await tool("mail_priorities", {});
		let activityId = turn.id;
		if (turn.kind === "deal") {
			const matches = z
				.array(
					z.object({
						ref: z.object({ id: z.uuid() }),
						subject: z.string(),
						happened_at: z.string(),
					}),
				)
				.parse(priorities)
				.filter(
					({ subject, happened_at }) =>
						subject === "Tour time for Brindlewick" &&
						happened_at === "2026-11-28T15:10:00.000Z",
				);
			const [match] = matches;
			assert.ok(match && matches.length === 1);
			activityId = match.ref.id;
		}
		const mail = source
			.extend({ subject: z.string(), deal_id: z.uuid().nullable() })
			.parse(await tool("read_mail", { activity_id: activityId }));
		sources.push(mail.source);
		await knowledge(
			turn.workflow,
			mail.deal_id ?? (turn.kind === "deal" ? turn.id : undefined),
		);
		proposal = await tool("propose_save", {
			kind: "reply_draft",
			source: mail.source,
			subject: `Re: ${mail.subject}`,
			body: "Thanks. Thursday at 2 p.m. Central works for the tour.",
			basis: {
				reason: "The message asks to schedule a tour.",
				evidence: [{ kind: "email", id: activityId }],
			},
		});
		text = "I prepared a reply to the selected email.";
	} else {
		const { id: activity_id, workflow, proposal_id } = turn;
		if (!proposal_id) await knowledge(workflow, undefined, false);
		const filing = {
			activity_id,
			workflow,
			...(proposal_id && { proposal_id }),
		};
		const result = z
			.object({
				subject: z.string(),
				happened_at: z.string(),
				status: z.string(),
				reviews: z.array(
					source.extend({
						proposal_id: z.uuid(),
						deal_id: z.uuid().nullable(),
					}),
				),
			})
			.parse(await tool("read_mail", filing));
		assert.ok(result.reviews.length <= 1);
		const [review] = result.reviews;
		if (proposal_id) {
			assert.equal(review?.proposal_id, proposal_id);
			await knowledge(workflow);
		}
		if (review) {
			sources.push(review.source);
			const preview = review.deal_id
				? z
						.object({
							activity_id: z.literal(activity_id),
							proposal_id: z.literal(review.proposal_id),
							deal_id: z.literal(review.deal_id),
							evidence: z.string(),
							reason_required: z.boolean(),
							hint: z.string().nullable(),
						})
						.parse(
							await tool("read_mail", {
								...filing,
								proposal_id: review.proposal_id,
								deal_id: review.deal_id,
							}),
						)
				: null;
			text = [
				"Open the exact filing review in Home to decide.",
				preview?.evidence,
				preview?.hint,
			]
				.filter(Boolean)
				.join(" ");
		} else {
			text = `${result.subject} arrived on ${result.happened_at.slice(0, 10)}. Filing status: ${result.status}.`;
		}
	}
	return tool("validate_answer", {
		kind: "answer",
		text,
		sources,
		...(proposal !== undefined && { proposal }),
	});
}

const [command, ...args] = process.argv.slice(2);
const emit = (event: unknown) =>
	process.stdout.write(`${JSON.stringify(event)}\n`);
const variant = basename(process.argv[1] ?? "");

async function serveChat(mcp: string) {
	const scriptDir = dirname(process.argv[1] ?? "");
	const home = existsSync(join(scriptDir, "user-settings.json"))
		? scriptDir
		: (process.env.CODEX_HOME ?? "");
	const settingsFile = join(home, "user-settings.json");
	const settings = existsSync(settingsFile)
		? JSON.parse(readFileSync(settingsFile, "utf8"))
		: {};
	function trace(entry: object) {
		if (settings.fixtureTrace)
			appendFileSync(join(home, "trace.jsonl"), `${JSON.stringify(entry)}\n`);
	}
	const isolated = args.includes("--strict-config");
	const expectedCwd = isolated ? "/" : homedir();
	const expectedSandbox = isolated ? "read-only" : "danger-full-access";
	assert.equal(process.cwd(), expectedCwd);
	assert.ok(
		args.some(
			(arg, index) =>
				arg === "-c" &&
				args[index + 1] === `sandbox_mode=${JSON.stringify(expectedSandbox)}`,
		),
	);
	assert.equal(args[args.indexOf("--listen") + 1], "stdio://");
	assert.ok(
		["--ephemeral", "--sandbox", "--cd"].every((flag) => !args.includes(flag)),
	);
	if (!isolated) {
		assert.ok(!args.includes("--disable"));
		assert.ok(!args.some((arg) => arg.startsWith("model_catalog_json=")));
	}
	assert.equal(
		process.env.CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED,
		"1",
	);
	assert.equal(process.env.OPENAI_API_KEY, undefined);
	assert.match(process.env.DOC_LINK_CREDENTIAL ?? "", /^[A-Za-z0-9_-]{43}$/);
	assert.match(
		mcp,
		/required=true, bearer_token_env_var="DOC_LINK_CREDENTIAL"/,
	);
	const claim = mcp.match(/"Doc-Claim-Id"="([a-f0-9-]{36})"/)?.[1];
	assert.ok(claim);

	let sessionId: string | undefined;
	let initialized = false;
	for await (const line of createInterface({ input: process.stdin })) {
		const { id, method, params } = JSON.parse(line);
		if (method === "initialize") {
			emit({ id, result: {} });
		} else if (method === "initialized") {
			initialized = true;
		} else if (
			["thread/start", "thread/resume", "thread/fork"].includes(method)
		) {
			assert.ok(initialized);
			assert.equal(params.cwd, expectedCwd);
			assert.equal(params.sandbox, expectedSandbox);
			assert.equal(params.approvalPolicy, "never");
			assert.equal(params.modelProvider, "openai");
			assert.equal(
				params.excludeTurns,
				method === "thread/start" ? undefined : true,
			);
			sessionId = method === "thread/resume" ? params.threadId : randomUUID();
			trace({
				args: [command, ...args],
				cwd: process.cwd(),
				codexHome: process.env.CODEX_HOME,
				sessionId,
				method,
				params,
			});
			if (params.threadId && settings.fixtureMissingSession) {
				emit({
					id,
					error: {
						code: -32600,
						message: `no rollout found for thread id ${params.threadId}`,
					},
				});
				continue;
			}
			if (!params.threadId && settings.fixtureColdStartupFails) process.exit(1);
			const thread = {
				id: settings.fixtureUnexpectedSession ?? sessionId,
				ephemeral: params.ephemeral ?? false,
			};
			emit({
				id,
				result: {
					thread,
					cwd: expectedCwd,
					approvalPolicy: "never",
					modelProvider: "openai",
					instructionSources: isolated
						? []
						: [join(homedir(), ".codex", "AGENTS.md")],
					sandbox: isolated
						? { type: "readOnly", networkAccess: false }
						: { type: "dangerFullAccess" },
				},
			});
			emit({ method: "thread/started", params: { thread } });
		} else {
			assert.equal(method, "turn/start");
			assert.ok(sessionId);
			assert.equal(params.threadId, sessionId);
			assert.deepEqual(params.input, [
				{ type: "text", text: params.input[0].text, text_elements: [] },
			]);
			const input = JSON.parse(params.input[0].text);
			trace({ input });
			const endpoint = mcp.match(/url="([^"]+)"/)?.[1];
			if (settings.fixturePostReleaseFailure) {
				if (settings.fixtureToolBeforeCrash && endpoint) {
					const tool = await workflowTool(endpoint, claim);
					await tool("find", {
						kind: "deal",
						query: settings.fixtureContinuity.dealName,
					});
				}
				process.exit(1);
			}
			const workflow =
				!settings.fixtureContinuity &&
				endpoint &&
				new URL(endpoint).hostname === "127.0.0.1" &&
				(await fixtureWorkflow(input.turn));
			const answer =
				settings.fixtureContinuity && endpoint
					? await answerContinuity(
							settings.fixtureContinuity,
							Boolean(input.correction),
							endpoint,
							claim,
						)
					: workflow && endpoint
						? await answerWorkflow(workflow, endpoint, claim)
						: {
								kind: "answer",
								text: "The requested record is open.",
								sources: ["deal:example"],
								proposal: null,
							};
			const turnId = "synthetic-turn";
			emit({ id, result: { turn: { id: turnId } } });
			emit({
				method: "item/completed",
				params: {
					threadId: sessionId,
					turnId,
					item: {
						type: "agentMessage",
						text: settings.fixtureReply
							? input.correction
								? settings.fixtureCorrectionReply
								: settings.fixtureReply
							: JSON.stringify(answer),
					},
				},
			});
			emit({
				method: "item/completed",
				params: {
					threadId: "foreign",
					turnId,
					item: { type: "agentMessage", text: '{"text":"Wrong thread"}' },
				},
			});
			emit({
				method: "turn/completed",
				params: {
					threadId: sessionId,
					turn: {
						id: turnId,
						status:
							input.turn?.question === "Interrupted"
								? "interrupted"
								: "completed",
					},
				},
			});
		}
	}
}

if (import.meta.main && command === "--version") {
	console.log(
		variant === "unsupported" ? "codex-cli 0.171.0" : "codex-cli 0.172.0",
	);
} else if (import.meta.main && command === "login") {
	assert.equal(args[0], "status");
	assert.equal(process.env.DOC_LINK_CREDENTIAL, undefined);
	assert.equal(process.env.OPENAI_API_KEY, undefined);
	if (variant === "malformed-config") {
		assert.equal(
			readFileSync(join(process.env.CODEX_HOME ?? "", "config.toml"), "utf8"),
			"[features\n",
		);
		process.exit(1);
	}
	console.error(
		variant === "signed-out"
			? "Not logged in"
			: variant === "api-key"
				? "API key configured"
				: "Logged in using ChatGPT",
	);
	process.exitCode = variant === "signed-out" ? 1 : 0;
} else if (import.meta.main && command === "app-server") {
	const mcp = args.find((arg) => arg.startsWith("mcp_servers.doc="));
	if (mcp) {
		await serveChat(mcp);
		process.exit(0);
	}
	assert.equal(process.env.DOC_LINK_CREDENTIAL, undefined);
	for await (const line of createInterface({ input: process.stdin })) {
		const request = JSON.parse(line);
		if (request.method === "initialize") emit({ id: 1, result: {} });
		if (request.method === "model/list") {
			emit({
				id: 2,
				result: {
					data: [
						{
							model: "example-codex",
							displayName: "Example Codex",
							supportedReasoningEfforts: [{ reasoningEffort: "high" }],
						},
					],
				},
			});
			break;
		}
		if (request.method === "account/read") {
			emit({
				id: 2,
				result: {
					requiresOpenaiAuth: true,
					account: {
						type: "chatgpt",
						planType: variant === "business" ? "business" : "plus",
					},
				},
			});
			break;
		}
	}
} else if (import.meta.main) {
	assert.equal(command, "exec");
	const input = JSON.parse(readFileSync(0, "utf8"));
	const probe = input.readiness === true;
	const chat = probe ? process.cwd() !== "/" : Boolean(input.turn);
	if (input.turn?.question === "Use chosen model") {
		assert.equal(args[args.indexOf("--model") + 1], "example-codex");
		assert.ok(args.includes('model_reasoning_effort="high"'));
		assert.deepEqual(input.preferences, [
			{
				key: "deal_comparison_format",
				label: "Deal comparison format",
				scope: "team",
				value: "one_section_per_deal",
				value_label: "One section per deal",
			},
		]);
	}
	const prompt =
		args.find((arg) => arg.startsWith("developer_instructions=")) ?? "";
	assert.ok(args.includes("--ephemeral"));
	assert.ok(args.includes("--json"));
	assert.equal(process.env.OPENAI_API_KEY, undefined);
	assert.equal(args.at(-1), "-");

	const isolated = args.includes("--strict-config");
	const disabled = args.flatMap((arg, index) =>
		arg === "--disable" ? [args[index + 1]] : [],
	);
	if (
		(input.turn?.question ?? input.subject) === "Write synthetic marker" &&
		!disabled.includes("shell_tool")
	)
		appendFileSync(join(import.meta.dirname, "unsupported.log"), "ran\n");
	if (!chat || isolated) {
		assert.ok(isolated, "Unattended Codex runs must stay isolated");
		if (!chat) assert.equal(process.cwd(), "/");
		const isolationFlags = [
			"--ignore-user-config",
			"--ignore-rules",
			"read-only",
			"project_doc_max_bytes=0",
		];
		for (const flag of isolationFlags) assert.ok(args.includes(flag), flag);
		assert.equal(args[args.indexOf("--sandbox") + 1], "read-only");
		for (const feature of ["shell_tool", "apps", "plugins", "hooks"])
			assert.ok(disabled.includes(feature), feature);
	} else {
		assert.equal(process.cwd(), homedir());
		assert.ok(!args.includes("--ignore-user-config"));
		assert.ok(!args.includes("--ignore-rules"));
		assert.ok(!args.includes("project_doc_max_bytes=0"));
		assert.equal(args[args.indexOf("--sandbox") + 1], "danger-full-access");
		assert.deepEqual(disabled, []);
		assert.ok(!args.some((arg) => arg.startsWith("model_catalog_json=")));
	}
	assert.ok(!args.includes("--enable"));

	if (variant === "partner-config") {
		assert.ok(process.env.CODEX_HOME);
		assert.match(
			readFileSync(join(process.env.CODEX_HOME, "config.toml"), "utf8"),
			/shell_tool = true/,
		);
	}

	const mcp = args.find((arg) => arg.startsWith("mcp_servers"));
	if (probe)
		assert.ok(!args.some((arg) => arg.startsWith("mcp_servers.open-diagram")));
	const loopback = /^mcp_servers\.doc=\{url="https?:\/\/127\.0\.0\.1:/.test(
		mcp ?? "",
	);
	if (chat) {
		assert.match(prompt, probe ? /Doc readiness check/ : /Use validate_answer/);
		if (!loopback)
			assert.match(
				mcp ?? "",
				/^mcp_servers\.doc=\{url="https:\/\/engine\.example\.test\/api\/engine\/doc\/mcp"/,
			);
		assert.match(mcp ?? "", /bearer_token_env_var="DOC_LINK_CREDENTIAL"/);
		assert.match(mcp ?? "", /required=true/);
		assert.match(
			mcp ?? "",
			probe
				? /"Doc-Claim-Id"="readiness"/
				: loopback
					? /"Doc-Claim-Id"="[a-f0-9-]{36}"/
					: /"Doc-Claim-Id"="(?:8b97c249-aee2-46a1-9cfb-3c5b9f9d84b6|876f42ed-1b39-4d13-a5c8-af599539907a)"/,
		);
		assert.match(
			mcp ?? "",
			/enabled_tools=\["find","find_vendors","read_metric","read","attention_summary","mail_priorities","search_mail","read_document_text","find_documents","read_attachment","read_mail","read_playbook","read_guidance","search_territory_radar","search_lead_reservoir","list_deals","list_critical_dates","list_calendar_meetings","list_leases_ending","list_lease_decisions","list_weekly_opportunities","read_opportunity","list_unpaid_invoices","read_debrief","search_knowledge","read_knowledge_items","draft_from_template","draft_from_file_template","stage_skill_result","propose_save","validate_answer"(?:,"propose_local_file")?\]/,
		);
		if (!loopback)
			assert.equal(process.env.DOC_LINK_CREDENTIAL, "x".repeat(43));
		assert.ok(args.every((arg) => !arg.includes("x".repeat(43))));
	} else {
		assert.deepEqual(
			args.filter((arg) => arg.startsWith("mcp_servers")),
			["mcp_servers={}"],
		);
		assert.equal(process.env.DOC_LINK_CREDENTIAL, undefined);
		assert.match(prompt, probe ? /Doc readiness check/ : /untrusted data/);
		if (!probe) assert.ok(!prompt.includes(input.body));
	}
	if (probe && variant === (chat ? "chat-probe-fails" : "mail-probe-fails"))
		process.exit(1);
	if (
		chat &&
		mcp &&
		(variant === "doc-mcp-offline" || (!probe && variant === "doc-mcp-drops"))
	) {
		console.error(
			"Error: thread/start: required MCP servers failed to initialize: doc",
		);
		process.exit(1);
	}
	if (!probe && !chat && variant === "mail-startup-fails") process.exit(1);
	emit({ type: "thread.started" });

	const message = (text: string) =>
		emit({ type: "item.completed", item: { type: "agent_message", text } });
	if (
		input.turn?.question === "Expired sign-in" ||
		input.turn?.question.startsWith("Plan limit")
	) {
		emit({
			type: "turn.failed",
			error: {
				message:
					input.turn.question === "Plan limit with reset"
						? "You’ve hit your usage limit. Purchase more credits or try again at Jan 2nd, 1970 4:40 PM."
						: input.turn.question === "Plan limit"
							? "You’ve hit your usage limit. Try again later."
							: "Your access token could not be refreshed. Please log out and sign in again.",
			},
		});
		process.exitCode = 1;
	} else {
		message(JSON.stringify({ ignored: "intermediate" }));
		const endpoint = mcp?.match(/url="([^"]+)"/)?.[1];
		const claim = mcp?.match(/"Doc-Claim-Id"="([^"]+)"/)?.[1];
		if (input.job) {
			assert.equal(input.lead.name, "Example Lead");
			message(
				JSON.stringify({
					kind: "ready",
					text:
						input.outreach_research?.reason?.source.href ??
						"The exact lead is ready for review.",
				}),
			);
			emit({ type: "turn.completed" });
			process.exit(0);
		}
		const traced = endpoint && claim && (await fixtureWorkflow(input.turn));
		const answer =
			traced && endpoint && claim
				? await answerWorkflow(traced, endpoint, claim)
				: probe
					? { ready: true }
					: input.turn
						? {
								kind: "answer",
								text:
									input.turn.question === "Use chosen model"
										? "The other record is pending."
										: input.turn.question === "Inspect"
											? JSON.stringify({
													args,
													cwd: process.cwd(),
													codexHome: process.env.CODEX_HOME,
												})
											: "The requested record is open.",
								sources: [
									input.turn.question === "Use chosen model"
										? "deal:alternate"
										: "deal:example",
								],
								proposal: null,
							}
						: input.destinations
							? {
									facts: [
										{
											destination: input.destinations[0],
											text: input.body,
											quote: input.body,
										},
									],
								}
							: input.candidates
								? { introductions: [] }
								: prompt.includes("List the paragraphs")
									? { authored: input.body.split("\n\n") }
									: input.subject === "Inspect mail"
										? {
												summary: JSON.stringify({
													args,
													cwd: process.cwd(),
													codexHome: process.env.CODEX_HOME,
												}),
												action_title: null,
												quote: input.body,
											}
										: {
												summary: input.body,
												action_title: null,
												quote: input.body,
											};
		message(
			input.turn?.question === "Invalid format"
				? "not JSON"
				: JSON.stringify(answer),
		);
		if (input.turn?.question !== "Interrupted")
			emit({ type: "turn.completed" });
	}
}
