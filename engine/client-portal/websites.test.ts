import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import { sql } from "kysely";
import {
	importLegacyWebsite,
	inventoryLegacyWebsites,
	retireLegacyWebsite,
} from "../../scripts/client-portal-website-cutover.ts";
import { partnerWebsiteParity } from "../deals/client-portal/websites-parity.ts";
import { nextTransaction } from "../next-connection.ts";
import {
	type PartnerSessionEnv,
	requirePartnerSession,
} from "../partner-session.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import { type PortalBindings, routePortal } from "./router.ts";
import {
	cookieNames,
	keyedDigest,
	randomToken,
	tokenDigest,
} from "./session.ts";
import { portalTransaction } from "./transaction.ts";
import {
	laneCFixture,
	memoryBucket,
	samplePng,
} from "./uploads.test-support.ts";
import { disabledWebsiteHash, websiteRedirect } from "./websites.ts";

test("legacy parity is exact, private to partners, and releases only after Matches", async (t) => {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	const [broker, deal, contact, email, property, neighbor] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	const client = randomToken(32);
	const preview = randomToken(32);
	const [clientDigest, previewDigest] = await Promise.all([
		tokenDigest(client),
		tokenDigest(preview),
	]);
	const share = new URL("https://share.example.test");
	const portal = new URL("https://client.example.test");
	const partnerOrigin = "https://app.example.test";
	const authSecret = randomToken(32);
	const sessionToken = randomToken(32);
	const signature = await crypto.subtle.sign(
		"HMAC",
		await crypto.subtle.importKey(
			"raw",
			new TextEncoder().encode(authSecret),
			{ name: "HMAC", hash: "SHA-256" },
			false,
			["sign"],
		),
		new TextEncoder().encode(sessionToken),
	);
	const partnerCookie = `__Host-doctorcre_session=${encodeURIComponent(`${sessionToken}.${Buffer.from(signature).toString("base64")}`)}`;
	const csrf = randomToken(24);
	const slug = "example-migrate";
	const oldPhoto = `/website-assets/${slug}/1/${property}/tile.png`;
	const png =
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cWZkAAAAASUVORK5CYII=";
	await db.query(await readSchema("partner-auth.sql"));
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${broker}', 'person', 'Example Broker'), ('${contact}', 'person', 'Example Contact');
		insert into app_user (id, slug, is_account_partner) values ('${broker}', 'partner_a', true);
		insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
			values ('fixture-auth', '${broker}', 'Example Broker', 'broker@example.test', true, now(), now());
		insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
			values ('fixture-account', 'fixture-auth', 'google', 'fixture-provider', now(), now());
		insert into doctorcre_auth.session (id, "userId", token, origin, "csrfToken", "googleAuthenticatedAt",
			"createdAt", "updatedAt", "expiresAt")
			values ('fixture-session', 'fixture-auth', '${sessionToken}', '${partnerOrigin}',
				'${csrf}', now(), now(), now(), now() + interval '30 minutes');
		insert into role (slug, label) values ('client_contact', 'Client contact'), ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		update party set how_found = 'referral' where id = '${contact}';
		insert into party_role (party_id, role) values ('${contact}', 'client');
		insert into client (party_id, owner_user_id) values ('${contact}', '${broker}');
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example Deal', '${broker}'), ('${neighbor}', 'Neighbor Deal', '${broker}');
		insert into deal_party (deal_id, party_id, role) values
			('${deal}', '${contact}', 'client_contact'), ('${deal}', '${contact}', 'client');
		insert into party_email (id, party_id, address, label)
			values ('${email}', '${contact}', 'contact@example.test', 'work');
		insert into portal_contact (party_id, email_id) values ('${contact}', '${email}');
		insert into portal_enrollment (deal_id, party_id, deal_party_role, enrolled_by)
			values ('${deal}', '${contact}', 'client_contact', '${broker}');
		insert into portal_session (digest, kind, party_id, email_id, expires_at)
			values ('${clientDigest}', 'client', '${contact}', '${email}', now() + interval '6 days');
		insert into portal_session (digest, kind, party_id, deal_id, partner_user_id, partner_session_ref, expires_at)
			values ('${previewDigest}', 'preview', '${contact}', '${deal}', '${broker}', 'fixture-session', now() + interval '30 minutes');
		insert into property (id, address) values ('${property}', '1 Example Avenue');
		insert into deal_property (deal_id, property_id) values ('${deal}', '${property}');
		insert into deal_client_website (slug, deal_id, client_party_id, password_hash)
			values ('${slug}', '${deal}', '${contact}', public.crypt('example-hash', public.gen_salt('bf', 12)));
		insert into deal_client_website_revision (slug, revision) values ('${slug}', 1);
		insert into deal_client_website_property (slug, revision, property_id, position, address)
			values ('${slug}', 1, '${property}', 1, '1 Example Avenue');
		insert into deal_client_website_photo_approval (slug, revision, property_id, photo_url, approval_ref)
			values ('${slug}', 1, '${property}', '${oldPhoto}', 'fixture-approval');
		update deal_client_website_revision set published_at = now() where (slug, revision) = ('${slug}', 1);
		insert into deal_client_website_attempt (slug, failed_attempts, window_started_at) values ('${slug}', 1, now());
		insert into deal_client_website_grant (digest, slug, user_id, expires_at)
			values (repeat('a', 64), '${slug}', '${broker}', now() + interval '1 minute');
		commit;
	`);
	const portalLogin = new URL(connectionString);
	portalLogin.username = "engine_client_portal";
	portalLogin.password = "";
	assert.deepEqual(await inventoryLegacyWebsites(connectionString), [
		{
			slug,
			deal_id: deal,
			parity_checked_at: null,
			migrated_at: null,
		},
	]);

	const reaction = {
		legacy_ref: "fixture-reaction-1",
		property_candidates: [property],
		attribution: { kind: "shared" },
		reaction: "love",
		note: "Example saved note",
		tags: ["parking"],
	};
	const plan = {
		slug,
		source_revision: 1,
		photos: {
			[property]: {
				source_url: oldPhoto,
				type: "image/png",
				content_base64: png,
			},
		},
		reactions: [reaction],
	};
	const r2 = memoryBucket();
	const store = async (
		path: string,
		{ content_base64 }: { content_base64: string },
	) => {
		r2.objects.set(path, {
			data: Buffer.from(content_base64, "base64"),
			mime: "image/png",
		});
	};
	assert.deepEqual(
		await importLegacyWebsite(
			connectionString,
			{
				...plan,
				reactions: [
					{ ...reaction, property_candidates: [property, randomUUID()] },
				],
			},
			store,
		),
		{
			state: "ambiguous",
			issues: [
				{ legacy_ref: "fixture-reaction-1", reason: "property_mapping" },
			],
		},
	);
	assert.equal(r2.objects.size, 0);
	assert.deepEqual(await importLegacyWebsite(connectionString, plan, store), {
		state: "imported",
		deal_id: deal,
		revision: 2,
	});
	assert.deepEqual(await importLegacyWebsite(connectionString, plan, store), {
		state: "already_imported",
		deal_id: deal,
		revision: 2,
	});
	assert.equal(r2.objects.size, 1);
	assert.equal(await websiteRedirect(portalLogin.href, slug), null);

	const env: PortalBindings = {
		CLIENT_PORTAL_ORIGIN: portal.origin,
		PARTNER_APP_ORIGIN: partnerOrigin,
		CLIENT_PORTAL_DATABASE: { connectionString: portalLogin.href },
		PORTAL_SESSION_SECRET: randomToken(32),
		PORTAL_TURNSTILE_SITE_KEY: "fixture-widget",
		PORTAL_TURNSTILE_SECRET: "fixture-secret",
		PORTAL_SIGN_IN_LIMIT: { limit: async () => ({ success: true }) },
		PORTAL_MAIL: { send: async () => ({ messageId: "fixture" }) },
		DEAL_DOCUMENTS: r2.bucket,
	};
	const website = `/deals/${deal}/website`;
	const open = (
		path: string,
		kind: "client" | "preview" = "client",
		method = "GET",
	) =>
		routePortal(
			new Request(new URL(path, portal), {
				method,
				headers: {
					Cookie: `${cookieNames[kind]}=${kind === "client" ? client : preview}`,
				},
			}),
			env,
			() => {},
		);
	assert.equal((await open(website)).status, 404);
	assert.equal((await open(`/preview${website}`, "preview")).status, 404);
	assert.equal(
		(await open(`/deals/${deal}/client-portal/websites/2`)).status,
		404,
	);

	const partnerApi = new Hono<PartnerSessionEnv>();
	partnerApi.get(
		"/deals/:deal/websites/:revision",
		requirePartnerSession,
		partnerWebsiteParity,
	);
	partnerApi.post(
		"/deals/:deal/websites/:revision",
		requirePartnerSession,
		partnerWebsiteParity,
	);
	const inspect = (
		record: string,
		revision: number,
		options?: { cookie?: string; decision?: string },
	) =>
		partnerApi.request(
			`${partnerOrigin}/deals/${record}/websites/${revision}`,
			{
				headers: {
					Cookie: options?.cookie ?? partnerCookie,
					Origin: partnerOrigin,
					"Sec-Fetch-Site": "same-origin",
					"X-Carr-Csrf": csrf,
				},
				...(options?.decision && {
					method: "POST",
					body: JSON.stringify({ decision: options.decision }),
				}),
			},
			{
				DATABASE_WRITER: { connectionString },
				PARTNER_AUTH_DATABASE: { connectionString },
				PARTNER_APP_ORIGIN: partnerOrigin,
				PARTNER_AUTH_SECRET: authSecret,
			},
		);
	assert.equal(
		(await inspect(deal, 2, { cookie: `${cookieNames.client}=${client}` }))
			.status,
		401,
	);
	assert.equal((await inspect(neighbor, 2)).status, 404);
	assert.equal((await inspect(deal, 1)).status, 404);
	const inspected = await inspect(deal, 2);
	assert.equal(inspected.status, 200, await inspected.clone().text());
	assert.partialDeepStrictEqual(await inspected.json(), {
		revision: 2,
		legacy_slug: slug,
		reactions: [
			{
				property_id: property,
				author: null,
				reaction: "love",
				note: "Example saved note",
				tags: ["parking"],
				legacy_provenance: "fixture-reaction-1",
			},
		],
	});
	assert.equal((await inspect(deal, 2, { decision: "try" })).status, 400);
	assert.equal((await open(website)).status, 404);
	const published = async () => {
		const home = await open(`/deals/${deal}`);
		return (await home.json<{ deal: { has_website: boolean } }>()).deal
			.has_website;
	};
	assert.equal(await published(), false);
	const approved = await inspect(deal, 2, { decision: "matches" });
	assert.equal(approved.status, 200, await approved.clone().text());
	assert.equal(await published(), true);
	const { href } = await approved.json<{ href: string }>();
	assert.match(href, /^\/w\/[\da-f-]{36}$/);
	assert.deepEqual(
		await (await inspect(deal, 2, { decision: "matches" })).json(),
		{ href },
	);
	assert.equal(await websiteRedirect(portalLogin.href, slug), href);
	assert.equal((await open(href)).headers.get("Location"), website);
	assert.equal(
		(await open(`/preview${href}`, "preview")).headers.get("Location"),
		`/preview${website}`,
	);
	assert.equal((await open(`/deals/${neighbor}/website`)).status, 404);
	const native = await open(website);
	assert.equal(native.status, 200);
	const data = await native.json<{
		release_id: string;
		properties: unknown[];
	}>();
	assert.deepEqual(data.properties, [
		{
			property_id: property,
			name: null,
			address: "1 Example Avenue",
			size_sf: null,
			rate: null,
			photo_href: `${website}/photos/${property}?release=${data.release_id}`,
		},
	]);
	const photo = `${website}/photos/${property}`;
	assert.equal((await open(photo)).status, 404);
	assert.equal((await open(`${photo}?release=${randomUUID()}`)).status, 404);
	assert.equal(
		(
			await open(
				`/deals/${neighbor}/website/photos/${property}?release=${data.release_id}`,
			)
		).status,
		404,
	);
	const exactPhoto = `${photo}?release=${data.release_id}`;
	for (const kind of ["client", "preview"] as const) {
		const prefix = kind === "preview" ? "/preview" : "";
		const image = await open(`${prefix}${exactPhoto}`, kind);
		assert.equal(image.status, 200);
		assert.equal(image.headers.get("Content-Type"), "image/png");
		assert.equal(
			Buffer.from(await image.arrayBuffer()).toString("base64"),
			png,
		);
		const head = await open(`${prefix}${exactPhoto}`, kind, "HEAD");
		assert.equal(head.status, 200);
		assert.equal(head.body, null);
	}
	assert.equal(
		(await open(`/?next=${href.slice(3)}`)).headers.get("Location"),
		website,
	);
	assert.equal(
		(await open(`/?next=${data.release_id}`)).headers.get("Location"),
		website,
	);

	const previewPage = await open(`/preview${website}`, "preview");
	assert.partialDeepStrictEqual(await previewPage.json(), {
		viewer: {
			preview: true,
			name: "Example Contact",
			app_origin: partnerOrigin,
			deals: [{ id: deal, has_website: true }],
		},
	});
	const reactionRows = await portalTransaction(
		portalLogin.href,
		"client",
		clientDigest,
		(tx) =>
			tx
				.selectFrom("portal_reactions")
				.select(["author", "reaction", "note"])
				.execute(),
	);
	assert.deepEqual(reactionRows, [
		{ author: null, reaction: "love", note: "Example saved note" },
	]);

	assert.equal(
		await retireLegacyWebsite({
			connection: connectionString,
			slug,
			share,
			portal,
			probe: async () => new Response(null, { status: 200 }),
		}),
		false,
	);
	const retired = await retireLegacyWebsite({
		connection: connectionString,
		slug,
		share,
		portal,
		probe: async (input, init) => {
			assert.equal(init?.redirect, "manual");
			const url = new URL(String(input));
			assert.equal(url.origin, share.origin);
			return url.pathname === `/${slug}/`
				? new Response(null, {
						status: 303,
						headers: { Location: new URL(href, portal).href },
					})
				: new Response(null, { status: 404 });
		},
	});
	assert.equal(retired, true);
	const legacy = await nextTransaction(
		connectionString,
		"job",
		async (tx) =>
			(
				await sql`select password_hash, disabled_at is not null as disabled,
			not exists (select from deal_client_website_attempt where slug = ${slug}) as attempts_removed,
			not exists (select from deal_client_website_grant where slug = ${slug}) as grants_removed
			from deal_client_website where slug = ${slug}`.execute(tx)
			).rows[0],
	);
	assert.deepEqual(legacy, {
		password_hash: disabledWebsiteHash,
		disabled: true,
		attempts_removed: true,
		grants_removed: true,
	});
	assert.equal(await websiteRedirect(portalLogin.href, slug), href);
	await db.query(
		"update portal_website_redirect set disabled_at = now() where legacy_slug = $1",
		[slug],
	);
	assert.equal(await websiteRedirect(portalLogin.href, slug), "unavailable");
});

test("revoking one contact removes access to the exact shortlist, link and photo for that contact only", async (t) => {
	const f = await laneCFixture(t);
	const [release, link] = [randomUUID(), randomUUID()];
	const slug = "example-private-shortlist";
	const key = `website-assets/${slug}/1/${f.property}/example.png`;
	await f.db.query(`
		begin; set local engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		update party set how_found = 'referral' where id = '${f.member}';
		insert into party_role (party_id, role) values ('${f.member}', 'client');
		insert into client (party_id, owner_user_id) values ('${f.member}', '${f.owner}');
		insert into deal_party (deal_id, party_id, role) values
			('${f.deal}', '${f.member}', 'client'), ('${f.siblingDeal}', '${f.other}', 'client_contact');
		insert into portal_enrollment (deal_id, party_id, deal_party_role, enrolled_by)
			values ('${f.siblingDeal}', '${f.other}', 'client_contact', '${f.owner}');
		insert into deal_client_website (slug, deal_id, client_party_id, password_hash, disabled_at)
			values ('${slug}', '${f.deal}', '${f.member}', '${disabledWebsiteHash}', now());
		insert into deal_client_website_revision (slug, revision) values ('${slug}', 1);
		insert into deal_client_website_property (slug, revision, property_id, position, name, address, rate)
			values ('${slug}', 1, '${f.property}', 1, 'Example property', '1 Example Way', 'Quoted 2026-12-01');
		insert into deal_client_website_photo_approval (slug, revision, property_id, photo_url, approval_ref)
			values ('${slug}', 1, '${f.property}', '/${key}', 'example-approval');
		update deal_client_website_revision set published_at = now() where slug = '${slug}';
		insert into portal_release (id, deal_id, kind, website_slug, website_revision, released_by)
			values ('${release}', '${f.deal}', 'website_revision', '${slug}', 1, '${f.owner}');
		insert into portal_website_redirect (id, deal_id) values ('${link}', '${f.deal}');
		insert into portal_property_reaction (deal_id, property_id, party_id, reaction, note)
			values ('${f.deal}', '${f.property}', '${f.other}', 'love', 'Example private contact comment');
		commit;
	`);
	f.r2.objects.set(key, { data: samplePng, mime: "image/png" });
	const website = `/deals/${f.deal}/website`;
	const photo = `${website}/photos/${f.property}?release=${release}`;
	for (const who of ["member", "other"] as const) {
		assert.equal((await f.client(`/w/${link}`, {}, who)).status, 303);
		const site = await f.client(website, {}, who);
		assert.equal(site.status, 200);
		assert.doesNotMatch(await site.text(), /Example private contact comment/);
		assert.equal((await f.client(photo, {}, who)).status, 200);
	}
	assert.equal(
		(
			await f.partner("sharing/unenroll", {
				method: "POST",
				body: JSON.stringify({ party: f.other }),
			})
		).status,
		204,
	);
	for (const [path, allowed] of [
		[website, 200],
		[`/w/${link}`, 303],
		[photo, 200],
	] as const) {
		assert.equal((await f.client(path, {}, "other")).status, 404);
		assert.equal((await f.client(path, {}, "member")).status, allowed);
	}
});

type Kind = "client" | "preview";

async function bundleFixture(t: TestContext) {
	const f = await laneCFixture(t);
	const release = randomUUID();
	const tokens = { client: randomToken(32), preview: randomToken(32) };
	const slug = "example-bundle";
	const photo = `website-assets/${slug}/1/${f.property}/example.png`;
	await f.db.query(`
		begin; set local engine.job = 'old_system';
		insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
			values ('fixture-auth', '${f.owner}', 'Example broker', 'broker@example.test', true, now(), now());
		insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
			values ('fixture-account', 'fixture-auth', 'google', 'fixture-provider', now(), now());
		insert into doctorcre_auth.session (id, "userId", token, origin, "csrfToken", "googleAuthenticatedAt",
			"createdAt", "updatedAt", "expiresAt")
			values ('fixture-session', 'fixture-auth', '${randomToken(32)}', '${f.env.PARTNER_APP_ORIGIN}',
				'${randomToken(24)}', now(), now(), now(), now() + interval '30 minutes');
		insert into portal_session (digest, kind, party_id, email_id, expires_at)
			select '${await tokenDigest(tokens.client)}', 'client', party_id, email_id, now() + interval '6 days'
			from portal_contact where party_id = '${f.member}';
		insert into portal_session (digest, kind, party_id, deal_id, partner_user_id, partner_session_ref, expires_at)
			values ('${await tokenDigest(tokens.preview)}', 'preview', '${f.member}', '${f.deal}', '${f.owner}',
				'fixture-session', now() + interval '30 minutes');
		insert into role (slug, label) values ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		update party set how_found = 'referral' where id = '${f.member}';
		insert into party_role (party_id, role) values ('${f.member}', 'client');
		insert into client (party_id, owner_user_id) values ('${f.member}', '${f.owner}');
		insert into deal_party (deal_id, party_id, role) values ('${f.deal}', '${f.member}', 'client');
		insert into deal_client_website (slug, deal_id, client_party_id, password_hash, disabled_at)
			values ('${slug}', '${f.deal}', '${f.member}', '${disabledWebsiteHash}', now());
		insert into deal_client_website_revision (slug, revision) values ('${slug}', 1);
		insert into deal_client_website_property (slug, revision, property_id, position, address)
			values ('${slug}', 1, '${f.property}', 1, '1 Example Way');
		insert into deal_client_website_photo_approval (slug, revision, property_id, photo_url, approval_ref)
			values ('${slug}', 1, '${f.property}', '/${photo}', 'example-approval');
		update deal_client_website_revision set published_at = now() where slug = '${slug}';
		insert into portal_release (id, deal_id, kind, website_slug, website_revision, released_by)
			values ('${release}', '${f.deal}', 'website_revision', '${slug}', 1, '${f.owner}');
		commit;
	`);
	f.r2.objects.set(photo, { data: samplePng, mime: "image/png" });
	const store = (path: string, content: string, deal = f.deal) =>
		f.r2.objects.set(`website-bundles/${deal}/${path}`, {
			data: Buffer.from(content),
			mime: "application/octet-stream",
		});
	const open = (
		kind: Kind,
		path: string,
		{ headers, ...init }: RequestInit = {},
		deal = f.deal,
	) => {
		const sent = new Headers(headers);
		sent.set("Cookie", `${cookieNames[kind]}=${tokens[kind]}`);
		return routePortal(
			new Request(
				`${f.env.CLIENT_PORTAL_ORIGIN}${kind === "preview" ? "/preview" : ""}/deals/${deal}/website${path}`,
				{ ...init, headers: sent },
			),
			f.env,
			() => {},
		);
	};
	const write = async (
		kind: Kind,
		method: "POST" | "PUT",
		path: string,
		csrfHeader: string,
		deal = f.deal,
	) =>
		open(
			kind,
			path,
			{
				method,
				headers: {
					Origin: f.env.CLIENT_PORTAL_ORIGIN,
					"Sec-Fetch-Site": "same-origin",
					[csrfHeader]: await keyedDigest(
						f.env.PORTAL_SESSION_SECRET,
						"csrf",
						tokens[kind],
					),
				},
			},
			deal,
		);
	return { ...f, release, tokens, store, open, write };
}

const bundleHeader = "X-DoctorCRE-Website-Bundle";
const kinds = ["client", "preview"] as const;

test("a deal with an uploaded site opens it, and a deal without one keeps the structured website", async (t) => {
	const f = await bundleFixture(t);
	for (const kind of kinds) {
		const structured = await f.open(kind, "");
		assert.equal(structured.status, 200);
		assert.equal(structured.headers.get(bundleHeader), null);
		assert.partialDeepStrictEqual(await structured.json(), {
			deal_id: f.deal,
			release_id: f.release,
			properties: [{ property_id: f.property, address: "1 Example Way" }],
		});
		assert.equal((await f.open(kind, "/")).status, 404);
	}
	f.store("index.html", "<h1>Example site</h1>");
	const expectRedirects = async () => {
		for (const [kind, prefix] of [
			["client", ""],
			["preview", "/preview"],
		] as const) {
			const opened = await f.open(kind, "");
			assert.equal(opened.status, 303);
			assert.equal(
				opened.headers.get("Location"),
				`${prefix}/deals/${f.deal}/website/`,
			);
		}
	};
	const { reads } = f.r2.calls;
	await expectRedirects();
	assert.equal(f.r2.calls.reads, reads);

	let cancelled = 0;
	const { get } = f.r2.bucket;
	Object.assign(f.r2.bucket, {
		head: undefined,
		get: async (key: string) => {
			const object = await get(key);
			return (
				object && {
					...object,
					body: new ReadableStream({ cancel: () => void cancelled++ }),
				}
			);
		},
	});
	await expectRedirects();
	assert.equal(cancelled, 2);
});

test("an uploaded site serves every file verbatim with its exact type", async (t) => {
	const f = await bundleFixture(t);
	const files = {
		"index.html": "text/html; charset=utf-8",
		"demographics.html": "text/html; charset=utf-8",
		"styles.css": "text/css; charset=utf-8",
		"app.js": "text/javascript; charset=utf-8",
		"vendor/maplibre-gl.mjs": "text/javascript; charset=utf-8",
		"presentation.json": "application/json; charset=utf-8",
		"data/areas.geojson": "application/geo+json; charset=utf-8",
		"photos/front.png": "image/png",
		"photos/front.jpg": "image/jpeg",
		"photos/front.jpeg": "image/jpeg",
		"photos/front.webp": "image/webp",
		"photos/front.gif": "image/gif",
		"logo.svg": "image/svg+xml",
		"fonts/Example-Sans_2.ttf": "font/ttf",
		"fonts/example.woff2": "font/woff2",
		"documents/plans/suite.pdf": "application/pdf",
		"favicon.ico": "image/x-icon",
	};
	for (const path of Object.keys(files)) f.store(path, `example ${path}`);
	for (const kind of kinds) {
		for (const [path, type] of Object.entries({
			...files,
			"": files["index.html"],
		})) {
			const file = await f.open(kind, `/${path}`);
			assert.equal(file.status, 200, path);
			assert.equal(await file.text(), `example ${path || "index.html"}`);
			assert.equal(file.headers.get("Content-Type"), type, path);
			assert.equal(file.headers.get("Cache-Control"), "private, no-store");
			assert.equal(file.headers.get("X-Content-Type-Options"), "nosniff");
			assert.equal(file.headers.get(bundleHeader), "1", path);
		}
		const head = await f.open(kind, "/styles.css", { method: "HEAD" });
		assert.equal(head.status, 200);
		assert.equal(head.body, null);
		const photo = `/photos/${f.property}`;
		const exact = await f.open(kind, `${photo}?release=${f.release}`);
		assert.equal(exact.status, 200);
		assert.equal(exact.headers.get(bundleHeader), null);
		assert.deepEqual(Buffer.from(await exact.arrayBuffer()), samplePng);
		for (const query of ["", "?release=wrong", `?release=${randomUUID()}`])
			assert.equal((await f.open(kind, photo + query)).status, 404);
	}
});

test("an uploaded site refuses unsafe paths and file types even when the object exists", async (t) => {
	const f = await bundleFixture(t);
	for (const path of [
		"../secret.html",
		"..",
		"a..b.html",
		"%2e%2e%2fsecret.html",
		"%2ehidden.html",
		"styles%2ecss",
		"photos//front.png",
		"/styles.css",
		"photos/",
		".hidden.html",
		"photos/.hidden.png",
		"_private.html",
		"a%00.html",
		"a%5Cb.html",
		"a%20b.html",
		"a~b.html",
		"setup.exe",
		"notes.txt",
		"run.sh",
		"PHOTO.PNG",
		"html",
		"app.constructor",
		"missing.html",
	]) {
		if (path !== "missing.html") f.store(path, "example private");
		for (const kind of kinds) {
			const refused = await f.open(kind, `/${path}`);
			assert.equal(refused.status, 404, path);
			assert.equal(refused.headers.get(bundleHeader), null, path);
		}
	}
});

test("an uploaded site's own status, selection and sign-out calls answer for the portal session", async (t) => {
	const f = await bundleFixture(t);
	for (const kind of kinds) {
		const csrf = await keyedDigest(
			f.env.PORTAL_SESSION_SECRET,
			"csrf",
			f.tokens[kind],
		);
		for (const [path, body] of [
			["/auth/status", { authenticated: true, csrf_token: csrf }],
			[
				"/api/selection",
				{
					version: 0,
					selected_ids: [],
					notes_by_property: {},
					property_notes: {},
					updated_at: null,
					csrf_token: csrf,
				},
			],
		] as const) {
			const answer = await f.open(kind, path);
			assert.equal(answer.status, 200);
			assert.equal(answer.headers.get("Cache-Control"), "private, no-store");
			assert.equal(answer.headers.get(bundleHeader), "1");
			assert.deepEqual(await answer.json(), body);
		}
	}
	const unsafe = await f.open("preview", "/api/selection", { method: "PUT" });
	assert.equal(unsafe.status, 403);
	assert.equal(unsafe.headers.get(bundleHeader), "1");
	assert.deepEqual(await unsafe.json(), { error: "preview_read_only" });

	for (const header of ["X-Portal-CSRF", "X-CSRF-Token", "X-Vital-CSRF"]) {
		const saved = await f.write("client", "PUT", "/api/selection", header);
		assert.equal(saved.status, 403);
		assert.equal(saved.headers.get(bundleHeader), "1");
		assert.deepEqual(await saved.json(), {
			error: "selection_read_only",
			message: "Use your portal Shortlist tab to share property feedback.",
		});
	}
	const sameOrigin = {
		Origin: f.env.CLIENT_PORTAL_ORIGIN,
		"Sec-Fetch-Site": "same-origin",
	};
	for (const [headers, error] of [
		[{ ...sameOrigin }, "csrf_refused"],
		[{ ...sameOrigin, "X-CSRF-Token": "0".repeat(64) }, "csrf_refused"],
		[{ ...sameOrigin, "Sec-Fetch-Site": "cross-site" }, "origin_refused"],
		[{ ...sameOrigin, Origin: "https://other.example.test" }, "origin_refused"],
	] as const)
		for (const [method, path] of [
			["PUT", "/api/selection"],
			["POST", "/auth/logout"],
		] as const) {
			const refused = await f.open("client", path, { method, headers });
			assert.equal(refused.status, 403);
			assert.deepEqual(await refused.json(), { error });
		}
	for (const method of ["PUT", "DELETE"])
		assert.equal(
			(await f.open("client", "", { method, headers: sameOrigin })).status,
			404,
		);
	assert.equal((await f.open("preview", "/auth/status")).status, 200);
});

test("only the site's own writes accept its CSRF header names", async (t) => {
	const f = await bundleFixture(t);
	const reaction = await routePortal(
		new Request(
			`${f.env.CLIENT_PORTAL_ORIGIN}/deals/${f.deal}/properties/${f.propertyRelease}/reaction`,
			{
				method: "POST",
				headers: {
					Cookie: `${cookieNames.client}=${f.tokens.client}`,
					Origin: f.env.CLIENT_PORTAL_ORIGIN,
					"Sec-Fetch-Site": "same-origin",
					"X-CSRF-Token": await keyedDigest(
						f.env.PORTAL_SESSION_SECRET,
						"csrf",
						f.tokens.client,
					),
				},
			},
		),
		f.env,
		() => {},
	);
	assert.equal(reaction.status, 403);
	assert.deepEqual(await reaction.json(), { error: "csrf_refused" });
	assert.equal(
		(await f.write("client", "POST", "/auth/logout", "X-Vital-CSRF")).status,
		403,
	);
});

test("signing out from an uploaded site ends that portal session only", async (t) => {
	const f = await bundleFixture(t);
	for (const [kind, header, ended] of [
		["client", "X-CSRF-Token", 303],
		["preview", "X-Portal-CSRF", 404],
	] as const) {
		const signedOut = await f.write(kind, "POST", "/auth/logout", header);
		assert.equal(signedOut.status, 204);
		assert.equal(signedOut.headers.get(bundleHeader), "1");
		assert.match(
			signedOut.headers.get("Set-Cookie") ?? "",
			new RegExp(`^${cookieNames[kind]}=; Path=/; Max-Age=0;`),
		);
		assert.equal((await f.open(kind, "/auth/status")).status, ended);
		const { rows } = await f.db.query(
			"select revoked_at is not null as revoked from portal_session where digest = $1",
			[await tokenDigest(f.tokens[kind])],
		);
		assert.deepEqual(rows, [{ revoked: true }]);
		if (kind === "client")
			assert.equal((await f.open("preview", "/auth/status")).status, 200);
	}
});

test("another deal, an unenrolled contact and a withdrawn website cannot reach an uploaded site", async (t) => {
	const f = await bundleFixture(t);
	for (const deal of [f.deal, f.siblingDeal])
		for (const path of ["index.html", "styles.css"])
			f.store(path, "example private", deal);
	await f.db.query(`
		begin; set local engine.job = 'old_system';
		update party set how_found = 'referral' where id = '${f.other}';
		insert into party_role (party_id, role) values ('${f.other}', 'client');
		insert into client (party_id, owner_user_id) values ('${f.other}', '${f.owner}');
		insert into deal_party (deal_id, party_id, role) values
			('${f.siblingDeal}', '${f.other}', 'client'), ('${f.siblingDeal}', '${f.member}', 'client_contact');
		insert into deal_property (deal_id, property_id) values ('${f.siblingDeal}', '${f.property}');
		insert into deal_client_website (slug, deal_id, client_party_id, password_hash, disabled_at)
			values ('example-sibling', '${f.siblingDeal}', '${f.other}', '${disabledWebsiteHash}', now());
		insert into deal_client_website_revision (slug, revision) values ('example-sibling', 1);
		insert into deal_client_website_property (slug, revision, property_id, position, address)
			values ('example-sibling', 1, '${f.property}', 1, '1 Example Way');
		update deal_client_website_revision set published_at = now() where slug = 'example-sibling';
		insert into portal_release (deal_id, kind, website_slug, website_revision, released_by)
			values ('${f.siblingDeal}', 'website_revision', 'example-sibling', 1, '${f.owner}');
		commit;
	`);
	const expectHidden = async (kind: Kind, deal = f.deal) => {
		for (const path of [
			"",
			"/",
			"/styles.css",
			"/auth/status",
			"/api/selection",
		])
			assert.equal((await f.open(kind, path, {}, deal)).status, 404, path);
		assert.equal(
			(await f.write(kind, "POST", "/auth/logout", "X-CSRF-Token", deal))
				.status,
			404,
		);
	};
	const expectSaveHidden = async (deal = f.deal) =>
		assert.equal(
			(await f.write("client", "PUT", "/api/selection", "X-CSRF-Token", deal))
				.status,
			404,
		);
	for (const kind of kinds) {
		assert.equal((await f.open(kind, "/")).status, 200);
		await expectHidden(kind, f.siblingDeal);
	}
	await expectSaveHidden(f.siblingDeal);
	await f.db.query(
		"update portal_release set withdrawn_at = now() where id = $1",
		[f.release],
	);
	for (const kind of kinds) await expectHidden(kind);
	await expectSaveHidden();
	await f.db.query(
		"update portal_release set withdrawn_at = null where id = $1",
		[f.release],
	);
	assert.equal((await f.open("client", "/")).status, 200);
	await f.db.query(
		`insert into portal_enrollment (deal_id, party_id, deal_party_role, enrolled_by)
			values ($1, $2, 'client_contact', $3)`,
		[f.siblingDeal, f.member, f.owner],
	);
	assert.equal((await f.open("client", "/", {}, f.siblingDeal)).status, 200);
	assert.equal(
		(
			await f.partner("sharing/unenroll", {
				method: "POST",
				body: JSON.stringify({ party: f.member }),
			})
		).status,
		204,
	);
	await expectHidden("client");
	await expectSaveHidden();
});
