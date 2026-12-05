import { Buffer } from "node:buffer";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { DB } from "../next-database.d.ts";
import {
	type OAuthBindings,
	OAuthRefused,
	oauthClient,
	providerSchema,
	refreshGrant,
} from "./oauth-providers.ts";

const expiresAt = z.iso.datetime({ offset: true }).nullable();
const socialToken = z.strictObject({
	provider: providerSchema,
	access_token: z.string().min(1),
	refresh_token: z.string().min(1).nullable(),
	access_expires_at: expiresAt,
	refresh_expires_at: expiresAt,
	scopes: z.array(z.string()),
	platform_account_id: z.string().min(1),
	long_posts: z.boolean(),
});
export type SocialToken = z.infer<typeof socialToken>;

type TokenKV = Pick<KVNamespace, "get" | "put" | "delete">;
type TokenStorage = {
	SOCIAL_TOKENS: TokenKV;
	SOCIAL_TOKEN_KEY: string;
};

export const socialTokenPrefix = "social_token:";
export const socialTokenKey = (id: string) => socialTokenPrefix + id;

export class TokenRejected extends Error {
	constructor() {
		super("Sealed social token rejected");
		this.name = "TokenRejected";
	}
}

/** The publisher must ask the partner to reconnect the social account. @public */
export class NeedsSignIn extends Error {
	constructor() {
		super("Social account needs sign-in");
		this.name = "NeedsSignIn";
	}
}

async function importKey(key: string) {
	const bytes = Buffer.from(key, "base64");
	if (bytes.length !== 32 || bytes.toString("base64") !== key)
		throw new TokenRejected();
	return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [
		"encrypt",
		"decrypt",
	]);
}

function cipher(iv: Uint8Array<ArrayBuffer>, name: string) {
	return {
		name: "AES-GCM",
		iv,
		additionalData: new TextEncoder().encode(name),
	};
}

export async function sealSocialValue(
	key: string,
	name: string,
	value: object,
) {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ciphertext = await crypto.subtle.encrypt(
		cipher(iv, name),
		await importKey(key),
		new TextEncoder().encode(JSON.stringify(value)),
	);
	return `v1.${Buffer.from(iv).toString("base64url")}.${Buffer.from(ciphertext).toString("base64url")}`;
}

export async function openSocialValue<T>(
	key: string,
	name: string,
	sealed: string,
	schema: z.ZodType<T>,
): Promise<T> {
	try {
		const [version, nonce, payload, ...extra] = sealed.split(".");
		if (version !== "v1" || !nonce || !payload || extra.length)
			throw new TokenRejected();
		const iv = Buffer.from(nonce, "base64url");
		const ciphertext = Buffer.from(payload, "base64url");
		if (
			iv.length !== 12 ||
			iv.toString("base64url") !== nonce ||
			ciphertext.toString("base64url") !== payload
		)
			throw new TokenRejected();
		const value = await crypto.subtle.decrypt(
			cipher(iv, name),
			await importKey(key),
			ciphertext,
		);
		return schema.parse(JSON.parse(new TextDecoder().decode(value)));
	} catch {
		throw new TokenRejected();
	}
}

/** Seals a token for one social account. @public */
export function sealToken({
	key,
	social_account_id,
	token,
}: {
	key: string;
	social_account_id: string;
	token: SocialToken;
}) {
	return sealSocialValue(
		key,
		socialTokenKey(social_account_id),
		socialToken.parse(token),
	);
}

/** Opens a token bound to the given social account. @public */
export function openToken({
	key,
	social_account_id,
	sealed,
}: {
	key: string;
	social_account_id: string;
	sealed: string;
}) {
	return openSocialValue(
		key,
		socialTokenKey(social_account_id),
		sealed,
		socialToken,
	);
}

async function loadToken(env: TokenStorage, id: string) {
	const sealed = await env.SOCIAL_TOKENS.get(socialTokenKey(id));
	if (sealed === null) return null;
	return openToken({
		key: env.SOCIAL_TOKEN_KEY,
		social_account_id: id,
		sealed,
	});
}

export async function saveToken(
	env: TokenStorage,
	id: string,
	token: SocialToken,
) {
	const sealed = await sealToken({
		key: env.SOCIAL_TOKEN_KEY,
		social_account_id: id,
		token,
	});
	await env.SOCIAL_TOKENS.put(socialTokenKey(id), sealed);
}

export function dropToken(
	env: Pick<TokenStorage, "SOCIAL_TOKENS">,
	id: string,
) {
	return env.SOCIAL_TOKENS.delete(socialTokenKey(id));
}

async function signedInToken(env: TokenStorage, id: string) {
	const token = await loadToken(env, id).catch((error: unknown) => {
		if (error instanceof TokenRejected) throw new NeedsSignIn();
		throw error;
	});
	if (token === null) throw new NeedsSignIn();
	return token;
}

const refreshDue = (token: SocialToken) =>
	token.access_expires_at !== null &&
	Date.parse(token.access_expires_at) <= Date.now() + 5 * 60_000;

/** Loads or refreshes the publisher's token inside its transaction. @public */
export async function freshToken(
	env: Partial<TokenStorage> & OAuthBindings,
	tx: Transaction<DB>,
	social_account_id: string,
) {
	const { SOCIAL_TOKENS, SOCIAL_TOKEN_KEY } = env;
	if (!SOCIAL_TOKENS || !SOCIAL_TOKEN_KEY) throw new NeedsSignIn();
	const storage = { SOCIAL_TOKENS, SOCIAL_TOKEN_KEY };
	const existing = await signedInToken(storage, social_account_id);
	if (!refreshDue(existing)) return existing;
	if (!existing.refresh_token) throw new NeedsSignIn();
	await sql`select pg_advisory_xact_lock(hashtextextended('social_token ' || ${social_account_id}::text, 0))`.execute(
		tx,
	);
	const token = await signedInToken(storage, social_account_id);
	if (!refreshDue(token)) return token;
	const client = oauthClient(env, token.provider);
	if (!token.refresh_token || token.provider === "meta" || !client)
		throw new NeedsSignIn();
	try {
		const grant = await refreshGrant(
			token.provider,
			client,
			token.refresh_token,
		);
		const refreshed = {
			...token,
			...grant,
			refresh_token: grant.refresh_token ?? token.refresh_token,
			refresh_expires_at: grant.refresh_expires_at ?? token.refresh_expires_at,
			scopes: grant.scopes ?? token.scopes,
		};
		await saveToken(storage, social_account_id, refreshed);
		return refreshed;
	} catch (error) {
		if (error instanceof OAuthRefused && error.invalidGrant)
			await dropToken(storage, social_account_id);
		throw new NeedsSignIn();
	}
}
