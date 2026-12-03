import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { z } from "zod";
import { SESSION_COOKIE, withPartnerAuth } from "../partner-auth.ts";
import { copyTest, readSchema, useFixturePartners } from "../test-copy.ts";

const appOrigin = "https://app.example.test";
const shareOrigin = "https://share.doctorcre.com";
const password = "example website password";
const asset = "Example protected asset";
const sitePath = (slug: string) => `/${slug}/`;
const websiteRoute = (deal: string) =>
	`/api/engine/deals/${deal}/client-website`;

type Access = Pick<
	import("../worker-entry.ts").ClientWebsiteAccess,
	"verifyPassword" | "redeemGrant"
>;

// Model the private share Worker's HTTP contract with synthetic content and sessions.
async function shareSite(slug: string, access: Access) {
	const path = sitePath(slug);
	const cookie = `__Host-${slug}-portal=${randomUUID()}`;
	function startSession() {
		return new Response(null, {
			status: 303,
			headers: {
				Location: path,
				"Set-Cookie": `${cookie}; Path=/; HttpOnly; Secure; SameSite=Lax`,
				"Cache-Control": "no-store",
				"Referrer-Policy": "no-referrer",
			},
		});
	}
	return async (request: Request) => {
		const url = new URL(request.url);
		const grant = url.searchParams.get("grant");
		if (url.pathname === path && request.method === "GET" && grant !== null) {
			if (await access.redeemGrant(slug, grant)) return startSession();
			return new Response(null, { status: 401 });
		}
		if (url.pathname === path && request.method === "POST") {
			const value = new URLSearchParams(await request.text()).get("password");
			if (value && (await access.verifyPassword(slug, value)))
				return startSession();
			return new Response(null, { status: 401 });
		}
		return request.headers.get("Cookie") === cookie
			? new Response(asset)
			: new Response(null, { status: 401 });
	};
}

test("client website sharing with the Engine and no CARR service", async (t) => {
	const hooks = registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier === "cloudflare:workers") {
				return {
					url: "data:text/javascript,export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env } }",
					shortCircuit: true,
				};
			}
			return nextResolve(specifier, context);
		},
	});
	t.after(() => hooks.deregister());
	const { ClientWebsiteAccess, PartnerApp } = await import(
		"../worker-entry.ts"
	);
	t.mock.method(globalThis, "fetch", async () => {
		assert.fail("Website rehearsal made an unexpected network request");
	});

	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	const suffix = randomUUID().replaceAll("-", "");
	const writer = `website_${suffix}`;
	const authRole = `website_auth_${suffix}`;
	t.after(async () => {
		try {
			await db.query(`rollback; drop role if exists ${writer}, ${authRole}`);
		} finally {
			await cleanup();
		}
	});
	await db.query(await readSchema("partner-auth.sql"));
	await useFixturePartners(db);
	const [partner, client, oldClient] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	const existing = {
		id: randomUUID(),
		slug: "example-existing",
		disabled: false,
	};
	const disabled = {
		id: randomUUID(),
		slug: "example-disabled",
		disabled: true,
	};
	const other = { id: randomUUID(), slug: "example-other", disabled: false };
	const retiring = {
		id: randomUUID(),
		slug: "example-retiring",
		disabled: false,
	};
	const published = { id: randomUUID(), slug: "example-published" };

	await db.query(`begin; set local engine.job = 'old_system';
		create role ${writer} login in role engine;
		create role ${authRole} login in role engine_partner_auth;
		insert into party (id, kind, name) values ('${partner}', 'person', 'Example Partner');
		insert into app_user (id, slug) values ('${partner}', 'partner_a');
		insert into how_found values ('referral', 'Referral');
		insert into role values ('client', 'Client');
		insert into party (id, kind, name, how_found)
		values ('${client}', 'company', 'Example Clinic', 'referral');
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into doctorcre_auth."user"
			(id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
		values ('example', '${partner}', 'Example Partner', 'partner@example.test', true, now(), now());
		insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
		values ('example', 'example', 'google', 'example', now(), now());
		insert into public.actor (id, slug, kind, display_name)
		values ('${partner}', 'partner_a', 'human', 'Example Partner');
		insert into public.contact_state (slug, label, contactable, sort) values ('active', 'Active', true, 1);
		insert into public.party (id, kind, name, created_by, updated_by)
		values ('${client}', 'org', 'Example Clinic', '${partner}', '${partner}');
		insert into public.client (id, party_id, created_by, updated_by)
		values ('${oldClient}', '${client}', '${partner}', '${partner}');
		insert into public.deal_type_ref values ('lease', 'Lease', 1);
		insert into public.deal_phase (slug, label) values ('research', 'Research');
		insert into outside_id (source, value, party_id) values ('old_system', '${oldClient}', '${client}');
		insert into deal (id, owner_user_id, name)
		select id, '${partner}', 'Example Deal ' || id
		from unnest(array['${existing.id}', '${disabled.id}', '${other.id}', '${retiring.id}', '${published.id}']::uuid[]) id;
		insert into deal_party (deal_id, party_id, role) select id, '${client}', 'client' from deal;`);
	const copiedSites = [disabled, existing, other, retiring];
	for (const site of copiedSites) {
		await db.query(
			`insert into public.deal (id, client_id, name, deal_type, phase, created_by, updated_by)
			 values ($1, $2, 'Example Deal', 'lease', 'research', $3, $3)`,
			[site.id, oldClient, partner],
		);
		await db.query(
			"insert into outside_id (source, value, deal_id) values ('old_system', $1, $2)",
			[site.id, site.id],
		);
		await db.query(
			`insert into ops.client_portal (slug, deal_id, client_id, password_hash, disabled_at, created_at, updated_at)
			values ($1, $2, $3, public.crypt(encode(public.digest($4::text, 'sha256'), 'hex'), public.gen_salt('bf', 12)),
				case when $5 then '2026-01-03'::timestamptz end, '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z')`,
			[site.slug, site.id, oldClient, password, site.disabled],
		);
	}
	await db.query("commit");

	const copy = await readSchema("copy-client-websites.sql");
	for (const attempt of [1, 2]) {
		await db.query("begin");
		const results = await db.query(copy);
		assert.ok(Array.isArray(results));
		assert.deepEqual(
			results.at(-1)?.rows,
			[],
			`Copy ${attempt} reported unresolved registrations`,
		);
		await db.query("commit");
	}
	const { rows: reconciled } = await db.query(
		`select w.slug, w.password_hash = p.password_hash as verifier_preserved,
			w.disabled_at is not distinct from p.disabled_at as disabled_preserved,
			w.created_at = p.created_at and w.changed_at = p.updated_at as dates_preserved
		from deal_client_website w join ops.client_portal p using (slug) order by w.slug`,
	);
	assert.deepEqual(
		reconciled,
		copiedSites.map(({ slug }) => ({
			slug,
			verifier_preserved: true,
			disabled_preserved: true,
			dates_preserved: true,
		})),
	);

	function roleUrl(role: string) {
		const url = new URL(connectionString);
		url.username = role;
		return url.href;
	}
	const secret = randomBytes(32).toString("hex");
	const authConnection = roleUrl(authRole);
	const env = {
		DATABASE_WRITER: { connectionString: roleUrl(writer) },
		PARTNER_AUTH_DATABASE: { connectionString: authConnection },
		PARTNER_AUTH_SECRET: secret,
		PARTNER_APP_ORIGIN: appOrigin,
		CLIENT_WEBSITE_ORIGIN: shareOrigin,
	};
	const rpc: unknown = Reflect.construct(ClientWebsiteAccess, [undefined, env]);
	assert.ok(rpc instanceof ClientWebsiteAccess);
	const app: unknown = Reflect.construct(PartnerApp, [undefined, env]);
	assert.ok(app instanceof PartnerApp);
	const { token } = await withPartnerAuth(
		{ appOrigin, secret, connectionString: authConnection },
		async ({ auth }) =>
			(await auth.$context).internalAdapter.createSession("example"),
	);
	const signature = createHmac("sha256", secret).update(token).digest("base64");
	const cookieHeader = `${SESSION_COOKIE}=${encodeURIComponent(`${token}.${signature}`)}`;
	const session = await app.fetch(
		new Request(`${appOrigin}/auth/session`, {
			headers: { Cookie: cookieHeader },
		}),
	);
	assert.equal(session.status, 200);
	const { csrf_token } = z
		.object({ csrf_token: z.string().min(1) })
		.parse(await session.json());
	const signedIn = {
		Cookie: cookieHeader,
		Origin: appOrigin,
		"Sec-Fetch-Site": "same-origin",
		"x-carr-csrf": csrf_token,
	};
	const post = (path: string, headers: HeadersInit = signedIn, body?: object) =>
		app.fetch(
			new Request(appOrigin + path, {
				method: "POST",
				headers,
				body: body ? JSON.stringify(body) : null,
			}),
		);
	async function open(deal: string) {
		const response = await post(`${websiteRoute(deal)}/open`);
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("Cache-Control"), "no-store");
		const { url } = z.object({ url: z.url() }).parse(await response.json());
		return new URL(url);
	}
	function grantFrom(url: URL) {
		return z.uuid().parse(url.searchParams.get("grant"));
	}
	function get(url: string | URL, cookie?: string) {
		return new Request(url, { headers: cookie ? { Cookie: cookie } : {} });
	}
	function login(slug: string, value: string) {
		return new Request(shareOrigin + sitePath(slug), {
			method: "POST",
			headers: { Origin: shareOrigin },
			body: new URLSearchParams({ password: value }),
		});
	}
	function landing(response: Response, slug: string) {
		assert.equal(response.status, 303);
		assert.equal(response.headers.get("Location"), sitePath(slug));
		const cookie = response.headers.get("Set-Cookie");
		assert.ok(cookie);
		assert.ok(cookie.startsWith(`__Host-${slug}-portal=`));
		assert.match(cookie, /; Path=\/;.*HttpOnly; Secure; SameSite=Lax/);
		return cookie.split(";")[0];
	}

	await t.test(
		"the existing public URL accepts its copied password and protects assets during backoff",
		async () => {
			const share = await shareSite(existing.slug, rpc);
			const root = shareOrigin + sitePath(existing.slug);
			const assetUrl = `${root}asset.txt`;
			assert.equal((await share(get(root))).status, 401);
			assert.equal((await share(get(assetUrl))).status, 401);

			const accepted = landing(
				await share(login(existing.slug, password)),
				existing.slug,
			);
			const opened = await share(get(assetUrl, accepted));
			assert.equal(opened.status, 200);
			assert.equal(await opened.text(), asset);
			for (let attempt = 0; attempt < 5; attempt++) {
				const rejected = await share(
					login(existing.slug, "example wrong password"),
				);
				assert.equal(rejected.status, 401);
				assert.equal(rejected.headers.get("Set-Cookie"), null);
			}
			assert.equal((await share(login(existing.slug, password))).status, 401);
			assert.equal(await rpc.verifyPassword(other.slug, password), true);
			await db.query(
				"update deal_client_website_attempt set window_started_at = clock_timestamp() - interval '16 minutes' where slug = $1",
				[existing.slug],
			);
			landing(await share(login(existing.slug, password)), existing.slug);
		},
	);

	await t.test(
		"a signed-in open consumes one site-scoped grant and redirects to the clean URL",
		async () => {
			const path = `${websiteRoute(existing.id)}/open`;
			assert.equal((await post(path, {})).status, 401);
			assert.equal(
				(await post(path, { ...signedIn, "x-carr-csrf": "wrong" })).status,
				403,
			);
			const url = await open(existing.id);
			assert.equal(url.origin, shareOrigin);
			assert.equal(url.pathname, sitePath(existing.slug));
			assert.equal(await rpc.redeemGrant(other.slug, grantFrom(url)), false);
			const share = await shareSite(existing.slug, rpc);
			const exchanged = await share(get(url));
			assert.equal(exchanged.headers.get("Referrer-Policy"), "no-referrer");
			const cookie = landing(exchanged, existing.slug);
			const final = new URL(exchanged.headers.get("Location") ?? "", url);
			assert.equal(final.href, shareOrigin + sitePath(existing.slug));
			const opened = await share(get(final, cookie));
			assert.equal(opened.status, 200);
			assert.equal(await opened.text(), asset);
			const replay = await share(get(url));
			assert.equal(replay.status, 401);
			assert.equal(replay.headers.get("Set-Cookie"), null);
			const otherSite = await shareSite(other.slug, rpc);
			assert.equal(
				(await otherSite(get(shareOrigin + sitePath(other.slug), cookie)))
					.status,
				401,
			);
		},
	);

	await t.test(
		"expired grants and disabled registrations cannot open a session",
		async () => {
			const expired = await open(retiring.id);
			const digest = createHash("sha256")
				.update(grantFrom(expired))
				.digest("hex");
			await db.query(
				"update deal_client_website_grant set expires_at = clock_timestamp() - interval '1 second' where digest = $1",
				[digest],
			);
			const share = await shareSite(retiring.slug, rpc);
			const rejected = await share(get(expired));
			assert.equal(rejected.status, 401);
			assert.equal(rejected.headers.get("Set-Cookie"), null);
			assert.equal(await rpc.verifyPassword(disabled.slug, password), false);
			assert.equal(
				(await post(`${websiteRoute(disabled.id)}/open`)).status,
				404,
			);

			const issued = await open(retiring.id);
			await db.query("begin; set local engine.job = 'old_system'");
			await db.query(
				"update deal_client_website set disabled_at = now() where slug = $1",
				[retiring.slug],
			);
			await db.query("commit");
			assert.equal(
				await rpc.redeemGrant(retiring.slug, grantFrom(issued)),
				false,
			);
		},
	);

	await t.test(
		"website registration and signed-in open use the same public site",
		async () => {
			const registered = await post(websiteRoute(published.id), signedIn, {
				idempotency_key: randomUUID(),
				slug: published.slug,
				password,
			});
			assert.equal(registered.status, 200);
			const publicUrl = `${shareOrigin}/${published.slug}`;
			assert.deepEqual(await registered.json(), {
				ok: true,
				deal_id: published.id,
				client_portal_url: publicUrl,
				created: true,
			});
			assert.equal(await rpc.verifyPassword(published.slug, password), true);
			const url = await open(published.id);
			const share = await shareSite(published.slug, rpc);
			const exchanged = await share(get(url));
			landing(exchanged, published.slug);
			const cleanUrl = new URL(exchanged.headers.get("Location") ?? "", url);
			assert.equal(cleanUrl.href, `${publicUrl}/`);
		},
	);
});
