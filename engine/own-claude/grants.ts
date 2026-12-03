import { createHash, randomBytes } from "node:crypto";
import pg from "pg";
import { useTestPool, withTestClient } from "../test-pool.ts";

const accessMs = 300_000;
const grantMs = 30 * 86_400_000;

export const claudeScopes = [
	"mcp:read",
	"mcp:propose",
	"offline_access",
] as const;
export type Scope = (typeof claudeScopes)[number];
export type Audience = { issuer: string; resource: string };
type Authorization = {
	partner_id: string;
	client_id: string;
	client_name: string;
	callback: string;
	scopes: Scope[];
};
type Grant = Authorization & {
	id: string;
	expires_at: Date;
	revoked_at: Date | null;
};

export const opaque = /^[A-Za-z0-9_-]{43}$/;
export const credential = () => randomBytes(32).toString("base64url");
export const digest = (value: string) =>
	createHash("sha256").update(value).digest("base64url");

export async function withClaudeStore<T>(
	connectionString: string,
	run: (db: pg.Client) => Promise<T>,
) {
	if (useTestPool()) return withTestClient(connectionString, run);
	const db = new pg.Client({ connectionString });
	try {
		await db.connect();
		return await run(db);
	} finally {
		await db.end();
	}
}

export async function transaction<T>(db: pg.Client, run: () => Promise<T>) {
	await db.query("begin");
	try {
		const result = await run();
		await db.query("commit");
		return result;
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}

async function issueTokens(
	db: pg.Client,
	grant: Pick<Grant, "id" | "expires_at" | "scopes">,
	now: Date,
) {
	const access = credential();
	const accessExpiry = new Date(
		Math.min(now.getTime() + accessMs, grant.expires_at.getTime()),
	);
	const refresh = grant.scopes.includes("offline_access")
		? credential()
		: undefined;
	await db.query(
		`insert into doctorcre_auth.claude_token
		 (digest, grant_id, grant_expires_at, kind, created_at, expires_at)
		 values ($1, $2, $3, 'access', $4, $5)`,
		[digest(access), grant.id, grant.expires_at, now, accessExpiry],
	);
	if (refresh) {
		await db.query(
			`insert into doctorcre_auth.claude_token
			 (digest, grant_id, grant_expires_at, kind, created_at, expires_at)
			 values ($1, $2, $3, 'refresh', $4, $3)`,
			[digest(refresh), grant.id, grant.expires_at, now],
		);
	}
	return {
		access_token: access,
		token_type: "Bearer",
		expires_in: Math.floor((accessExpiry.getTime() - now.getTime()) / 1000),
		scope: grant.scopes.join(" "),
		...(refresh && { refresh_token: refresh }),
	};
}

export function exchangeCode(
	db: pg.Client,
	{ issuer, resource }: Audience,
	input: {
		code: string;
		client_id: string;
		redirect_uri: string;
		code_verifier: string;
	},
) {
	return transaction(db, async () => {
		const {
			rows: [code],
		} = await db.query<Authorization & { expires_at: Date }>(
			`delete from doctorcre_auth.claude_code c
			 where digest = $1 and client_id = $2 and callback = $3 and challenge = $4
			   and issuer = $5 and resource = $6
			   and exists (select from doctorcre_auth.partner p where p.app_user_id = c.partner_id)
			 returning partner_id, client_id, client_name, callback, scopes, expires_at`,
			[
				digest(input.code),
				input.client_id,
				input.redirect_uri,
				digest(input.code_verifier),
				issuer,
				resource,
			],
		);
		const now = new Date();
		if (!code || code.expires_at <= now) return null;
		const id = crypto.randomUUID();
		const expires_at = new Date(now.getTime() + grantMs);
		await db.query(
			`insert into doctorcre_auth.claude_grant
			 (id, partner_id, client_id, client_name, callback, issuer, resource, scopes, created_at, expires_at)
			 values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
			[
				id,
				code.partner_id,
				code.client_id,
				code.client_name,
				code.callback,
				issuer,
				resource,
				code.scopes,
				now,
				expires_at,
			],
		);
		return issueTokens(db, { id, expires_at, scopes: code.scopes }, now);
	});
}

export function rotateRefresh(
	db: pg.Client,
	{ issuer, resource }: Audience,
	input: { refresh_token: string; client_id: string },
) {
	return transaction(db, async () => {
		const token = digest(input.refresh_token);
		const {
			rows: [grant],
		} = await db.query<
			Pick<Grant, "id" | "scopes" | "expires_at" | "revoked_at">
		>(
			`select g.id, g.scopes, g.expires_at, g.revoked_at
			 from doctorcre_auth.claude_grant g
			 join doctorcre_auth.claude_token t on t.grant_id = g.id
			 join doctorcre_auth.partner p on p.app_user_id = g.partner_id
			 where t.digest = $1 and t.kind = 'refresh' and g.client_id = $2
			   and g.issuer = $3 and g.resource = $4
			 for update of g`,
			[token, input.client_id, issuer, resource],
		);
		const now = new Date();
		if (
			!grant ||
			grant.revoked_at ||
			grant.expires_at <= now ||
			!grant.scopes.includes("offline_access")
		)
			return null;

		// Read after locking the family so a waiting rotation sees the committed token use.
		const spent = await db.query(
			`update doctorcre_auth.claude_token set spent_at = $2
			 where digest = $1 and spent_at is null`,
			[token, now],
		);
		if (spent.rowCount === 0) {
			await db.query(
				"update doctorcre_auth.claude_grant set revoked_at = greatest(created_at, statement_timestamp()) where id = $1",
				[grant.id],
			);
			return null;
		}
		return issueTokens(db, grant, now);
	});
}

export async function accessGrant(
	db: pg.Client,
	{ issuer, resource }: Audience,
	token: string,
) {
	const {
		rows: [grant],
	} = await db.query<{
		scopes: Scope[];
		expires_at: Date;
		id: string;
		slug: string;
	}>(
		`select g.scopes, t.expires_at, g.partner_id as id, p.slug
		 from doctorcre_auth.claude_token t
		 join doctorcre_auth.claude_grant g on g.id = t.grant_id
		 join doctorcre_auth.partner p on p.app_user_id = g.partner_id
		 where t.digest = $1 and t.kind = 'access' and g.revoked_at is null
		   and g.issuer = $2 and g.resource = $3`,
		[digest(token), issuer, resource],
	);
	return grant && grant.expires_at > new Date() ? grant : null;
}

export function revokeToken(
	db: pg.Client,
	{ issuer, resource }: Audience,
	{ token, client_id }: { token: string; client_id: string },
) {
	return db.query(
		`update doctorcre_auth.claude_grant g
		 set revoked_at = greatest(g.created_at, statement_timestamp())
		 from doctorcre_auth.claude_token t
		 where t.digest = $1 and g.id = t.grant_id and g.client_id = $2
		   and g.issuer = $3 and g.resource = $4 and g.revoked_at is null`,
		[digest(token), client_id, issuer, resource],
	);
}

export async function listConnections(
	db: pg.Client,
	{ issuer, resource }: Audience,
	partnerId: string,
) {
	const { rows } = await db.query(
		`select g.id, g.client_name as client, g.scopes, g.created_at as connected_at, g.expires_at
		 from doctorcre_auth.claude_grant g
		 join doctorcre_auth.partner p on p.app_user_id = g.partner_id
		 where g.partner_id = $1 and g.issuer = $2 and g.resource = $3
		   and g.revoked_at is null and g.expires_at > $4
		 order by g.created_at desc, g.id`,
		[partnerId, issuer, resource, new Date()],
	);
	return rows;
}

export async function hasLiveProposalGrant(
	db: pg.Client,
	{ issuer, resource }: Audience,
	partnerId: string,
	grantId: string,
) {
	const { rowCount } = await db.query(
		`select g.id from doctorcre_auth.claude_grant g
		 join doctorcre_auth.partner p on p.app_user_id = g.partner_id
		 where g.id = $1 and g.partner_id = $2 and g.issuer = $3 and g.resource = $4
		   and 'mcp:propose' = any(g.scopes)
		   and g.revoked_at is null and g.expires_at > statement_timestamp()`,
		[grantId, partnerId, issuer, resource],
	);
	return rowCount === 1;
}

export async function revokeConnection(
	db: pg.Client,
	{ issuer, resource }: Audience,
	partnerId: string,
	id: string,
) {
	const { rowCount } = await db.query(
		`update doctorcre_auth.claude_grant
		 set revoked_at = coalesce(revoked_at, greatest(created_at, statement_timestamp()))
		 where id = $1 and partner_id = $2 and issuer = $3 and resource = $4`,
		[id, partnerId, issuer, resource],
	);
	return rowCount === 1;
}
