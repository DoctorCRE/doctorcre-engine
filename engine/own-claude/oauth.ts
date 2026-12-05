import { timingSafeEqual } from "node:crypto";
import type pg from "pg";
import { z } from "zod";
import type { PartnerSession } from "../partner-auth.ts";
import type { Audience } from "./grants.ts";
import {
	claudeScopes,
	credential,
	digest,
	opaque,
	transaction,
} from "./grants.ts";

export type ClaudeBindings = {
	OWN_CLAUDE_RESOURCE?: string;
	OWN_CLAUDE_WEB_CLIENT_ID?: string;
	OWN_CLAUDE_WEB_CLIENT_SECRET?: string;
	OWN_CLAUDE_CODE_CLIENT_ID?: string;
	PARTNER_APP_ORIGIN?: string;
};

export function audience(env: ClaudeBindings): Audience | null {
	const issuer = env.PARTNER_APP_ORIGIN;
	const resource = env.OWN_CLAUDE_RESOURCE;
	const app = issuer && URL.parse(issuer);
	const engine = resource && URL.parse(resource);
	if (
		!app ||
		!engine ||
		app.protocol !== "https:" ||
		issuer !== app.origin ||
		engine.protocol !== "https:" ||
		resource !== `${engine.origin}/mcp`
	)
		return null;
	return { issuer, resource };
}

const claudeWebId = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const claudeCodeId = "https://claude.ai/oauth/claude-code-client-metadata";
const webCallback = "https://claude.ai/api/mcp/auth_callback";
const loopback =
	/^http:\/\/(localhost|127\.0\.0\.1)(?::[1-9][0-9]{0,4})?\/callback$/;
const browserCookie = "__Host-doctorcre_claude";
const id = z.string().min(1).max(2048);
const secret = z.string().min(1).max(2048);

function registeredClient(env: ClaudeBindings, clientId: string) {
	// Pin the reviewed Claude metadata so authorization never fetches a client-supplied URL.
	if (clientId === claudeWebId)
		return { name: "Claude", callback: webCallback };
	if (clientId === claudeCodeId)
		return { name: "Claude Code", callback: loopback };
	if (clientId === env.OWN_CLAUDE_CODE_CLIENT_ID)
		return {
			name: "Claude Code",
			callback: /^http:\/\/localhost(?::[1-9][0-9]{0,4})?\/callback$/,
		};
	if (
		clientId === env.OWN_CLAUDE_WEB_CLIENT_ID &&
		env.OWN_CLAUDE_WEB_CLIENT_SECRET
	)
		return {
			name: "Claude",
			callback: webCallback,
			secret: env.OWN_CLAUDE_WEB_CLIENT_SECRET,
		};
}

function callbackMatches(client: { callback: RegExp | string }, uri: string) {
	return typeof client.callback === "string"
		? uri === client.callback
		: client.callback.test(uri) && URL.canParse(uri);
}

const scope = z.enum(claudeScopes);
const authorization = z.strictObject({
	response_type: z.literal("code"),
	client_id: id,
	redirect_uri: z.string().max(2048),
	resource: z.string().max(2048),
	scope: z
		.string()
		.max(64)
		.transform((value) => value.split(" "))
		.pipe(z.array(scope).min(1).max(3))
		.refine((value) => new Set(value).size === value.length),
	state: z.string().regex(/^[ -~]{1,1024}$/),
	code_challenge: z.string().regex(opaque),
	code_challenge_method: z.literal("S256"),
	prompt: z.literal("consent").optional(),
});
type Authorization = z.infer<typeof authorization>;

const clientProof = {
	client_id: id.optional(),
	client_secret: secret.optional(),
};
export const tokenRequest = z.discriminatedUnion("grant_type", [
	z.strictObject({
		...clientProof,
		grant_type: z.literal("authorization_code"),
		code: z.string().regex(opaque),
		redirect_uri: z.string().max(2048),
		code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
		resource: z.string().max(2048),
	}),
	z.strictObject({
		...clientProof,
		grant_type: z.literal("refresh_token"),
		refresh_token: z.string().regex(opaque),
		resource: z.string().max(2048),
	}),
]);
export const revocationRequest = z.strictObject({
	...clientProof,
	token: z.string().min(1).max(2048),
	token_type_hint: z.string().max(128).optional(),
});
export const consentDecision = z.strictObject({ accept: z.boolean() });

function parameters(params: URLSearchParams) {
	if (params.size !== new Set(params.keys()).size) return null;
	return Object.fromEntries(params);
}

export function mediaType(request: Request) {
	return request.headers
		.get("Content-Type")
		?.split(";", 1)[0]
		?.trim()
		.toLowerCase();
}

export async function readOAuthForm(request: Request) {
	if (
		new URL(request.url).search ||
		mediaType(request) !== "application/x-www-form-urlencoded"
	)
		return null;
	return parameters(new URLSearchParams(await request.text()));
}

function basicProof(value: string) {
	const encoded = /^Basic ([A-Za-z0-9+/]+=*)$/i.exec(value)?.[1];
	if (!encoded) return null;
	try {
		const raw = atob(encoded);
		const split = raw.indexOf(":");
		if (split < 0) return null;
		const decode = (part: string) =>
			decodeURIComponent(part.replaceAll("+", " "));
		return {
			client_id: decode(raw.slice(0, split)),
			client_secret: decode(raw.slice(split + 1)),
		};
	} catch (error) {
		if (
			!(
				error instanceof URIError ||
				(error instanceof DOMException &&
					error.name === "InvalidCharacterError")
			)
		)
			throw error;
		return null;
	}
}

export function authenticateClient(
	env: ClaudeBindings,
	request: Request,
	body: { client_id?: string | undefined; client_secret?: string | undefined },
) {
	const authorization = request.headers.get("Authorization");
	if (
		authorization !== null &&
		(body.client_id !== undefined || body.client_secret !== undefined)
	)
		return null;
	const input = authorization === null ? body : basicProof(authorization);
	if (!input?.client_id) return null;
	const client = registeredClient(env, input.client_id);
	if (!client) return null;
	if (!client.secret)
		return authorization === null && input.client_secret === undefined
			? input.client_id
			: null;
	const matches =
		input.client_secret !== undefined &&
		timingSafeEqual(
			Buffer.from(digest(client.secret)),
			Buffer.from(digest(input.client_secret)),
		);
	return matches ? input.client_id : null;
}

export function authorizationRequest(
	env: ClaudeBindings,
	resource: string,
	url: URL,
) {
	const input = authorization.safeParse(parameters(url.searchParams));
	if (!input.success || input.data.resource !== resource) return null;
	const client = registeredClient(env, input.data.client_id);
	if (!client || !callbackMatches(client, input.data.redirect_uri)) return null;
	return { ...input.data, clientName: client.name };
}

export function browserBinding(request: Request) {
	const prefix = `${browserCookie}=`;
	const values = request.headers
		.get("Cookie")
		?.split(";")
		.map((part) => part.trim())
		.filter((part) => part.startsWith(prefix));
	const value =
		values?.length === 1 ? values[0]?.slice(prefix.length) : undefined;
	return value && opaque.test(value) ? value : null;
}

export function bindingCookie(binding: string) {
	return `${browserCookie}=${binding}; Path=/; Max-Age=600; Secure; HttpOnly; SameSite=Lax`;
}

export async function startAuthorization(
	db: pg.Client,
	{ issuer, resource }: Audience,
	input: Authorization & { clientName: string },
	binding: string,
	session: PartnerSession | null,
) {
	const id = credential();
	const now = new Date();
	await db.query(
		`insert into doctorcre_auth.claude_continuation
		 (digest, browser_digest, partner_id, session_id, client_id, client_name, callback,
		  issuer, resource, scopes, state, challenge, created_at, expires_at)
		 values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
		[
			digest(id),
			digest(binding),
			session?.appUserId ?? null,
			session?.id ?? null,
			input.client_id,
			input.clientName,
			input.redirect_uri,
			issuer,
			resource,
			input.scope,
			input.state,
			input.code_challenge,
			now,
			new Date(now.getTime() + 600_000),
		],
	);
	return id;
}

type Step =
	| { kind: "resume" }
	| { kind: "view" }
	| { kind: "decide"; accept: boolean };
type Continuation = {
	partner_id: string | null;
	session_id: string | null;
	client_id: string;
	client_name: string;
	callback: string;
	scopes: Authorization["scope"];
	state: string;
	challenge: string;
	expires_at: Date;
};

export function continueAuthorization(
	db: pg.Client,
	env: ClaudeBindings,
	{ issuer, resource }: Audience,
	id: string,
	binding: string,
	session: PartnerSession,
	step: Step,
) {
	return transaction(db, async () => {
		const key = digest(id);
		const {
			rows: [flow],
		} = await db.query<Continuation>(
			`select partner_id, session_id, client_id, client_name, callback, scopes, state, challenge, expires_at
			 from doctorcre_auth.claude_continuation
			 where digest = $1 and browser_digest = $2 and issuer = $3 and resource = $4 for update`,
			[key, digest(binding), issuer, resource],
		);
		if (
			!flow ||
			(flow.session_id === null
				? step.kind !== "resume"
				: flow.session_id !== session.id ||
					flow.partner_id !== session.appUserId)
		)
			return null;
		const client = registeredClient(env, flow.client_id);
		if (!client || !callbackMatches(client, flow.callback)) return null;

		// Sign-out deletes this row. Hold it until the continuation decision commits.
		const {
			rows: [live],
		} = await db.query<{ expires_at: Date }>(
			`select s."expiresAt" as expires_at from doctorcre_auth.session s
			 join doctorcre_auth.partner p on p.auth_user_id = s."userId"
			 where s.id = $1 and p.app_user_id = $2 and s.origin = $3 for key share of s`,
			[session.id, session.appUserId, issuer],
		);
		const now = new Date();
		if (!live || live.expires_at <= now || flow.expires_at <= now) return null;
		if (step.kind === "resume") {
			if (flow.session_id === null)
				await db.query(
					"update doctorcre_auth.claude_continuation set partner_id = $2, session_id = $3 where digest = $1",
					[key, session.appUserId, session.id],
				);
			return {
				kind: "resume" as const,
				target: new URL(`/claude/consent/${id}`, issuer),
			};
		}
		if (step.kind === "view") {
			return {
				kind: "view" as const,
				details: {
					partner: session.actor.display,
					client: flow.client_name,
					scopes: flow.scopes,
					csrf_token: session.csrfToken,
				},
			};
		}

		await db.query(
			"delete from doctorcre_auth.claude_continuation where digest = $1",
			[key],
		);
		const target = new URL(flow.callback);
		target.searchParams.set("state", flow.state);
		target.searchParams.set("iss", issuer);
		if (!step.accept) target.searchParams.set("error", "access_denied");
		else {
			const code = credential();
			await db.query(
				`insert into doctorcre_auth.claude_code
				 (digest, partner_id, client_id, client_name, callback, issuer,
				  resource, scopes, challenge, created_at, expires_at)
				 values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
				[
					digest(code),
					session.appUserId,
					flow.client_id,
					flow.client_name,
					flow.callback,
					issuer,
					resource,
					flow.scopes,
					flow.challenge,
					now,
					new Date(now.getTime() + 60_000),
				],
			);
			target.searchParams.set("code", code);
		}
		return { kind: "decide" as const, target };
	});
}
