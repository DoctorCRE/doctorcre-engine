import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import { unstable_readConfig } from "wrangler";
import { z } from "zod";
import {
	type PartnerPortalEnv,
	partnerPortalAccess,
} from "../deals/client-portal/access.ts";
import type { PartnerSession } from "../partner-auth.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import type { PortalViewer } from "./home.ts";
import { endPreviews } from "./preview.ts";
import { type PortalBindings, routePortal } from "./router.ts";
import { cookieNames, randomToken, tokenDigest } from "./session.ts";
import { disabledWebsiteHash } from "./websites.ts";

const appOrigin = "https://app.example.test";
const partnerSessionRef = "fixture-preview-partner-session";

type Page = {
	viewer: PortalViewer;
	composer?: unknown;
	message?: string;
	unread: number;
	overview?: { requested: number };
};
const read = async (response: Response) => (await response.json()) as Page;

test("the staging Engine issues portal URLs for the staging host", () => {
	const staging = unstable_readConfig(
		{ config: "wrangler.jsonc", env: "staging" },
		{ hideWarnings: true },
	);
	assert.equal(
		staging.vars.CLIENT_PORTAL_ORIGIN,
		"https://portal-staging.doctorcre.com",
	);
});

test("CP3 partner preview is one click, read only and ends with the partner session", async (t) => {
	const origin = z
		.string()
		.parse(
			unstable_readConfig({ config: "wrangler.jsonc" }).vars
				.CLIENT_PORTAL_ORIGIN,
		);
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	const portalLogin = new URL(connectionString);
	portalLogin.username = "engine_client_portal";
	portalLogin.password = "";
	const [owner, deal, contactA, contactB, outsider, emailA, emailB] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	await db.query(await readSchema("partner-auth.sql"));
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Broker'), ('${contactA}', 'person', 'Example Contact A'),
			('${contactB}', 'person', 'Example Contact B'), ('${outsider}', 'person', 'Example Outsider');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'dell', true);
		insert into role (slug, label) values ('client_contact', 'Client contact');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${owner}');
		insert into deal_party (deal_id, party_id, role) values
			('${deal}', '${contactA}', 'client_contact'), ('${deal}', '${contactB}', 'client_contact');
		insert into party_email (id, party_id, address, label) values
			('${emailA}', '${contactA}', 'contact-a@example.test', 'work'),
			('${emailB}', '${contactB}', 'contact-b@example.test', 'work');
		insert into portal_contact (party_id, email_id) values ('${contactA}', '${emailA}'), ('${contactB}', '${emailB}');
		insert into portal_enrollment (deal_id, party_id, deal_party_role, enrolled_by)
			select deal_id, party_id, role, '${owner}' from deal_party;
		insert into portal_document_request (deal_id, party_id, label, requested_by)
			values ('${deal}', '${contactA}', 'Example request for A', '${owner}');
		insert into activity (id, kind, happened_at, summary) values ('${randomUUID()}', 'note', now(), 'Example internal note');
		commit;
		insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
			values ('fixture-preview-partner', '${owner}', 'Example Broker', 'broker@example.test', true, now(), now());
		insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
			values ('fixture-preview-account', 'fixture-preview-partner', 'google', 'fixture-provider-user', now(), now());
		insert into doctorcre_auth.session (id, "userId", token, origin, "csrfToken", "googleAuthenticatedAt",
			"createdAt", "updatedAt", "expiresAt")
			values ('${partnerSessionRef}', 'fixture-preview-partner', '${randomUUID()}', '${appOrigin}',
				'${randomUUID()}', now(), now(), now(), now() + interval '30 minutes');
	`);

	const env: PortalBindings = {
		CLIENT_PORTAL_ORIGIN: origin,
		CLIENT_PORTAL_DATABASE: { connectionString: portalLogin.href },
		PORTAL_SESSION_SECRET: randomToken(32),
		PORTAL_TURNSTILE_SITE_KEY: "fixture-widget",
		PORTAL_TURNSTILE_SECRET: "fixture-siteverify",
		PORTAL_SIGN_IN_LIMIT: { limit: async () => ({ success: true }) },
		PORTAL_MAIL: {
			send: async () => assert.fail("preview sends no mail"),
		},
		PARTNER_APP_ORIGIN: appOrigin,
	};
	const check = (path: string, init?: RequestInit) =>
		routePortal(new Request(`${origin}${path}`, init), env, () => {
			assert.fail("preview schedules no notices");
		});

	const partner = new Hono<PartnerPortalEnv>()
		.use(async (c, next) => {
			c.set("partnerSession", {
				id: partnerSessionRef,
				appUserId: owner,
			} as PartnerSession);
			await next();
		})
		.post("/api/engine/deals/:deal/client-portal/preview", partnerPortalAccess);
	const requestPreview = (forDeal: string, body: object) =>
		partner.request(
			`/api/engine/deals/${forDeal}/client-portal/preview`,
			{ method: "POST", body: JSON.stringify(body) },
			{
				DATABASE_WRITER: { connectionString },
				CLIENT_PORTAL_ORIGIN: origin,
			},
		);
	const grant = (party = contactA, forDeal = deal) =>
		requestPreview(forDeal, { party });
	const exchange = (
		value: string,
		headers: Record<string, string> = {},
		extra: Record<string, string> = {},
	) =>
		check("/preview/exchange", {
			method: "POST",
			headers: { origin: appOrigin, ...headers },
			body: new URLSearchParams({ grant: value, ...extra }),
		});
	const minted = async () => {
		const response = await grant();
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "private, no-store");
		const body = (await response.json()) as Record<string, unknown>;
		assert.deepEqual(Object.keys(body).sort(), ["exchange", "grant"]);
		assert.equal(
			body.exchange,
			"https://portal.doctorcre.com/preview/exchange",
		);
		return String(body.grant);
	};
	const previewCookie = (response: Response) => {
		const header = response.headers
			.getSetCookie()
			.find((value) => value.startsWith(`${cookieNames.preview}=`));
		assert.ok(header);
		return header;
	};
	const sideEffects = async () =>
		(
			await db.query(`select
				(select count(*) from activity)::int as activity,
				(select count(*) from home_update)::int as home,
				(select count(*) from portal_message_seen)::int as seen,
				(select count(*) from portal_message)::int as messages`)
		).rows[0];

	let preview = "";
	await t.test(
		"V-PV-01 one click opens deal A as contact A with no password",
		async () => {
			const response = await exchange(await minted());
			assert.equal(response.status, 303);
			assert.equal(response.headers.get("location"), `/preview/deals/${deal}`);
			const set = previewCookie(response);
			assert.match(
				set,
				/; Path=\/; Max-Age=\d+; Secure; HttpOnly; SameSite=Lax$/,
			);
			assert.ok(Number(/Max-Age=(\d+)/.exec(set)?.[1]) <= 30 * 60);
			preview = set.split(";", 1)[0] ?? "";
			const page = await check(`/preview/deals/${deal}`, {
				headers: { cookie: preview },
			});
			assert.equal(page.status, 200);
			const { viewer } = await read(page);
			assert.equal(viewer.name, "Example Contact A");
			assert.equal(viewer.preview, true);
			assert.equal(viewer.app_origin, appOrigin);
			assert.deepEqual(viewer.deals, [
				{
					id: deal,
					name: "Example Deal",
					has_website: false,
					partner_first_name: "Dell",
				},
			]);
			const grants = await db.query(
				"select count(*)::int as count from portal_preview_grant",
			);
			assert.equal(grants.rows[0].count, 0);
		},
	);

	await t.test("V-PV-02 a replayed or expired grant is refused", async () => {
		const value = await minted();
		assert.equal((await exchange(value)).status, 303);
		const replay = await exchange(value);
		assert.equal(replay.status, 410);
		assert.deepEqual(await replay.json(), { error: "link_expired" });
		const late = await minted();
		await db.query(
			`update portal_preview_grant set expires_at = now() - interval '1 second' where digest = $1`,
			[await tokenDigest(late)],
		);
		assert.equal((await exchange(late)).status, 410);
		assert.equal((await exchange("not-a-grant")).status, 404);
	});

	await t.test("V-PV-03 the exchange needs the exact App Origin", async () => {
		const value = await minted();
		for (const headers of [
			{ origin },
			{ origin: "https://app.example.test.invalid" },
		]) {
			const response = await exchange(value, headers);
			assert.equal(response.status, 403);
			assert.deepEqual(await response.json(), { error: "origin_refused" });
		}
		assert.equal((await exchange(value)).status, 303);
	});

	await t.test("a grant needs a live enrollment on that deal", async () => {
		assert.equal((await grant(outsider)).status, 404);
		assert.equal((await grant(contactA, randomUUID())).status, 404);
	});

	await t.test(
		"V-PV-04 and V-PV-05 preview writes nothing on the client's behalf",
		async () => {
			const response = await exchange(await minted());
			preview = previewCookie(response).split(";", 1)[0] ?? "";
			const activity = randomUUID();
			await db.query(`
				begin; set local engine.job = 'old_system';
				insert into activity (id, kind, happened_at, summary) values ('${activity}', 'note', now(), 'Shared reply');
				insert into portal_message (deal_id, author_user_id, body, activity_id)
					values ('${deal}', '${owner}', 'Example reply', '${activity}');
				commit;
			`);
			const before = await sideEffects();
			for (const path of [
				`/preview`,
				`/preview/deals/${deal}`,
				`/preview/deals/${deal}/messages`,
			])
				assert.ok(
					(await check(path, { headers: { cookie: preview } })).status < 400,
					path,
				);
			const page = await check(`/preview/deals/${deal}/messages`, {
				headers: { cookie: preview },
			});
			const thread = await read(page);
			assert.equal(thread.composer, null);
			assert.equal(thread.unread, 1);
			const write = await check(`/preview/deals/${deal}/messages`, {
				method: "POST",
				headers: { cookie: preview, origin, "sec-fetch-site": "same-origin" },
				body: new URLSearchParams({
					body: "Example",
					idempotency_key: randomUUID(),
				}),
			});
			assert.equal(write.status, 403);
			assert.deepEqual(await write.json(), { error: "preview_read_only" });
			assert.deepEqual(await sideEffects(), before);
		},
	);

	await t.test(
		"one preview per browser: a new exchange ends the older tab",
		async () => {
			const older = preview;
			const response = await exchange(await minted(), { cookie: older });
			const newer = previewCookie(response).split(";", 1)[0] ?? "";
			const ended = await check(`/preview/deals/${deal}`, {
				headers: { cookie: older },
			});
			assert.equal(ended.status, 404);
			assert.deepEqual(await ended.json(), {
				error: "not_found",
				message: "This preview ended",
			});
			assert.equal(
				(await check(`/preview/deals/${deal}`, { headers: { cookie: newer } }))
					.status,
				200,
			);
			preview = newer;
		},
	);

	await t.test(
		"V-PV-07 a client session and a preview of another contact coexist",
		async () => {
			const token = randomToken(32);
			await db.query(
				`insert into portal_session (digest, kind, party_id, email_id, expires_at)
			values ($1, 'client', $2, $3, now() + interval '1 day')`,
				[await tokenDigest(token), contactB, emailB],
			);
			const cookie = `${cookieNames.client}=${token}; ${preview}`;
			const client = await read(
				await check(`/deals/${deal}`, { headers: { cookie } }),
			);
			const viewed = await read(
				await check(`/preview/deals/${deal}`, { headers: { cookie } }),
			);
			assert.equal(client.viewer.name, "Example Contact B");
			assert.equal(client.viewer.preview, false);
			assert.equal(client.overview?.requested, 0);
			assert.equal(viewed.overview?.requested, 1);
			assert.equal(viewed.viewer.name, "Example Contact A");
		},
	);

	await t.test("one click opens the deal's published website", async () => {
		const [siteDeal, property, outsiderEmail] = [
			randomUUID(),
			randomUUID(),
			randomUUID(),
		];
		const slug = "example-preview-site";
		const save = (statements: string) =>
			db.query(
				`begin; set local engine.job = 'old_system'; ${statements} commit;`,
			);
		const refused = async (body: object, status: number, error: string) => {
			const response = await requestPreview(siteDeal, body);
			assert.equal(response.status, status);
			assert.deepEqual(await response.json(), { error });
		};
		const website = { section: "website" };
		await save(`
			insert into role (slug, label) values ('client', 'Client');
			insert into how_found (slug, label) values ('referral', 'Referral');
			update party set how_found = 'referral' where id = '${contactB}';
			insert into party_role (party_id, role) values ('${contactB}', 'client');
			insert into client (party_id, owner_user_id) values ('${contactB}', '${owner}');
			insert into deal (id, name, owner_user_id) values ('${siteDeal}', 'Example Website Deal', '${owner}');
			insert into deal_party (deal_id, party_id, role) values
				('${siteDeal}', '${contactA}', 'client_contact'), ('${siteDeal}', '${contactB}', 'client');
			insert into property (id, address) values ('${property}', '1 Example Avenue');
			insert into deal_property (deal_id, property_id) values ('${siteDeal}', '${property}');
			insert into deal_client_website (slug, deal_id, client_party_id, password_hash, disabled_at)
				values ('${slug}', '${siteDeal}', '${contactB}', '${disabledWebsiteHash}', now());
			insert into deal_client_website_revision (slug, revision) values ('${slug}', 1);
			insert into deal_client_website_property (slug, revision, property_id, position, address)
				values ('${slug}', 1, '${property}', 1, '1 Example Avenue');
		`);
		await refused(website, 404, "not_found");
		await save(`
			insert into portal_release (kind, deal_id, website_slug, website_revision, released_by)
				values ('website_revision', '${siteDeal}', '${slug}', 1, '${owner}');
		`);
		await refused(website, 404, "not_found");
		await save(
			`update deal_client_website_revision set published_at = now() where slug = '${slug}';`,
		);
		await refused(website, 409, "no_portal_contact");
		await save(`
			insert into party_email (id, party_id, address, label)
				values ('${outsiderEmail}', '${outsider}', 'outsider@example.test', 'work');
			insert into portal_contact (party_id, email_id, revoked_at) values ('${outsider}', '${outsiderEmail}', now());
			insert into deal_party (deal_id, party_id, role) values ('${siteDeal}', '${outsider}', 'client_contact');
			insert into portal_enrollment (deal_id, party_id, deal_party_role, enrolled_by, enrolled_at, revoked_at) values
				('${siteDeal}', '${outsider}', 'client_contact', '${owner}', now(), null),
				('${siteDeal}', '${contactB}', 'client', '${owner}', now(), now());
		`);
		await refused(website, 409, "no_portal_contact");
		await refused({ ...website, party: contactA }, 404, "not_found");
		await save(`
			insert into portal_enrollment (deal_id, party_id, deal_party_role, enrolled_by, enrolled_at) values
				('${siteDeal}', '${contactA}', 'client_contact', '${owner}', now() - interval '1 day'),
				('${siteDeal}', '${contactB}', 'client', '${owner}', now());
		`);

		const openedAs = async (body: object) => {
			const response = await requestPreview(siteDeal, body);
			assert.equal(response.status, 200);
			assert.equal(response.headers.get("cache-control"), "private, no-store");
			const { grant: value, ...rest } = (await response.json()) as Record<
				string,
				unknown
			>;
			assert.deepEqual(rest, {
				exchange: `${origin}/preview/exchange`,
				section: "website",
			});
			const redirect = await exchange(String(value), {}, website);
			assert.equal(redirect.status, 303);
			const location = redirect.headers.get("location") ?? "";
			assert.equal(location, `/preview/deals/${siteDeal}/website`);
			const page = await check(location, {
				headers: { cookie: previewCookie(redirect).split(";", 1)[0] ?? "" },
			});
			assert.equal(page.status, 200);
			const { viewer, properties } = (await page.json()) as Page & {
				properties: { address: string }[];
			};
			assert.equal(properties[0]?.address, "1 Example Avenue");
			return viewer.name;
		};
		assert.equal(await openedAs(website), "Example Contact B");
		assert.equal(
			await openedAs({ ...website, party: contactA }),
			"Example Contact A",
		);

		await save(`
			update portal_enrollment set revoked_at = now() where party_id = '${contactB}' and deal_id = '${siteDeal}';
			update portal_contact set revoked_at = null where party_id = '${outsider}';
		`);
		assert.equal(
			await openedAs(website),
			"Example Contact A",
			"with no client enrolled, the earliest contact is used",
		);

		assert.equal(
			(await requestPreview(deal, website)).status,
			404,
			"another deal's website does not count",
		);
		for (const section of ["messages", "", null, "//example.test", ["website"]])
			for (const party of [undefined, contactA])
				await refused({ section, party }, 404, "not_found");
		for (const party of [null, "", "not-a-party"])
			await refused({ ...website, party }, 404, "not_found");
		const response = await grant(contactA, siteDeal);
		const { grant: value } = (await response.json()) as { grant: string };
		for (const section of ["messages", "//example.test", "website/../.."]) {
			const rejected = await exchange(value, {}, { section });
			assert.equal(rejected.status, 404);
			assert.equal(rejected.headers.get("location"), null);
		}
		assert.equal(
			(await exchange(value, {}, { section: "" })).headers.get("location"),
			`/preview/deals/${siteDeal}`,
		);

		await save(
			`update portal_release set withdrawn_at = now() where deal_id = '${siteDeal}';`,
		);
		await refused(website, 404, "not_found");
		await refused({ ...website, party: contactA }, 404, "not_found");
	});

	await t.test(
		"V-PV-06 partner sign-out ends every preview from that session",
		async () => {
			await endPreviews(partnerSessionRef, connectionString);
			const response = await check(`/preview/deals/${deal}`, {
				headers: { cookie: preview },
			});
			assert.equal(response.status, 404);
			assert.equal((await read(response)).message, "This preview ended");
			const live = await db.query(
				`select count(*)::int as count from portal_session where kind = 'preview' and revoked_at is null`,
			);
			assert.equal(live.rows[0].count, 0);
			await assert.rejects(endPreviews(partnerSessionRef), /unavailable/);
		},
	);
});
