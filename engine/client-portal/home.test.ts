import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import pg from "pg";
import {
	enrollContact,
	releaseItem,
	withdrawRelease,
} from "../deals/client-portal/sharing.ts";
import { centralEvening, freezeAtCentralEvening } from "../test-clock.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import type { PortalViewer } from "./home.ts";
import { type PortalBindings, routePortal } from "./router.ts";
import {
	cookieNames,
	keyedDigest,
	randomToken,
	tokenDigest,
} from "./session.ts";
import { portalTransaction } from "./transaction.ts";
import { laneCFixture } from "./uploads.test-support.ts";

const origin = "https://client.example.test";

const emptyOverview = {
	documents: 0,
	requested: 0,
	properties: 0,
	tours: 0,
	next_tour: null,
};

type Home = {
	viewer: PortalViewer;
	deal: PortalViewer["deals"][number];
	overview: {
		documents: number;
		requested: number;
		properties: number;
		tours: number;
		next_tour: string | null;
	};
	next_step: {
		what: string;
		due_on: string | null;
		owner: string | null;
	} | null;
	phase_label: string | null;
	dates: { label: string; due_on: string }[];
	updated_at: string | null;
	unread: number;
};
const page = async (response: Response) => (await response.json()) as Home;

test("CP4 deal home shows only what a partner shared, live or pinned", async (t) => {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	const portalLogin = new URL(connectionString);
	portalLogin.username = "engine_client_portal";
	portalLogin.password = "";
	const [
		owner,
		dealA,
		dealB,
		contact,
		email,
		step,
		laterStep,
		date,
		pastDate,
		document,
	] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	const dell = randomUUID();
	await db.query(await readSchema("partner-auth.sql"));
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Broker'), ('${contact}', 'person', 'Example Contact'),
			('${dell}', 'person', 'Example Second Partner');
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', 'joe', true), ('${dell}', 'dell', true);
		insert into role (slug, label) values ('client_contact', 'Client contact');
		insert into phase (slug, label) values ('touring', 'Touring'), ('closed', 'Closed');
		insert into document_kind (slug, label) values ('fixture', 'Example file');
		insert into deal (id, name, owner_user_id) values
			('${dealA}', 'New clinic', '${owner}'), ('${dealB}', 'Second clinic', '${dell}');
		insert into deal_party (deal_id, party_id, role) values
			('${dealA}', '${contact}', 'client_contact'), ('${dealB}', '${contact}', 'client_contact');
		insert into party_email (id, party_id, address, label) values ('${email}', '${contact}', 'contact@example.test', 'work');
		insert into deal_phase_change (deal_id, phase, happened_at) values ('${dealA}', 'touring', now() - interval '1 day');
		insert into next_step (id, deal_id, what, due_on, owner_party_id) values
			('${step}', '${dealA}', 'Pick tour dates', current_date + 3, '${owner}'),
			('${laterStep}', '${dealA}', 'Review the lease draft', current_date + 9, '${contact}');
		insert into critical_date (id, deal_id, kind, due_on, source) values
			('${date}', '${dealA}', 'loi_expiry', current_date + 14, 'Example source'),
			('${pastDate}', '${dealA}', 'due_diligence', current_date - 2, 'Example source');
		insert into document (id, deal_id, kind, name, bytes, content_type, r2_key, r2_bucket, sha256)
			values ('${document}', '${dealA}', 'fixture', 'Example floor plan.pdf', 10, 'application/pdf', 'fixture/plan.pdf', 'deal_documents', repeat('a', 64));
		commit;
	`);
	const stamp = { connection: connectionString, deal: dealA, user: owner };

	const env = {
		CLIENT_PORTAL_ORIGIN: origin,
		CLIENT_PORTAL_DATABASE: { connectionString: portalLogin.href },
		PORTAL_SESSION_SECRET: randomToken(32),
		PARTNER_APP_ORIGIN: "https://app.example.test",
	} as PortalBindings;
	const token = randomToken(32);
	const cookie = `${cookieNames.client}=${token}`;
	const check = (path: string, sessionCookie = cookie) =>
		routePortal(
			new Request(`${origin}${path}`, { headers: { cookie: sessionCookie } }),
			env,
			() => {},
		);
	const home = async (deal = dealA) => {
		const response = await check(`/deals/${deal}`);
		assert.equal(response.status, 200);
		return page(response);
	};
	const firstDeal = {
		id: dealA,
		name: "New clinic",
		has_website: false,
		partner_first_name: "Joe",
	};

	await t.test(
		"SH-1 and SH-2 a new enrollment sees an empty deal home",
		async () => {
			assert.equal(await enrollContact(stamp, contact, email), "enrolled");
			assert.equal(await enrollContact(stamp, contact, email), "enrolled");
			await db.query(
				`insert into portal_session (digest, kind, party_id, email_id, expires_at)
			values ($1, 'client', $2, $3, now() + interval '1 day')`,
				[await tokenDigest(token), contact, email],
			);
			const landing = await page(await check("/"));
			const body = await home();
			assert.deepEqual(landing, body, "one deal lands on its home directly");
			assert.deepEqual(
				{ ...body, viewer: undefined },
				{
					viewer: undefined,
					deal: firstDeal,
					next_step: null,
					phase_label: null,
					dates: [],
					updated_at: null,
					unread: 0,
					overview: emptyOverview,
				},
			);
			assert.deepEqual(body.viewer, {
				name: "Example Contact",
				preview: false,
				app_origin: null,
				deals: [firstDeal],
			});
		},
	);

	await t.test(
		"Home and Documents use one viewer identity read per request",
		async (sub) => {
			const previewToken = randomToken(32);
			await db.query(
				`insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
				values ('fixture-partner', $1, 'Example Broker', 'broker@example.test', true, now(), now())`,
				[owner],
			);
			await db.query(
				`insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
				values ('fixture-account', 'fixture-partner', 'google', 'fixture-provider', now(), now());
			insert into doctorcre_auth.session (id, "userId", token, origin, "csrfToken", "googleAuthenticatedAt", "createdAt", "updatedAt", "expiresAt")
				values ('fixture-session', 'fixture-partner', 'fixture-token', 'https://app.example.test', 'fixture-csrf',
					now(), now(), now(), now() + interval '30 minutes')`,
			);
			await db.query(
				`insert into portal_session (digest, kind, party_id, deal_id, partner_user_id, partner_session_ref, expires_at)
				values ($1, 'preview', $2, $3, $4, 'fixture-session', now() + interval '30 minutes')`,
				[await tokenDigest(previewToken), contact, dealA, owner],
			);

			const queries: string[] = [];
			const query = pg.Client.prototype.query;
			sub.mock.method(
				pg.Client.prototype,
				"query",
				function (this: pg.Client, ...args: unknown[]) {
					const input = args[0];
					const sql =
						typeof input === "string"
							? input
							: input && typeof input === "object" && "text" in input
								? input.text
								: undefined;
					if (typeof sql === "string") queries.push(sql);
					return Reflect.apply(query, this, args);
				},
			);
			const deal = firstDeal;
			const csrf = await keyedDigest(env.PORTAL_SESSION_SECRET, "csrf", token);
			const identityCounts: number[] = [];
			for (const preview of [false, true]) {
				const path = `${preview ? "/preview" : ""}/deals/${dealA}`;
				const sessionCookie = preview
					? `${cookieNames.preview}=${previewToken}`
					: cookie;
				const viewer = {
					name: "Example Contact",
					preview,
					app_origin: preview ? env.PARTNER_APP_ORIGIN : null,
					deals: [deal],
				};
				for (const [suffix, expected] of [
					[
						"",
						{
							viewer,
							deal,
							next_step: null,
							phase_label: null,
							dates: [],
							updated_at: null,
							unread: 0,
							overview: emptyOverview,
						},
					],
					[
						"/documents",
						{
							viewer,
							deal: dealA,
							preview,
							writable: !preview,
							csrf: preview ? null : csrf,
							requests: [],
							documents: [],
						},
					],
				] as const) {
					queries.length = 0;
					const response = await check(path + suffix, sessionCookie);
					assert.equal(response.status, 200);
					assert.equal(await response.text(), JSON.stringify(expected));
					const identityQueries = queries.filter((sql) =>
						sql.includes('from "portal_identity"'),
					);
					identityCounts.push(identityQueries.length);
					sub.diagnostic(
						`${preview ? "preview" : "client"} ${suffix ? "Documents" : "Home"}: ${queries.length} PostgreSQL calls (${identityQueries.length} against portal_identity)`,
					);
				}
			}
			assert.deepEqual(identityCounts, [1, 1, 1, 1]);
		},
	);

	await t.test(
		"SH-3 live releases follow edits and only upcoming dates show",
		async () => {
			for (const [kind, subject] of [
				["next_step", step],
				["next_step", laterStep],
				["deal_summary", dealA],
				["critical_date", date],
				["critical_date", pastDate],
			] as const)
				assert.ok(await releaseItem(stamp, kind, subject));
			const first = await home();
			assert.equal(first.next_step?.what, "Pick tour dates");
			assert.equal(first.next_step?.owner, "Example Broker");
			assert.equal(first.phase_label, "Touring");
			assert.deepEqual(
				first.dates.map(({ label }: { label: string }) => label),
				["loi_expiry"],
			);
			assert.ok(first.updated_at);
			await db.query(
				`begin; set local engine.job = 'old_system';
			update next_step set what = 'Pick two tour dates' where id = '${step}'; commit;`,
			);
			const edited = await home();
			assert.equal(edited.next_step?.what, "Pick two tour dates");
			assert.equal(
				edited.updated_at,
				first.updated_at,
				"a private edit never moves Updated",
			);
			assert.equal(
				await releaseItem(stamp, "next_step", step),
				(
					await db.query(
						`select id from portal_release where subject_id = '${step}'`,
					)
				).rows[0].id,
			);
		},
	);

	await t.test(
		"SH-4 and SH-5 a pinned document hides on the next read after stop sharing",
		async () => {
			const read = async () =>
				portalTransaction(
					portalLogin.href,
					"client",
					await tokenDigest(token),
					(tx) => tx.selectFrom("portal_documents").select("label").execute(),
				);
			const release = await releaseItem(stamp, "document_version", document);
			assert.ok(release);
			assert.deepEqual(await read(), [{ label: "Example floor plan.pdf" }]);
			assert.equal((await home()).overview.documents, 1);
			assert.equal(await withdrawRelease(stamp, release), true);
			assert.deepEqual(await read(), []);
			assert.equal((await home()).overview.documents, 0);
			assert.equal(await withdrawRelease(stamp, release), false);
			assert.equal(
				await releaseItem(stamp, "document_version", randomUUID()),
				undefined,
			);
		},
	);

	await t.test(
		"SH-6 several deals show the switcher and other deals stay neutral",
		async () => {
			const stranger = await check(`/deals/${dealB}`);
			assert.equal(stranger.status, 404);
			assert.deepEqual(await stranger.json(), { error: "not_found" });
			assert.equal(
				await enrollContact({ ...stamp, deal: dealB }, contact, email),
				"enrolled",
			);
			const landing = await check("/");
			assert.equal(landing.status, 200);
			assert.deepEqual((await page(landing)).viewer.deals, [
				firstDeal,
				{
					id: dealB,
					name: "Second clinic",
					has_website: false,
					partner_first_name: "Dell",
				},
			]);
			const next = await check(`/?next=${dealB}`);
			assert.equal(next.headers.get("location"), `/deals/${dealB}`);
			const unknown = await check(`/?next=${randomUUID()}`);
			assert.equal(unknown.status, 200);
		},
	);

	await t.test(
		"SH-7 a closed deal stays readable for 90 days, then ends",
		async () => {
			await db.query(
				`begin; set local engine.job = 'old_system';
			insert into deal_phase_change (deal_id, phase, happened_at) values ('${dealB}', 'closed', now() - interval '89 days');
			commit;`,
			);
			assert.equal((await check(`/deals/${dealB}`)).status, 200);
			const thread = await check(`/deals/${dealB}/messages`);
			assert.equal(thread.status, 200);
			assert.partialDeepStrictEqual(await thread.json(), { composer: null });
			const seen = await db.query(
				"select 1 from portal_message_seen where deal_id = $1",
				[dealB],
			);
			assert.deepEqual(seen.rows, []);
			await db.query(
				`begin; set local engine.job = 'old_system';
			update deal_phase_change set happened_at = now() - interval '91 days' where deal_id = '${dealB}';
			commit;`,
			);
			assert.equal((await check(`/deals/${dealB}`)).status, 404);
		},
	);
});

test("The deal overview counts only shared items, outstanding personal requests and the latest itinerary per tour", async (t) => {
	const f = await laneCFixture(t);
	const home = async (who: "member" | "other") =>
		(await page(await f.client(`/deals/${f.deal}`, {}, who))).overview;
	const shared = { ...emptyOverview, documents: 1, properties: 1 };
	assert.deepEqual(await home("other"), shared);
	assert.deepEqual(await home("member"), { ...shared, requested: 1 });
	await f.db.query(
		"update portal_document_request set state = 'in_review' where id = $1",
		[f.request],
	);
	const { rows } = await f.db.query<{ day: string }>(
		`with published as (
			insert into portal_tour_revision (tour_plan_id, plan_revision, itinerary)
			select $1, revision, jsonb_build_object('date', current_date + revision, 'stops', '[]'::jsonb)
			from generate_series(1, 2) as revision returning id
		)
		insert into portal_release (deal_id, kind, subject_id, released_by)
		select $2, 'tour_revision', id, $3 from published
		returning (current_date + 2)::text as day`,
		[f.plan, f.deal, f.owner],
	);
	assert.deepEqual(await home("member"), {
		...shared,
		tours: 1,
		next_tour: rows[0]?.day,
	});
});

test("After 6 PM Central the deal home still shows that day's critical date and tour", async (t) => {
	const f = await laneCFixture(t);
	const { day, dayBefore } = centralEvening;
	await freezeAtCentralEvening(f.db);
	const [today, yesterday] = [randomUUID(), randomUUID()];
	await f.db.query(`begin; set local engine.job = 'old_system';
		insert into critical_date (id, deal_id, kind, due_on, source) values
			('${today}', '${f.deal}', 'loi_expiry', '${day}', 'Example source'),
			('${yesterday}', '${f.deal}', 'due_diligence', '${dayBefore}', 'Example source');
		commit;`);
	const stamp = { connection: f.connectionString, deal: f.deal, user: f.owner };
	for (const date of [today, yesterday])
		assert.ok(await releaseItem(stamp, "critical_date", date));
	const publishTour = (revision: number, date: string) =>
		f.db.query(
			`with published as (
				insert into portal_tour_revision (tour_plan_id, plan_revision, itinerary)
				values ($1, $2, jsonb_build_object('date', $3::text, 'stops', '[]'::jsonb)) returning id
			)
			insert into portal_release (deal_id, kind, subject_id, released_by)
			select $4, 'tour_revision', id, $5 from published`,
			[f.plan, revision, date, f.deal, f.owner],
		);
	const home = async () =>
		page(await f.client(`/deals/${f.deal}`, {}, "member"));
	await publishTour(1, dayBefore);
	assert.equal((await home()).overview.next_tour, null);
	await publishTour(2, day);
	const shown = await home();
	assert.deepEqual(
		[shown.dates.map(({ due_on }) => due_on), shown.overview.next_tour],
		[[day], day],
	);
});
