import assert from "node:assert/strict";
import { mkdtempDisposable } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { describe, test } from "node:test";
import { z } from "zod";
import { backends, type LinkOutcome } from "../scripts/doc-link-backends.ts";
import {
	docPublicationInput,
	macDocPrompt,
	withDocPublicationInstructions,
} from "./doc-prompt.ts";
import {
	claude,
	codex,
	context,
	credential,
	firstClaim,
} from "./test-doc-link.ts";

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
