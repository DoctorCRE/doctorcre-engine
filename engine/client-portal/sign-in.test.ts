import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { unstable_readConfig } from "wrangler";
import { z } from "zod";
import { copyTest, readSchema } from "../test-copy.ts";
import { type PortalBindings, routePortal } from "./router.ts";
import {
	cookieNames,
	randomToken,
	revokeAllClientSessions,
	tokenDigest,
} from "./session.ts";
import { verifyTurnstile } from "./turnstile.ts";

const partnerOrigin = "https://partner.example.test";
const address = "enrolled@example.test";
const alternate = "second@example.test";
const revoked = "revoked@example.test";
const shared = "shared@example.test";
const ip = "192.0.2.17";

test("Turnstile verification sends a five-second deadline and refuses on timeout", async (t) => {
	const controller = new AbortController();
	const timeout = t.mock.method(
		AbortSignal,
		"timeout",
		() => controller.signal,
	);
	const warning = t.mock.method(console, "warn", () => {});
	const send = t.mock.fn(
		async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
			controller.abort(new DOMException("fixture deadline", "TimeoutError"));
			init?.signal?.throwIfAborted();
			return Response.json({
				success: true,
				hostname: "client.example.test",
				action: "portal_magic_link",
				cdata: "fixture",
			});
		},
	);
	assert.equal(
		await verifyTurnstile(
			{
				secret: "fixture-secret",
				token: "fixture-token",
				ip,
				hostname: "client.example.test",
				nonce: "fixture",
			},
			send,
		),
		false,
	);
	assert.equal(send.mock.calls[0]?.arguments[1]?.signal, controller.signal);
	assert.deepEqual(
		timeout.mock.calls.map(({ arguments: args }) => args),
		[[5_000]],
	);
	assert.deepEqual(
		warning.mock.calls.map(({ arguments: args }) => args),
		[["Turnstile verification failed:", "TimeoutError"]],
	);
});

function cookie(response: Response, name: string) {
	const value = response.headers
		.getSetCookie()
		.find((header) => header.startsWith(`${name}=`));
	assert.ok(value, name);
	return value;
}

const pair = (value: string) => value.split(";", 1)[0] ?? "";

test("CP2 sign-in and session routes run through the portal login", async (t) => {
	const origin = z
		.string()
		.parse(
			unstable_readConfig({ config: "wrangler.jsonc" }).vars
				.CLIENT_PORTAL_ORIGIN,
		);
	const { hostname } = new URL(origin);
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	const portalLogin = new URL(connectionString);
	portalLogin.username = "engine_client_portal";
	portalLogin.password = "";

	const [
		owner,
		deal,
		member,
		second,
		removed,
		unchosen,
		email,
		secondEmail,
		removedEmail,
	] = Array.from({ length: 9 }, () => randomUUID());
	assert.ok(
		owner &&
			deal &&
			member &&
			second &&
			removed &&
			unchosen &&
			email &&
			secondEmail &&
			removedEmail,
	);
	await db.query(await readSchema("partner-auth.sql"));
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Jordan Patel'), ('${member}', 'person', 'Example Contact'),
			('${second}', 'person', 'Second Example Contact'), ('${removed}', 'person', 'Former Example Contact'),
			('${unchosen}', 'person', 'Unchosen Example Contact');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'partner_a', true);
		insert into role (slug, label) values ('client_contact', 'Client contact');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${owner}');
		insert into deal_party (deal_id, party_id, role)
			select '${deal}', id, 'client_contact' from party where id in ('${member}', '${second}', '${removed}');
		insert into party_email (id, party_id, address, label) values
			('${email}', '${member}', '${address}', 'work'),
			('${secondEmail}', '${second}', '${alternate}', 'work'),
			('${removedEmail}', '${removed}', '${revoked}', 'work'),
			(gen_random_uuid(), '${member}', '${shared}', 'work'),
			(gen_random_uuid(), '${unchosen}', '${shared}', 'work');
		insert into portal_contact (party_id, email_id) values
			('${member}', '${email}'), ('${second}', '${secondEmail}'), ('${removed}', '${removedEmail}');
		insert into portal_enrollment (deal_id, party_id, deal_party_role, enrolled_by)
			select deal_id, party_id, role, '${owner}' from deal_party;
		update portal_contact set revoked_at = statement_timestamp() where party_id = '${removed}';
		commit;
	`);

	const sent: EmailMessageBuilder[] = [];
	const work: Promise<void>[] = [];
	let burstAllowed = true;
	let mailFails = false;
	const env: PortalBindings = {
		CLIENT_PORTAL_ORIGIN: origin,
		CLIENT_PORTAL_DATABASE: { connectionString: portalLogin.href },
		DATABASE_WRITER: { connectionString },
		PORTAL_SESSION_SECRET: randomToken(32),
		PORTAL_TURNSTILE_SITE_KEY: "fixture-widget",
		PORTAL_TURNSTILE_SECRET: "fixture-siteverify",
		PORTAL_SIGN_IN_LIMIT: {
			async limit({ key }) {
				assert.match(key, /^[0-9a-f]{64}$/);
				return { success: burstAllowed };
			},
		},
		PORTAL_MAIL: {
			async send(message) {
				assert.ok("subject" in message);
				if (mailFails) throw new Error("Synthetic provider diagnostic");
				sent.push(message);
				return { messageId: randomUUID() };
			},
		},
		PARTNER_APP_ORIGIN: partnerOrigin,
	};
	const pending = () => Promise.all(work.splice(0));
	const check = (path: string, init?: RequestInit, siteverify?: typeof fetch) =>
		routePortal(
			new Request(`${origin}${path}`, init),
			env,
			(task) => {
				work.push(task);
			},
			siteverify,
		);

	async function form(next = "") {
		const response = await check(`/sign-in?next=${encodeURIComponent(next)}`);
		assert.equal(response.status, 200);
		const binding = cookie(response, cookieNames.form);
		assert.match(
			binding,
			/; Path=\/; Max-Age=600; Secure; HttpOnly; SameSite=Strict$/,
		);
		const data = await response.json();
		assert.ok(
			data &&
				typeof data === "object" &&
				"nonce" in data &&
				"next" in data &&
				"siteKey" in data &&
				"action" in data,
		);
		const { nonce, siteKey, action, next: destination } = data;
		assert.equal(typeof nonce, "string");
		assert.ok(typeof nonce === "string" && typeof destination === "string");
		assert.match(nonce, /^[A-Za-z0-9_-]{22}$/);
		assert.equal(siteKey, "fixture-widget");
		assert.equal(action, "portal_magic_link");
		return { nonce, binding, destination };
	}

	async function submit({
		challenge = randomUUID(),
		mailbox = address,
		network = ip,
		next = "",
		proof = {},
		originHeader = origin,
		invalidNonce = false,
	}: {
		challenge?: string;
		mailbox?: string;
		network?: string;
		next?: string;
		proof?: Record<string, unknown>;
		originHeader?: string;
		invalidNonce?: boolean;
	} = {}) {
		const { nonce, binding, destination } = await form(next);
		const verifier: typeof fetch = async (input, init) => {
			assert.equal(
				input,
				"https://challenges.cloudflare.com/turnstile/v0/siteverify",
			);
			assert.equal(init?.method, "POST");
			assert.ok(init.body instanceof URLSearchParams);
			assert.equal(init.body.get("secret"), env.PORTAL_TURNSTILE_SECRET);
			assert.equal(init.body.get("response"), challenge);
			assert.equal(init.body.get("remoteip"), network);
			assert.match(init.body.get("idempotency_key") ?? "", /^[0-9a-f-]{36}$/);
			return Response.json({
				success: true,
				hostname,
				action: "portal_magic_link",
				cdata: nonce,
				...proof,
			});
		};
		return check(
			"/sign-in",
			{
				method: "POST",
				headers: {
					origin: originHeader,
					cookie: pair(binding),
					"cf-connecting-ip": network,
				},
				body: new URLSearchParams({
					email: mailbox,
					nonce: invalidNonce ? "different" : nonce,
					"cf-turnstile-response": challenge,
					next: destination,
				}),
			},
			verifier,
		);
	}

	async function link(
		options?: Parameters<typeof submit>[0],
		partner: string | null = "Jordan Patel",
	) {
		const before = sent.length;
		const response = await submit(options);
		assert.equal(response.status, 202);
		await pending();
		assert.equal(sent.length, before + 1);
		const mail = sent[before];
		assert.ok(mail?.text);
		assert.deepEqual(mail.from, {
			name: partner ?? "Client Portal",
			email: "portal@doctorcre.com",
		});
		assert.equal(
			mail.subject,
			partner
				? `Your sign-in link from ${partner}`
				: "Your client portal sign-in link",
		);
		assert.ok(!/DoctorCRE|broker|Example Deal/.test(mail.text));
		assert.equal(mail.replyTo, undefined);
		assert.equal(mail.cc, undefined);
		const path = mail.text.match(
			/https:\/\/portal\.doctorcre\.com(\/l\/[A-Za-z0-9_-]{43})/,
		)?.[1];
		assert.ok(path);
		return path;
	}

	async function landing(path: string, method = "GET") {
		const response = await check(path, { method });
		assert.equal(response.status, 303);
		assert.equal(response.headers.get("location"), "/confirm");
		assert.equal(response.headers.get("referrer-policy"), "no-referrer");
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.equal(await response.text(), "");
		const binding = cookie(response, cookieNames.handoff);
		assert.match(
			binding,
			/; Path=\/; Max-Age=900; Secure; HttpOnly; SameSite=Lax$/,
		);
		assert.ok(!binding.includes(path.slice(3)));
		return binding;
	}

	async function confirmForm(path: string) {
		const binding = await landing(path);
		const response = await check("/confirm", {
			headers: { cookie: pair(binding) },
		});
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("referrer-policy"), "strict-origin");
		const data = await response.json();
		assert.ok(
			data &&
				typeof data === "object" &&
				"nonce" in data &&
				typeof data.nonce === "string",
		);
		return { binding, nonce: data.nonce };
	}

	function confirm(
		{ binding, nonce }: { binding: string; nonce: string },
		postOrigin = origin,
	) {
		return check("/confirm", {
			method: "POST",
			headers: {
				cookie: pair(binding),
				...(postOrigin ? { origin: postOrigin } : {}),
			},
			body: new URLSearchParams({ nonce }),
		});
	}

	async function clearSignIn() {
		await db.query(
			"delete from portal_sign_in_link; delete from portal_sign_in_challenge",
		);
		sent.length = 0;
	}

	await t.test(
		"V-AU-01 rejects invalid, expired and replayed proofs before issuance",
		async () => {
			for (const proof of [
				{ hostname: "partner.example.test" },
				{ action: "other" },
				{ cdata: "other" },
				{ success: false },
				{ success: false, "error-codes": ["timeout-or-duplicate"] },
			]) {
				const response = await submit({ proof });
				assert.equal(response.status, 422);
				assert.deepEqual(await response.json(), { error: "challenge_failed" });
			}
			assert.equal((await submit({ invalidNonce: true })).status, 422);
			assert.equal((await submit({ originHeader: partnerOrigin })).status, 403);
			assert.equal(work.length, 0);
			assert.equal(
				(await db.query("select from portal_sign_in_challenge")).rowCount,
				0,
			);
			assert.deepEqual(sent, []);
			assert.equal(
				(await form("https://partner.example.test")).destination,
				"",
			);
			const wrongHost = await routePortal(
				new Request(`${partnerOrigin}/sign-in`),
				env,
				() => assert.fail("unexpected background work"),
			);
			assert.equal(wrongHost.status, 404);
		},
	);

	await t.test(
		"V-AU-02 persists one challenge and mails one link for concurrent valid requests",
		async () => {
			const challenge = randomUUID();
			const responses = await Promise.all([
				submit({ challenge }),
				submit({ challenge }),
			]);
			assert.deepEqual(
				responses.map(({ status }) => status),
				[202, 202],
			);
			await pending();
			assert.equal(sent.length, 1);
			const result = await db.query(
				"select challenge_digest, address_digest, ip_digest from portal_sign_in_challenge",
			);
			assert.equal(result.rowCount, 1);
			assert.equal(
				result.rows[0].challenge_digest,
				await tokenDigest(challenge),
			);
			assert.match(result.rows[0].address_digest, /^[0-9a-f]{64}$/);
			assert.match(result.rows[0].ip_digest, /^[0-9a-f]{64}$/);
		},
	);

	await t.test(
		"staging sign-in links leave from the staging sender",
		async () => {
			await clearSignIn();
			env.ENGINE_ENVIRONMENT = "staging";
			try {
				assert.equal((await submit()).status, 202);
				await pending();
			} finally {
				delete env.ENGINE_ENVIRONMENT;
			}
			assert.deepEqual(sent.at(-1)?.from, {
				name: "Jordan Patel",
				email: "portal-staging@doctorcre.com",
			});
			await clearSignIn();
		},
	);

	await t.test(
		"V-AU-03 enforces rolling mailbox and IP quotas and the edge burst refusal",
		async () => {
			await clearSignIn();
			for (let count = 0; count < 4; count++)
				assert.equal((await submit()).status, 202);
			await pending();
			assert.equal(sent.length, 3);
			await db.query(
				"update portal_sign_in_challenge set created_at = statement_timestamp() - interval '15 minutes'",
			);
			await link();
			await clearSignIn();
			for (let count = 0; count < 20; count++) {
				assert.equal(
					(await submit({ mailbox: `unknown-${count}@example.test` })).status,
					202,
				);
			}
			await pending();
			assert.equal((await submit({ mailbox: alternate })).status, 202);
			await pending();
			assert.equal(sent.length, 0);
			await db.query(
				"update portal_sign_in_challenge set created_at = statement_timestamp() - interval '15 minutes'",
			);
			await link({ mailbox: alternate });
			burstAllowed = false;
			try {
				const stopped = await submit();
				assert.equal(stopped.status, 429);
				assert.deepEqual(await stopped.json(), { error: "rate_limited" });
				assert.equal(work.length, 0);
			} finally {
				burstAllowed = true;
			}
		},
	);

	await t.test(
		"V-AU-04 defers lookup and gives one response for eligible, unknown, revoked and unchosen mailbox",
		async () => {
			await clearSignIn();
			const requests = await Promise.all(
				[address.toUpperCase(), "unknown@example.test", revoked, shared].map(
					(mailbox) => submit({ mailbox }),
				),
			);
			assert.deepEqual(
				requests.map(({ status }) => status),
				[202, 202, 202, 202],
			);
			const replies = await Promise.all(
				requests.map((response) => response.text()),
			);
			assert.equal(new Set(replies).size, 1);
			assert.equal(
				JSON.parse(replies[0] ?? "").message,
				"If this email is linked to a portal, we'll send you a sign-in link.",
			);
			assert.equal(work.length, 4);
			await pending();
			assert.deepEqual(
				sent.map((message) => message.to),
				[address],
			);
		},
	);

	await t.test(
		"V-AU-05–09 landing and HEAD don't spend links; confirm requires intent and consumes once",
		async () => {
			await clearSignIn();
			const path = await link({ next: deal });
			const sibling = await link();
			const digest = await tokenDigest(path.slice(3));
			for (const method of ["HEAD", "GET", "HEAD", "GET", "HEAD"])
				await landing(path, method);
			assert.equal(
				(
					await db.query(
						"select used_at from portal_sign_in_link where token_digest=$1",
						[digest],
					)
				).rows[0].used_at,
				null,
			);
			const [first, second, other] = await Promise.all([
				confirmForm(path),
				confirmForm(path),
				confirmForm(sibling),
			]);
			for (const refused of ["", "null", partnerOrigin])
				assert.equal((await confirm(first, refused)).status, 403);
			assert.equal((await confirm({ ...first, nonce: "wrong" })).status, 410);
			const responses = await Promise.all([confirm(first), confirm(second)]);
			assert.deepEqual(
				responses.map(({ status }) => status).sort(),
				[303, 410],
			);
			const winner = responses.find(({ status }) => status === 303);
			assert.ok(winner);
			assert.equal(winner.headers.get("location"), `/?next=${deal}`);
			const browser = cookie(winner, cookieNames.client);
			assert.match(
				browser,
				/; Path=\/; Max-Age=604800; Secure; HttpOnly; SameSite=Lax$/,
			);
			assert.match(cookie(winner, cookieNames.handoff), /Max-Age=0/);
			assert.equal((await confirm(other)).status, 410);
			assert.equal((await confirm(first)).status, 410);

			await clearSignIn();
			const expiredPath = await link();
			const expired = await confirmForm(expiredPath);
			await db.query(
				"update portal_sign_in_link set expires_at=statement_timestamp() - interval '1 second'",
			);
			assert.equal((await confirm(expired)).status, 410);
			const revokedPath = await link();
			const revokedForm = await confirmForm(revokedPath);
			await db.query(
				"update portal_contact set revoked_at=statement_timestamp() where party_id=$1",
				[member],
			);
			assert.equal((await confirm(revokedForm)).status, 410);
			await db.query(
				"update portal_contact set revoked_at=null where party_id=$1",
				[member],
			);
		},
	);

	await t.test(
		"V-AU-10 checks idle and absolute expiry, live enrollment, write proof and both revocation paths",
		async () => {
			await clearSignIn();
			async function signIn(mailbox = address) {
				const response = await confirm(
					await confirmForm(await link({ mailbox })),
				);
				assert.equal(response.status, 303);
				return pair(cookie(response, cookieNames.client));
			}
			const getHome = (credential: string) =>
				check("/", { headers: { cookie: credential } });
			const idle = await signIn();
			const absolute = await signIn();
			const browser = await signIn();
			const digestFor = (credential: string) =>
				tokenDigest(credential.slice(cookieNames.client.length + 1));
			await db.query(
				`update portal_session set created_at=statement_timestamp() - interval '13 hours',
			last_seen_at=statement_timestamp() - interval '12 hours', expires_at=statement_timestamp() + interval '6 days'
			where digest=$1`,
				[await digestFor(idle)],
			);
			await db.query(
				`update portal_session set created_at=statement_timestamp() - interval '168 hours',
			last_seen_at=statement_timestamp(), expires_at=statement_timestamp() where digest=$1`,
				[await digestFor(absolute)],
			);
			assert.equal((await getHome(idle)).headers.get("location"), "/sign-in");
			assert.equal(
				(await getHome(absolute)).headers.get("location"),
				"/sign-in",
			);
			const active = await getHome(browser);
			assert.equal(active.status, 200);
			const csrf = active.headers.get("x-portal-csrf");
			assert.ok(csrf);
			assert.match(csrf, /^[a-f0-9]{64}$/);
			assert.equal(
				(
					await db.query("select digest from portal_session where digest=$1", [
						await digestFor(browser),
					])
				).rowCount,
				1,
			);
			const signOut = (headers?: HeadersInit, nonce = csrf) =>
				check("/sign-out", {
					method: "POST",
					headers: { cookie: browser, ...headers },
					body: new URLSearchParams({ csrf: nonce }),
				});
			assert.equal(
				(await signOut({ "sec-fetch-site": "same-origin" })).status,
				403,
			);
			assert.equal(
				(await signOut({ origin, "sec-fetch-site": "same-site" })).status,
				403,
			);
			const writeHeaders = { origin, "sec-fetch-site": "same-origin" };
			assert.deepEqual(await (await signOut(writeHeaders, "wrong")).json(), {
				error: "csrf_refused",
			});
			const out = await signOut(writeHeaders);
			assert.equal(out.status, 303);
			assert.match(cookie(out, cookieNames.client), /Max-Age=0/);
			assert.equal((await getHome(browser)).status, 303);

			await clearSignIn();
			const first = await signIn();
			const second = await signIn();
			const other = await signIn(alternate);
			assert.ok(deal && member);
			assert.equal(
				await revokeAllClientSessions(connectionString, deal, member),
				true,
			);
			assert.deepEqual(
				(
					await Promise.all([getHome(first), getHome(second), getHome(other)])
				).map(({ status }) => status),
				[303, 303, 200],
			);
			await db.query(
				"update portal_enrollment set revoked_at=statement_timestamp() where party_id=(select party_id from party_email where id=$1)",
				[secondEmail],
			);
			assert.equal((await getHome(other)).headers.get("location"), "/sign-in");

			const previewWrite = await check(`/preview/deals/${deal}/messages`, {
				method: "POST",
				headers: writeHeaders,
			});
			assert.equal(previewWrite.status, 403);
			assert.deepEqual(await previewWrite.json(), {
				error: "preview_read_only",
			});
			assert.equal(
				(
					await check("/preview/exchange", {
						method: "POST",
						headers: { origin },
					})
				).status,
				403,
			);
			assert.equal(
				(
					await check("/preview/exchange", {
						method: "POST",
						headers: { origin: partnerOrigin },
					})
				).status,
				404,
			);
		},
	);
	await t.test(
		"preview exit revokes only the preview when both sessions coexist",
		async () => {
			await clearSignIn();
			const signedIn = await confirm(await confirmForm(await link()));
			const client = pair(cookie(signedIn, cookieNames.client));
			const token = randomToken(32);
			const preview = `${cookieNames.preview}=${token}`;
			const digest = await tokenDigest(token);
			await db.query(`
			insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
				values ('fixture-portal-partner', '${owner}', 'Jordan Patel', 'broker@example.test', true, now(), now());
			insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
				values ('fixture-portal-account', 'fixture-portal-partner', 'google', 'fixture-provider-user', now(), now());
			insert into doctorcre_auth.session (id, "userId", token, origin, "csrfToken", "googleAuthenticatedAt",
				"createdAt", "updatedAt", "expiresAt")
				values ('fixture-portal-preview-source', 'fixture-portal-partner', '${randomUUID()}', '${partnerOrigin}',
					'${randomUUID()}', now(), now(), now(), now() + interval '30 minutes');
			insert into portal_session (digest, kind, party_id, deal_id, partner_user_id, partner_session_ref, expires_at)
				values ('${digest}', 'preview', '${member}', '${deal}', '${owner}', 'fixture-portal-preview-source',
					now() + interval '20 minutes');
		`);
			const headers = { cookie: `${client}; ${preview}` };
			const page = await check("/preview", { headers });
			assert.equal(page.status, 200);
			const csrf = page.headers.get("x-portal-csrf");
			assert.ok(csrf);
			const response = await check("/preview/exit", {
				method: "POST",
				headers: { ...headers, origin, "sec-fetch-site": "same-origin" },
				body: new URLSearchParams({ csrf }),
			});
			assert.equal(response.status, 303);
			assert.match(cookie(response, cookieNames.preview), /Max-Age=0/);
			assert.equal((await check("/preview", { headers })).status, 404);
			assert.equal((await check("/", { headers })).status, 200);
		},
	);
	await t.test(
		"sign-in mail records accepted and failed attempts without changing the public response",
		async () => {
			await clearSignIn();
			const passed = await submit();
			await pending();
			mailFails = true;
			const failed = await submit();
			await pending();
			mailFails = false;
			assert.equal(passed.status, 202);
			assert.equal(failed.status, 202);
			assert.deepEqual(await failed.json(), await passed.json());
			const { rows } = await db.query(
				`
				select deal_id, party_id, status, error_code, sent_at is not null as sent
				from portal_mail_delivery where kind = 'sign_in' and party_id = $1
				order by attempted_at desc limit 2
			`,
				[member],
			);
			assert.deepEqual(rows, [
				{
					deal_id: null,
					party_id: member,
					status: "failed",
					error_code: "send_failed",
					sent: false,
				},
				{
					deal_id: null,
					party_id: member,
					status: "sent",
					error_code: null,
					sent: true,
				},
			]);
		},
	);
	await t.test(
		"sign-in mail names the one partner behind the contact's deals, else stays neutral",
		async () => {
			await clearSignIn();
			const [partner, otherDeal] = [randomUUID(), randomUUID()];
			await db.query(`
				begin;
				set local engine.job = 'old_system';
				insert into party (id, kind, name) values ('${partner}', 'person', 'Sam Rivera');
				insert into app_user (id, slug, is_account_partner) values ('${partner}', 'partner_b', true);
				insert into deal (id, name, owner_user_id) values ('${otherDeal}', 'Other Example Deal', '${partner}');
				insert into deal_party (deal_id, party_id, role)
					values ('${otherDeal}', '${member}', 'client_contact'), ('${otherDeal}', '${second}', 'client_contact');
				insert into portal_enrollment (deal_id, party_id, deal_party_role, enrolled_by)
					select deal_id, party_id, role, '${partner}' from deal_party where deal_id = '${otherDeal}';
				commit;
			`);
			await link({ mailbox: address }, null);
			await link({ mailbox: alternate }, "Sam Rivera");
			delete env.DATABASE_WRITER;
			const before = sent.length;
			assert.equal((await submit({ mailbox: alternate })).status, 202);
			await pending();
			assert.equal(sent.length, before);
			env.DATABASE_WRITER = { connectionString };
		},
	);
});
