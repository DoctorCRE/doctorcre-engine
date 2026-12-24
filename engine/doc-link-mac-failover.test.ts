import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtempDisposable } from "node:fs/promises";
import { join } from "node:path";
import { after, before, mock, type TestContext, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runDocLink } from "../scripts/doc-link.ts";
import { backends } from "../scripts/doc-link-backends.ts";
import {
	claude,
	codex,
	credential,
	engine,
	signedInFixture,
	status,
	summaryClaim,
} from "./test-doc-link.ts";

before(() => mock.timers.enable({ apis: ["setInterval"] }));
after(() => mock.timers.reset());

async function failoverFixtures(directory: string) {
	const fixture = async (backend: "claude" | "codex", model: string) => {
		const home = join(directory, backend);
		await mkdir(home);
		return { backend, binary: await signedInFixture(backend, model, home) };
	};
	return [await fixture("codex", codex), await fixture("claude", claude)];
}

test("mail work moves to the signed-in Codex plan while the default Claude plan is limited", async (t) => {
	t.mock.method(console, "error", () => {});
	await using directory = await mkdtempDisposable(
		join(process.cwd(), ".scratch."),
	);
	const replies = [summaryClaim("Plan limit"), summaryClaim("Tour timing")];
	const polls: { backend: string | null; work: string | null }[] = [];
	const results: unknown[] = [];
	await runDocLink(
		{
			engine,
			credential,
			default_backend: "claude",
			codex_home: directory.path,
			backends: await failoverFixtures(directory.path),
		},
		{
			now: () => 60_000,
			wait: async () => {},
			async fetch(url, init) {
				const request = new Request(url, init);
				const path = new URL(request.url).pathname;
				if (path.endsWith("/progress")) return Response.json({ cancel: false });
				if (path.endsWith("/result")) {
					const body: { kind?: string; outcome?: { kind?: string } } =
						await request.json();
					if (body.kind !== "started") results.push(body.outcome?.kind);
					return status(204);
				}
				polls.push({
					backend: request.headers.get("Doc-Link-Backend"),
					work: request.headers.get("Doc-Link-Work"),
				});
				return replies.shift() ?? status(401);
			},
		},
	);
	assert.deepEqual(results, ["plan_limited", "answered"]);
	assert.deepEqual(
		polls.map(({ backend }) => backend),
		["claude", "codex", "codex"],
	);
	assert.match(polls[1]?.work ?? "", /judgment/);
});

test("background work moves to the signed-in Codex plan after Claude reports its plan limited", async (t) => {
	t.mock.method(console, "error", () => {});
	await using directory = await mkdtempDisposable(
		join(process.cwd(), ".scratch."),
	);
	const ran: string[] = [];
	t.mock.method(backends.claude, "run", async () => {
		ran.push("claude");
		return { kind: "plan_limited", resetsAt: undefined };
	});
	t.mock.method(backends.codex, "run", async () => {
		ran.push("codex");
		return { kind: "answered", answer: { outcome: "nothing_to_do" } };
	});
	const claims = [randomUUID(), randomUUID()];
	const finishes: { outcome?: string; failure?: string }[] = [];
	await runDocLink(
		{
			engine,
			credential,
			default_backend: "claude",
			codex_home: directory.path,
			backends: await failoverFixtures(directory.path),
		},
		{
			now: () => 60_000,
			wait: async () => {},
			async fetch(url, init) {
				const request = new Request(url, init);
				const path = new URL(request.url).pathname;
				if (path.endsWith("/work/claim")) {
					const claim_id = claims.shift();
					return Response.json(
						claim_id ? backgroundClaim(claim_id) : { claim: null },
					);
				}
				if (path.endsWith("/work/renew"))
					return Response.json({
						claim_until: new Date(120_000).toISOString(),
					});
				if (path.endsWith("/work/finish")) {
					finishes.push(await request.json());
					return Response.json({ state: "ready" });
				}
				await setImmediate();
				return finishes.length < 2 ? status(204) : status(401);
			},
		},
	);
	assert.deepEqual(ran, ["claude", "codex"]);
	assert.partialDeepStrictEqual(finishes, [
		{ outcome: "failed", failure: "plan_limited" },
		{ outcome: "nothing_to_do" },
	]);
});

async function runBackgroundClaims(
	t: TestContext,
	directory: string,
	titles: string[],
) {
	const ran: string[] = [];
	const claudeRun = backends.claude.run;
	t.mock.method(
		backends.claude,
		"run",
		(...args: Parameters<typeof claudeRun>) => {
			ran.push("claude");
			return claudeRun(...args);
		},
	);
	t.mock.method(backends.codex, "run", async () => {
		ran.push("codex");
		return { kind: "answered", answer: { outcome: "nothing_to_do" } };
	});
	const finishes: { outcome?: string; failure?: string }[] = [];
	await runDocLink(
		{
			engine,
			credential,
			default_backend: "claude",
			codex_home: directory,
			backends: await failoverFixtures(directory),
		},
		{
			now: () => 60_000,
			wait: async () => {},
			async fetch(url, init) {
				const request = new Request(url, init);
				const path = new URL(request.url).pathname;
				if (path.endsWith("/work/claim")) {
					const title = titles.shift();
					return Response.json(
						title
							? { ...backgroundClaim(randomUUID()), title }
							: { claim: null },
					);
				}
				if (path.endsWith("/work/renew"))
					return Response.json({
						claim_until: new Date(120_000).toISOString(),
					});
				if (path.endsWith("/work/finish")) {
					finishes.push(await request.json());
					return Response.json({ state: "ready" });
				}
				await setImmediate();
				return titles.length ? status(204) : status(401);
			},
		},
	);
	return { ran, finishes };
}

test("background work moves to Codex after Claude starts and then reports its service overloaded", async (t) => {
	t.mock.method(console, "error", () => {});
	await using directory = await mkdtempDisposable(
		join(process.cwd(), ".scratch."),
	);
	const { ran, finishes } = await runBackgroundClaims(t, directory.path, [
		"Provider overloaded",
		"Weekly list",
	]);
	assert.deepEqual(ran, ["claude", "codex"]);
	assert.partialDeepStrictEqual(finishes, [
		{ outcome: "failed", failure: "failed" },
		{ outcome: "nothing_to_do" },
	]);
});

test("an invalid Claude answer keeps background work with Claude", async (t) => {
	t.mock.method(console, "error", () => {});
	await using directory = await mkdtempDisposable(
		join(process.cwd(), ".scratch."),
	);
	const { ran } = await runBackgroundClaims(t, directory.path, [
		"Invalid answer",
		"Invalid answer",
	]);
	assert.deepEqual(ran, ["claude", "claude"]);
});

function backgroundClaim(claim_id: string) {
	return {
		work_id: randomUUID(),
		claim_id,
		claim_until: new Date(120_000).toISOString(),
		run_ceiling_seconds: 1200,
		spend_ceiling_cents: 25,
		title: null,
		why_now: null,
		event: {
			event_id: randomUUID(),
			kind: "weekly_practice_list",
			record_kind: "candidate",
			record_id: randomUUID(),
			source_version: "example-version",
			detected_at: new Date(0).toISOString(),
			expires_at: null,
		},
		context: {},
		brief: null,
		preferences: [],
		signals: [],
		guidance: [],
		tool_policy: {
			book: "read_only",
			proposals: "confirm_first",
			send: false,
			save: false,
		},
	};
}
