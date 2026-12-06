import { createHash, randomBytes } from "node:crypto";
import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { failureKind } from "../failure.ts";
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
const callbackQuery = z.object({
	state: z.string().regex(stateFormat),
	error: z.string().optional(),
	code: z.string().optional(),
});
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

function accountById(db: Transaction<DB>, id: string, lock = false) {
	return sql<SocialAccount>`
		select a.id, a.platform, a.owner_party_id, p.kind as owner_kind, a.platform_account_id
		from social_account a join party p on p.id = a.owner_party_id
		where a.id = ${id} ${lock ? sql`for no key update of a` : sql``}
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

async function identifyAccount(
	account: SocialAccount,
	grant: Awaited<ReturnType<typeof exchangeCode>>,
) {
	const { platform } = account;
	if (platform === "linkedin" || platform === "x") {
		const profile = await memberProfile(platform, grant.access_token);
		if (
			account.platform_account_id !== null &&
			account.platform_account_id !== profile.platform_account_id
		)
			return null;
		return {
			token: { provider: platform, ...grant, ...profile } satisfies SocialToken,
			linked: null,
		};
	}
	const page = await metaPage(
		grant.access_token,
		platform,
		account.platform_account_id,
	);
	if (!page || !account.platform_account_id) return null;
	const linkedId =
		platform === "facebook" ? page.instagram_business_account?.id : page.id;
	return {
		token: {
			provider: "meta",
			access_token: page.access_token,
			refresh_token: null,
			access_expires_at: null,
			refresh_expires_at: null,
			scopes: grant.scopes,
			platform_account_id: account.platform_account_id,
			long_posts: false,
		} satisfies SocialToken,
		linked: linkedId
			? {
					platform: platform === "facebook" ? "instagram" : "facebook",
					id: linkedId,
				}
			: null,
	};
}

async function recordSignIn(
	db: Transaction<DB>,
	partner: Partner,
	accounts: Identified[],
) {
	await setNextReadViewer(db, partner.id);
	const identities = accounts.map(
		({ id, token }) => sql`(${id}::uuid, ${token.platform_account_id}::text)`,
	);
	await sql`
		update social_account as account set platform_account_id = identified.platform_account_id
		from (values ${sql.join(identities)}) as identified(id, platform_account_id)
		where account.id = identified.id and account.platform_account_id is null
	`.execute(db);
	await db
		.insertInto("social_sign_in")
		.values(
			accounts.map(({ id, token }) => ({
				social_account_id: id,
				platform_account_id: token.platform_account_id,
				signed_in_by_user_id: partner.id,
				signed_in_at: sql<string>`now()`,
				expires_at:
					token.provider === "x"
						? null
						: (token.refresh_expires_at ?? token.access_expires_at),
				scopes: token.scopes,
			})),
		)
		.execute();
}

type TokenStorage = Parameters<typeof saveToken>[0];

async function consumeState(storage: TokenStorage, state: string) {
	const name = stateKey(state);
	const sealed = await storage.SOCIAL_TOKENS.get(name);
	if (sealed === null) return null;
	await storage.SOCIAL_TOKENS.delete(name);
	return openSocialValue(
		storage.SOCIAL_TOKEN_KEY,
		name,
		sealed,
		signInState,
	).catch((error: unknown) => {
		if (error instanceof TokenRejected) return null;
		throw error;
	});
}

async function saveConnection(
	db: Transaction<DB>,
	partner: Partner,
	account: SocialAccount,
	identity: NonNullable<Awaited<ReturnType<typeof identifyAccount>>>,
	storage: TokenStorage,
) {
	const { token, linked } = identity;
	const current = await accountById(db, account.id, true);
	if (
		!current ||
		!canConnect(current, partner) ||
		current.platform !== account.platform ||
		(current.platform_account_id !== null &&
			current.platform_account_id !== token.platform_account_id)
	)
		return "wrong_account";
	const identified: Identified[] = [{ id: current.id, token }];
	if (linked) {
		const { rows } = await sql<{ id: string }>`
			select id from social_account
			where owner_party_id = ${current.owner_party_id} and platform = ${linked.platform}
				and platform_account_id = ${linked.id}
		`.execute(db);
		identified.push(
			...rows.map(({ id }) => ({
				id,
				token: { ...token, platform_account_id: linked.id },
			})),
		);
	}
	await recordSignIn(db, partner, identified);
	for (const { id, token } of identified) await saveToken(storage, id, token);
	return "connected";
}

async function finishSignIn({
	env,
	connection,
	storage,
	slug,
	provider,
	query,
}: {
	env: SocialSignInEnv["Bindings"];
	connection: string;
	storage: TokenStorage;
	slug: string;
	provider: Provider;
	query: z.infer<typeof callbackQuery>;
}) {
	const partner = await nextTransaction(connection, "job", (db) =>
		partnerBySlug(db, slug),
	);
	if (!partner) return "unauthenticated";
	const record = await consumeState(storage, query.state);
	if (!record) return "invalid_state";
	const verified = checkSignInState({
		record,
		provider,
		user_id: partner.id,
		now: new Date().toISOString(),
	});
	if (verified.result !== "ok") return "invalid_state";
	if (query.error !== undefined) return "cancelled";
	const client = oauthClient(env, provider);
	const origin = env.PARTNER_APP_ORIGIN;
	if (!query.code || !client || !origin) return "failed";
	const grant = await exchangeCode({
		provider,
		client,
		code: query.code,
		redirect_uri: callbackUrl(origin, provider),
		code_verifier: verified.code_verifier,
	});
	if (!hasPublishingScopes(provider, grant.scopes)) return "missing_permission";
	const account = await nextTransaction(connection, "job", (db) =>
		accountById(db, verified.social_account_id),
	);
	if (
		!account ||
		providerFor[account.platform] !== provider ||
		!canConnect(account, partner)
	)
		return "wrong_account";
	const identity = await identifyAccount(account, grant);
	if (!identity) return "wrong_account";
	return nextTransaction(connection, "save", (db) =>
		saveConnection(db, partner, account, identity, storage),
	);
}

socialSignIn.get("/marketing/sign-in/:provider/callback", async (c) => {
	const parsed = providerSchema.safeParse(c.req.param("provider"));
	if (!parsed.success) return c.json(notFound, 404);
	const query = callbackQuery.safeParse(c.req.query());
	if (!query.success) return c.json(invalidState, 400);
	const { DATABASE_WRITER, SOCIAL_TOKENS, SOCIAL_TOKEN_KEY } = c.env;
	if (!DATABASE_WRITER || !SOCIAL_TOKENS || !SOCIAL_TOKEN_KEY)
		return c.json(unavailable, 503);
	const result = await finishSignIn({
		env: c.env,
		connection: DATABASE_WRITER.connectionString,
		storage: { SOCIAL_TOKENS, SOCIAL_TOKEN_KEY },
		slug: c.get("partner")?.slug ?? "",
		provider: parsed.data,
		query: query.data,
	}).catch((error: unknown) => {
		console.warn("Social sign-in callback failed", {
			provider: parsed.data,
			error: failureKind(error),
		});
		return "failed" as const;
	});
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
