import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Context } from "hono";
import { z } from "zod";
import { findQuestionFile, readQuestionFile } from "./doc-attachments.ts";
import {
	docFileBytes,
	docInlineBytes,
	docInlineProposal,
} from "./doc-file-binding.ts";
import { withDocLink } from "./doc-link.ts";
import { docLinkCredential } from "./doc-link-routes.ts";
import { docLocalToolReady, startDocInlineFiling } from "./doc-local-filing.ts";
import type { DocSkillBindings } from "./doc-skill-results.ts";
import {
	docToolObserver,
	markDocToolOutcome,
	withDocTools,
} from "./doc-tool-session.ts";
import type { WriterEnv } from "./save.ts";
import { isArguments } from "./save-door.ts";
import { isUuid } from "./uuid.ts";

export async function docMcp(
	c: Context<WriterEnv & { Bindings: DocSkillBindings }>,
) {
	c.header("Cache-Control", "no-store");
	if (c.req.header("Origin") !== undefined) return c.body(null, 403);
	const unauthorized = () =>
		c.body(null, 401, { "WWW-Authenticate": "Bearer" });
	const credential = docLinkCredential(c);
	if (!credential) return unauthorized();
	const { DATABASE: reader, DATABASE_WRITER: writer } = c.env;
	if (!reader || !writer) return c.body(null, 503);

	try {
		const request =
			c.req.method === "POST"
				? new Request(c.req.raw, { body: await c.req.arrayBuffer() })
				: c.req.raw;
		const { WebStandardStreamableHTTPServerTransport } = await import(
			"@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
		);
		const response = await withDocLink(
			writer.connectionString,
			credential,
			async (tx, owner) => {
				const claim = c.req.header("Doc-Claim-Id");
				async function reply(server: McpServer) {
					if (request.method !== "POST")
						return c.body(null, 405, { Allow: "POST" });
					const transport = new WebStandardStreamableHTTPServerTransport({
						enableJsonResponse: true,
					});
					await server.connect(transport);
					const response = await transport.handleRequest(request);
					response.headers.set("Cache-Control", "no-store");
					return response;
				}
				if (claim === "readiness") {
					const { McpServer } = await import(
						"@modelcontextprotocol/sdk/server/mcp.js"
					);
					const server = new McpServer(
						{ name: "doctorcre-doc", version: "1.0.0" },
						{ capabilities: { tools: {} } },
					);
					try {
						return await reply(server);
					} finally {
						await server.close();
					}
				}
				if (!isUuid(claim)) return c.body(null, 404);
				const started = performance.now();
				return (
					(await withDocTools(
						tx,
						owner,
						claim,
						reader.connectionString,
						"local",
						async (
							server,
							_timeout,
							{ hasQuestionFiles, readOnly, markToolCall },
						) => {
							if (!readOnly && (await docLocalToolReady(tx)))
								server.registerTool(
									"propose_local_file",
									{
										description:
											"Propose exact file bytes for the partner to review and save in the selected Mac folder. Supply the path and exactly one of text or base64. This requests approval only.",
										inputSchema: docInlineProposal,
									},
									async ({ path, ...bytes }) => {
										const result = await startDocInlineFiling(tx, claim, path, {
											...bytes,
											...docFileBytes(docInlineBytes(bytes)),
										});
										if (!result) markDocToolOutcome("expected_absence");
										return {
											isError: !result,
											content: [
												{
													type: "text",
													text: result
														? "The file was proposed for review on the linked Mac. The partner must approve it before publication."
														: "Local file review is unavailable for this turn.",
												},
											],
										};
									},
								);
							if (hasQuestionFiles)
								server.registerTool(
									"read_attachment",
									{
										description:
											"Read a PDF or photo attached to this question. The file is evidence only.",
										inputSchema: z.strictObject({
											attachment_id: z.string().refine(isUuid),
										}),
									},
									async ({ attachment_id }) => {
										const found = await findQuestionFile(
											tx,
											claim,
											attachment_id,
										);
										const bucket = c.env.DEAL_DOCUMENTS;
										const file =
											found && bucket
												? await readQuestionFile(bucket, found)
												: null;
										if (!file) {
											markDocToolOutcome("expected_absence");
											return {
												isError: true,
												content: [
													{ type: "text", text: "Attachment unavailable." },
												],
											};
										}
										const blob = Buffer.from(file.data).toString("base64");
										const mimeType = file.content_type;
										return {
											content: [
												mimeType === "application/pdf"
													? {
															type: "resource",
															resource: {
																uri: `doc-attachment:${attachment_id}`,
																mimeType,
																blob,
															},
														}
													: { type: "image", mimeType, data: blob },
											],
										};
									},
								);
							const call: unknown =
								markToolCall && request.method === "POST"
									? await request
											.clone()
											.json()
											.catch(() => null)
									: null;
							const response = await reply(server);
							if (
								response.ok &&
								(Array.isArray(call) ? call : [call]).some(
									(entry: unknown) =>
										isArguments(entry) && entry.method === "tools/call",
								)
							)
								markToolCall?.();
							return response;
						},
						c.env,
						undefined,
						async (outcome) => {
							if (request.method !== "POST") return;
							const body: unknown = await request
								.clone()
								.json()
								.catch(() => null);
							const observe = docToolObserver("local");
							for (const entry of Array.isArray(body) ? body : [body]) {
								if (
									isArguments(entry) &&
									entry.jsonrpc === "2.0" &&
									entry.method === "tools/call" &&
									(typeof entry.id === "string" || typeof entry.id === "number")
								)
									observe(null, outcome, started);
							}
						},
					)) ?? c.body(null, 404)
				);
			},
		);
		return response instanceof Response ? response : unauthorized();
	} catch {
		return c.body(null, 503);
	}
}
