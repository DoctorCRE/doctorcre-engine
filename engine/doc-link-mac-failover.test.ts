import assert from "node:assert/strict";
import { mkdir, mkdtempDisposable } from "node:fs/promises";
import { join } from "node:path";
import { after, before, mock, test } from "node:test";
import { runDocLink } from "../scripts/doc-link.ts";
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

test("mail work moves to the signed-in Codex plan while the default Claude plan is limited", async (t) => {
	t.mock.method(console, "error", () => {});
	await using directory = await mkdtempDisposable(
		join(process.cwd(), ".scratch."),
	);
	const fixture = async (backend: "claude" | "codex", model: string) => {
		const home = join(directory.path, backend);
		await mkdir(home);
		return { backend, binary: await signedInFixture(backend, model, home) };
	};
	const replies = [summaryClaim("Plan limit"), summaryClaim("Tour timing")];
	const polls: { backend: string | null; work: string | null }[] = [];
	const results: unknown[] = [];
	await runDocLink(
		{
			engine,
			credential,
			default_backend: "claude",
			codex_home: directory.path,
			backends: [
				await fixture("codex", codex),
				await fixture("claude", claude),
			],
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
