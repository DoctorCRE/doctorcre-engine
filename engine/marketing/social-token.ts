import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { sql } from "kysely";
import { z } from "zod";
import { nextTransaction } from "../next-connection.ts";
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

/** Another worker is currently refreshing this account's token. @public */
export class RefreshInFlight extends Error {
	constructor() {
		super("Social account token refresh in flight");
		this.name = "RefreshInFlight";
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

const refreshCooldownMs = 30_000;
const maxRefreshAttempts = 32;

function claimUuid(hash: string, attempt: number) {
	const hex = createHash("sha256")
		.update(`${hash}:${attempt}`)
		.digest("hex")
		.slice(0, 32);
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

async function claimRefresh(
	connection: string,
	social_account_id: string,
	refresh_token: string,
): Promise<boolean> {
	const hash = createHash("sha256")
		.update(`social-token-refresh:${social_account_id}:${refresh_token}`)
		.digest("hex");
	const now = new Date();
	const keys = Array.from({ length: maxRefreshAttempts }, (_, index) =>
		claimUuid(hash, index),
	);
	return nextTransaction(connection, "save", async (tx) => {
		await sql`select pg_advisory_xact_lock(hashtextextended('social_token ' || ${social_account_id}::text, 0))`.execute(
			tx,
		);
		const rows = await tx
			.selectFrom("save_receipt")
			.select(["idempotency_key", "created_at"])
			.where("idempotency_key", "in", keys)
			.limit(maxRefreshAttempts)
			.execute();
		const latest = rows.reduce(
			(max, row) => Math.max(max, Date.parse(row.created_at)),
			Number.NEGATIVE_INFINITY,
		);
		if (now.getTime() - latest < refreshCooldownMs) return false;
		const used = new Set(rows.map((row) => row.idempotency_key));
		const nextKey = keys.find((key) => !used.has(key));
		if (!nextKey) return false;
		await tx
			.insertInto("save_receipt")
			.values({
				idempotency_key: nextKey,
				created_at: now.toISOString(),
				verb: "social-token-refresh",
				request_hash: hash,
				answer: {},
			})
			.execute();
		return true;
	});
}

/** Loads or refreshes the publisher's token outside any open transaction. @public */
export async function freshToken(
	env: Partial<TokenStorage> & OAuthBindings,
	connection: string,
	social_account_id: string,
) {
	const { SOCIAL_TOKENS, SOCIAL_TOKEN_KEY } = env;
	if (!SOCIAL_TOKENS || !SOCIAL_TOKEN_KEY) throw new NeedsSignIn();
	const storage = { SOCIAL_TOKENS, SOCIAL_TOKEN_KEY };
	const existing = await signedInToken(storage, social_account_id);
	if (!refreshDue(existing)) return existing;
	const client = oauthClient(env, existing.provider);
	if (!existing.refresh_token || existing.provider === "meta" || !client)
		throw new NeedsSignIn();
	const claimed = await claimRefresh(
		connection,
		social_account_id,
		existing.refresh_token,
	);
	const token = await signedInToken(storage, social_account_id);
	if (!refreshDue(token)) return token;
	if (!claimed) throw new RefreshInFlight();
	if (!token.refresh_token || token.provider === "meta")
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
