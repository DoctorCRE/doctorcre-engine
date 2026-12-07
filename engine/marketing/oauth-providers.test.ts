import assert from "node:assert/strict";
import { test } from "node:test";
import { exchangeCode, OAuthRefused } from "./oauth-providers.ts";

type Provider = "linkedin" | "meta" | "x";
const providerModule = "./oauth-providers.ts";

async function oauthProviders(behavior: string) {
	try {
		return (await import(providerModule)) as {
			pkceChallenge(input: { verifier: string }): Promise<string>;
			authorizeUrl(input: {
				provider: Provider;
				client_id: string;
				redirect_uri: string;
				state: string;
				code_challenge: string | null;
			}): string;
			checkSignInState(input: {
				record: {
					social_account_id: string;
					user_id: string;
					provider: Provider;
					code_verifier: string;
					expires_at: string;
				};
				provider: Provider;
				user_id: string;
				now: string;
			}): unknown;
		};
	} catch (error) {
		if (
			!(error instanceof Error) ||
			!("code" in error) ||
			error.code !== "ERR_MODULE_NOT_FOUND" ||
			!error.message.includes("/marketing/oauth-providers.ts'")
		)
			throw error;
		assert.fail(`OAuth providers must ${behavior}`);
	}
}

const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const state = "ZXhhbXBsZS1zdGF0ZS1mb3ItcGFydG5lci1hLTAwMDE";

test("OAuth refuses a token endpoint redirect without following it", async (t) => {
	const request = t.mock.method(
		globalThis,
		"fetch",
		async (...args: Parameters<typeof fetch>) => {
			assert.equal(new Request(...args).redirect, "manual");
			return Response.json(
				{ error: "invalid_grant" },
				{ status: 302, headers: { Location: "https://redirect.example.test" } },
			);
		},
	);
	await assert.rejects(
		exchangeCode({
			provider: "linkedin",
			client: { id: "example-client", secret: "example-secret" },
			code: "example-code",
			redirect_uri: "https://app.example.test/callback",
			code_verifier: null,
		}),
		(error) => error instanceof OAuthRefused && !error.invalidGrant,
	);
	assert.equal(request.mock.callCount(), 1);
});

test("OAuth builds the drawn LinkedIn, Meta and X authorize URLs and RFC 7636 challenge", async () => {
	const { authorizeUrl, pkceChallenge } = await oauthProviders(
		"build the authorize URLs and PKCE challenge",
	);
	assert.equal(await pkceChallenge({ verifier }), challenge);
	const urls = {
		linkedin:
			"https://www.linkedin.com/oauth/v2/authorization?response_type=code&client_id=example-linkedin-client&redirect_uri=https%3A%2F%2Fapp.example.test%2Fapi%2Fengine%2Fmarketing%2Fsign-in%2Flinkedin%2Fcallback&scope=openid+profile+w_member_social&state=" +
			state,
		meta:
			"https://www.facebook.com/v25.0/dialog/oauth?response_type=code&client_id=example-meta-client&redirect_uri=https%3A%2F%2Fapp.example.test%2Fapi%2Fengine%2Fmarketing%2Fsign-in%2Fmeta%2Fcallback&scope=pages_show_list%2Cpages_read_engagement%2Cpages_manage_posts%2Cinstagram_basic%2Cinstagram_content_publish%2Cbusiness_management&state=" +
			state,
		x:
			"https://x.com/i/oauth2/authorize?response_type=code&client_id=example-x-client&redirect_uri=https%3A%2F%2Fapp.example.test%2Fapi%2Fengine%2Fmarketing%2Fsign-in%2Fx%2Fcallback&scope=tweet.read+tweet.write+users.read+media.write+offline.access&state=" +
			state +
			"&code_challenge=" +
			challenge +
			"&code_challenge_method=S256",
	};
	for (const provider of ["linkedin", "meta", "x"] as const) {
		assert.equal(
			authorizeUrl({
				provider,
				client_id: `example-${provider}-client`,
				redirect_uri: `https://app.example.test/api/engine/marketing/sign-in/${provider}/callback`,
				state,
				code_challenge: provider === "x" ? challenge : null,
			}),
			urls[provider],
			provider,
		);
	}
});

test("sign-in state rejects expiry before provider before user and returns the verified record", async () => {
	const { checkSignInState } = await oauthProviders("validate sign-in state");
	const user = "00000000-0000-4000-8000-000000000091";
	const other = "00000000-0000-4000-8000-000000000092";
	const record = {
		social_account_id: "00000000-0000-4000-8000-000000000104",
		user_id: user,
		provider: "x",
		code_verifier: verifier,
		expires_at: "2027-01-07T14:10:00Z",
	} as const;
	const now = "2027-01-07T14:00:00Z";
	assert.deepEqual(
		checkSignInState({
			record,
			provider: "x",
			user_id: user,
			now: record.expires_at,
		}),
		{ result: "expired" },
	);
	assert.deepEqual(
		checkSignInState({
			record,
			provider: "linkedin",
			user_id: other,
			now: record.expires_at,
		}),
		{ result: "expired" },
	);
	assert.deepEqual(
		checkSignInState({ record, provider: "linkedin", user_id: user, now }),
		{ result: "wrong_provider" },
	);
	assert.deepEqual(
		checkSignInState({ record, provider: "linkedin", user_id: other, now }),
		{ result: "wrong_provider" },
	);
	assert.deepEqual(
		checkSignInState({ record, provider: "x", user_id: other, now }),
		{ result: "wrong_user" },
	);
	assert.deepEqual(
		checkSignInState({ record, provider: "x", user_id: user, now }),
		{
			result: "ok",
			social_account_id: record.social_account_id,
			code_verifier: verifier,
		},
	);
});
