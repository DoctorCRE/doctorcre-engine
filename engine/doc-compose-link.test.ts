import assert from "node:assert/strict";
import { test } from "node:test";
import { backends, type LinkOutcome } from "../scripts/doc-link-backends.ts";
import { firstClaim, link, status } from "./test-doc-link.ts";

const instruction =
	"Ask about Tuesday at two, sorry, Thursday at two Central. Ask whether the rear door opens. Don't confirm. Between us, our limit is 713.";
const copy = {
	subject: "Tour",
	body: "Thursday at two Central? Does the rear door open?\n\nAlex",
};
for (const mode of ["reply", "new", "rewrite"] as const)
	for (const [result, intent] of Object.entries({
		corrected: { ask: [1, 2], keep: [] },
		aside: { ask: [1, 2], keep: [], text: "713" },
		excluded: { ask: [1, 4], keep: [] },
	})) {
		test("isolated " + mode + " intent: " + result, async (t) => {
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
					return {
						kind: "answered",
						answer: tasks.length === 1 ? intent : copy,
					};
				},
			);
			const [poll, completion] = await link(
				Response.json({
					kind: mode === "rewrite" ? "draft_rewrite" : "turn",
					claim_id: firstClaim,
					claim_until: new Date(120000).toISOString(),
					run_with: { provider: "claude", model: null, effort: null },
					writing: {
						mode,
						current: mode === "rewrite" ? copy : null,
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
							signoff: "Alex",
						},
						style: { profile: null, examples: [] },
					},
				}),
				status(204),
			);
			assert.match(poll?.work ?? "", /email_composition/);
			assert.equal(completion?.path, "/api/engine/doc/link/result");
			assert.equal(tasks.length, result === "corrected" ? 2 : 1);
			for (const task of tasks) {
				assert.equal(task.allowTools, false);
				assert.equal(task.chat, undefined);
				assert.equal(task.nativeSession, undefined);
				assert.doesNotMatch(task.input, /Tuesday|713|between us/i);
			}
			if (result === "corrected") {
				assert.equal(JSON.parse(tasks[1]?.input ?? "{}").mode, mode);
				assert.match(
					tasks[1]?.input ?? "",
					/Thursday.*rear door.*no commitment/i,
				);
			}
			const answer = result === "corrected" ? copy : { need: "context" };
			assert.deepEqual(
				completion?.body,
				mode === "rewrite"
					? {
							kind: "draft_rewrite",
							claim_id: firstClaim,
							outcome: { kind: "answered", result: answer },
						}
					: {
							kind: "answered",
							claim_id: firstClaim,
							provider: "claude",
							answer,
						},
			);
		});
	}
