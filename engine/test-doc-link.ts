import assert from "node:assert/strict";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { runDocLink } from "../scripts/doc-link.ts";
import type { DiagramTool } from "../scripts/doc-link-backends.ts";
import { docCatalogReport } from "./doc-models.ts";
import { docLinkPromptBoundary } from "./doc-prompt.ts";

export const credential = "x".repeat(43);
export const engine = "https://engine.example.test";
export const claude = fileURLToPath(
	new URL("./fixtures/fake-doc-claude.ts", import.meta.url).href,
);
export const codex = fileURLToPath(
	new URL("./fixtures/fake-doc-codex.ts", import.meta.url).href,
);
export const firstClaim = "8b97c249-aee2-46a1-9cfb-3c5b9f9d84b6";
export const secondClaim = "876f42ed-1b39-4d13-a5c8-af599539907a";
export const context = {
	kind: "deal",
	id: "c0a0d936-615b-45ec-924c-f61550a68354",
};
export const history = [
	{ question: "Prior question", answer: { text: "Prior answer" } },
];

export function claimed(
	question: string,
	claimId = firstClaim,
	until = 120_000,
	options?: {
		run_with?: import("./doc-models.ts").DocChoice;
		preference_details?: object[];
		attachments?: object[];
	},
) {
	const { attachments, ...rest } = options ?? {};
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
			...(attachments && { attachments }),
		},
		history,
		preference_details: [],
		...rest,
	});
}

export function summaryClaim(subject: string, until = 120_000) {
	return Response.json({
		kind: "email_summary",
		claim_id: firstClaim,
		claim_until: new Date(until).toISOString(),
		activity_id: context.id,
		subject,
		body: "The tour is Thursday.",
	});
}

export function splitClaim(body: string) {
	return Response.json({
		kind: "email_split",
		claim_id: firstClaim,
		claim_until: new Date(120_000).toISOString(),
		activity_id: context.id,
		subject: "Thursday",
		body,
	});
}

export const status = (code: number) => new Response(null, { status: code });

type Reply = Response | "drop" | { reply: Response; now: number };

export function managedSettingsIn(directory: string) {
	return {
		directory,
		preferences: [join(directory, "com.anthropic.claudecode.plist")],
		cache: join(directory, "remote-settings.json"),
	};
}

export async function signedInFixture(
	backend: "claude" | "codex",
	model: string,
	directory: string,
) {
	const binary = join(directory, "cli");
	const readiness =
		backend === "codex"
			? `case "$1" in
	--version) printf '%s\n' 'codex-cli 0.172.0'; exit 0 ;;
	login)
test "$2" = status && test -z "\${DOC_LINK_CREDENTIAL+x}" &&
	test -z "\${OPENAI_API_KEY+x}" || exit 1
printf '%s\n' 'Logged in using ChatGPT' >&2
exit 0 ;;
esac`
			: `case "$*" in
	*" auth status")
printf '%s\n' '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"pro"}'
exit 0 ;;
esac`;
	await writeFile(
		binary,
		`#!/bin/sh\n${readiness}\nexec "${process.execPath}" "${model}" "$@"\n`,
		{ mode: 0o700 },
	);
	return binary;
}

export async function runLink(
	replies: Reply[],
	binary = claude,
	directory?: string,
	backend: "claude" | "codex" = "claude",
	claimMcpAvailable = true,
	diagrams?: DiagramTool,
) {
	let now = 60_000;
	const maxWaits = replies.length;
	let waits = 0;
	const requests: Request[] = [];
	const useSignedInFixture = binary === (backend === "claude" ? claude : codex);
	await using scratch =
		backend === "codex" || useSignedInFixture
			? await mkdtempDisposable(join(process.cwd(), ".scratch."))
			: undefined;
	const executable =
		useSignedInFixture && scratch
			? await signedInFixture(backend, binary, scratch.path)
			: binary;
	await runDocLink(
		backend === "claude"
			? { engine, claude: executable, credential }
			: {
					engine,
					default_backend: backend,
					backends: [{ backend, binary: executable }],
					credential,
					...(scratch && { codex_home: scratch.path }),
				},
		{
			...(directory
				? {
						managedSettings: managedSettingsIn(directory),
						managedCodexPolicy: [join(directory, "requirements.toml")],
					}
				: {}),
			...(diagrams && { diagrams }),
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
				if (path.endsWith("/work/claim")) return Response.json({ claim: null });
				if (path.endsWith("/progress")) return Response.json({ cancel: false });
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
		assert.equal(
			request.headers.get("Doc-Link-Prompt-Boundary"),
			docLinkPromptBoundary,
		);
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

export const link = (...replies: Reply[]) => runLink(replies);

export const poll = (
	readiness: string | null,
	mailReadiness: string | null = readiness,
) => ({
	path: "/api/engine/doc/link/claim",
	readiness,
	mailReadiness,
	work:
		[
			...(mailReadiness === "ready"
				? ["judgment", "email_split", "introduction"]
				: []),
			...(readiness === "ready" ? ["lead_children", "question_files"] : []),
		].join(", ") || null,
	body: null,
});
export const result = (body: unknown) => ({
	path: "/api/engine/doc/link/result",
	readiness: null,
	mailReadiness: null,
	work: null,
	body,
});
export const answered = (claimId: string) =>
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

export const judgment = (outcome: object) =>
	result({ claim_id: firstClaim, kind: "judgment", outcome });

export function continuityPoll(
	readiness: string | null,
	mailReadiness = readiness,
	isolated = true,
) {
	const response = poll(readiness, mailReadiness);
	return readiness === "ready"
		? {
				...response,
				work: `${response.work}, continuity${isolated ? ", draft_rewrite, home_notes, email_writing, email_composition" : ""}`,
			}
		: response;
}
