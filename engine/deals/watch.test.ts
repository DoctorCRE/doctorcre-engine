import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { SESSION_COOKIE, withPartnerAuth } from "../partner-auth.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { partnerApp } from "../worker.ts";

const { db, setup, cleanup, connectionString, readerUrl } = doorTest();
const origin = "https://app.example.test";
const secret = randomBytes(32).toString("hex");
const joe = randomUUID();
const dell = randomUUID();
const copied = randomUUID();
const native = randomUUID();
const sessions = new Map<string, { cookie: string; csrf: string }>();

before(async () => {
	await setup();
	await db.query(await readSchema("partner-auth.sql"));
	await db.query(`
		begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Viewer'), ('${dell}', 'person', 'Example Owner');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into deal (id, name, owner_user_id) values
			('${copied}', 'Example copied deal', '${dell}'),
			('${native}', 'Example native deal', '${dell}');
		insert into outside_id (source, value, deal_id)
			values ('old_system', '${copied}', '${copied}'),
			       ('old_system_ref', 'EXAMPLE-1', '${native}');
		commit;
		insert into doctorcre_auth."user"
			(id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
			select slug, id, 'Example Partner', slug || '@example.test', true, now(), now()
			from app_user where id in ('${joe}', '${dell}');
		insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
			select id, id, 'google', id, now(), now() from doctorcre_auth."user";
	`);
	await withPartnerAuth(
		{ appOrigin: origin, connectionString, secret },
		async ({ auth }) => {
			const { internalAdapter } = await auth.$context;
			for (const slug of ["joe", "dell"]) {
				const { token } = await internalAdapter.createSession(slug);
				const {
					rows: [session],
				} = await db.query<{ csrfToken: string }>(
					'select "csrfToken" from doctorcre_auth.session where token = $1',
					[token],
				);
				assert.ok(session);
				const signature = createHmac("sha256", secret)
					.update(token)
					.digest("base64");
				sessions.set(slug, {
					cookie: `${SESSION_COOKIE}=${encodeURIComponent(`${token}.${signature}`)}`,
					csrf: session.csrfToken,
				});
			}
		},
	);
});
after(cleanup);

function request(
	options: {
		slug?: string | null;
		deal?: string;
		body?: object;
		csrf?: boolean;
	} = {},
) {
	const { slug = "joe", deal = copied, body, csrf = true } = options;
	const session = slug ? sessions.get(slug) : undefined;
	return partnerApp.request(
		`${origin}/api/engine/deals/${deal}/watch`,
		{
			method: body ? "POST" : "GET",
			headers: {
				Origin: origin,
				"Sec-Fetch-Site": "same-origin",
				...(session && { Cookie: session.cookie }),
				...(session && csrf && { "x-carr-csrf": session.csrf }),
			},
			...(body && { body: JSON.stringify(body) }),
		},
		{
			DATABASE: { connectionString: readerUrl },
			PARTNER_AUTH_DATABASE: { connectionString },
			PARTNER_APP_ORIGIN: origin,
			PARTNER_AUTH_SECRET: secret,
		},
	);
}

test("the named App closes old watch settings and keeps the sign-in and write proof boundary", async () => {
	assert.equal((await request({ slug: null, body: {} })).status, 401);
	assert.equal((await request({ body: {}, csrf: false })).status, 403);
	for (const deal of [copied, native]) {
		assert.equal((await request({ deal })).status, 404);
		const response = await request({ deal, body: { command: "pause" } });
		assert.equal(response.status, 410);
		assert.deepEqual(await response.json(), {
			ok: false,
			error: "deal_watch_settings_retired",
		});
	}
});
