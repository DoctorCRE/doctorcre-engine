import assert from "node:assert/strict";
import { createECDH } from "node:crypto";
import { after, before, mock, test } from "node:test";
import { Hono } from "hono";
import {
	memoryBucket,
	samplePdf,
	samplePng,
} from "../../client-portal/uploads.test-support.ts";
import type { WriterEnv } from "../../save.ts";
import { readSchema } from "../../test-copy.ts";
import { doorTest } from "../../test-door.ts";
import app, { partnerApi } from "../../worker.ts";
import { contactMissing, inquiryInput } from "./input.ts";
import { type InquiryBindings, pageText, refillForm } from "./page.ts";
import { routeInquiry } from "./router.ts";
import type { Waiter } from "./submit.ts";

// The writer signs in as the Engine's role, so every save runs under its real grants.
const { db, setup, cleanup, connectionString, writerUrl } = doorTest();
const id = (n: number) =>
	`23260000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const origin = "https://go.example.test";
const partnerA = id(1);
const partnerB = id(2);
const company = id(3);
const organicPost = id(201);
const adPost = id(202);
const companyPost = id(203);
const ad = id(301);
const pine = id(801);
const builder = id(802);
const cedar = id(803);
const prospect = {
	name: "Dr. Example Prospect",
	email: "prospect@example.test",
};

// Every value a log line must never carry.
const secrets = new Set<string>([
	"fixture-form-secret",
	"fixture-turnstile-secret",
]);
const logged: string[] = [];
function leakFree(): void {
	const text = logged.join("\n");
	for (const value of secrets)
		assert.ok(!text.includes(value), `log carries ${value}`);
}

let databaseReads = 0;
type Database = { connectionString: string } | undefined;
const databases: { reader: Database; writer: Database } = {
	reader: undefined,
	writer: undefined,
};
const limiter = {
	keys: [] as string[],
	async limit({ key }: { key: string }) {
		this.keys.push(key);
		return { success: this.keys.filter((k) => k === key).length <= 5 };
	},
};
const env: InquiryBindings = {
	MARKETING_INQUIRY_ORIGIN: origin,
	INQUIRY_TURNSTILE_SITE_KEY: "fixture-site-key",
	INQUIRY_TURNSTILE_SECRET: "fixture-turnstile-secret",
	INQUIRY_FORM_SECRET: "fixture-form-secret",
	INQUIRY_SUBMIT_LIMIT: limiter,
	get DATABASE() {
		databaseReads++;
		return databases.reader;
	},
	get DATABASE_WRITER() {
		databaseReads++;
		return databases.writer;
	},
};

// A token names the proof Turnstile answers with: `ok`, `fail` or `wrong-action`, then the nonce.
// Like Cloudflare Siteverify, a redeemed token only succeeds again under the same idempotency_key.
const redeemedTokens = new Map<string, string>();
const siteverify = mock.fn(
	async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
		const params = new URLSearchParams(String(init?.body));
		const token = params.get("response") ?? "";
		const key = params.get("idempotency_key") ?? "";
		const priorKey = redeemedTokens.get(token);
		if (priorKey && priorKey !== key) {
			return Response.json({
				success: false,
				"error-codes": ["timeout-or-duplicate"],
			});
		}
		if (token && key) redeemedTokens.set(token, key);
		const [kind, nonce] = token.split(":");
		return Response.json({
			success: kind !== "fail",
			hostname: "go.example.test",
			action:
				kind === "wrong-action" ? "portal_magic_link" : "marketing_inquiry",
			cdata: nonce,
		});
	},
);

// Page text as the escaped HTML shows it.
const shown = (text: string) => text.replaceAll("'", "&#39;");

let ipCount = 0;
const nextIp = () => `192.0.2.${++ipCount}`;

const ctx: Waiter = { waitUntil() {} };
const send = (path: string, init?: RequestInit, target = env, waiter = ctx) =>
	routeInquiry(
		new Request(`${origin}${path}`, init),
		target,
		waiter,
		siteverify,
	);

const appOrigin = "https://app.example.test";
const vapid = createECDH("prime256v1");
const vapidPrivate = Buffer.alloc(32);
const vapidPublic = vapid.generateKeys().toString("base64url");
vapid.getPrivateKey().copy(vapidPrivate, 32 - vapid.getPrivateKey().length);
const wakes: unknown[] = [];
const pushBindings = {
	PARTNER_APP_ORIGIN: appOrigin,
	PHONE_PUSH_VAPID_PUBLIC_KEY: vapidPublic,
	PHONE_PUSH_VAPID_PRIVATE_KEY: vapidPrivate.toString("base64url"),
	PHONE_PUSH_VAPID_SUBJECT: "mailto:alerts@example.test",
	LIVE_CHANNEL: {
		getByName: () => ({
			async fetch(request: Request) {
				wakes.push(await request.json());
				return new Response(null);
			},
		}),
	},
};
// The page bindings stay live getters underneath the push bindings.
const withPush = (extra: object): InquiryBindings =>
	Object.create(env, {
		...Object.getOwnPropertyDescriptors(pushBindings),
		...Object.getOwnPropertyDescriptors(extra),
	});
const pushEnv = withPush({});

function waiter() {
	const work: Promise<unknown>[] = [];
	return {
		work,
		waitUntil(promise: Promise<unknown>) {
			work.push(promise);
		},
	};
}

type Form = { cookie: string; nonce: string; code: string };

function formCookie(response: Response) {
	return response.headers
		.getSetCookie()
		.find((value) => value.startsWith("__Host-inquiry_form="));
}

async function openForm(code = "aud0001"): Promise<Form> {
	const response = await send(`/inquire/${code}`);
	assert.equal(response.status, 200);
	const cookie = formCookie(response)?.split(";", 1)[0] ?? "";
	const nonce = /name="nonce" value="([^"]+)"/.exec(await response.text())?.[1];
	assert.ok(cookie && nonce);
	secrets.add(cookie.slice(cookie.indexOf("=") + 1));
	return { cookie, nonce, code };
}

function post(
	form: Form,
	fields: Record<string, string>,
	options: {
		token?: string;
		ip?: string;
		origin?: string;
		nonce?: string;
		env?: InquiryBindings;
		ctx?: Waiter;
	} = {},
) {
	const ip = options.ip ?? nextIp();
	const token = options.token ?? `ok:${form.nonce}`;
	secrets.add(ip);
	secrets.add(token);
	for (const value of Object.values(fields)) if (value) secrets.add(value);
	return send(
		`/inquire/${form.code}`,
		{
			method: "POST",
			headers: {
				origin: options.origin ?? origin,
				"content-type": "application/x-www-form-urlencoded",
				cookie: form.cookie,
				"cf-connecting-ip": ip,
			},
			body: new URLSearchParams({
				nonce: options.nonce ?? form.nonce,
				"cf-turnstile-response": token,
				website: "",
				...fields,
			}),
		},
		options.env,
		options.ctx,
	);
}

const counts = async () =>
	(
		await db.query(`select
			(select count(*)::int from party) as parties,
			(select count(*)::int from party_role) as roles,
			(select count(*)::int from marketing_attribution) as attributions,
			(select count(*)::int from marketing_inquiry) as inquiries`)
	).rows[0];

const inquiryFor = async (email: string | null, phone: string | null = null) =>
	(
		await db.query(
			`select outcome, party_id, link_code, email, phone from marketing_inquiry
			where email is not distinct from $1 and phone is not distinct from $2
			order by received_at desc limit 1`,
			[email, phone],
		)
	).rows[0];

function assertThanks(response: Response, code: string) {
	assert.equal(response.status, 303);
	assert.equal(response.headers.get("location"), `/inquire/${code}/thanks`);
	assert.match(
		formCookie(response) ?? "",
		/^__Host-inquiry_form=; Path=\/; Max-Age=0;/,
	);
}

before(async () => {
	await setup();
	await db.query(`
		begin;
		set local engine.job = 'intake';
		insert into role (slug, label) values ('lead', 'Lead'), ('vendor', 'Vendor'), ('client', 'Client')
			on conflict do nothing;
		insert into stage (role, slug, label) values ('lead', 'new', 'New') on conflict do nothing;
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name, how_found) values
			('${id(1)}', 'person', 'Example Partner', null),
			('${pine}', 'company', 'Pine Family Dental', 'referral'),
			('${builder}', 'company', 'Example Builder', null),
			('${cedar}', 'company', 'Cedar Smiles', 'referral');
		insert into app_user (id, slug, is_account_partner) values ('${id(1)}', 'partner_a', true);
		insert into party_role (party_id, role, stage) values ('${pine}', 'lead', 'new');
		insert into party_role (party_id, role) values ('${builder}', 'vendor'), ('${cedar}', 'client');
		insert into party_email (party_id, address, label) values ('${pine}', 'office@pine.example.test', 'work');
		insert into party_phone (party_id, number, label) values
			('${builder}', '+12025550188', 'work'), ('${cedar}', '+12025550177', 'work');
		insert into social_account (id, platform, owner_party_id, handle)
		values ('${id(1)}', 'facebook', '${id(1)}', 'example-facebook');
		insert into post (id, social_account_id, platform, format, scheduled_at, status, published_at, platform_post_id)
		values ('${organicPost}', '${id(1)}', 'facebook', 'text', '2025-01-01', 'published', '2025-01-01', '201'),
			('${adPost}', '${id(1)}', 'facebook', 'text', '2025-01-02', 'published', '2025-01-02', '202');
		insert into ad (id, created_by_user_id, post_id, name)
		values ('${ad}', '${id(1)}', '${adPost}', 'Harbor City dental suites');
		insert into tracked_link (code, post_id, destination, offer, ad_id) values
			('aud0001', '${organicPost}', '${origin}/inquire/aud0001', 'lease_timeline_audit', null),
			('aud0003', '${adPost}', '${origin}/inquire/aud0003', 'lease_timeline_audit', '${ad}');
		insert into tracked_link (code, post_id, destination)
		values ('plain01', '${organicPost}', 'https://www.example.test/guide');
		insert into party (id, kind, name) values
			('${partnerB}', 'person', 'Example Partner Two'), ('${company}', 'company', 'Example Brokerage');
		insert into app_user (id, slug, is_account_partner) values ('${partnerB}', 'partner_b', true);
		insert into user_preference (user_id, time_zone, push_to_device)
		values ('${partnerA}', 'America/Chicago', true), ('${partnerB}', 'America/Chicago', true);
		insert into social_account (id, platform, owner_party_id, handle)
		values ('${company}', 'linkedin', '${company}', 'example-brokerage');
		insert into post (id, social_account_id, platform, format, scheduled_at, status, published_at, platform_post_id)
		values ('${companyPost}', '${company}', 'linkedin', 'text', '2025-01-03', 'published', '2025-01-03', '203');
		insert into tracked_link (code, post_id, destination, offer)
		values ('co00001', '${companyPost}', '${origin}/inquire/co00001', 'lease_timeline_audit');
		insert into tracked_link (code, post_id, destination, offer)
		values ('list001', '${companyPost}', '${origin}/inquire/list001', 'lease_checklist');
		commit;
	`);
	await db.query(await readSchema("partner-auth.sql"));
	await db.query(await readSchema("add-partner-push-devices.sql"));
	await db.query(`
		insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
		select slug, id, 'Example Partner', slug || '@example.test', true, now(), now()
		from app_user where id in ('${partnerA}', '${partnerB}');
		insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
		select id, id, 'google', id, now(), now() from doctorcre_auth."user";
		insert into doctorcre_auth.session
			(id, "userId", token, origin, "csrfToken", "googleAuthenticatedAt", "createdAt", "expiresAt", "updatedAt")
		select 'session-' || id, id, id, '${appOrigin}', 'csrf', now(), now(), now() + interval '1 day', now()
		from doctorcre_auth."user";
		insert into partner_push_device (user_id, session_id, auth_user_id, origin, installation_id,
			generation, state, endpoint, p256dh, auth, key_version)
		select partner_user_id, 'session-' || id, id, '${appOrigin}', gen_random_uuid(),
			1, 'active', 'https://web.push.apple.com/' || id, 'device-key', 'device-auth', 'v1'
		from doctorcre_auth."user";
	`);
	databases.reader = { connectionString };
	databases.writer = { connectionString: writerUrl };
	for (const method of ["log", "info", "warn", "error"] as const)
		mock.method(console, method, (...args: unknown[]) => {
			logged.push(args.map(String).join(" "));
		});
});
after(async () => {
	mock.restoreAll();
	await cleanup();
});

test("the form input keeps only canonical contact details", () => {
	const parsed = inquiryInput().parse({
		name: "  Dr. Example Prospect ",
		email: " Prospect@Example.TEST ",
		phone: "1 (202) 555-0143",
		practice_name: "",
		city: "Harbor City",
		timing: "twelve_to_24_months",
		note: "",
		heard_about: "  A colleague forwarded the link. ",
	});
	assert.deepEqual(parsed, {
		name: "Dr. Example Prospect",
		email: "prospect@example.test",
		phone: "+12025550143",
		practice_name: undefined,
		city: "Harbor City",
		timing: "twelve_to_24_months",
		note: undefined,
		heard_about: "A colleague forwarded the link.",
	});
	assert.equal(
		inquiryInput().parse({ ...prospect, heard_about: "  " }).heard_about,
		undefined,
	);
	assert.equal(
		inquiryInput().parse({ ...prospect, heard_about: "a".repeat(300) })
			.heard_about?.length,
		300,
	);
	for (const [form, path, message] of [
		[{ name: "Dr. Example Prospect" }, "email", contactMissing],
		[{ name: "", email: prospect.email }, "name", "Add your name."],
		[{ name: "A", phone: "555-0143" }, "phone", "Check the phone number."],
		[{ name: "A", email: "not an email" }, "email", "Check the email address."],
		[{ name: "A", email: prospect.email, timing: "soon" }, "timing", undefined],
		[{ name: "A", email: prospect.email, extra: "x" }, undefined, undefined],
		[{ ...prospect, heard_about: "a".repeat(301) }, "heard_about", undefined],
		[{ ...prospect, sms_opt_in: "false" }, "sms_opt_in", undefined],
		[
			{ ...prospect, sms_opt_in_at: "2027-01-01T00:00:00Z" },
			undefined,
			undefined,
		],
		[
			{ name: "A", email: prospect.email, note: "x".repeat(2001) },
			"note",
			undefined,
		],
	] as const) {
		const result = inquiryInput().safeParse(form);
		assert.equal(result.success, false, JSON.stringify(form));
		const issue = result.error?.issues[0];
		if (path) assert.equal(issue?.path[0], path);
		if (message) assert.equal(issue?.message, message);
	}
});

test("R-1 an offer link redirects to its inquiry page and records the click", async () => {
	const response = await app.request(
		"/go/aud0001",
		{},
		{
			DATABASE_WRITER: { connectionString },
		},
	);
	assert.equal(response.status, 302);
	assert.equal(response.headers.get("location"), `${origin}/inquire/aud0001`);
	assert.deepEqual((await db.query("select code from link_click")).rows, [
		{ code: "aud0001" },
	]);
});

test("public assets serve only the prefixed R2 object with matching GET and HEAD headers", async () => {
	const { bucket, calls } = memoryBucket();
	const fixed = { ...env, DATABASE: undefined, POST_MEDIA: bucket };
	const head = mock.method(bucket, "head");
	const objects = [
		["checklist.pdf", "application/pdf", samplePdf()],
		["preview.png", "image/png", samplePng],
		["portrait.jpg", "image/jpeg", Buffer.from("example image")],
		["portrait.jpeg", "image/jpeg", Buffer.from("example image")],
		["preview.webp", "image/webp", Buffer.from("example image")],
	] as const;
	for (const [name, type, bytes] of objects) {
		const key = `public-inquiry-assets/${name}`;
		await bucket.put(key, bytes, {
			httpMetadata: { contentType: "text/plain" },
		});
		const path = `/assets/${name}`;
		const headers = {
			"cache-control": "public, max-age=3600",
			"content-disposition": "inline",
			"content-type": type,
			"referrer-policy": "no-referrer",
			"x-content-type-options": "nosniff",
		};
		const response = await send(path, {}, fixed);
		assert.equal(response.status, 200);
		assert.deepEqual(Object.fromEntries(response.headers), headers);
		assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
		const reads = calls.reads;
		const metadata = await send(path, { method: "HEAD" }, fixed);
		assert.equal(metadata.status, response.status);
		assert.deepEqual(Object.fromEntries(metadata.headers), headers);
		assert.equal(metadata.body, null);
		assert.equal(calls.reads, reads);
	}
	assert.equal(calls.reads, objects.length);
	assert.deepEqual(
		head.mock.calls.map(({ arguments: [key] }) => key),
		objects.map(([name]) => `public-inquiry-assets/${name}`),
	);
});

test("public assets refuse invalid names, write methods, missing objects and an unbound bucket", async () => {
	const { bucket, calls } = memoryBucket();
	const fixed = { ...env, DATABASE: undefined, POST_MEDIA: bucket };
	await bucket.put("outside.pdf", samplePdf());
	for (const path of [
		"/assets/../outside.pdf",
		"/assets/..%2Foutside.pdf",
		"/assets/nested/preview.png",
		"/assets/preview..png",
		"/assets/Preview.png",
		"/assets/preview.svg",
		"/assets/preview.png/extra",
		`/assets/${"x".repeat(65)}.png`,
	]) {
		assert.equal((await send(path, {}, fixed)).status, 404, path);
	}
	assert.equal(
		(await send("/assets/outside.pdf", { method: "POST" }, fixed)).status,
		404,
	);
	assert.equal(calls.reads, 0);
	const missing = await send("/assets/outside.pdf", {}, fixed);
	assert.equal(missing.status, 404);
	assert.ok((await missing.text()).includes(shown(pageText.notAvailable)));
	const missingHead = await send(
		"/assets/outside.pdf",
		{ method: "HEAD" },
		fixed,
	);
	assert.equal(missingHead.status, 404);
	assert.equal(missingHead.body, null);
	assert.equal(
		(await send("/assets/outside.pdf", {}, { ...env, DATABASE: undefined }))
			.status,
		404,
	);
});

test("corridor pages serve the prefixed HTML with matching GET and HEAD headers", async () => {
	const { bucket, calls } = memoryBucket();
	const key = "public-inquiry-assets/corridors/example-corridor.html";
	const body = "<!doctype html><title>Example corridor</title>";
	await bucket.put(key, Buffer.from(body), {
		httpMetadata: { contentType: "text/plain" },
	});
	const get = mock.method(bucket, "get");
	const head = mock.method(bucket, "head");
	const bindings = { ...env, DATABASE: undefined, POST_MEDIA: bucket };
	const path = "/corridors/example-corridor";
	const headers = {
		"cache-control": "public, max-age=3600",
		"content-security-policy":
			"default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
		"content-type": "text/html; charset=utf-8",
		"referrer-policy": "no-referrer",
		"x-content-type-options": "nosniff",
	};
	const response = await send(path, {}, bindings);
	assert.equal(response.status, 200);
	assert.deepEqual(Object.fromEntries(response.headers), headers);
	assert.equal(await response.text(), body);
	const metadata = await send(path, { method: "HEAD" }, bindings);
	assert.equal(metadata.status, 200);
	assert.deepEqual(Object.fromEntries(metadata.headers), headers);
	assert.equal(metadata.body, null);
	assert.equal(calls.reads, 1);
	assert.deepEqual(
		get.mock.calls.map(({ arguments: [key] }) => key),
		[key],
	);
	assert.deepEqual(
		head.mock.calls.map(({ arguments: [key] }) => key),
		[key],
	);
});

test("corridor pages refuse invalid paths, writes, missing objects and an unbound bucket", async () => {
	const { bucket, calls } = memoryBucket();
	const unbound = { ...env, DATABASE: undefined };
	const bindings = { ...unbound, POST_MEDIA: bucket };
	const path = "/corridors/example-corridor";
	await bucket.put(
		"corridors/example-corridor.html",
		Buffer.from("Private object"),
	);
	for (const invalid of [
		"/corridors/../example-corridor",
		"/corridors/..%2Fexample-corridor",
		"/corridors/example.corridor",
		"/corridors/nested/example-corridor",
		"/corridors/Example-Corridor",
		`${path}/`,
		`${path}-`,
		`/corridors/${"x".repeat(65)}`,
	]) {
		assert.equal((await send(invalid, {}, bindings)).status, 404, invalid);
	}
	assert.equal((await send(path, { method: "POST" }, bindings)).status, 404);
	assert.equal(calls.reads, 0);
	for (const target of [bindings, unbound]) {
		const missing = await send(path, {}, target);
		assert.equal(missing.status, 404);
		assert.ok((await missing.text()).includes(shown(pageText.notAvailable)));
		const metadata = await send(path, { method: "HEAD" }, target);
		assert.equal(metadata.status, 404);
		assert.equal(metadata.body, null);
	}
});

test("R-2 the inquiry page renders the offer form with a sealed form cookie", async () => {
	const before = await counts();
	const response = await send("/inquire/aud0001");
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.equal(response.headers.get("referrer-policy"), "same-origin");
	assert.equal(response.headers.get("x-content-type-options"), "nosniff");
	const body = await response.text();
	const styleNonce = /<style nonce="([^"]+)">/.exec(body)?.[1];
	assert.ok(styleNonce);
	assert.equal(
		response.headers.get("content-security-policy"),
		`default-src 'none'; script-src https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; style-src 'nonce-${styleNonce}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
	);
	assert.match(
		formCookie(response) ?? "",
		/^__Host-inquiry_form=[^;]+; Path=\/; Max-Age=1800; Secure; HttpOnly; SameSite=Strict$/,
	);
	const nonce = /name="nonce" value="([A-Za-z0-9_-]{22})"/.exec(body)?.[1];
	for (const text of [
		"<h1>Lease timeline audit</h1>",
		"Tell us about your lease and we&#39;ll map every date",
		'<label for="name">Your name (required)</label>',
		'<label for="email">Email (optional)</label>',
		'<label for="phone">Phone (optional)</label>',
		'<label for="practice_name">Practice name (optional)</label>',
		'<label for="practice_type">Practice type (optional)</label>',
		'<option value="medical">Medical / Physician</option>',
		'<label for="city">City (optional)</label>',
		'<label for="timing">When does your lease end? (optional)</label>',
		'<option value="within_12_months">Within 12 months</option>',
		'<option value="twelve_to_24_months">12–24 months</option>',
		'<option value="twenty_four_to_48_months">24–48 months</option>',
		'<option value="over_48_months">More than 48 months</option>',
		'<option value="not_sure">Not sure</option>',
		'<label for="note">Anything we should know? (optional)</label>',
		'<label for="heard_about">Where did you first see or hear about us? (optional)</label>',
		'<input id="heard_about" name="heard_about" value="" type="text" maxlength="300">',
		'<input id="sms_opt_in" name="sms_opt_in" type="checkbox" value="v1">',
		"Enter either your email or phone number.",
		"Reply STOP to opt out. (optional)",
		'name="website"',
		`<div class="cf-turnstile" data-sitekey="fixture-site-key" data-action="marketing_inquiry" data-cdata="${nonce}">`,
		'<button class="primary" type="submit">Request timeline audit</button>',
		pageText.consent,
		"Have your lease end date and renewal notice date handy.",
		"Used only to answer your inquiry.",
		'action="/inquire/aud0001"',
	])
		assert.ok(body.includes(text), text);
	const [details] = body.match(/<details\b[^>]*>[\s\S]*?<\/details>/) ?? [];
	assert.match(
		details ?? "",
		/^<details class="optional-fields"><summary>Add practice details \(optional\)<\/summary>/,
	);
	assert.deepEqual(
		[
			...(details ?? "").matchAll(
				/<(?:input|select|textarea)\b[^>]*\bname="([^"]+)"/g,
			),
		].map(([, name]) => name),
		["practice_name", "practice_type", "city", "timing", "note", "heard_about"],
	);
	assert.deepEqual(body.match(/<a\b.*?<\/a>/g), [
		'<a href="/privacy">Privacy notice</a>',
	]);
	assert.doesNotMatch(body, /<nav\b/);
	assert.doesNotMatch(body, /value="(?:one_to_three_years|over_three_years)"/);
	const head = await send("/inquire/aud0001", { method: "HEAD" });
	assert.equal(head.status, 200);
	assert.equal(await head.text(), "");
	assert.ok(formCookie(head));
	assert.deepEqual(await counts(), before);
});

test("review forms and confirmations pair each offer with its own action and prep cue", async () => {
	await db.query(`insert into inquiry_offer (slug, label, ask)
		values ('example_review', 'Example review', 'Share what you are weighing.');
		begin; set local engine.job = 'intake';
		insert into tracked_link (code, post_id, destination, offer) values
			('prep001', '${organicPost}', '${origin}/inquire/prep001', 'lease_math_review'),
			('prep002', '${organicPost}', '${origin}/inquire/prep002', 'own_vs_lease_model'),
			('prep003', '${organicPost}', '${origin}/inquire/prep003', 'site_benchmark'),
			('prep004', '${organicPost}', '${origin}/inquire/prep004', 'fl_rent_tax'),
			('prep005', '${organicPost}', '${origin}/inquire/prep005', 'example_review'); commit;`);
	for (const [code, action, prep] of [
		[
			"aud0001",
			"Request timeline audit",
			"Have your lease end date and renewal notice date handy.",
		],
		[
			"prep001",
			"Request lease math review",
			"Have your current lease and latest rent statement handy.",
		],
		[
			"prep002",
			"Request own-vs.-lease model",
			"Have your current rent and space needs handy.",
		],
		[
			"prep003",
			"Request site benchmark",
			"Have your practice address, square footage and current rent handy.",
		],
		[
			"prep004",
			"Request rent tax check",
			"Have your latest rent and common area maintenance invoices handy.",
		],
		[
			"prep005",
			"Send request",
			"Have any lease or site details relevant to your request handy.",
		],
	] as const) {
		const form = await send(`/inquire/${code}`);
		assert.equal(form.status, 200);
		const body = await form.text();
		assert.ok(body.includes(`type="submit">${action}</button>`), code);
		assert.ok(body.includes(prep), code);
		const thanks = await send(`/inquire/${code}/thanks`);
		assert.equal(thanks.status, 200);
		assert.ok((await thanks.text()).includes(prep), code);
	}
});

test("the inquiry pages stay brokerage-neutral without a disclosure", async () => {
	for (const path of ["/inquire/aud0001", "/inquire/aud0001/thanks"]) {
		const body = await (await send(path)).text();
		assert.ok(!body.includes('class="disclosure"'), path);
		const start = body.indexOf("<style");
		const end = body.indexOf("</style>");
		assert.ok(start >= 0 && end > start, path);
		assert.doesNotMatch(
			`${body.slice(0, start)}${body.slice(end + "</style>".length)}`,
			/DoctorCRE|brokerage|partner/i,
			path,
		);
	}
	const blank = { ...env, MARKETING_INQUIRY_DISCLOSURE: "  " };
	const page = await routeInquiry(
		new Request(`${origin}/inquire/aud0001`),
		blank,
		ctx,
	);
	assert.ok(!(await page.text()).includes('class="disclosure"'));
});

test("the configured disclosure is prominent beside the submit action and remains on the thanks page", async () => {
	const disclosure =
		"Example Brokerage LLC, Licensed Real Estate Broker <script>alert(1)</script> & Co";
	const disclosed = { ...env, MARKETING_INQUIRY_DISCLOSURE: ` ${disclosure} ` };
	for (const path of ["/inquire/aud0001", "/inquire/aud0001/thanks"]) {
		const response = await routeInquiry(
			new Request(`${origin}${path}`),
			disclosed,
			ctx,
		);
		assert.equal(response.status, 200, path);
		const body = await response.text();
		const escaped =
			"Example Brokerage LLC, Licensed Real Estate Broker &lt;script&gt;alert(1)&lt;/script&gt; &amp; Co";
		if (path.endsWith("/thanks")) {
			assert.ok(
				body.includes(
					`<footer><p class="disclosure">${escaped}</p></footer></main>`,
				),
			);
		} else {
			assert.ok(
				body.includes(
					`<p class="disclosure">${escaped}</p>\n<button class="primary" type="submit">Request timeline audit</button>`,
				),
			);
			assert.match(body, /\.disclosure\{[^}]*font-size:1rem;font-weight:600/);
		}
		assert.ok(!body.includes("<script>alert"), path);
		const styleNonce = /<style nonce="([^"]+)">/.exec(body)?.[1];
		assert.equal(
			response.headers.get("content-security-policy"),
			`default-src 'none'; script-src https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; style-src 'nonce-${styleNonce}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
			path,
		);
		assert.equal(response.headers.get("cache-control"), "no-store", path);
		assert.equal(
			response.headers.get("referrer-policy"),
			path.endsWith("/thanks") ? "no-referrer" : "same-origin",
			path,
		);
		assert.equal(
			response.headers.get("x-content-type-options"),
			"nosniff",
			path,
		);
	}
});

const brokered = (extra: Partial<InquiryBindings> = {}): InquiryBindings => ({
	...env,
	MARKETING_INQUIRY_BROKERAGE: " Example Commercial Brokerage <b>& Co</b> ",
	MARKETING_INQUIRY_ADVISOR: " Avery Morgan, Advisor <i> ",
	...extra,
});
const brokerageHeader =
	'<header><p class="brokerage">Example Commercial Brokerage &lt;b&gt;&amp; Co&lt;/b&gt;</p><p class="advisor">Avery Morgan, Advisor &lt;i&gt;</p></header>';

function assertBrokerageLargest(body: string) {
	const style = /<style[^>]*>([^<]*)<\/style>/.exec(body)?.[1] ?? "";
	const brokerage = /\.brokerage\{[^}]*font-size:([\d.]+)rem/.exec(style)?.[1];
	const heading = /^h1\{[^}]*font-size:([\d.]+)rem/m.exec(style)?.[1];
	assert.equal(brokerage, "1.5");
	assert.ok(
		Number(brokerage) > Number(heading),
		"The wordmark is larger than h1",
	);
	for (const [rule, size, unit] of style.matchAll(
		/[^}]*font-size:([\d.]+)(rem|px)/g,
	))
		assert.ok(Number(size) * (unit === "rem" ? 16 : 1) <= 24, rule);
}

test("the brokerage and advisor head every inquiry page when configured", async () => {
	const form = await openForm();
	for (const [label, response] of [
		["form", await send("/inquire/aud0001", {}, brokered())],
		["thanks", await send("/inquire/aud0001/thanks", {}, brokered())],
		[
			"refill",
			await post({ ...form, cookie: "" }, prospect, { env: brokered() }),
		],
	] as const) {
		const body = await response.text();
		assert.ok(body.includes(`<main>${brokerageHeader}<h1>`), label);
		assert.ok(!body.includes("<b>&"), label);
		assertBrokerageLargest(body);
	}
	for (const extra of [
		{ MARKETING_INQUIRY_BROKERAGE: undefined },
		{ MARKETING_INQUIRY_BROKERAGE: "  " },
	])
		for (const path of ["/inquire/aud0001", "/inquire/aud0001/thanks"]) {
			const body = await (await send(path, {}, brokered(extra))).text();
			assert.ok(body.includes("<main><h1>"), path);
			assert.doesNotMatch(body, /class="(brokerage|advisor)"|Avery/, path);
		}
	const unnamed = await send(
		"/inquire/aud0001",
		{},
		brokered({ MARKETING_INQUIRY_ADVISOR: " " }),
	);
	assert.ok(
		(await unnamed.text()).includes(
			'<main><header><p class="brokerage">Example Commercial Brokerage &lt;b&gt;&amp; Co&lt;/b&gt;</p></header><h1>',
		),
	);
});

test("the hub lists the configured active offers in order with the brokerage and disclosure", async () => {
	await db.query(`insert into inquiry_offer (slug, label, ask, active)
		values ('paused_hub_offer', 'Paused hub offer', 'Example paused ask.', false)`);
	await db.query(`begin; set local engine.job = 'intake';
		insert into tracked_link (code, post_id, destination, offer) values
			('hub0001', '${organicPost}', '${origin}/inquire/hub0001', 'site_benchmark'),
			('hub0002', '${organicPost}', '${origin}/inquire/hub0002', 'fl_rent_tax'),
			('hub0009', '${organicPost}', '${origin}/inquire/hub0009', 'paused_hub_offer'); commit;`);
	const hub = brokered({
		MARKETING_HUB_LINKS:
			" hub0002, aud0001 ,AUD0001,zzzzzzz,, hub0002,toolong12, hub0009,plain01,hub0001 ",
		MARKETING_INQUIRY_DISCLOSURE: " Licensed <real estate> broker & Co ",
		MARKETING_HUB_INTRO:
			" We help healthcare practices compare space & lease terms. ",
	});
	const before = await counts();
	const visits = waiter();
	const response = await send("/", {}, hub, visits);
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.equal(formCookie(response), undefined);
	const body = await response.text();
	const styleNonce = /<style nonce="([^"]+)">/.exec(body)?.[1];
	assert.equal(
		response.headers.get("content-security-policy"),
		`default-src 'none'; script-src https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; style-src 'nonce-${styleNonce}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
	);
	assert.ok(body.includes(`<main>${brokerageHeader}<h1>${pageText.hub}</h1>`));
	assert.ok(
		body.includes(
			`<h1>${pageText.hub}</h1><p class="hub-intro">We help healthcare practices compare space &amp; lease terms.</p>`,
		),
	);
	assert.doesNotMatch(body, /#0f4c5c/);
	assert.match(body, /\.hub-card:focus-visible[^}]*#163868/);
	assert.ok(
		body.includes(
			'<footer><p class="disclosure">Licensed &lt;real estate&gt; broker &amp; Co</p><a href="/privacy">Privacy notice</a></footer></main>',
		),
	);
	assert.deepEqual(
		[
			...body.matchAll(
				/<a class="hub-card" href="\/inquire\/([a-z0-9]{7})"><h2>([^<]+)<\/h2><p>/g,
			),
		].map(([, code, label]) => [code, label]),
		[
			["hub0002", "Florida rent tax check"],
			["aud0001", "Lease timeline audit"],
			["hub0001", "Site benchmark"],
		],
	);
	assert.ok(body.includes("we&#39;ll compare your site and rent"));
	assert.match(body, /<\/a><section class="hub-partners"/);
	assert.match(
		body,
		/For healthcare CPAs, attorneys, lenders &amp; practice advisors/,
	);
	assert.match(
		body,
		/<a href="\/inquire\/hub0001">Request a site benchmark<\/a>/,
	);
	assert.doesNotMatch(body, /<script(?! type="application\/ld\+json">)|<form/);
	assert.match(body, /\.hub-card\{[^}]*min-height:44px/);
	assertBrokerageLargest(body);
	const head = await send("/", { method: "HEAD" }, hub, visits);
	assert.equal(head.status, 200);
	assert.equal(await head.text(), "");
	assert.equal((await send("/", { method: "POST" }, hub, visits)).status, 404);
	assert.equal(
		(
			await send(
				"/",
				{ headers: { "User-Agent": "preview crawler" } },
				hub,
				visits,
			)
		).status,
		200,
	);
	assert.deepEqual(await counts(), before);
	const paused = await send(
		"/",
		{},
		brokered({ MARKETING_HUB_LINKS: "hub0009" }),
		visits,
	);
	assert.equal(paused.status, 404);
	assert.equal(visits.work.length, 2);
	await Promise.all(visits.work);
	assert.deepEqual(
		(
			await db.query(
				"select is_bot from inquiry_page_view where link_code is null order by is_bot",
			)
		).rows,
		[{ is_bot: false }, { is_bot: true }],
	);
	const broken = new URL(connectionString);
	broken.pathname = "/missing_hub_view_database";
	const failed = waiter();
	assert.equal(
		(
			await send(
				"/",
				{},
				brokered({
					MARKETING_HUB_LINKS: "aud0001",
					DATABASE_WRITER: { connectionString: broken.href },
				}),
				failed,
			)
		).status,
		200,
	);
	await Promise.all(failed.work);
	assert.ok(
		logged.some((line) =>
			line.startsWith("Marketing inquiry view not saved: "),
		),
	);

	const plain = await (
		await send("/", {}, { ...env, MARKETING_HUB_LINKS: "aud0001" })
	).text();
	assert.doesNotMatch(plain, /class="(brokerage|advisor|disclosure)"/);
	assert.ok(
		plain.includes(`<main><h1>${pageText.hub}</h1><a class="hub-card"`),
	);
});

test("the public privacy notice uses the brokerage header, disclosure and advisor contact", async () => {
	const bindings = brokered({
		DATABASE: undefined,
		DATABASE_WRITER: undefined,
		MARKETING_INQUIRY_BROKERAGE: "Demo Brokerage",
		MARKETING_INQUIRY_ADVISOR: "Demo Advisor",
		MARKETING_ADVISOR_NOTE: "Demo credentials",
		MARKETING_INQUIRY_CONTACT: "advisor@example.com",
		MARKETING_INQUIRY_DISCLOSURE: "Demo disclosure",
	});
	const views = waiter();
	const response = await send("/privacy", {}, bindings, views);
	assert.equal(response.status, 200);
	assert.equal(formCookie(response), undefined);
	const body = await response.text();
	for (const text of [
		"<title>Demo Brokerage · Privacy &amp; Inquiry Data Notice</title>",
		'<p class="brokerage">Demo Brokerage</p>',
		'<p class="advisor">Demo Advisor</p>',
		'<p class="advisor-note">Demo credentials</p>',
		'<p class="advisor-contact" id="advisor-contact">advisor@example.com</p>',
		"<h1>Privacy &amp; Inquiry Data Notice</h1>",
		"answer your request",
		"quarterly brief if you opt in",
		"never sell your inquiry details or share them with third-party lists",
		"no ad tracking pixels",
		"request deletion or opt out",
		'<a href="#advisor-contact">contact your advisor</a>',
		'<footer><p class="disclosure">Demo disclosure</p></footer>',
	])
		assert.ok(body.includes(text), text);
	assertBrokerageLargest(body);
	assert.doesNotMatch(body, /<form\b|challenges\.cloudflare\.com\/turnstile/);
	const head = await send("/privacy", { method: "HEAD" }, bindings, views);
	assert.equal(head.status, 200);
	assert.equal(head.body, null);
	assert.equal(
		head.headers.get("content-type"),
		response.headers.get("content-type"),
	);
	assert.equal(views.work.length, 0);
	assert.equal(
		(await send("/privacy", { method: "POST" }, bindings)).status,
		404,
	);

	const neutral = await (
		await send("/privacy", {}, { ...env, DATABASE: undefined })
	).text();
	assert.match(neutral, /<title>Privacy &amp; Inquiry Data Notice<\/title>/);
	assert.match(
		neutral,
		/Use the contact details in your inquiry correspondence/,
	);
	assert.doesNotMatch(neutral, /href="#advisor-contact"/);
});

test("the hub uses dedicated referral links by offer and falls back to the corresponding cards", async () => {
	await db.query(`begin; set local engine.job = 'intake';
		insert into tracked_link (code, post_id, destination, offer) values
			('demo001', '${organicPost}', '${origin}/inquire/demo001', 'lease_math_review'),
			('demo002', '${organicPost}', '${origin}/inquire/demo002', 'site_benchmark'),
			('demo101', '${organicPost}', '${origin}/inquire/demo101', 'lease_math_review'),
			('demo102', '${organicPost}', '${origin}/inquire/demo102', 'site_benchmark'); commit;`);
	for (const [codes, leaseMath, site] of [
		[" demo102, demo101, demo102 ", "demo101", "demo102"],
		["absent1,demo102", "demo001", "demo102"],
		["DEMO101,toolong12,aud0001,plain01", "demo001", "demo002"],
		[undefined, "demo001", "demo002"],
	] as const) {
		const response = await send(
			"/",
			{},
			brokered({
				DATABASE_WRITER: undefined,
				MARKETING_HUB_LINKS: "demo001,demo002",
				MARKETING_HUB_PARTNER_LINKS: codes,
			}),
		);
		assert.equal(response.status, 200, codes);
		const body = await response.text();
		assert.deepEqual(
			[
				...body.matchAll(/class="hub-card" href="\/inquire\/([a-z0-9]{7})"/g),
			].map(([, code]) => code),
			["demo001", "demo002"],
			codes,
		);
		const referral =
			/<section class="hub-partners"[^>]*>(.*?)<\/section>/s.exec(body)?.[1] ??
			"";
		const links = [
			...referral.matchAll(
				/<a href="\/inquire\/([a-z0-9]{7})">(Request a [^<]+)<\/a>/g,
			),
		];
		assert.equal(links.length, 2, codes);
		assert.deepEqual(
			Object.fromEntries(links.map(([, code, label]) => [label, code])),
			{
				"Request a lease math review": leaseMath,
				"Request a site benchmark": site,
			},
			codes,
		);
	}
});

test("public metadata uses the branded title and publishes safely escaped structured data", async () => {
	const brokerage = "Demo Brokerage </script><script>example()</script>";
	const intro = "Demo advice for leases & sites </script>";
	const ogImage = "https://assets.example.test/share.png?format=png&size=large";
	const bindings = brokered({
		MARKETING_INQUIRY_BROKERAGE: brokerage,
		MARKETING_HUB_LINKS: "aud0001",
		MARKETING_HUB_INTRO: intro,
		MARKETING_OG_IMAGE_URL: ogImage,
	});
	for (const [path, title, description] of [
		["/", "Healthcare Real Estate Resource Hub", intro],
		[
			"/inquire/aud0001",
			"Lease timeline audit",
			"Tell us about your lease and we'll map every date that matters before your renewal window closes.",
		],
		[
			"/inquire/aud0001/thanks",
			"Lease timeline audit",
			"Tell us about your lease and we'll map every date that matters before your renewal window closes.",
		],
	] as const) {
		const response = await send(path, {}, bindings);
		assert.equal(response.status, 200);
		const body = await response.text();
		const escapedName =
			"Demo Brokerage &lt;/script&gt;&lt;script&gt;example()&lt;/script&gt;";
		const escapedDescription = shown(
			description
				.replaceAll("&", "&amp;")
				.replaceAll("<", "&lt;")
				.replaceAll(">", "&gt;"),
		);
		assert.ok(body.includes(`<title>${escapedName} · ${title}</title>`), path);
		assert.ok(
			body.includes(
				`<meta name="description" content="${escapedDescription}">`,
			),
			path,
		);
		assert.ok(
			body.includes(
				`<meta property="og:title" content="${escapedName} · ${title}">`,
			),
			path,
		);
		assert.ok(
			body.includes(
				`<meta property="og:description" content="${escapedDescription}">`,
			),
			path,
		);
		assert.ok(
			body.includes('<meta property="og:type" content="website">'),
			path,
		);
		assert.ok(
			body.includes(
				'<meta property="og:image" content="https://assets.example.test/share.png?format=png&amp;size=large">',
			),
			path,
		);
		const data = /<script type="application\/ld\+json">([^<]+)<\/script>/.exec(
			body,
		)?.[1];
		assert.ok(data, path);
		assert.deepEqual(JSON.parse(data), {
			"@context": "https://schema.org",
			"@type": "RealEstateAgent",
			name: brokerage,
			description,
			url: origin,
			"@id": `${origin}/#brokerage`,
		});
		assert.doesNotMatch(body, /<script>example\(\)<\/script>/);
	}
	const neutral = await (
		await send("/", {}, { ...env, MARKETING_HUB_LINKS: "aud0001" })
	).text();
	assert.match(neutral, /<title>How we can help<\/title>/);
	assert.match(
		neutral,
		/<meta name="description" content="Explore lease and site resources for healthcare practices\.">/,
	);
	assert.doesNotMatch(neutral, /application\/ld\+json|og:image/);
	const insecureOrigin = origin.replace("https:", "http:");
	const insecure = await routeInquiry(
		new Request(insecureOrigin),
		{ ...bindings, MARKETING_INQUIRY_ORIGIN: insecureOrigin },
		ctx,
	);
	assert.equal(insecure.status, 200);
	const insecurePage = await insecure.text();
	assert.match(insecurePage, /application\/ld\+json/);
	assert.doesNotMatch(insecurePage, /"(?:url|@id)":/);
});

test("branded inquiry pages share the configured brokerage identity and service areas", async () => {
	const brokerageUrl = "https://brokerage.example.test/";
	const bindings = brokered({ MARKETING_HUB_LINKS: "aud0001" });
	for (const path of [
		"/",
		"/inquire/aud0001",
		"/inquire/list001/thanks",
		"/privacy",
	]) {
		const response = await send(
			path,
			{},
			{
				...bindings,
				MARKETING_BROKERAGE_URL: brokerageUrl,
				MARKETING_BROKERAGE_AREAS: " North County, , South County, ",
			},
		);
		assert.equal(response.status, 200, path);
		const body = await response.text();
		const data = /<script type="application\/ld\+json">([^<]+)<\/script>/.exec(
			body,
		)?.[1];
		assert.ok(data, path);
		const { url, "@id": id, areaServed } = JSON.parse(data);
		assert.deepEqual(
			{ url, id, areaServed },
			{
				url: brokerageUrl,
				id: `${brokerageUrl}#brokerage`,
				areaServed: ["North County", "South County"],
			},
			path,
		);
	}
	const invalid = await (
		await send(
			"/",
			{},
			{
				...bindings,
				MARKETING_BROKERAGE_URL: "http://brokerage.example.test/",
				MARKETING_BROKERAGE_AREAS: " , , ",
			},
		)
	).text();
	assert.ok(invalid.includes(`"url":"${origin}","@id":"${origin}/#brokerage"`));
	assert.doesNotMatch(invalid, /"areaServed":/);
});

test("configured advisor details and partner copy stay adjacent and escaped", async () => {
	const bindings = brokered({
		MARKETING_INQUIRY_BROKERAGE: "Demo Brokerage",
		MARKETING_INQUIRY_ADVISOR: 'Demo Advisor "Example"',
		MARKETING_ADVISOR_NOTE: "Credentials & <territory>",
		MARKETING_INQUIRY_CONTACT: "advisor@example.com <direct>",
		MARKETING_ADVISOR_PHOTO_URL:
			"https://portraits.example.test:8443/advisor.jpg",
		MARKETING_HUB_LINKS: "aud0001",
		MARKETING_HUB_PARTNER_NOTE: "Request a review & bring your <questions>.",
	});
	for (const path of ["/", "/inquire/aud0001", "/inquire/aud0001/thanks"]) {
		const response = await send(path, {}, bindings);
		const body = await response.text();
		const header = /<header>(.*?)<\/header>/.exec(body)?.[1] ?? "";
		assert.match(
			header,
			/<img class="advisor-photo" src="https:\/\/portraits\.example\.test:8443\/advisor\.jpg" alt="Demo Advisor &quot;Example&quot;" width="56" height="56" loading="eager">/,
		);
		assert.match(
			header,
			/<p class="brokerage">Demo Brokerage<\/p><p class="advisor">Demo Advisor &quot;Example&quot;<\/p><p class="advisor-note">Credentials &amp; &lt;territory&gt;<\/p><p class="advisor-contact" id="advisor-contact">advisor@example\.com &lt;direct&gt;<\/p>/,
		);
		assert.match(
			response.headers.get("content-security-policy") ?? "",
			/; img-src https:\/\/portraits\.example\.test:8443;/,
		);
		assertBrokerageLargest(body);
	}
	const hub = await (await send("/", {}, bindings)).text();
	assert.match(hub, /Request a review &amp; bring your &lt;questions&gt;\./);
	assert.match(hub, /href="#advisor-contact">Contact the advisor<\/a>/);

	for (const invalid of [
		"javascript:void(0)",
		"http://assets.example.test/avatar.jpg",
		"https://",
		"https://user:pass@assets.example.test/avatar.jpg",
		"https://assets.example.test;img-src/avatar.jpg",
	]) {
		const response = await send(
			"/inquire/aud0001",
			{},
			{
				...bindings,
				MARKETING_ADVISOR_PHOTO_URL: invalid,
				MARKETING_OG_IMAGE_URL: invalid,
			},
		);
		assert.equal(response.status, 200);
		assert.doesNotMatch(
			response.headers.get("content-security-policy") ?? "",
			/img-src/,
		);
		assert.doesNotMatch(await response.text(), /<img\b|og:image/);
	}
	const neutral = await (
		await send(
			"/inquire/aud0001",
			{},
			{ ...bindings, MARKETING_INQUIRY_BROKERAGE: undefined },
		)
	).text();
	assert.doesNotMatch(
		neutral,
		/Demo Advisor|advisor@example\.com|class="advisor-note"|<img\b|application\/ld\+json/,
	);
});

test("the hub is not available without configured active offers or a database", async () => {
	const visits = waiter();
	const twelveUnknown = Array.from(
		{ length: 12 },
		(_, n) => `zz${String(n).padStart(5, "0")}`,
	);
	for (const links of [
		undefined,
		"",
		" , ",
		"AUD0001,aud0001x,aud-001",
		"zzzzzzz,plain01",
		[...twelveUnknown, "aud0001"].join(","),
	]) {
		const response = await send(
			"/",
			{},
			brokered({ MARKETING_HUB_LINKS: links }),
		);
		assert.equal(response.status, 404, links);
		assert.ok(
			(await response.text()).includes(shown(pageText.notAvailable)),
			links,
		);
	}
	const down = await send(
		"/",
		{},
		brokered({ MARKETING_HUB_LINKS: "aud0001", DATABASE: undefined }),
		visits,
	);
	assert.equal(down.status, 503);
	assert.ok((await down.text()).includes(shown(pageText.unavailableNow)));
	assert.equal(visits.work.length, 0);
	const offHost = await routeInquiry(
		new Request("https://engine.example.test/"),
		brokered({ MARKETING_HUB_LINKS: "aud0001" }),
		ctx,
	);
	assert.equal(offHost.status, 404);
});

test("R-3 R-4 unknown, offer-less, inactive or off-host pages are not available", async () => {
	await db.query(`insert into inquiry_offer (slug, label, ask, active)
		values ('retired_offer', 'Retired offer', 'Example ask.', false)`);
	await db.query(`begin; set local engine.job = 'intake';
		insert into tracked_link (code, post_id, destination, offer)
		values ('old0001', '${organicPost}', '${origin}/inquire/old0001', 'retired_offer'); commit;`);
	for (const path of [
		"/inquire/zzzzzzz",
		"/inquire/plain01",
		"/inquire/old0001",
		"/inquire/old0001/thanks",
		"/inquire/AUD0001",
		"/inquire/aud0001/extra",
		"/inquire/aud0001/",
	]) {
		const response = await send(path);
		assert.equal(response.status, 404, path);
		assert.ok((await response.text()).includes(shown(pageText.notAvailable)));
		assert.equal(formCookie(response), undefined);
	}
	const offHost = await routeInquiry(
		new Request("https://engine.example.test/inquire/aud0001"),
		env,
		ctx,
	);
	assert.equal(offHost.status, 404);
	databases.reader = undefined;
	try {
		const down = await send("/inquire/aud0001");
		assert.equal(down.status, 503);
		assert.ok((await down.text()).includes(shown(pageText.unavailableNow)));
	} finally {
		databases.reader = { connectionString };
	}
});

let r5: Form;

test("R-5 a new prospect becomes an unclaimed, attributed lead in one save", async () => {
	r5 = await openForm();
	const response = await post(r5, { ...prospect, practice_name: "Oak Dental" });
	assertThanks(response, "aud0001");
	const { rows } = await db.query(
		`select p.kind, p.name, p.how_found, p.how_found_detail, e.address, e.is_primary,
			r.role, r.stage, r.owner_user_id, a.how, a.link_code, a.post_id,
			i.outcome, i.offer, i.practice_name, i.party_id = p.id as same_party,
			i.heard_about, i.sms_opt_in, i.sms_opt_in_at, i.sms_opt_in_route, i.sms_consent_version
		from marketing_inquiry i join party p on p.id = i.party_id
		join party_email e on e.party_id = p.id join party_role r on r.party_id = p.id
		join marketing_attribution a on a.party_id = p.id
		where i.email = $1`,
		[prospect.email],
	);
	assert.deepEqual(rows, [
		{
			kind: "person",
			name: prospect.name,
			how_found: "marketing_post",
			how_found_detail: "Lease timeline audit",
			address: prospect.email,
			is_primary: true,
			role: "lead",
			stage: "new",
			owner_user_id: null,
			how: "tracked_link",
			link_code: "aud0001",
			post_id: organicPost,
			outcome: "new_lead",
			offer: "lease_timeline_audit",
			practice_name: "Oak Dental",
			same_party: true,
			heard_about: null,
			sms_opt_in: false,
			sms_opt_in_at: null,
			sms_opt_in_route: null,
			sms_consent_version: null,
		},
	]);
	const thanks = await send("/inquire/aud0001/thanks");
	assert.equal(thanks.status, 200);
	const page = await thanks.text();
	assert.ok(page.includes("Lease timeline audit"));
	assert.ok(page.includes(shown(pageText.thanks)));
	for (const value of [prospect.name, prospect.email, "Oak Dental"])
		assert.ok(!page.includes(value));
});

test("R-6 the same form sent again writes nothing", async () => {
	const before = await counts();
	assertThanks(
		await post(r5, { ...prospect, practice_name: "Oak Dental" }),
		"aud0001",
	);
	assert.deepEqual(await counts(), before);
});

let r5Party: string;

test("R-8 a known email from an ad adds only a known-contact inquiry", async () => {
	r5Party = (await inquiryFor(prospect.email))?.party_id;
	const before = await counts();
	const form = await openForm("aud0003");
	assertThanks(
		await post(form, {
			name: "Example Returning Prospect",
			email: " Prospect@Example.TEST ",
		}),
		"aud0003",
	);
	assert.deepEqual(await counts(), {
		...before,
		inquiries: before.inquiries + 1,
	});
	assert.deepEqual(await inquiryFor(prospect.email), {
		outcome: "known_contact",
		party_id: r5Party,
		link_code: "aud0003",
		email: prospect.email,
		phone: null,
	});
});

test("R-19 the paid month counts inquiries by outcome without moving the ad's leads", async () => {
	const authenticated = new Hono<WriterEnv>();
	authenticated.use("*", async (c, next) => {
		c.set("partner", { slug: "partner_a", display: "Example Partner" });
		await next();
	});
	authenticated.route("/", partnerApi);
	const month = (
		await db.query(
			"select to_char(now() at time zone 'America/Chicago', 'YYYY-MM') as month",
		)
	).rows[0]?.month;
	const response = await authenticated.request(
		`/api/engine/marketing/ads/scorecard?month=${month}`,
		{},
		{ DATABASE: { connectionString } },
	);
	assert.equal(response.status, 200);
	type Totals = { leads: number; inquiries: Record<string, number> };
	const { paid, organic } = (await response.json()) as {
		paid: Totals;
		organic: Totals;
	};
	assert.equal(paid.leads, 0);
	assert.deepEqual(paid.inquiries, {
		new_lead: 0,
		known_contact: 1,
		needs_review: 0,
	});
	assert.equal(organic.leads, 1);
	assert.deepEqual(organic.inquiries, {
		new_lead: 1,
		known_contact: 0,
		needs_review: 0,
	});
});

test("only successful GETs of an inquiry form record a view and classify crawlers", async () => {
	const page = "/inquire/list001";
	const pending = waiter();
	for (const [path, init, status] of [
		[page, {}, 200],
		[page, { headers: { "User-Agent": "facebookexternalhit" } }, 200],
		[page, { method: "HEAD" }, 200],
		[`${page}/thanks`, {}, 200],
		["/inquire/miss001", {}, 404],
	] as const) {
		assert.equal((await send(path, init, env, pending)).status, status);
	}
	assert.equal(pending.work.length, 2);
	await Promise.all(pending.work);
	assert.deepEqual(
		(
			await db.query(
				"select is_bot from inquiry_page_view where link_code = 'list001' order by is_bot",
			)
		).rows,
		[{ is_bot: false }, { is_bot: true }],
	);

	const missing = waiter();
	assert.equal(
		(await send(page, {}, { ...env, DATABASE: undefined }, missing)).status,
		503,
	);
	assert.equal(missing.work.length, 0);
	const broken = new URL(connectionString);
	broken.pathname = "/missing_inquiry_view_database";
	const failed = waiter();
	const response = await send(
		page,
		{},
		{ ...env, DATABASE_WRITER: { connectionString: broken.href } },
		failed,
	);
	assert.equal(response.status, 200);
	assert.match(await response.text(), /Email \(required\)/);
	await Promise.all(failed.work);
	assert.ok(
		logged.some((line) =>
			line.startsWith("Marketing inquiry view not saved: "),
		),
	);
});

test("the checklist form alone shows the configured preview and allows its image origin", async () => {
	const bindings = brokered({
		MARKETING_HUB_LINKS: "list001",
		MARKETING_CHECKLIST_PREVIEW_URL:
			"https://assets.example.test:8443/preview.png?width=220&v=1",
		MARKETING_ADVISOR_PHOTO_URL: "https://portraits.example.test/advisor.jpg",
	});
	const response = await send("/inquire/list001", {}, bindings);
	assert.equal(response.status, 200);
	assert.match(
		await response.text(),
		/<figure class="checklist-preview"><img src="https:\/\/assets\.example\.test:8443\/preview\.png\?width=220&amp;v=1" alt="Preview of the three-page checklist" width="220" height="285" loading="eager"><figcaption>Page 1 of the three-page checklist — instant PDF download after submitting\.<\/figcaption><\/figure><form\b/,
	);
	assert.match(
		response.headers.get("content-security-policy") ?? "",
		/; img-src https:\/\/portraits\.example\.test https:\/\/assets\.example\.test:8443;/,
	);
	for (const [path, url] of [
		["/", bindings.MARKETING_CHECKLIST_PREVIEW_URL],
		["/inquire/aud0001", bindings.MARKETING_CHECKLIST_PREVIEW_URL],
		["/inquire/list001/thanks", bindings.MARKETING_CHECKLIST_PREVIEW_URL],
		["/inquire/list001", undefined],
		["/inquire/list001", "http://assets.example.test:8443/preview.png"],
		["/inquire/list001", "https://assets.example.test;img-src/preview.png"],
	] as const) {
		const other = await send(
			path,
			{},
			{ ...bindings, MARKETING_CHECKLIST_PREVIEW_URL: url },
		);
		assert.equal(other.status, 200, path);
		assert.doesNotMatch(
			await other.text(),
			/<figure class="checklist-preview"/,
		);
		assert.match(
			other.headers.get("content-security-policy") ?? "",
			/; img-src https:\/\/portraits\.example\.test;/,
		);
	}
});

test("the checklist collects optional phone and attribution while requiring email", async () => {
	const body = await (await send("/inquire/list001")).text();
	const details =
		/<details class="optional-fields"><summary>Add practice details \(optional\)<\/summary>([\s\S]*?)<\/details>/.exec(
			body,
		)?.[1];
	assert.ok(details, "optional details start collapsed");
	assert.deepEqual(
		[...details.matchAll(/<(?:input|select)\b[^>]*\bname="([^"]+)"/g)].map(
			([, name]) => name,
		),
		["phone", "practice_type", "city", "timing", "heard_about"],
	);
	const controls = [
		...body.matchAll(/<(?:input|select|textarea)\b[^>]*\bname="([^"]+)"/g),
	]
		.map(([, name]) => name)
		.filter(
			(name) => name !== "nonce" && name !== "offer" && name !== "website",
		);
	assert.deepEqual(controls, [
		"name",
		"email",
		"phone",
		"practice_type",
		"city",
		"timing",
		"heard_about",
		"brief_opt_in",
	]);
	assert.match(
		body,
		/<label for="phone">Phone \(optional\)<\/label><input[^>]*type="tel" autocomplete="tel"/,
	);
	assert.match(body, /Where did you first see or hear about us\? \(optional\)/);
	assert.match(body, /<a href="\/privacy">Privacy notice<\/a>/);
	assert.doesNotMatch(body, /name="(?:phone|heard_about)"[^>]*\brequired\b/);
	assert.match(
		body,
		/Send me the quarterly healthcare corridor brief \(optional\)/,
	);
	assert.match(body, /name="brief_opt_in" type="checkbox" value="yes">/);
	const form = await openForm("list001");
	const fields = {
		name: "Example Prospect",
		practice_type: "physical_therapy",
	};
	const before = await counts();
	for (const phone of ["", "202-555-0128"]) {
		const response = await post(form, {
			...fields,
			phone,
			brief_opt_in: "yes",
		});
		assert.equal(response.status, 400);
		const body = await response.text();
		assert.match(body, /Email \(required\)/);
		assert.match(body, /Add an email address so we can send the checklist\./);
		assert.match(body, /value="physical_therapy" selected/);
		assert.match(body, /<details class="optional-fields" open>/);
		assert.match(
			body,
			/name="brief_opt_in" type="checkbox" value="yes" checked/,
		);
	}
	assert.deepEqual(await counts(), before);
	const email = "checklist@example.test";
	assertThanks(
		await post(form, {
			...fields,
			email,
			phone: "(202) 555-0128",
			heard_about: "  A demo newsletter  ",
			brief_opt_in: "yes",
			sms_opt_in: "v1",
		}),
		"list001",
	);
	assertThanks(await post(form, { ...fields, email }), "list001");
	const other = await openForm("list001");
	assertThanks(
		await post(other, { ...fields, email: "another-checklist@example.test" }),
		"list001",
	);
	assert.deepEqual(
		(
			await db.query(
				`select email, phone, heard_about, practice_type, brief_opt_in,
					sms_opt_in, sms_opt_in_at, sms_opt_in_route, sms_consent_version
				from marketing_inquiry where link_code = 'list001' order by email`,
			)
		).rows,
		[
			{
				email: "another-checklist@example.test",
				phone: null,
				heard_about: null,
				practice_type: "physical_therapy",
				brief_opt_in: false,
				sms_opt_in: false,
				sms_opt_in_at: null,
				sms_opt_in_route: null,
				sms_consent_version: null,
			},
			{
				email,
				phone: "+12025550128",
				heard_about: "A demo newsletter",
				practice_type: "physical_therapy",
				brief_opt_in: true,
				sms_opt_in: false,
				sms_opt_in_at: null,
				sms_opt_in_route: null,
				sms_consent_version: null,
			},
		],
	);
});

test("a checklist refill opens optional details for a field error without a value", async () => {
	const response = await refillForm(
		env,
		{
			code: "list001",
			checklist: true,
			errors: { phone: "Check the phone number." },
		},
		"fixture-nonce",
		400,
	);
	assert.match(
		await response.text(),
		/<details class="optional-fields" open>[\s\S]*?<p class="error" id="phone-error">Check the phone number\.<\/p>[\s\S]*?<\/details>/,
	);
});

test("checklist pre-save errors preserve the checklist form and brief opt-in", async () => {
	const form = await openForm("list001");
	const values = {
		name: "Example Prospect",
		email: "retry-checklist@example.test",
		offer: "lease_checklist",
		brief_opt_in: "yes",
	};
	const expired = await post({ ...form, cookie: "" }, values);
	assert.equal(expired.status, 422);
	const expiredBody = await expired.text();
	assert.match(expiredBody, /Email \(required\)/);
	assert.match(expiredBody, /Get the checklist/);
	assert.match(expiredBody, /<details class="optional-fields">/);
	assert.match(
		expiredBody,
		/name="brief_opt_in" type="checkbox" value="yes" checked/,
	);
	assert.doesNotMatch(expiredBody, /name="sms_opt_in"/);
	assert.match(expiredBody, /name="offer" value="lease_checklist"/);

	const challengeFailed = await post(form, values, {
		token: `fail:${form.nonce}`,
	});
	assert.equal(challengeFailed.status, 422);
	const challengeBody = await challengeFailed.text();
	assert.match(challengeBody, /<h1>Healthcare lease and site checklist<\/h1>/);
	assert.match(
		challengeBody,
		/name="brief_opt_in" type="checkbox" value="yes" checked/,
	);
	assert.doesNotMatch(challengeBody, /name="sms_opt_in"/);

	const notSaved = await post(form, values, {
		env: { ...env, DATABASE_WRITER: undefined },
	});
	assert.equal(notSaved.status, 503);
	const notSavedBody = await notSaved.text();
	assert.match(notSavedBody, /<h1>Healthcare lease and site checklist<\/h1>/);
	assert.match(
		notSavedBody,
		/name="brief_opt_in" type="checkbox" value="yes" checked/,
	);
	assert.doesNotMatch(notSavedBody, /name="sms_opt_in"/);

	const refreshedCookie = expired.headers.get("set-cookie")?.split(";")[0];
	const refreshedNonce = /name="nonce" value="([^"]+)"/.exec(expiredBody)?.[1];
	assert.ok(refreshedCookie && refreshedNonce);
	assertThanks(
		await post(
			{ code: "list001", cookie: refreshedCookie, nonce: refreshedNonce },
			values,
		),
		"list001",
	);
	assert.deepEqual(
		(
			await db.query(
				"select brief_opt_in from marketing_inquiry where email = 'retry-checklist@example.test'",
			)
		).rows,
		[{ brief_opt_in: true }],
	);
});

test("only checklist thanks links to the configured active timeline audit", async () => {
	const bindings = brokered({
		MARKETING_CHECKLIST_URL: "https://assets.example.test/checklist.pdf",
		MARKETING_HUB_LINKS: "list001,missing,aud0001",
	});
	const checklist = await send("/inquire/list001/thanks", {}, bindings);
	assert.equal(checklist.status, 200);
	assert.match(
		await checklist.text(),
		/Your advisor will also follow up by email\.<\/p><p class="thanks-next">If your lease ends in the next 18 months, <a href="\/inquire\/aud0001">request a Lease timeline audit<\/a>\. Have your lease end date and renewal notice date handy\.<\/p>/,
	);
	for (const [path, links] of [
		["/inquire/list001/thanks", undefined],
		["/inquire/list001/thanks", "list001,missing"],
		["/inquire/aud0001/thanks", "aud0001"],
	] as const) {
		const response = await send(
			path,
			{},
			{ ...bindings, MARKETING_HUB_LINKS: links },
		);
		assert.equal(response.status, 200, path);
		assert.doesNotMatch(await response.text(), /class="thanks-next"/, path);
	}
});

test("thanks pages link to a configured HTTPS pre-call brief", async () => {
	const url = "https://assets.example.test/pre-call.pdf?edition=1&lang=en";
	for (const path of ["/inquire/list001/thanks", "/inquire/aud0001/thanks"]) {
		const response = await send(
			path,
			{},
			{ ...env, MARKETING_PRECALL_URL: url },
		);
		assert.equal(response.status, 200, path);
		assert.match(
			await response.text(),
			/<p class="thanks-precall">Preparing for a call\? <a href="https:\/\/assets\.example\.test\/pre-call\.pdf\?edition=1&amp;lang=en" target="_blank" rel="noopener noreferrer">Read Before your 15-minute call \(PDF\)<\/a>\.<\/p>/,
		);
		for (const invalid of [
			undefined,
			"http://assets.example.test/pre-call.pdf",
			"javascript:void(0)",
		]) {
			const other = await send(
				path,
				{},
				{ ...env, MARKETING_PRECALL_URL: invalid },
			);
			assert.equal(other.status, 200, path);
			assert.doesNotMatch(await other.text(), /class="thanks-precall"/);
		}
	}
	const form = await send(
		"/inquire/list001",
		{},
		{ ...env, MARKETING_PRECALL_URL: url },
	);
	assert.doesNotMatch(await form.text(), /class="thanks-precall"/);
});

test("only the checklist thanks page offers an HTTPS download", async () => {
	const url = "https://assets.example.test/checklist.pdf?edition=1&lang=en";
	const configured = brokered({
		MARKETING_CHECKLIST_URL: url,
		MARKETING_HUB_LINKS: "list001",
	});
	const ask =
		"Enter your name and email to download the three-page pre-signing checklist immediately.";
	const hub = await (await send("/", {}, configured)).text();
	assert.match(
		hub,
		/href="\/inquire\/list001"><h2>Healthcare lease and site checklist<\/h2>/,
	);
	assert.ok(hub.includes(`<p>${ask}</p>`));
	const form = await (await send("/inquire/list001", {}, configured)).text();
	assert.ok(form.includes(`<p class="ask">${ask}</p>`));
	const response = await send("/inquire/list001/thanks", {}, configured);
	assert.equal(response.status, 200);
	const body = await response.text();
	assert.ok(body.includes(`<meta name="description" content="${ask}">`));
	assert.match(
		body,
		/<a class="primary" href="https:\/\/assets\.example\.test\/checklist\.pdf\?edition=1&amp;lang=en" target="_blank" rel="noopener noreferrer">Download the checklist \(PDF\)<\/a>/,
	);
	assert.ok(body.includes("Your advisor will also follow up by email."));
	assert.doesNotMatch(
		await (await send("/inquire/aud0001/thanks", {}, configured)).text(),
		/Download the checklist/,
	);

	for (const invalid of [
		undefined,
		"http://assets.example.test/checklist.pdf",
		"https:checklist.pdf",
		"https://",
		"javascript:void(0)",
	]) {
		const fallback = await send(
			"/inquire/list001/thanks",
			{},
			brokered({ MARKETING_CHECKLIST_URL: invalid }),
		);
		assert.equal(fallback.status, 200);
		assert.doesNotMatch(await fallback.text(), /Download the checklist/);
	}
	const emailHub = await (
		await send("/", {}, { ...configured, MARKETING_CHECKLIST_URL: undefined })
	).text();
	assert.match(
		emailHub,
		/we&#39;ll email the pre-signing lease and site checklist/,
	);
});

async function blockedOn(key: string, run: () => Promise<Response>[]) {
	await db.query("begin");
	await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
		key,
	]);
	let settled = false;
	const pending = Promise.all(run()).finally(() => {
		settled = true;
	});
	try {
		for (let waiting = 0; waiting < 2 && !settled; ) {
			const { rows } =
				await db.query(`select count(*)::int as waiting from pg_locks
				where locktype = 'advisory' and not granted
					and pg_backend_pid() = any(pg_blocking_pids(pid))`);
			waiting = rows[0]?.waiting ?? 0;
		}
		assert.equal(settled, false, "both submits reached the contact lock");
	} finally {
		await db.query("commit");
	}
	return pending;
}

test("R-7 two racing submits of one form write one lead", async () => {
	const before = await counts();
	const form = await openForm();
	const fields = { name: "Dr. Example Racer", email: "racer@example.test" };
	const responses = await blockedOn("racer@example.test", () => [
		post(form, fields),
		post(form, fields),
	]);
	for (const response of responses) assertThanks(response, "aud0001");
	assert.deepEqual(await counts(), {
		parties: before.parties + 1,
		roles: before.roles + 1,
		attributions: before.attributions + 1,
		inquiries: before.inquiries + 1,
	});
	assert.equal((await inquiryFor("racer@example.test"))?.outcome, "new_lead");
});

test("R-9 R-10 R-11 matching uses only the canonical email or phone", async () => {
	const before = await counts();
	const pineEmail = "office@pine.example.test";
	assertThanks(
		await post(await openForm("aud0003"), {
			name: "Pine Family Dental",
			email: pineEmail,
		}),
		"aud0003",
	);
	assert.deepEqual(await inquiryFor(pineEmail), {
		outcome: "known_contact",
		party_id: pine,
		link_code: "aud0003",
		email: pineEmail,
		phone: null,
	});
	assertThanks(
		await post(await openForm(), {
			name: "Pine Family Dental",
			email: pineEmail,
			phone: "202-555-0188",
		}),
		"aud0001",
	);
	assert.deepEqual(await inquiryFor(pineEmail, "+12025550188"), {
		outcome: "needs_review",
		party_id: null,
		link_code: "aud0001",
		email: pineEmail,
		phone: "+12025550188",
	});
	assertThanks(
		await post(await openForm("aud0003"), {
			name: "Example Builder",
			phone: "(202) 555-0177",
		}),
		"aud0003",
	);
	assert.deepEqual(await inquiryFor(null, "+12025550177"), {
		outcome: "known_contact",
		party_id: cedar,
		link_code: "aud0003",
		email: null,
		phone: "+12025550177",
	});
	assert.deepEqual(await counts(), {
		...before,
		inquiries: before.inquiries + 3,
	});
});

test("R-12 two new forms with one new email make one lead and one known contact", async () => {
	const before = await counts();
	const email = "twins@example.test";
	const [first, second] = [await openForm(), await openForm()];
	const responses = await blockedOn(email, () => [
		post(first as Form, { name: "Dr. Example Twin", email }),
		post(second as Form, { name: "Dr. Example Twin", email }),
	]);
	for (const response of responses) assertThanks(response, "aud0001");
	const { rows } = await db.query(
		`select outcome, party_id from marketing_inquiry where email = $1 order by outcome`,
		[email],
	);
	assert.deepEqual(
		rows.map(({ outcome }) => outcome),
		["known_contact", "new_lead"],
	);
	assert.equal(rows[0]?.party_id, rows[1]?.party_id);
	assert.deepEqual(await counts(), {
		parties: before.parties + 1,
		roles: before.roles + 1,
		attributions: before.attributions + 1,
		inquiries: before.inquiries + 2,
	});
});

async function refused(run: () => Promise<Response>) {
	const before = await counts();
	const reads = databaseReads;
	const verifications = siteverify.mock.callCount();
	const limits = limiter.keys.length;
	const response = await run();
	assert.deepEqual(await counts(), before);
	leakFree();
	return {
		response,
		body: await response.text(),
		databaseReads: databaseReads - reads,
		verifications: siteverify.mock.callCount() - verifications,
		limits: limiter.keys.length - limits,
	};
}

test("R-13 a submit from another origin is refused before every gate", async () => {
	const form = await openForm();
	const result = await refused(() =>
		post(form, prospect, { origin: "https://evil.example.test" }),
	);
	assert.equal(result.response.status, 403);
	assert.ok(result.body.includes(shown(pageText.wrongPlace)));
	assert.deepEqual(
		[result.limits, result.verifications, result.databaseReads],
		[0, 0, 0],
	);
});

test("R-14 the sixth submit from one address in a minute is refused before reading the body or calling Turnstile", async () => {
	const form = await openForm();
	const ip = "192.0.2.250";
	for (let n = 0; n < 5; n++)
		await post(form, prospect, { ip, nonce: "stale-nonce-stale-nonce" });
	const sixth = new Request(`${origin}/inquire/${form.code}`, {
		method: "POST",
		headers: {
			origin,
			"content-type": "application/x-www-form-urlencoded",
			cookie: form.cookie,
			"cf-connecting-ip": ip,
		},
		body: new URLSearchParams({
			nonce: form.nonce,
			"cf-turnstile-response": `ok:${form.nonce}`,
			website: "",
			...prospect,
		}),
	});
	const result = await refused(() => routeInquiry(sixth, env, ctx, siteverify));
	assert.equal(result.response.status, 429);
	assert.equal(sixth.bodyUsed, false);
	assert.ok(result.body.includes(shown(pageText.tooMany)));
	assert.deepEqual([result.verifications, result.databaseReads], [0, 0]);
	assert.ok(limiter.keys.every((key) => /^[0-9a-f]{64}$/.test(key)));
});

test("R-15 an expired form or failed challenge re-renders with a new cookie", async (t) => {
	const form = await openForm();
	const other = await openForm("aud0003");
	const cases = [
		[
			"no cookie",
			() => post({ ...form, cookie: "" }, prospect),
			pageText.expired,
			0,
		],
		[
			"nonce mismatch",
			() => post({ ...form, nonce: other.nonce }, prospect),
			pageText.expired,
			0,
		],
		[
			"another page's form",
			() => post({ ...other, code: "aud0001" }, prospect),
			pageText.expired,
			0,
		],
		[
			"challenge failed",
			() => post(form, prospect, { token: `fail:${form.nonce}` }),
			pageText.notPerson,
			1,
		],
		[
			"wrong action",
			() => post(form, prospect, { token: `wrong-action:${form.nonce}` }),
			pageText.notPerson,
			1,
		],
		[
			"oversized token",
			() => post(form, prospect, { token: "x".repeat(2049) }),
			pageText.notPerson,
			0,
		],
	] as const;
	for (const [label, run, message, verifications] of cases) {
		const result = await refused(run);
		assert.equal(result.response.status, 422, label);
		assert.ok(result.body.includes(shown(message)), label);
		assert.ok(result.body.includes(`value="${prospect.email}"`), label);
		assert.match(formCookie(result.response) ?? "", /Max-Age=1800/, label);
		assert.deepEqual(
			[result.verifications, result.databaseReads],
			[verifications, 0],
			label,
		);
	}
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	const stale = await openForm();
	t.mock.timers.tick(1_801_000);
	const expired = await refused(() => post(stale, prospect));
	assert.equal(expired.response.status, 422);
	assert.ok(expired.body.includes(shown(pageText.expired)));
});

test("R-16 a filled honeypot answers as success and saves nothing", async () => {
	const form = await openForm();
	const result = await refused(() =>
		post(form, { ...prospect, website: "https://spam.example.test" }),
	);
	assertThanks(result.response, "aud0001");
	assert.equal(result.databaseReads, 0);
});

test("R-17 a form with only a name keeps what was typed and asks for a contact", async () => {
	const form = await openForm();
	const name = `<b>"Oak" & Co</b>`;
	const result = await refused(() =>
		post(form, {
			name,
			city: "Harbor City",
			heard_about: "A <colleague>",
			sms_opt_in: "v1",
		}),
	);
	assert.equal(result.response.status, 400);
	assert.ok(result.body.includes(contactMissing));
	assert.ok(
		result.body.includes('value="&lt;b&gt;&quot;Oak&quot; &amp; Co&lt;/b&gt;"'),
	);
	assert.ok(!result.body.includes(name));
	assert.ok(result.body.includes('value="Harbor City"'));
	assert.match(result.body, /<details class="optional-fields" open>/);
	assert.ok(
		result.body.includes('name="heard_about" value="A &lt;colleague&gt;"'),
	);
	assert.ok(
		result.body.includes(
			'name="sms_opt_in" type="checkbox" value="v1" checked',
		),
	);
	assert.ok(result.body.includes(`value="${form.nonce}"`));
	assert.equal(formCookie(result.response), undefined);
});

test("an invalid optional review field opens its details on refill", async () => {
	const form = await openForm();
	const response = await post(form, { ...prospect, timing: "soon" });
	assert.equal(response.status, 400);
	assert.match(
		await response.text(),
		/<details class="optional-fields" open>[\s\S]*?<p class="error" id="timing-error">Choose when your lease ends\.<\/p>[\s\S]*?<\/details>/,
	);
});

test("text consent needs a supplied phone and can be cleared to submit by email", async () => {
	const form = await openForm();
	const fields = { ...prospect, email: "email-only@example.test" };
	for (const phone of ["", "555-0101"]) {
		const result = await refused(() =>
			post(form, { ...fields, phone, sms_opt_in: "v1" }),
		);
		assert.equal(result.response.status, 400);
		assert.equal(result.response.headers.get("referrer-policy"), "same-origin");
		assert.match(
			result.body,
			/name="phone"[^>]*aria-invalid="true" aria-describedby="phone-error contact-hint"/,
		);
		assert.match(
			result.body,
			/name="sms_opt_in" type="checkbox" value="v1" checked/,
		);
		assert.ok(result.body.includes(`value="${fields.email}"`));
		if (!phone)
			assert.match(
				result.body,
				/Add a phone number or uncheck text message consent\./,
			);
	}
	assertThanks(await post(form, fields), form.code);
	const { rows } = await db.query(
		`select phone, sms_opt_in, sms_opt_in_at, sms_opt_in_route, sms_consent_version
		from marketing_inquiry where email = $1`,
		[fields.email],
	);
	assert.deepEqual(rows, [
		{
			phone: null,
			sms_opt_in: false,
			sms_opt_in_at: null,
			sms_opt_in_route: null,
			sms_consent_version: null,
		},
	]);
});

test("a checked box saves the displayed consent version and a replay keeps the original proof", async () => {
	const form = await openForm("aud0003");
	const fields = {
		name: "Example Prospect",
		phone: "202-555-0198",
		heard_about: "  A colleague shared it in a group chat.  ",
		sms_opt_in: "v1",
	};
	assertThanks(await post(form, fields), form.code);
	assertThanks(
		await post(form, { name: fields.name, phone: fields.phone }),
		form.code,
	);
	const { rows } = await db.query(`select heard_about, sms_opt_in,
		sms_opt_in_at = received_at as stamped_at_receipt, sms_opt_in_route, sms_consent_version
		from marketing_inquiry where phone = '+12025550198'`);
	assert.deepEqual(rows, [
		{
			heard_about: "A colleague shared it in a group chat.",
			sms_opt_in: true,
			stamped_at_receipt: true,
			sms_opt_in_route: "/inquire/aud0003",
			sms_consent_version: "v1",
		},
	]);
});

test("R-18 an offer retired after the form loaded refuses the submit", async () => {
	const form = await openForm();
	await db.query(
		"update inquiry_offer set active = false where slug = 'lease_timeline_audit'",
	);
	try {
		const result = await refused(() => post(form, prospect));
		assert.equal(result.response.status, 404);
		assert.ok(result.body.includes(shown(pageText.notAvailable)));
	} finally {
		await db.query(
			"update inquiry_offer set active = true where slug = 'lease_timeline_audit'",
		);
	}
});

test("a save that cannot reach the database keeps the form and logs no prospect detail", async () => {
	const form = await openForm();
	const broken = new URL(connectionString);
	broken.pathname = "/missing_inquiry_database";
	databases.writer = { connectionString: broken.href };
	try {
		const result = await refused(() =>
			post(form, { ...prospect, phone: "202-555-0143" }),
		);
		assert.equal(result.response.status, 503);
		assert.ok(result.body.includes(shown(pageText.notSaved)));
		assert.ok(result.body.includes(`value="${prospect.email}"`));
		assert.ok(
			logged.some((line) => line.startsWith("Marketing inquiry not saved: ")),
		);
	} finally {
		databases.writer = undefined;
	}
	const missing = await refused(() => post(form, prospect));
	assert.equal(missing.response.status, 503);
	databases.writer = { connectionString: writerUrl };
	assertThanks(await post(form, prospect), "aud0001");
	leakFree();
});

const alerts = async (email: string) =>
	(
		await db.query(
			`select e.user_id, e.target_ref, e.update_id, count(q.device_id)::int as devices,
				min(q.state) as state
			from marketing_inquiry i
			join partner_push_event e on e.id = i.id
			left join partner_push_delivery q on (q.event_id, q.user_id) = (e.id, e.user_id)
			where i.email = $1
			group by e.user_id, e.target_ref, e.update_id order by e.user_id`,
			[email],
		)
	).rows;

const alertFor = (user_id: string) => ({
	user_id,
	target_ref: null,
	update_id: null,
	devices: 1,
	state: "pending",
});

test("a new inquiry alerts the posting partner's phone once, after the save commits", async () => {
	const email = "alert@example.test";
	const form = await openForm();
	const first = waiter();
	wakes.length = 0;
	assertThanks(
		await post(
			form,
			{ name: "Dr. Example Alert", email },
			{ env: pushEnv, ctx: first },
		),
		"aud0001",
	);
	assert.equal(first.work.length, 1);
	await Promise.all(first.work);
	assert.deepEqual(await alerts(email), [alertFor(partnerA)]);
	assert.equal(wakes.length, 1);
	assert.equal(
		typeof (wakes[0] as { phonePushDueAt?: unknown }).phonePushDueAt,
		"number",
	);
	const replay = waiter();
	assertThanks(
		await post(
			form,
			{ name: "Dr. Example Alert", email },
			{ env: pushEnv, ctx: replay },
		),
		"aud0001",
	);
	assert.deepEqual(replay.work, []);
	assert.deepEqual(await alerts(email), [alertFor(partnerA)]);
	assert.equal(wakes.length, 1);
});

test("an inquiry from a company account alerts every partner", async () => {
	const email = "company-alert@example.test";
	const ctx = waiter();
	assertThanks(
		await post(
			await openForm("co00001"),
			{ name: "Dr. Example Company", email },
			{ env: pushEnv, ctx },
		),
		"co00001",
	);
	await Promise.all(ctx.work);
	assert.deepEqual(
		await alerts(email),
		[alertFor(partnerA), alertFor(partnerB)].sort((a, b) =>
			a.user_id.localeCompare(b.user_id),
		),
	);
});

test("missing or broken push setup and a failing wake never cost the inquiry", async () => {
	const { PARTNER_APP_ORIGIN: _, ...partial } = pushBindings;
	const cases = [
		["unset", Object.assign(Object.create(env), partial), 0],
		["invalid", withPush({ PHONE_PUSH_VAPID_PRIVATE_KEY: "A".repeat(43) }), 0],
		[
			"wake",
			withPush({
				get LIVE_CHANNEL() {
					throw new Error("live channel down");
				},
			}),
			1,
		],
	] as const;
	for (const [label, target, admitted] of cases) {
		const email = `${label}@example.test`;
		const ctx = waiter();
		assertThanks(
			await post(
				await openForm(),
				{ name: "Dr. Example Setup", email },
				{ env: target, ctx },
			),
			"aud0001",
		);
		await Promise.all(ctx.work);
		assert.equal((await inquiryFor(email, null))?.outcome, "new_lead", label);
		assert.equal((await alerts(email)).length, admitted, label);
		assert.equal(ctx.work.length, admitted, label);
	}
	assert.ok(
		logged.some((line) => line.startsWith("Inquiry phone push skipped: ")),
	);
	assert.ok(
		logged.some((line) => line.startsWith("Inquiry phone push wake failed: ")),
	);
	leakFree();
});
