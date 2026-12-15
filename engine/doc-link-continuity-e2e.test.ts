import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
	copyFile,
	mkdir,
	mkdtempDisposable,
	readFile,
	writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { URL } from "node:url";
import { z } from "zod";
import { postDocLink, runDocLink } from "../scripts/doc-link.ts";
import {
	observeLink,
	verifyRevision,
} from "../scripts/verify-doc-interactive.ts";
import type { DocTurnClaim } from "./doc-queue.ts";
import {
	approveContinuityKnowledge,
	chatPath,
	claim,
	client,
	complete,
	connectionString,
	continuityClaim,
	db,
	followUp,
	issue,
	mac,
	nativeRows,
	opinionTool,
	owner,
	question,
	refusal,
	sharedDeal,
} from "./test-doc.ts";
import {
	claude,
	codex,
	link,
	managedSettingsIn,
	signedInFixture,
	status,
} from "./test-doc-link.ts";

for (const mode of ["legacy", "fresh"]) {
	test(`The Mac receives the latest 12 permitted turns in order on a ${mode} claim`, async () => {
		const credential = await issue(owner);
		const chat = randomUUID();
		await db.query(
			"insert into doc_conversation (id, owner_user_id) values ($1, $2)",
			[chat, owner],
		);
		await db.query(
			`insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key,
				request_hash, question, state, answer, share_sources, continuity_sources_complete)
			select $1, $2, n, gen_random_uuid(), 'sample', 'Question ' || n,
				'answered', $3, '[]', true from generate_series(1, 13) n`,
			[chat, owner, refusal],
		);
		await client()("/turns", 202, { ...followUp(chat), question: "Inspect" });
		const work =
			mode === "legacy"
				? await claim(credential)
				: await continuityClaim(credential);
		if (mode === "legacy") assert.ok(!Object.hasOwn(work, "mode"));
		else assert.partialDeepStrictEqual(work, { mode: "fresh" });
		const expected = Array.from({ length: 12 }, (_, i) => ({
			question: `Question ${i + 2}`,
			answer: refusal,
		}));
		assert.deepEqual(work.history, expected);
		const [, result] = await link(
			Response.json(work),
			status(204),
			status(401),
		);
		const { answer } = z
			.object({
				kind: z.literal("answered"),
				answer: z.object({ text: z.string() }),
			})
			.parse(result?.body);
		assert.deepEqual(JSON.parse(answer.text).input.history, expected);
	});
}

test("Doc continuity sends real Link claims through Claude and Codex CLI stubs", async (t) => {
	const credential = await issue(owner);
	const dealName = "Synthetic Deal One";
	const { ref } = await sharedDeal(dealName);
	const itemId = randomUUID();
	await approveContinuityKnowledge(itemId, 1);
	const { conversation_id } = await client()("/turns", 202, {
		...question,
		question: "What synthetic deal and guidance are on file?",
		context: ref,
	});

	await db.query(
		"update doc_turn set created_at = '2026-03-09T04:30Z' where conversation_id = $1",
		[conversation_id],
	);

	await using temp = await mkdtempDisposable(join(process.cwd(), ".scratch."));
	const codexHome = join(temp.path, "codex");
	const claudeBin = join(temp.path, "fake-doc-claude.ts");
	const codexBin = join(temp.path, "fake-doc-codex.ts");
	const codexRunner = join(codexHome, "fake-doc-codex.ts");
	await mkdir(codexHome, { mode: 0o700 });
	await Promise.all([
		copyFile(claude, claudeBin),
		copyFile(codex, codexBin),
		copyFile(codex, codexRunner),
	]);
	const env = {
		DATABASE_WRITER: { connectionString },
		DATABASE: { connectionString },
	};
	const prefix = "/api/engine/doc";
	const mcpHits: string[] = [];
	let serverError: unknown;
	const server = createServer(async (request, response) => {
		if (request.url !== `${prefix}/mcp` || request.method !== "POST") {
			response.writeHead(405).end();
			return;
		}
		try {
			const headers = new Headers();
			for (const [name, value] of Object.entries(request.headers))
				if (typeof value === "string") headers.set(name, value);
			request.setEncoding("utf8");
			let body = "";
			for await (const chunk of request) body += chunk;
			mcpHits.push(headers.get("Doc-Claim-Id") ?? "");
			const result = await mac.request(
				"/mcp",
				{ method: "POST", headers, body },
				env,
			);
			response.writeHead(result.status, Object.fromEntries(result.headers));
			response.end(await result.text());
		} catch (error) {
			serverError = error;
			response.writeHead(500).end();
		}
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => server.close());
	const address = server.address();
	assert.ok(address && typeof address === "object");
	const engine = `http://127.0.0.1:${address.port}`;
	const stop = new Error("Fixture complete");

	type CliFixture = {
		dealName: string;
		text: string;
		refuse?: "first" | "always";
	};
	type CliFailure =
		| "missingSession"
		| "coldStartup"
		| "beforeReleaseAfterTool"
		| "afterRelease"
		| "afterReleaseAfterTool";
	type CliCase = { fixture: CliFixture; failure?: CliFailure | undefined };
	const readTrace = async (path: string) =>
		(await readFile(path, "utf8"))
			.trim()
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line));
	type CliResult = {
		claim: DocTurnClaim;
		results: [string, number][];
		events: Awaited<ReturnType<typeof readTrace>>;
	};

	async function runCases<T>(
		provider: "claude" | "codex",
		cases: AsyncGenerator<CliCase, T, CliResult>,
	) {
		const directory = provider === "claude" ? temp.path : codexHome;
		const binary = await signedInFixture(
			provider,
			provider === "claude" ? claudeBin : codexRunner,
			directory,
		);
		const tracePath = join(directory, "trace.jsonl");
		const trace = () => readTrace(tracePath);
		async function prepare({ fixture, failure }: CliCase) {
			await writeFile(tracePath, "");
			await writeFile(
				join(directory, "user-settings.json"),
				JSON.stringify({
					fixtureTrace: true,
					fixtureContinuity: { ...fixture, itemId },
					fixtureMissingSession:
						failure === "missingSession" ||
						failure === "coldStartup" ||
						failure === "beforeReleaseAfterTool",
					fixtureColdStartupFails: failure === "coldStartup",
					fixturePostReleaseFailure:
						failure === "afterRelease" || failure === "afterReleaseAfterTool",
					fixtureToolBeforeCrash: failure === "afterReleaseAfterTool",
				}),
			);
			const claims: DocTurnClaim[] = [];
			const results: [string, number][] = [];
			return {
				fixture,
				failure,
				claims,
				results,
				newToolCalls: mcpHits.length,
			};
		}
		const first = await cases.next();
		assert.ok(!first.done);
		let state = await prepare(first.value);
		let finished: { value: T } | undefined;
		async function observe(): Promise<CliResult> {
			const { fixture, failure, claims, results, newToolCalls } = state;
			if (serverError) throw serverError;
			assert.equal(claims.length, 1);
			const [claim] = claims;
			assert.ok(claim);
			assert.equal(claim.run_with?.provider, provider);
			const reads =
				failure === "afterReleaseAfterTool"
					? 1
					: fixture.refuse === "always" ||
							(failure && failure !== "missingSession")
						? 0
						: 3;
			assert.deepEqual(
				mcpHits.slice(newToolCalls),
				Array(reads).fill(claim.claim_id),
			);
			return { claim, results, events: await trace() };
		}
		await assert.rejects(
			runDocLink(
				{
					engine,
					credential,
					default_backend: provider,
					codex_home: codexHome,
					backends: [{ backend: provider, binary }],
				},
				{
					managedSettings: managedSettingsIn(join(temp.path, "managed")),
					managedCodexPolicy: [],
					now: Date.now,
					async wait() {
						const next = await cases.next(await observe());
						if (next.done) {
							finished = { value: next.value };
							throw stop;
						}
						state = await prepare(next.value);
					},
					async fetch(url, init) {
						const { fixture, failure, claims, results, newToolCalls } = state;
						const request = new Request(url, init);
						const path = new URL(request.url).pathname;
						const route = path
							.replace(`${prefix}/link/`, "/")
							.replace(prefix, "");
						const body =
							route === "/result"
								? z
										.looseObject({ kind: z.string(), claim_id: z.uuid() })
										.parse(await request.clone().json())
								: undefined;
						if (body?.kind === "started" || body?.kind === "retry_fresh") {
							assert.ok(
								(await trace()).every(
									(event) => !Object.hasOwn(event, "input"),
								),
							);
							assert.equal(mcpHits.length, newToolCalls);
						}
						if (
							body?.kind === "retry_fresh" &&
							failure === "beforeReleaseAfterTool"
						) {
							const found = await opinionTool(
								credential,
								body.claim_id,
								"find",
								{ kind: "deal", query: fixture.dealName },
							);
							assert.partialDeepStrictEqual(
								JSON.parse(found.content[0]?.text ?? "null"),
								[{ source: `deal:${ref.id}` }],
							);
						}
						const response = await mac.fetch(
							new Request(`${engine}${route}`, request),
							env,
						);
						if (route === "/claim" && response.status === 200)
							claims.push(await response.clone().json());
						if (body) {
							results.push([body.kind, response.status]);
							if (response.status === 422) {
								assert.deepEqual(await response.clone().json(), {
									status: 422,
									error: "follow_up_requires_read",
								});
								if (
									results.filter(([, status]) => status === 422).length === 1
								) {
									const candidate = z
										.record(z.string(), z.unknown())
										.parse(body.answer);
									const refused = await opinionTool(
										credential,
										body.claim_id,
										"validate_answer",
										candidate,
									);
									assert.equal(refused.isError, true);
									assert.deepEqual(
										JSON.parse(refused.content[0]?.text ?? "null"),
										{
											status: 422,
											error: "follow_up_requires_read",
										},
									);
								}
							}
							if (body.kind === "retry_fresh" && response.status === 204)
								assert.deepEqual(
									(await nativeRows(conversation_id)).map(
										({ provider }) => provider,
									),
									["claude"],
								);
						}
						return response;
					},
				},
			),
			(error) => error === stop,
		);
		assert.ok(finished);
		return finished.value;
	}

	function run(
		provider: "claude" | "codex",
		fixture: CliFixture,
		failure?: CliFailure,
	) {
		return runCases(
			provider,
			(async function* (): AsyncGenerator<CliCase, CliResult, CliResult> {
				return yield { fixture, failure };
			})(),
		);
	}

	const { first, claudePointer, current, currentClaude } = await runCases(
		"claude",
		(async function* () {
			const first = yield {
				fixture: { dealName, text: "Synthetic guidance version 1 applies." },
			};
			assert.deepEqual(first.results, [
				["started", 204],
				["answered", 204],
			]);
			assert.equal(first.claim.mode, "fresh");
			assert.equal(first.events[1]?.input.calendar?.asked_on, "2026-03-08");
			assert.match(
				first.events[1]?.input.calendar?.today,
				/^\d{4}-\d{2}-\d{2}$/,
			);
			assert.deepEqual(first.events[1]?.input.history, []);
			assert.equal(first.events[1]?.input.working_state, null);
			const [claudePointer] = await nativeRows(conversation_id);
			assert.equal(claudePointer.native_session_id, first.events[0]?.sessionId);
			assert.equal(claudePointer.last_synced_turn_id, first.claim.turn.id);

			const updatedName = "Synthetic Deal Two";
			await db.query(
				`with stamp as (select set_config('engine.job', 'old_system', true))
				update deal set name = $2 from stamp where id = $1`,
				[ref.id, updatedName],
			);
			await approveContinuityKnowledge(itemId, 2);
			await client()("/turns", 202, {
				...followUp(conversation_id),
				context: ref,
			});
			const current = {
				dealName: updatedName,
				text: "Synthetic guidance version 2 applies.",
			};
			const second = yield { fixture: { ...current, refuse: "first" } };
			assert.deepEqual(second.results, [
				["started", 204],
				["answered", 422],
				["answered", 204],
			]);
			assert.equal(second.claim.mode, "resume");
			assert.deepEqual(second.claim.stale_refs, [
				`deal:${ref.id}`,
				`knowledge:${itemId}`,
			]);
			assert.deepEqual(
				second.events[1]?.input.stale_refs,
				second.claim.stale_refs,
			);
			assert.deepEqual(second.events[1]?.input.delta_turns, []);
			assert.equal(
				Object.hasOwn(second.events[1]?.input ?? {}, "fallback_history"),
				false,
			);
			assert.equal(
				second.events[2]?.sessionId,
				claudePointer.native_session_id,
			);
			assert.equal(
				second.events[3]?.input.correction.error,
				"follow_up_requires_read",
			);
			const [currentClaude] = await nativeRows(conversation_id);
			assert.equal(currentClaude.last_synced_turn_id, second.claim.turn.id);
			return { first, claudePointer, current, currentClaude };
		})(),
	);

	await db.query(
		"insert into doc_model_choice (owner_user_id, first_provider) values ($1, 'codex')",
		[owner],
	);
	t.after(() =>
		db.query("delete from doc_model_choice where owner_user_id = $1", [owner]),
	);
	const ask = () =>
		client()("/turns", 202, { ...followUp(conversation_id), context: ref });
	await ask();
	const { retry, syncedCodex } = await runCases(
		"codex",
		(async function* () {
			const third = yield { fixture: current };
			assert.deepEqual(third.results, first.results);
			assert.equal(third.claim.mode, "fresh");
			assert.equal(third.events[0]?.method, "thread/start");
			assert.equal(third.events[1]?.input.history.length, 2);
			assert.equal(
				JSON.stringify(third.events[1]?.input).includes(
					claudePointer.native_session_id,
				),
				false,
			);

			await ask();
			const fourth = yield { fixture: current };
			assert.deepEqual(fourth.results, first.results);
			assert.equal(fourth.claim.mode, "resume");
			assert.equal(fourth.events[0]?.method, "thread/resume");
			assert.equal(
				fourth.events[0]?.params.threadId,
				third.events[0]?.sessionId,
			);
			assert.deepEqual(fourth.events[1]?.input.delta_turns, []);
			assert.equal(
				Object.hasOwn(fourth.events[1]?.input ?? {}, "history"),
				false,
			);
			const [unchangedClaude, syncedCodex] = await nativeRows(conversation_id);
			assert.deepEqual(unchangedClaude, currentClaude);
			assert.equal(syncedCodex.last_synced_turn_id, fourth.claim.turn.id);

			await ask();
			const retry = yield { fixture: current, failure: "missingSession" };
			assert.deepEqual(retry.results, [["retry_fresh", 204], ...first.results]);
			assert.equal(retry.claim.mode, "resume");
			assert.deepEqual(
				retry.events.map(({ method }: { method?: string }) => method),
				["thread/resume", "thread/start", undefined],
			);
			assert.equal(retry.events[2]?.input.history.length, 4);
			return { retry, syncedCodex };
		})(),
	);

	const [keptClaude, recoveredCodex] = await nativeRows(conversation_id);
	assert.deepEqual(keptClaude, currentClaude);
	assert.equal(recoveredCodex.native_session_id, retry.events[1]?.sessionId);
	assert.notEqual(
		recoveredCodex.native_session_id,
		syncedCodex.native_session_id,
	);
	assert.equal(recoveredCodex.last_synced_turn_id, retry.claim.turn.id);

	const answered = {
		claim_id: retry.claim.claim_id,
		kind: "answered",
		provider: "codex",
		native_session_id: recoveredCodex.native_session_id,
		answer: {
			kind: "answer",
			text: current.text,
			sources: [`deal:${ref.id}`, `knowledge:${itemId}:2`],
		},
	};
	const replay = await complete(credential, answered);
	assert.equal(replay.status, 404);
	assert.equal(replay.headers.get("Cache-Control"), "no-store");
	assert.equal(await replay.text(), "");
	assert.deepEqual(await nativeRows(conversation_id), [
		keptClaude,
		recoveredCodex,
	]);

	const {
		rows: [nativeSnapshot],
	} = await db.query(
		"select to_jsonb(t) as value from doc_provider_thread t where conversation_id = $1 and provider = 'codex'",
		[conversation_id],
	);
	assert.ok(nativeSnapshot);
	for (const faults of [
		["coldStartup"],
		["afterRelease", "afterReleaseAfterTool", "beforeReleaseAfterTool"],
	] as const) {
		await runCases(
			"codex",
			(async function* () {
				for (const fault of faults) {
					const { turn } = await ask();
					const rejected = yield { fixture: current, failure: fault };
					assert.equal(rejected.claim.mode, "resume");
					assert.deepEqual(
						rejected.results,
						fault === "coldStartup"
							? [
									["retry_fresh", 204],
									["startup_failed", 204],
								]
							: fault === "beforeReleaseAfterTool"
								? [
										["retry_fresh", 404],
										["failed", 204],
									]
								: [
										["started", 204],
										["failed", 204],
									],
					);
					assert.equal(
						rejected.events.filter((event) => Object.hasOwn(event, "method"))
							.length,
						fault === "coldStartup" ? 2 : 1,
					);
					assert.equal(
						rejected.events.filter((event) => Object.hasOwn(event, "input"))
							.length,
						fault.startsWith("afterRelease") ? 1 : 0,
					);
					const { rows } = await db.query(
						"select state, answer, working_state, claim_id, claim_until from doc_turn where id = $1",
						[turn.id],
					);
					assert.deepEqual(rows, [
						{
							state: fault === "coldStartup" ? "queued" : "failed",
							answer: null,
							working_state: null,
							claim_id: null,
							claim_until: null,
						},
					]);
					assert.deepEqual(await nativeRows(conversation_id), [keptClaude]);
					if (fault === "coldStartup")
						await client()(`/turns/${turn.id}/cancel`, 200, {});
					await db.query(
						"insert into doc_provider_thread select * from jsonb_populate_record(null::doc_provider_thread, $1)",
						[nativeSnapshot.value],
					);
				}
			})(),
		);
	}

	await db.query(
		`update doc_provider_thread set expires_at = clock_timestamp() - interval '1 millisecond'
		where conversation_id = $1 and provider = 'codex'`,
		[conversation_id],
	);
	await ask();
	const expired = await continuityClaim(credential, ["codex"]);
	assert.equal(expired.mode, "fresh");
	assert.deepEqual(expired.stale_refs, []);
	assert.equal(expired.history?.length, 5);
	assert.equal(Object.hasOwn(expired, "native_session_id"), false);
	assert.deepEqual(await nativeRows(conversation_id), [keptClaude]);
	assert.equal(
		(
			await complete(credential, {
				kind: "failed",
				provider: "codex",
				claim_id: expired.claim_id,
			})
		).status,
		204,
	);

	await ask();
	const stopped = await run("codex", { ...current, refuse: "always" });
	assert.deepEqual(stopped.results, [
		["started", 204],
		["answered", 422],
		["answered", 422],
		["failed", 204],
	]);
	assert.equal(
		stopped.events.filter((event) => Object.hasOwn(event, "input")).length,
		2,
	);
	const { turns } = await client()(chatPath(conversation_id), 200);
	assert.partialDeepStrictEqual(turns.at(-1), {
		id: stopped.claim.turn.id,
		state: "failed",
		answer: null,
	});
	assert.deepEqual(await nativeRows(conversation_id), [keptClaude]);
});

for (const [fault, failure] of [
	["none", null],
	["missing authorization", /authorization failed/],
	["missing first result", /first result missing/],
	["missing answer", /answer missing/],
	["missing live wake", /live wake missing/],
	["late wake", /live wake arrived after claim/],
] as const) {
	test(
		failure
			? `interactive Doc rejects ${fault}`
			: "interactive Doc verifies the live claim and answer",
		async () => {
			const credential = await issue(owner);
			const { turn, conversation_id } = await client()("/turns", 202, question);
			const trace = observeLink(async (url, init) => {
				const request = new Request(url, init);
				if (fault === "missing authorization")
					request.headers.delete("Authorization");
				const path = new URL(request.url).pathname.replace(
					"/api/engine/doc/link",
					"",
				);
				return mac.fetch(new Request(`http://fixture.test${path}`, request), {
					DATABASE_WRITER: { connectionString },
				});
			});
			trace.notice({ type: "notice", topic: "doc_work", id: randomUUID() });
			if (fault !== "missing live wake" && fault !== "late wake")
				trace.notice({ type: "notice", topic: "doc_work", id: turn.id });
			const send = (path: "claim" | "result", body?: object) =>
				postDocLink(
					{ engine: "https://fixture.test", credential, claude: "/fixture" },
					path,
					{
						headers: {
							"Doc-Link-Readiness": "ready",
							"Content-Type": "application/json",
						},
						...(body && { body: JSON.stringify(body) }),
					},
					trace.fetch,
				);
			const claim = await send("claim");
			if (fault === "missing authorization") {
				assert.equal(claim?.status, 401);
			} else {
				assert.equal(claim?.status, 200);
				const { claim_id } = await claim.json<DocTurnClaim>();
				if (fault !== "missing first result")
					assert.equal(
						(await send("result", { kind: "started", claim_id }))?.status,
						204,
					);
				if (fault !== "missing answer")
					await send("result", { kind: "answered", claim_id, answer: refusal });
				if (fault !== "missing first result" && fault !== "missing answer") {
					const chat = await client()(chatPath(conversation_id), 200);
					assert.equal(chat.turns[0]?.state, "answered");
				}
			}
			if (fault === "late wake")
				trace.notice({ type: "notice", topic: "doc_work", id: turn.id });
			if (!failure) {
				assert.equal(trace.verify(turn.id).transport, "websocket");
				assert.ok(!JSON.stringify(trace.events).includes(credential));
				assert.ok(!JSON.stringify(trace.events).includes(question.question));
			} else assert.throws(() => trace.verify(turn.id), failure);
		},
	);
}

test("interactive Doc readback requires the confirmed revision and the partner's edit", () => {
	const item_id = randomUUID();
	const saved = {
		item_id,
		version: 1,
		status: "draft",
		kind: "knowledge_draft",
		action: "save_draft",
		href: `/knowledge?item=${item_id}&version=1`,
	};
	const revision = {
		item_id,
		version: 1,
		status: "draft",
		title: "Edited title",
	};
	verifyRevision(saved, saved, revision, "Edited title");
	assert.throws(() =>
		verifyRevision(saved, { ...saved, version: 2 }, revision, "Edited title"),
	);
	assert.throws(() =>
		verifyRevision(
			saved,
			saved,
			{ ...revision, item_id: randomUUID() },
			"Edited title",
		),
	);
	assert.throws(() =>
		verifyRevision(saved, saved, revision, "Different title"),
	);
});
