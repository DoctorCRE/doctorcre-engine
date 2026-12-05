import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { test } from "node:test";
import { copyTest } from "../test-copy.ts";

type Token = {
	provider: "linkedin" | "meta" | "x";
	access_token: string;
	refresh_token: string | null;
	access_expires_at: string | null;
	refresh_expires_at: string | null;
	scopes: string[];
	platform_account_id: string;
	long_posts: boolean;
};

const key = "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=";
const otherKey = "ISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0+P0A=";
const account = "00000000-0000-4000-8000-000000000101";
const otherAccount = "00000000-0000-4000-8000-000000000102";
const xAccount = "00000000-0000-4000-8000-000000000104";
const token: Token = {
	provider: "linkedin",
	access_token: "example-access-token-a",
	refresh_token: null,
	access_expires_at: "2027-02-01T15:00:00Z",
	refresh_expires_at: null,
	scopes: ["openid", "profile", "w_member_social"],
	platform_account_id: "example-member-a",
	long_posts: false,
};
const drawnSeal =
	"v1.oKGio6Slpqeoqaqr.wvNNFJLDM2AafIBR0-lJ6jyy1HA2SkymRji2mCE9h0FeuvymzeiSUVUXrenKU2NGetUVt7-2irojge3doxQrSt4nxZbLWCSurv8tkWz4wbG483pnWpcxFayBtWWCvyXIdrtxAiCVepOGu35EREvM9MziaCPg5ebh9Nt4hrBlHveI6CCNVLaDrCQNhy5gR5z5hAevSL63PwhMLLdtUwY-JgHrwfk06UZ1LIwfMUYM_isG8mvwMS_8FGTsLk0Uld8IcnWcwoG9xZII1FaKupcTf0EAe29llKQAs2DMHgqmoE-G6iOLZbf-GdEfJ4vEu-Rc5yWwvQndyET7w9J00xAg-TiiSRbw9TELwV3Z4pnFuJagmRy6JQ";

function tokenBindings() {
	const values = new Map<string, string>();
	return {
		values,
		env: {
			SOCIAL_TOKEN_KEY: key,
			SOCIAL_TOKENS: {
				get: async (name: string) => values.get(name) ?? null,
				put: async (name: string, value: string) => {
					values.set(name, value);
				},
				delete: async (name: string) => {
					values.delete(name);
				},
			},
			X_CLIENT_ID: "example-x-client",
			X_CLIENT_SECRET: "example-x-secret",
		},
	};
}

type TokenEnv = ReturnType<typeof tokenBindings>["env"];
const tokenModule = "./social-token.ts";

async function socialTokens(behavior: string) {
	try {
		return (await import(tokenModule)) as {
			sealToken(input: {
				key: string;
				social_account_id: string;
				token: Token;
			}): Promise<string>;
			openToken(input: {
				key: string;
				social_account_id: string;
				sealed: string;
			}): Promise<Token>;
			freshToken(
				env: TokenEnv,
				connection: string,
				socialAccountId: string,
			): Promise<Token>;
		};
	} catch (error) {
		if (
			!(error instanceof Error) ||
			!("code" in error) ||
			error.code !== "ERR_MODULE_NOT_FOUND" ||
			!error.message.includes("/marketing/social-token.ts'")
		)
			throw error;
		assert.fail(`Social tokens must ${behavior}`);
	}
}

test("sealed tokens round-trip, open the drawn fixture and reject tampering and misbinding", async () => {
	const { sealToken, openToken } = await socialTokens(
		"seal and authenticate the drawn token",
	);
	const binding = { key, social_account_id: account };
	const roundTrip = {
		...token,
		access_token: "example-access-token-round-trip",
	};
	const sealed = await sealToken({ ...binding, token: roundTrip });
	assert.deepEqual(await openToken({ ...binding, sealed }), roundTrip);
	assert.deepEqual(await openToken({ ...binding, sealed: drawnSeal }), token);

	const [version, iv, ciphertext] = drawnSeal.split(".");
	assert.ok(ciphertext);
	const bytes = Buffer.from(ciphertext, "base64url");
	// This is the flipped bit in the drawing's tampered_token fixture.
	const byte = bytes[5];
	assert.ok(byte !== undefined);
	bytes[5] = byte ^ 0x01;
	for (const [label, changes] of [
		[
			"flipped ciphertext byte",
			{ sealed: `${version}.${iv}.${bytes.toString("base64url")}` },
		],
		["another account", { social_account_id: otherAccount }],
		["another key", { key: otherKey }],
		["missing ciphertext", { sealed: `${version}.${iv}` }],
		[
			"31-byte key",
			{ key: Buffer.from(key, "base64").subarray(0, 31).toString("base64") },
		],
	] as const) {
		await assert.rejects(
			openToken({ ...binding, sealed: drawnSeal, ...changes }),
			{ name: "TokenRejected" },
			label,
		);
	}
});

test("fresh tokens survive a read, serialize X refresh and require sign-in after expiry or invalid grant", async (t) => {
	const { sealToken, openToken, freshToken } = await socialTokens(
		"refresh once across concurrent transactions",
	);
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	t.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2027-01-07T14:00:00Z"),
	});
	const { env, values } = tokenBindings();
	const storageKey = `social_token:${xAccount}`;
	const peek = async (id: string) => {
		const sealed = values.get(`social_token:${id}`);
		assert.ok(sealed);
		return openToken({ key, social_account_id: id, sealed });
	};
	const save = async (id: string, value: Token) => {
		values.set(
			`social_token:${id}`,
			await sealToken({ key, social_account_id: id, token: value }),
		);
	};
	const fresh = (id: string) => freshToken(env, connectionString, id);
	const scopes = [
		"tweet.read",
		"tweet.write",
		"users.read",
		"media.write",
		"offline.access",
	];
	const expiringX: Token = {
		provider: "x",
		access_token: "example-x-access",
		refresh_token: "example-x-refresh",
		access_expires_at: "2027-01-07T14:04:00Z",
		refresh_expires_at: null,
		scopes,
		platform_account_id: "1700000000000000001",
		long_posts: true,
	};
	let mode: "ok" | "transient" | "invalid_grant" = "ok";
	let fetchStarted: (() => void) | undefined;
	let releaseFetch: (() => void) | undefined;
	let holdNextFetch = false;
	const postedRefreshTokens: (string | null)[] = [];
	t.mock.method(
		globalThis,
		"fetch",
		async (...args: Parameters<typeof fetch>) => {
			const request = new Request(...args);
			assert.equal(request.url, "https://api.x.com/2/oauth2/token");
			assert.equal(request.method, "POST");
			const form = new URLSearchParams(await request.text());
			assert.equal(form.get("grant_type"), "refresh_token");
			postedRefreshTokens.push(form.get("refresh_token"));
			if (holdNextFetch) {
				holdNextFetch = false;
				const gate = new Promise<void>((resolve) => {
					releaseFetch = resolve;
				});
				fetchStarted?.();
				await gate;
			}
			if (mode === "invalid_grant")
				return Response.json({ error: "invalid_grant" }, { status: 400 });
			if (mode === "transient")
				return Response.json(
					{ error: "temporarily_unavailable" },
					{ status: 503 },
				);
			return Response.json({
				token_type: "bearer",
				access_token: "example-x-access-rotated",
				refresh_token: "example-x-refresh-rotated",
				expires_in: 7200,
				scope: scopes.join(" "),
			});
		},
	);

	values.set(`social_token:${account}`, drawnSeal);
	assert.deepEqual(await fresh(account), token);
	assert.equal(values.get(`social_token:${account}`), drawnSeal);
	await save(account, { ...token, access_expires_at: "2027-01-07T13:59:59Z" });
	await assert.rejects(fresh(account), { name: "NeedsSignIn" });
	assert.deepEqual(postedRefreshTokens, []);

	await save(xAccount, expiringX);
	holdNextFetch = true;
	const inFlight = new Promise<void>((resolve) => {
		fetchStarted = resolve;
	});
	const first = fresh(xAccount);
	await inFlight;
	const { rows: heldLocks } = await db.query<{ held: number }>(`
		select count(*)::int as held from pg_locks
		where locktype = 'advisory'
			and database = (select oid from pg_database where datname = current_database())
	`);
	assert.equal(
		heldLocks[0]?.held ?? 0,
		0,
		"claim transaction must commit before external OAuth fetch",
	);
	await assert.rejects(fresh(xAccount), { name: "RefreshInFlight" });
	assert.deepEqual(postedRefreshTokens, ["example-x-refresh"]);
	releaseFetch?.();
	const rotated = await first;
	assert.deepEqual(await peek(xAccount), rotated);
	assert.partialDeepStrictEqual(rotated, {
		provider: "x",
		access_token: "example-x-access-rotated",
		refresh_token: "example-x-refresh-rotated",
		platform_account_id: expiringX.platform_account_id,
	});
	assert.deepEqual(await fresh(xAccount), rotated);
	assert.deepEqual(postedRefreshTokens, ["example-x-refresh"]);

	mode = "transient";
	await save(xAccount, {
		...rotated,
		access_expires_at: expiringX.access_expires_at,
	});
	await assert.rejects(fresh(xAccount), { name: "NeedsSignIn" });
	assert.equal(values.has(storageKey), true);
	await assert.rejects(fresh(xAccount), { name: "RefreshInFlight" });
	assert.deepEqual(postedRefreshTokens, [
		"example-x-refresh",
		"example-x-refresh-rotated",
	]);

	t.mock.timers.tick(30_000);
	mode = "invalid_grant";
	await assert.rejects(fresh(xAccount), { name: "NeedsSignIn" });
	assert.deepEqual(postedRefreshTokens, [
		"example-x-refresh",
		"example-x-refresh-rotated",
		"example-x-refresh-rotated",
	]);
	assert.equal(values.has(storageKey), false);
});
