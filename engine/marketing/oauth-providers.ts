import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { z } from "zod";

export const providerSchema = z.enum(["linkedin", "meta", "x"]);
export type Provider = z.infer<typeof providerSchema>;

const graph = "https://graph.facebook.com/v25.0";
const providers = {
	linkedin: {
		authorize: "https://www.linkedin.com/oauth/v2/authorization",
		token: "https://www.linkedin.com/oauth/v2/accessToken",
		scopes: "openid profile w_member_social",
	},
	meta: {
		authorize: "https://www.facebook.com/v25.0/dialog/oauth",
		token: `${graph}/oauth/access_token`,
		scopes:
			"pages_show_list,pages_read_engagement,pages_manage_posts,instagram_basic,instagram_content_publish,business_management",
	},
	x: {
		authorize: "https://x.com/i/oauth2/authorize",
		token: "https://api.x.com/2/oauth2/token",
		scopes: "tweet.read tweet.write users.read media.write offline.access",
	},
};

export type OAuthBindings = {
	LINKEDIN_CLIENT_ID?: string;
	LINKEDIN_CLIENT_SECRET?: string;
	META_APP_ID?: string;
	META_APP_SECRET?: string;
	X_CLIENT_ID?: string;
	X_CLIENT_SECRET?: string;
};

export function oauthClient(env: OAuthBindings, provider: Provider) {
	const clients = {
		linkedin: [env.LINKEDIN_CLIENT_ID, env.LINKEDIN_CLIENT_SECRET],
		meta: [env.META_APP_ID, env.META_APP_SECRET],
		x: [env.X_CLIENT_ID, env.X_CLIENT_SECRET],
	};
	const [id, secret] = clients[provider];
	return id && secret ? { id, secret } : null;
}

type Client = NonNullable<ReturnType<typeof oauthClient>>;

export async function pkceChallenge({ verifier }: { verifier: string }) {
	return createHash("sha256").update(verifier).digest("base64url");
}

export function authorizeUrl({
	provider,
	client_id,
	redirect_uri,
	state,
	code_challenge,
}: {
	provider: Provider;
	client_id: string;
	redirect_uri: string;
	state: string;
	code_challenge: string | null;
}) {
	const config = providers[provider];
	const query = new URLSearchParams({
		response_type: "code",
		client_id,
		redirect_uri,
		scope: config.scopes,
		state,
	});
	if (provider === "x" && code_challenge !== null) {
		query.set("code_challenge", code_challenge);
		query.set("code_challenge_method", "S256");
	}
	return `${config.authorize}?${query}`;
}

export const signInState = z.strictObject({
	social_account_id: z.uuid(),
	user_id: z.uuid(),
	provider: providerSchema,
	code_verifier: z.string().nullable(),
	expires_at: z.iso.datetime({ offset: true }),
});
type SignInState = z.infer<typeof signInState>;

export function checkSignInState({
	record,
	provider,
	user_id,
	now,
}: {
	record: SignInState;
	provider: Provider;
	user_id: string;
	now: string;
}) {
	if (Date.parse(record.expires_at) <= Date.parse(now))
		return { result: "expired" } as const;
	if (record.provider !== provider)
		return { result: "wrong_provider" } as const;
	if (record.user_id !== user_id) return { result: "wrong_user" } as const;
	return {
		result: "ok",
		social_account_id: record.social_account_id,
		code_verifier: record.code_verifier,
	} as const;
}

export class OAuthRefused extends Error {
	readonly invalidGrant: boolean;

	constructor(invalidGrant = false) {
		super("Social OAuth request failed");
		this.invalidGrant = invalidGrant;
	}
}

async function providerJson<T>(
	schema: z.ZodType<T>,
	url: string,
	request: RequestInit,
): Promise<T> {
	const response = await fetch(url, {
		...request,
		redirect: "manual",
		signal: AbortSignal.timeout(15_000),
	});
	const body: unknown = await response.json().catch(() => null);
	if (!response.ok) {
		throw new OAuthRefused(
			response.status >= 400 &&
				z.object({ error: z.literal("invalid_grant") }).safeParse(body).success,
		);
	}
	const parsed = schema.safeParse(body);
	if (!parsed.success) throw new OAuthRefused();
	return parsed.data;
}

const tokenGrant = z.object({
	access_token: z.string().min(1),
	refresh_token: z.string().min(1).optional(),
	expires_in: z.number().positive().optional(),
	refresh_token_expires_in: z.number().positive().optional(),
	scope: z.string().optional(),
});

function requestToken(
	provider: Provider,
	client: Client,
	params: Record<string, string>,
) {
	const url = providers[provider].token;
	if (provider === "meta") {
		const query = new URLSearchParams({
			...params,
			client_id: client.id,
			client_secret: client.secret,
		});
		return providerJson(tokenGrant, `${url}?${query}`, {});
	}
	const body = new URLSearchParams(params);
	const headers = new Headers();
	if (provider === "x") {
		const username = encodeURIComponent(client.id);
		const password = encodeURIComponent(client.secret);
		const credentials = Buffer.from(`${username}:${password}`).toString(
			"base64",
		);
		headers.set("Authorization", `Basic ${credentials}`);
	} else {
		body.set("client_id", client.id);
		body.set("client_secret", client.secret);
	}
	return providerJson(tokenGrant, url, { method: "POST", headers, body });
}

const splitScopes = (scope: string) => scope.split(/[\s,]+/).filter(Boolean);
export function hasPublishingScopes(provider: Provider, scopes: string[]) {
	return splitScopes(providers[provider].scopes).every((scope) =>
		scopes.includes(scope),
	);
}

function tokenDetails(grant: z.infer<typeof tokenGrant>, provider: Provider) {
	const now = Date.now();
	const expiry = (seconds: number | undefined) =>
		seconds === undefined ? null : new Date(now + seconds * 1000).toISOString();
	return {
		access_token: grant.access_token,
		refresh_token: grant.refresh_token ?? null,
		access_expires_at: expiry(grant.expires_in),
		refresh_expires_at:
			provider === "linkedin" ? expiry(grant.refresh_token_expires_in) : null,
		scopes: grant.scope === undefined ? null : splitScopes(grant.scope),
	};
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

export async function exchangeCode({
	provider,
	client,
	code,
	redirect_uri,
	code_verifier,
}: {
	provider: Provider;
	client: Client;
	code: string;
	redirect_uri: string;
	code_verifier: string | null;
}) {
	const params = { grant_type: "authorization_code", code, redirect_uri };
	if (provider === "x" && code_verifier === null) throw new OAuthRefused();
	const grant = await requestToken(provider, client, {
		...params,
		...(provider === "x" && code_verifier ? { code_verifier } : {}),
	});
	if (provider !== "meta") {
		const token = tokenDetails(grant, provider);
		return { ...token, scopes: token.scopes ?? [] };
	}
	const longLived = await requestToken(provider, client, {
		grant_type: "fb_exchange_token",
		fb_exchange_token: grant.access_token,
	});
	const permissions = z.object({
		data: z.array(z.object({ permission: z.string(), status: z.string() })),
	});
	const scope = longLived.scope ?? grant.scope;
	const scopes =
		scope === undefined
			? (
					await providerJson(permissions, `${graph}/me/permissions`, {
						headers: bearer(longLived.access_token),
					})
				).data
					.filter(({ status }) => status === "granted")
					.map(({ permission }) => permission)
			: splitScopes(scope);
	return { ...tokenDetails(longLived, provider), scopes };
}

export async function refreshGrant(
	provider: Exclude<Provider, "meta">,
	client: Client,
	refresh_token: string,
) {
	return tokenDetails(
		await requestToken(provider, client, {
			grant_type: "refresh_token",
			refresh_token,
		}),
		provider,
	);
}

export async function memberProfile(
	provider: Exclude<Provider, "meta">,
	access_token: string,
) {
	const headers = bearer(access_token);
	if (provider === "linkedin") {
		const { sub } = await providerJson(
			z.object({ sub: z.string().min(1) }),
			"https://api.linkedin.com/v2/userinfo",
			{ headers },
		);
		return { platform_account_id: sub, long_posts: false };
	}
	const { data } = await providerJson(
		z.object({
			data: z.object({
				id: z.string().min(1),
				subscription_type: z.string().optional(),
			}),
		}),
		"https://api.x.com/2/users/me?user.fields=subscription_type",
		{ headers },
	);
	return {
		platform_account_id: data.id,
		long_posts:
			data.subscription_type === "Premium" ||
			data.subscription_type === "PremiumPlus",
	};
}

const metaPages = z.object({
	data: z.array(
		z.object({
			id: z.string().min(1),
			access_token: z.string().min(1),
			instagram_business_account: z
				.object({ id: z.string().min(1) })
				.optional(),
		}),
	),
	paging: z
		.object({
			next: z.string().optional(),
			cursors: z.object({ after: z.string() }).optional(),
		})
		.optional(),
});

export async function metaPage(
	access_token: string,
	platform: "facebook" | "instagram",
	platform_account_id: string | null,
) {
	if (platform_account_id === null) return null;
	const query = new URLSearchParams({
		fields: "id,access_token,instagram_business_account",
	});
	const headers = bearer(access_token);
	for (;;) {
		const { data, paging } = await providerJson(
			metaPages,
			`${graph}/me/accounts?${query}`,
			{ headers },
		);
		const page = data.find(
			(page) =>
				(platform === "facebook"
					? page.id
					: page.instagram_business_account?.id) === platform_account_id,
		);
		if (page) return page;
		const after = paging?.next && paging.cursors?.after;
		if (!after || after === query.get("after")) return null;
		query.set("after", after);
	}
}
