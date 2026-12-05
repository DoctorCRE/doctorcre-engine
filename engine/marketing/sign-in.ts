import { createHash, randomBytes } from "node:crypto";
import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	nextPartnerRead,
	nextTransaction,
	setNextReadViewer,
} from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { DATABASE_UNAVAILABLE, type DatabaseEnv } from "../reader.ts";
import {
	authorizeUrl,
	checkSignInState,
	exchangeCode,
	hasPublishingScopes,
	memberProfile,
	metaPage,
	type OAuthBindings,
	oauthClient,
	type Provider,
	pkceChallenge,
	providerSchema,
	signInState,
} from "./oauth-providers.ts";
import {
	dropToken,
	openSocialValue,
	type SocialToken,
	saveToken,
	sealSocialValue,
	socialTokenKey,
	socialTokenPrefix,
	TokenRejected,
} from "./social-token.ts";

type SocialSignInEnv = DatabaseEnv & {
	Bindings: OAuthBindings & {
		DATABASE_WRITER?: { connectionString: string };
		PARTNER_APP_ORIGIN?: string;
		SOCIAL_TOKENS?: Pick<KVNamespace, "get" | "put" | "delete" | "list">;
		SOCIAL_TOKEN_KEY?: string;
	};
};

type Platform = "linkedin" | "facebook" | "instagram" | "x";
type SocialAccount = {
	id: string;
	platform: Platform;
	owner_party_id: string;
	owner_kind: "person" | "company";
	platform_account_id: string | null;
};
type Partner = { id: string; is_account_partner: boolean };

const providerFor = {
	linkedin: "linkedin",
	facebook: "meta",
	instagram: "meta",
	x: "x",
} satisfies Record<Platform, Provider>;

const canConnect = (
	account: Pick<SocialAccount, "owner_party_id" | "owner_kind">,
	partner: Partner,
) =>
	account.owner_party_id === partner.id ||
	(account.owner_kind === "company" && partner.is_account_partner);

const unavailable = { error: "social_sign_in_unavailable" };
const unauthenticated = { error: "unauthenticated" };
const notFound = { error: "not_found" };
const notYourAccount = { error: "not_your_account" };
const invalidState = { error: "invalid_state" };
const uuid = z.guid();
const stateFormat = /^[A-Za-z0-9_-]{43}$/;
const stateTtl = 600;
const expiringWindow = 10 * 24 * 60 * 60_000;

const stateKey = (state: string) =>
	`sign_in_state:${createHash("sha256").update(state).digest("hex")}`;
const callbackUrl = (origin: string, provider: Provider) =>
	`${origin}/api/engine/marketing/sign-in/${provider}/callback`;
const accountRedirect = (
	outcome:
		| "cancelled"
		| "failed"
		| "missing_permission"
		| "wrong_account"
		| "connected",
) => `/marketing?tab=accounts&sign_in=${outcome}`;

function partnerBySlug(db: Transaction<DB>, slug: string) {
	return sql<Partner>`
		select id, is_account_partner from app_user where slug = ${slug}
	`
		.execute(db)
		.then(({ rows }) => rows[0]);
}

function accountById(db: Transaction<DB>, id: string) {
	return sql<SocialAccount>`
		select a.id, a.platform, a.owner_party_id, p.kind as owner_kind, a.platform_account_id
		from social_account a join party p on p.id = a.owner_party_id
		where a.id = ${id}
	`
		.execute(db)
		.then(({ rows }) => rows[0]);
}

type AccountListRow = Pick<
	SocialAccount,
	"id" | "platform" | "owner_party_id" | "owner_kind"
> & {
	handle: string;
	owner_slug: string | null;
	owner_name: string;
	direct_from: string | null;
	signed_in_at: string | null;
	expires_at: string | null;
	signed_in_by: { slug: string; name: string } | null;
	scopes: string[] | null;
};

async function accountList(db: Transaction<DB>, userId: string) {
	const {
		rows: [partner],
	} = await sql<Partner>`
		select id, is_account_partner from app_user where id = ${userId}
	`.execute(db);
	if (!partner) return null;
	const { rows } = await sql<AccountListRow>`
		select a.id, a.platform, a.handle, p.id as owner_party_id, p.kind as owner_kind,
			case when p.kind = 'person' then owner_user.slug end as owner_slug,
			p.name as owner_name, to_jsonb(a.engine_publishes_from) #>> '{}' as direct_from,
			to_jsonb(s.signed_in_at) #>> '{}' as signed_in_at,
			to_jsonb(s.expires_at) #>> '{}' as expires_at, s.scopes,
			case when actor.id is not null then jsonb_build_object('slug', actor.slug, 'name', actor_party.name)
			end as signed_in_by
		from social_account a join party p on p.id = a.owner_party_id
		left join app_user owner_user on owner_user.id = p.id
		left join lateral (
			select signed_in_at, expires_at, scopes, signed_in_by_user_id
			from social_sign_in where social_account_id = a.id
			order by signed_in_at desc limit 1
		) s on true
		left join app_user actor on actor.id = s.signed_in_by_user_id
		left join party actor_party on actor_party.id = actor.id
		order by array_position(array['linkedin', 'facebook', 'instagram', 'x'], a.platform),
			lower(a.handle), a.id
	`.execute(db);
	return { partner, rows };
}

function connection(row: AccountListRow, hasToken: boolean, now: number) {
	if (!hasToken)
		return {
			state: "not_connected",
			signed_in_at: null,
			expires_at: null,
			signed_in_by: null,
			scopes: [],
		};
	const expiry = row.expires_at ? Date.parse(row.expires_at) : Infinity;
	return {
		state:
			expiry <= now
				? "expired"
				: expiry <= now + expiringWindow
					? "expiring"
					: "connected",
		signed_in_at: row.signed_in_at,
		expires_at: row.expires_at,
		signed_in_by: row.signed_in_by,
		scopes: row.scopes ?? [],
	};
}

export const socialSignIn = new Hono<SocialSignInEnv>();

socialSignIn.get("/marketing/accounts", async (c) => {
	const { DATABASE, SOCIAL_TOKENS } = c.env;
	if (!DATABASE) return c.json(DATABASE_UNAVAILABLE, 503);
	if (!SOCIAL_TOKENS) return c.json(unavailable, 503);
	const result = await nextPartnerRead(
		DATABASE.connectionString,
		c.get("partner")?.slug ?? "",
		async (db, id) => (id ? accountList(db, id) : null),
	);
	if (!result) return c.json(unauthenticated, 422);
	const { keys } = await SOCIAL_TOKENS.list({ prefix: socialTokenPrefix });
	const present = new Set(keys.map(({ name }) => name));
	const now = Date.now();
	return c.json({
		accounts: result.rows.map((row) => ({
			id: row.id,
			platform: row.platform,
			handle: row.handle,
			owner: {
				id: row.owner_party_id,
				slug: row.owner_slug,
				name: row.owner_name,
				kind: row.owner_kind,
			},
			publisher: { direct_from: row.direct_from },
			connection: connection(row, present.has(socialTokenKey(row.id)), now),
			can_connect: canConnect(row, result.partner),
		})),
	});
});

socialSignIn.get("/marketing/accounts/:id/connect", async (c) => {
	const id = c.req.param("id");
	if (!uuid.safeParse(id).success) return c.json(notFound, 404);
	const { DATABASE_WRITER, SOCIAL_TOKENS, SOCIAL_TOKEN_KEY } = c.env;
	if (!DATABASE_WRITER || !SOCIAL_TOKENS || !SOCIAL_TOKEN_KEY)
		return c.json(unavailable, 503);
	const slug = c.get("partner")?.slug ?? "";
	const { partner, account } = await nextTransaction(
		DATABASE_WRITER.connectionString,
		"job",
		async (db) => {
			const partner = await partnerBySlug(db, slug);
			return {
				partner,
				account: partner ? await accountById(db, id) : undefined,
			};
		},
	);
	if (!partner) return c.json(unauthenticated, 422);
	if (!account) return c.json(notFound, 404);
	if (!canConnect(account, partner)) return c.json(notYourAccount, 403);
	const provider = providerFor[account.platform];
	const client = oauthClient(c.env, provider);
	const origin = c.env.PARTNER_APP_ORIGIN;
	if (!client || !origin) return c.json(unavailable, 503);
	const state = randomBytes(32).toString("base64url");
	const verifier =
		provider === "x" ? randomBytes(32).toString("base64url") : null;
	const name = stateKey(state);
	const record = {
		social_account_id: account.id,
		user_id: partner.id,
		provider,
		code_verifier: verifier,
		expires_at: new Date(Date.now() + stateTtl * 1000).toISOString(),
	};
	const sealed = await sealSocialValue(SOCIAL_TOKEN_KEY, name, record).catch(
		(error: unknown) => {
			if (error instanceof TokenRejected) return null;
			throw error;
		},
	);
	if (sealed === null) return c.json(unavailable, 503);
	await SOCIAL_TOKENS.put(name, sealed, { expirationTtl: stateTtl });
	c.header("Cache-Control", "no-store");
	return c.redirect(
		authorizeUrl({
			provider,
			client_id: client.id,
			redirect_uri: callbackUrl(origin, provider),
			state,
			code_challenge: verifier ? await pkceChallenge({ verifier }) : null,
		}),
	);
});

type Identified = { id: string; token: SocialToken };

async function identifyAccounts(
	db: Transaction<DB>,
	account: SocialAccount,
	grant: Awaited<ReturnType<typeof exchangeCode>>,
): Promise<Identified[]> {
	const { platform } = account;
	if (platform === "linkedin" || platform === "x") {
		const profile = await memberProfile(platform, grant.access_token);
		if (
			account.platform_account_id !== null &&
			account.platform_account_id !== profile.platform_account_id
		)
			return [];
		return [
			{ id: account.id, token: { provider: platform, ...grant, ...profile } },
		];
	}
	const page = await metaPage(
		grant.access_token,
		platform,
		account.platform_account_id,
	);
	if (!page || !account.platform_account_id) return [];
	const linkedPlatform = platform === "facebook" ? "instagram" : "facebook";
	const linkedId =
		platform === "facebook" ? page.instagram_business_account?.id : page.id;
	const { rows } = linkedId
		? await sql<{ id: string; platform_account_id: string }>`
			select id, platform_account_id from social_account
			where owner_party_id = ${account.owner_party_id} and platform = ${linkedPlatform}
				and platform_account_id = ${linkedId}
		`.execute(db)
		: { rows: [] };
	return [account, ...rows].flatMap(({ id, platform_account_id }) =>
		platform_account_id
			? [
					{
						id,
						token: {
							provider: "meta",
							access_token: page.access_token,
							refresh_token: null,
							access_expires_at: null,
							refresh_expires_at: null,
							scopes: grant.scopes,
							platform_account_id,
							long_posts: false,
						},
					},
				]
			: [],
	);
}

async function recordSignIn(
	db: Transaction<DB>,
	partner: Partner,
	accounts: Identified[],
) {
	await setNextReadViewer(db, partner.id);
	for (const { id, token } of accounts) {
		await sql`
			update social_account set platform_account_id = ${token.platform_account_id}
			where id = ${id} and platform_account_id is null
		`.execute(db);
		await sql`
			insert into social_sign_in (social_account_id, platform_account_id, signed_in_by_user_id, signed_in_at, expires_at, scopes)
			values (${id}, ${token.platform_account_id}, ${partner.id}, now(),
				${token.provider === "x" ? null : (token.refresh_expires_at ?? token.access_expires_at)},
				${token.scopes}::text[])
		`.execute(db);
	}
}

socialSignIn.get("/marketing/sign-in/:provider/callback", async (c) => {
	const parsed = providerSchema.safeParse(c.req.param("provider"));
	if (!parsed.success) return c.json(notFound, 404);
	const provider = parsed.data;
	const state = c.req.query("state");
	if (!state || !stateFormat.test(state)) return c.json(invalidState, 400);
	const { DATABASE_WRITER, SOCIAL_TOKENS, SOCIAL_TOKEN_KEY } = c.env;
	if (!DATABASE_WRITER || !SOCIAL_TOKENS || !SOCIAL_TOKEN_KEY)
		return c.json(unavailable, 503);
	const slug = c.get("partner")?.slug ?? "";
	const result = await nextTransaction(
		DATABASE_WRITER.connectionString,
		"save",
		async (db) => {
			const partner = await partnerBySlug(db, slug);
			if (!partner) return "unauthenticated";
			const name = stateKey(state);
			const sealed = await SOCIAL_TOKENS.get(name);
			if (sealed === null) return "invalid_state";
			await SOCIAL_TOKENS.delete(name);
			const record = await openSocialValue(
				SOCIAL_TOKEN_KEY,
				name,
				sealed,
				signInState,
			).catch((error: unknown) => {
				if (error instanceof TokenRejected) return null;
				throw error;
			});
			if (!record) return "invalid_state";
			const verified = checkSignInState({
				record,
				provider,
				user_id: partner.id,
				now: new Date().toISOString(),
			});
			if (verified.result !== "ok") return "invalid_state";
			if (c.req.query("error") !== undefined) return "cancelled";
			const code = c.req.query("code");
			const client = oauthClient(c.env, provider);
			const origin = c.env.PARTNER_APP_ORIGIN;
			if (!code || !client || !origin) return "failed";
			const grant = await exchangeCode({
				provider,
				client,
				code,
				redirect_uri: callbackUrl(origin, provider),
				code_verifier: verified.code_verifier,
			}).catch(() => null);
			if (!grant) return "failed";
			if (!hasPublishingScopes(provider, grant.scopes))
				return "missing_permission";
			const account = await accountById(db, verified.social_account_id);
			if (
				!account ||
				providerFor[account.platform] !== provider ||
				!canConnect(account, partner)
			)
				return "wrong_account";
			const identified = await identifyAccounts(db, account, grant).catch(
				() => null,
			);
			if (!identified) return "failed";
			if (!identified.length) return "wrong_account";
			await recordSignIn(db, partner, identified);
			for (const { id, token } of identified)
				await saveToken({ SOCIAL_TOKENS, SOCIAL_TOKEN_KEY }, id, token);
			return "connected";
		},
	).catch(() => "failed" as const);
	if (result === "unauthenticated") return c.json(unauthenticated, 422);
	if (result === "invalid_state") return c.json(invalidState, 400);
	c.header("Cache-Control", "no-store");
	return c.redirect(accountRedirect(result));
});

socialSignIn.post("/marketing/accounts/:id/disconnect", async (c) => {
	const id = c.req.param("id");
	if (!uuid.safeParse(id).success) return c.json(notFound, 404);
	const { DATABASE, SOCIAL_TOKENS, SOCIAL_TOKEN_KEY } = c.env;
	if (!DATABASE || !SOCIAL_TOKENS || !SOCIAL_TOKEN_KEY)
		return c.json(unavailable, 503);
	const result = await nextPartnerRead(
		DATABASE.connectionString,
		c.get("partner")?.slug ?? "",
		async (db, idForPartner) => {
			if (!idForPartner) return "unauthenticated";
			const {
				rows: [partner],
			} = await sql<Partner>`
				select id, is_account_partner from app_user where id = ${idForPartner}
			`.execute(db);
			if (!partner) return "unauthenticated";
			const account = await accountById(db, id);
			if (!account) return "not_found";
			if (!canConnect(account, partner)) return "not_your_account";
			return "allowed";
		},
	);
	if (result === "unauthenticated") return c.json(unauthenticated, 422);
	if (result === "not_found") return c.json(notFound, 404);
	if (result === "not_your_account") return c.json(notYourAccount, 403);
	await dropToken({ SOCIAL_TOKENS }, id);
	return c.json({ disconnected: true });
});
