import type { Context } from "hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { withPartnerSession } from "../partner-auth.ts";
import {
	type PartnerSessionEnv,
	requirePartnerSession,
	sessionConfig,
} from "../partner-session.ts";
import { hasWriteProof } from "../session.ts";
import { isUuid } from "../uuid.ts";
import { proposalTool } from "./actions.ts";
import { decideProposal, decisionRequest } from "./decision.ts";
import {
	type Audience,
	accessGrant,
	claudeScopes,
	credential,
	exchangeCode,
	listConnections,
	opaque,
	revokeConnection,
	revokeToken,
	rotateRefresh,
	type Scope,
	withClaudeStore,
} from "./grants.ts";
import {
	audience,
	authenticateClient,
	authorizationRequest,
	bindingCookie,
	browserBinding,
	type ClaudeBindings,
	consentDecision,
	continueAuthorization,
	mediaType,
	readOAuthForm,
	revocationRequest,
	startAuthorization,
	tokenRequest,
} from "./oauth.ts";

import { proposeSave } from "./proposals.ts";
import { callReadTool, readTools, toolResult } from "./reads.ts";
import { readProposalReview } from "./review.ts";
import { proposalError, saveStatus, statusTool } from "./status.ts";

const proposalTools = [
	{ tool: proposalTool, invoke: proposeSave },
	{ tool: statusTool, invoke: saveStatus },
];
const proposalHandler = (name: unknown) =>
	proposalTools.find(({ tool }) => tool.name === name);

export type OwnClaudeEnv = PartnerSessionEnv & {
	Bindings: ClaudeBindings & {
		DATABASE?: { connectionString: string };
		DATABASE_WRITER?: { connectionString: string };
	};
	Variables: {
		claudeViewer: NonNullable<Awaited<ReturnType<typeof accessGrant>>>;
		claudeAudience: Audience;
		claudeToken: string;
	};
};
type Route = Context<OwnClaudeEnv>;
const authorizePath = "/auth/oauth2/authorize";
const tokenPath = "/auth/oauth2/token";
const revokePath = "/auth/oauth2/revoke";
const metadataPath = "/.well-known/oauth-protected-resource/mcp";
const consentPath = "/claude/consent/:id";
const headers = {
	"Cache-Control": "no-store",
	"Referrer-Policy": "no-referrer",
};
const requestLimit = bodyLimit({
	maxSize: 16 * 1024,
	onError: () =>
		Response.json({ error: "invalid_request" }, { status: 413, headers }),
});
const invalid = () =>
	Response.json({ error: "invalid_request" }, { status: 400, headers });
const restart = (status = 400) =>
	Response.json(
		{
			error: status === 401 ? "sign_in_required" : "invalid_request",
			restart: true,
		},
		{ status, headers },
	);
const unavailable = () =>
	Response.json({ error: "temporarily_unavailable" }, { status: 503, headers });

function redirect(target: URL, cookie?: string) {
	return new Response(null, {
		status: 303,
		headers: {
			...headers,
			Location: target.href,
			...(cookie && { "Set-Cookie": cookie }),
		},
	});
}

function appRoute(
	methods: string[],
	handle: (c: Route, target: Audience) => Response | Promise<Response>,
) {
	return async (c: Route) => {
		const target = audience(c.env);
		if (!target || new URL(c.req.url).origin !== target.issuer)
			return c.notFound();
		if (!methods.includes(c.req.method))
			return c.body(null, 405, { ...headers, Allow: methods.join(", ") });
		try {
			return await handle(c, target);
		} catch {
			return unavailable();
		}
	};
}

function store<T>(c: Route, run: Parameters<typeof withClaudeStore<T>>[1]) {
	const database = c.env.PARTNER_AUTH_DATABASE;
	if (!database) throw new Error("Claude authorization database unavailable");
	return withClaudeStore(database.connectionString, run);
}

function appSession(c: Route, origin: string) {
	return withPartnerSession(sessionConfig(c.env), ({ resolveSession }) =>
		resolveSession({ origin, headers: c.req.raw.headers }),
	);
}

export const claudeApp = new Hono<OwnClaudeEnv>();

claudeApp.get(
	"/api/engine/claude/review/:proposal_id",
	requirePartnerSession,
	appRoute(["GET"], async (c, target) => {
		const id = c.req.param("proposal_id");
		const review = isUuid(id)
			? await readProposalReview({
					id,
					target,
					session: c.get("partnerSession"),
					reader: c.env.DATABASE?.connectionString,
					writer: c.env.DATABASE_WRITER?.connectionString,
					auth: c.env.PARTNER_AUTH_DATABASE?.connectionString,
				})
			: null;
		return review
			? Response.json(review, { headers })
			: Response.json({ error: "unavailable" }, { status: 404, headers });
	}),
);

claudeApp.post(
	"/api/engine/claude/decision",
	requirePartnerSession,
	requestLimit,
	appRoute(["POST"], async (c, target) => {
		const input = decisionRequest.safeParse(
			await c.req.json().catch(() => undefined),
		);
		if (!input.success) return invalid();
		const { body, status } = await decideProposal(input.data, {
			target,
			session: c.get("partnerSession"),
			reader: c.env.DATABASE?.connectionString,
			writer: c.env.DATABASE_WRITER?.connectionString,
		});
		return Response.json(body, { status, headers });
	}),
);

claudeApp.all(
	"/.well-known/oauth-authorization-server",
	appRoute(["GET"], (c, { issuer }) => {
		const authentication = ["none"];
		if (c.env.OWN_CLAUDE_WEB_CLIENT_ID && c.env.OWN_CLAUDE_WEB_CLIENT_SECRET)
			authentication.push("client_secret_basic", "client_secret_post");
		return Response.json(
			{
				issuer,
				authorization_endpoint: issuer + authorizePath,
				token_endpoint: issuer + tokenPath,
				revocation_endpoint: issuer + revokePath,
				response_types_supported: ["code"],
				grant_types_supported: ["authorization_code", "refresh_token"],
				code_challenge_methods_supported: ["S256"],
				client_id_metadata_document_supported: true,
				authorization_response_iss_parameter_supported: true,
				token_endpoint_auth_methods_supported: authentication,
				revocation_endpoint_auth_methods_supported: authentication,
				scopes_supported: claudeScopes,
			},
			{ headers },
		);
	}),
);

claudeApp.all(
	authorizePath,
	appRoute(["GET"], async (c, target) => {
		const input = authorizationRequest(
			c.env,
			target.resource,
			new URL(c.req.url),
		);
		if (!input) return invalid();
		const session = await appSession(c, target.issuer);
		const binding = browserBinding(c.req.raw) ?? credential();
		const id = await store(c, (db) =>
			startAuthorization(db, target, input, binding, session),
		);
		const destination = new URL(
			session ? `/claude/consent/${id}` : "/auth/login",
			target.issuer,
		);
		if (!session)
			destination.searchParams.set("return_to", `/claude/resume/${id}`);
		return redirect(destination, bindingCookie(binding));
	}),
);

const browserStep = (resume: boolean) =>
	appRoute(resume ? ["GET"] : ["GET", "POST"], async (c, target) => {
		const id = c.req.param("id");
		const request = c.req.raw;
		const binding = browserBinding(request);
		if (!id || !opaque.test(id) || !binding || new URL(request.url).search)
			return restart();
		const session = await appSession(c, target.issuer);
		if (!session) return restart(401);
		const decide = request.method === "POST";
		if (
			decide &&
			!(await hasWriteProof(request, target.issuer, session.csrfToken))
		)
			return Response.json(
				{ error: "write_proof_required" },
				{ status: 403, headers },
			);

		const decision =
			decide && mediaType(request) === "application/json"
				? consentDecision.safeParse(await request.json().catch(() => null))
				: null;
		if (decide && !decision?.success) return restart();
		const result = await store(c, (db) =>
			continueAuthorization(
				db,
				c.env,
				target,
				id,
				binding,
				session,
				resume
					? { kind: "resume" }
					: decision?.success
						? { kind: "decide", accept: decision.data.accept }
						: { kind: "view" },
			),
		);
		if (!result) return restart();
		if (result.kind === "view")
			return Response.json(result.details, { headers });
		if (
			result.kind === "decide" &&
			request.headers.get("Accept") === "application/json"
		)
			return Response.json({ redirect_to: result.target.href }, { headers });
		return redirect(result.target);
	});

claudeApp.all("/claude/resume/:id", browserStep(true));
claudeApp.post(consentPath, requestLimit);
claudeApp.all(consentPath, browserStep(false));

function invalidClient() {
	return Response.json(
		{ error: "invalid_client" },
		{
			status: 401,
			headers: {
				...headers,
				"WWW-Authenticate": 'Basic realm="DoctorCRE OAuth"',
			},
		},
	);
}

claudeApp.post(tokenPath, requestLimit);
claudeApp.all(
	tokenPath,
	appRoute(["POST"], async (c, target) => {
		const parsed = tokenRequest.safeParse(await readOAuthForm(c.req.raw));
		if (!parsed.success) return invalid();
		const client_id = authenticateClient(c.env, c.req.raw, parsed.data);
		if (!client_id) return invalidClient();
		const input = { ...parsed.data, client_id };
		if (input.resource !== target.resource)
			return Response.json(
				{ error: "invalid_target" },
				{ status: 400, headers },
			);

		const tokens = await store(c, (db) =>
			input.grant_type === "authorization_code"
				? exchangeCode(db, target, input)
				: rotateRefresh(db, target, input),
		);
		return tokens
			? Response.json(tokens, { headers: { ...headers, Pragma: "no-cache" } })
			: Response.json({ error: "invalid_grant" }, { status: 400, headers });
	}),
);

claudeApp.post(revokePath, requestLimit);
claudeApp.all(
	revokePath,
	appRoute(["POST"], async (c, target) => {
		const parsed = revocationRequest.safeParse(await readOAuthForm(c.req.raw));
		if (!parsed.success) return invalid();
		const client_id = authenticateClient(c.env, c.req.raw, parsed.data);
		if (!client_id) return invalidClient();
		await store(c, (db) =>
			revokeToken(db, target, { token: parsed.data.token, client_id }),
		);
		return new Response(null, { headers });
	}),
);

claudeApp.get(
	"/auth/claude-connections",
	requirePartnerSession,
	appRoute(["GET"], async (c, target) => {
		const connections = await store(c, (db) =>
			listConnections(db, target, c.get("partnerSession").appUserId),
		);
		return Response.json({ connections }, { headers });
	}),
);

claudeApp.post(
	"/auth/claude-connections/:id/revoke",
	requirePartnerSession,
	appRoute(["POST"], async (c, target) => {
		const id = c.req.param("id");
		if (new URL(c.req.url).search || c.req.raw.body) return invalid();
		const revoked =
			id &&
			isUuid(id) &&
			(await store(c, (db) =>
				revokeConnection(db, target, c.get("partnerSession").appUserId, id),
			));
		return revoked
			? new Response(null, { status: 204, headers })
			: Response.json({ error: "not_found" }, { status: 404, headers });
	}),
);

export const claudeResource = new Hono<OwnClaudeEnv>();

function resourceAudience(c: Route) {
	const target = audience(c.env);
	return target && new URL(c.req.url).origin === new URL(target.resource).origin
		? target
		: null;
}

claudeResource.get(metadataPath, (c) => {
	const target = resourceAudience(c);
	if (!target) return c.notFound();
	return Response.json(
		{
			resource: target.resource,
			authorization_servers: [target.issuer],
			scopes_supported: claudeScopes,
		},
		{ headers },
	);
});

function challenge(
	target: Audience,
	status: 401 | 403,
	scope: Scope = "mcp:read",
) {
	return new Response(null, {
		status,
		headers: {
			...headers,
			"WWW-Authenticate":
				`Bearer resource_metadata="${new URL(metadataPath, target.resource)}"` +
				(status === 403
					? `, error="insufficient_scope", scope="${scope}"`
					: ""),
		},
	});
}

claudeResource.all("/mcp", async (c, next) => {
	const target = resourceAudience(c);
	if (!target) return c.notFound();
	const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(
		c.req.header("Authorization") ?? "",
	)?.[1];
	if (!token) return challenge(target, 401);
	try {
		const grant = await store(c, (db) => accessGrant(db, target, token));
		if (!grant) return challenge(target, 401);
		if (c.req.header("Origin") !== undefined) return c.body(null, 403, headers);
		c.set("claudeViewer", grant);
		c.set("claudeAudience", target);
		c.set("claudeToken", token);
		await next();
	} catch {
		return unavailable();
	}
});

claudeResource.all(
	"/mcp",
	bodyLimit({
		maxSize: 512 * 1024,
		onError: (c) => c.body(null, 413, headers),
	}),
	async (c) => {
		const target = c.get("claudeAudience");
		const viewer = c.get("claudeViewer");
		const canRead = viewer.scopes.includes("mcp:read");
		const canPropose = viewer.scopes.includes("mcp:propose");
		if (c.req.method !== "POST")
			return canRead
				? c.body(null, 405, { ...headers, Allow: "POST" })
				: challenge(target, 403);
		const [
			{ Server },
			{ CallToolRequestSchema, isJSONRPCRequest, ListToolsRequestSchema },
			{ WebStandardStreamableHTTPServerTransport },
		] = await Promise.all([
			import("@modelcontextprotocol/sdk/server/index.js"),
			import("@modelcontextprotocol/sdk/types.js"),
			import("@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"),
		]);
		const body: unknown = await c.req.raw
			.clone()
			.json()
			.catch(() => undefined);
		for (const message of Array.isArray(body) ? body : [body]) {
			if (isJSONRPCRequest(message) && message.method === "tools/call") {
				const scope = proposalHandler(message.params?.name)
					? "mcp:propose"
					: "mcp:read";
				if (!viewer.scopes.includes(scope))
					return challenge(target, 403, scope);
			} else if (!canRead && !canPropose) {
				return challenge(target, 403);
			}
		}

		const server = new Server(
			{ name: "doctorcre", version: "1.0.0" },
			{ capabilities: { tools: {} } },
		);
		server.setRequestHandler(ListToolsRequestSchema, () => ({
			tools: [
				...(canRead ? readTools : []),
				...(canPropose ? proposalTools.map(({ tool }) => tool) : []),
			],
		}));
		let lostGrant: 401 | 403 | undefined;
		server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
			const handler = proposalHandler(params.name);
			if (!handler)
				return callReadTool(params.name, params.arguments, {
					origin: target.issuer,
					connectionString: c.env.DATABASE?.connectionString,
					partner: viewer,
				});
			try {
				const outcome = await handler.invoke(
					target,
					c.get("claudeToken"),
					{
						reader: c.env.DATABASE?.connectionString,
						writer: c.env.DATABASE_WRITER?.connectionString,
					},
					params.arguments,
				);
				if ("result" in outcome) return toolResult(outcome.result);
				lostGrant = outcome.challenge;
			} catch {
				return toolResult(proposalError("unavailable"));
			}
			return toolResult(proposalError("unavailable"));
		});
		const transport = new WebStandardStreamableHTTPServerTransport({
			enableJsonResponse: true,
		});
		try {
			await server.connect(transport);
			const dispatch = transport.onmessage;
			transport.onmessage = (message, extra) => {
				if (isJSONRPCRequest(message) && message.method === "tools/call") {
					const args = message.params?.arguments;
					if (
						args !== undefined &&
						(args === null || typeof args !== "object" || Array.isArray(args))
					) {
						// The SDK requires a record before the tool can return invalid_input.
						message = {
							...message,
							params: { ...message.params, arguments: { "": null } },
						};
					}
				}
				dispatch?.(message, extra);
			};
			const response = await transport.handleRequest(c.req.raw, {
				parsedBody: body,
			});
			if (lostGrant) return challenge(target, lostGrant, "mcp:propose");
			response.headers.set("Cache-Control", "no-store");
			return response;
		} catch {
			return unavailable();
		} finally {
			await server.close();
		}
	},
);
