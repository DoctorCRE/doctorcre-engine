import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { Hono } from "hono";
import type { WriterEnv } from "../../save.ts";
import { copyTest } from "../../test-copy.ts";
import app, { partnerApi } from "../../worker.ts";
import { contactMissing, inquiryInput } from "./input.ts";
import { type InquiryBindings, pageText } from "./page.ts";
import { routeInquiry } from "./router.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const id = (n: number) =>
	`23260000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const origin = "https://go.example.test";
const organicPost = id(201);
const adPost = id(202);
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
const leakFree = () => {
	const text = logged.join("\n");
	for (const value of secrets)
		assert.ok(!text.includes(value), `log carries ${value}`);
};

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

const send = (path: string, init?: RequestInit) =>
	routeInquiry(new Request(`${origin}${path}`, init), env, siteverify);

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
	} = {},
) {
	const ip = options.ip ?? nextIp();
	const token = options.token ?? `ok:${form.nonce}`;
	secrets.add(ip);
	secrets.add(token);
	for (const value of Object.values(fields)) if (value) secrets.add(value);
	return send(`/inquire/${form.code}`, {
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
	});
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
		commit;
	`);
	databases.reader = { connectionString };
	databases.writer = { connectionString };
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
	const parsed = inquiryInput.parse({
		name: "  Dr. Example Prospect ",
		email: " Prospect@Example.TEST ",
		phone: "1 (202) 555-0143",
		practice_name: "",
		city: "Harbor City",
		timing: "one_to_three_years",
		note: "",
		heard_about: "  A colleague forwarded the link. ",
	});
	assert.deepEqual(parsed, {
		name: "Dr. Example Prospect",
		email: "prospect@example.test",
		phone: "+12025550143",
		practice_name: undefined,
		city: "Harbor City",
		timing: "one_to_three_years",
		note: undefined,
		heard_about: "A colleague forwarded the link.",
	});
	assert.equal(
		inquiryInput.parse({ ...prospect, heard_about: "  " }).heard_about,
		undefined,
	);
	assert.equal(
		inquiryInput.parse({ ...prospect, heard_about: "a".repeat(300) })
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
		const result = inquiryInput.safeParse(form);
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

test("R-2 the inquiry page renders the offer form with a sealed form cookie", async () => {
	const before = await counts();
	const response = await send("/inquire/aud0001");
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.equal(response.headers.get("referrer-policy"), "no-referrer");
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
		'<label for="city">City (optional)</label>',
		'<label for="timing">When does your lease end? (optional)</label>',
		'<label for="note">Anything we should know? (optional)</label>',
		'<label for="heard_about">Where did you first see or hear about us? (optional)</label>',
		'<input id="heard_about" name="heard_about" value="" type="text" maxlength="300">',
		'<input id="sms_opt_in" name="sms_opt_in" type="checkbox" value="v1">',
		"Enter at least one contact method.",
		"Reply STOP to opt out. (optional)",
		'name="website"',
		`<div class="cf-turnstile" data-sitekey="fixture-site-key" data-action="marketing_inquiry" data-cdata="${nonce}">`,
		'<button type="submit">Send</button>',
		pageText.consent,
		'action="/inquire/aud0001"',
	])
		assert.ok(body.includes(text), text);
	assert.doesNotMatch(body, /<a\b|<nav\b/);
	const head = await send("/inquire/aud0001", { method: "HEAD" });
	assert.equal(head.status, 200);
	assert.equal(await head.text(), "");
	assert.ok(formCookie(head));
	assert.deepEqual(await counts(), before);
});

test("the inquiry pages stay brokerage-neutral without a disclosure", async () => {
	for (const path of ["/inquire/aud0001", "/inquire/aud0001/thanks"]) {
		const body = await (await send(path)).text();
		assert.ok(!body.includes('class="disclosure"'), path);
		assert.doesNotMatch(body, /DoctorCRE|brokerage|partner/i, path);
	}
	const blank = { ...env, MARKETING_INQUIRY_DISCLOSURE: "  " };
	const page = await routeInquiry(
		new Request(`${origin}/inquire/aud0001`),
		blank,
	);
	assert.ok(!(await page.text()).includes('class="disclosure"'));
});

test("the configured disclosure is prominent beside Send and remains on the thanks page", async () => {
	const disclosure =
		"Example Brokerage LLC, Licensed Real Estate Broker <script>alert(1)</script> & Co";
	const disclosed = { ...env, MARKETING_INQUIRY_DISCLOSURE: ` ${disclosure} ` };
	for (const path of ["/inquire/aud0001", "/inquire/aud0001/thanks"]) {
		const response = await routeInquiry(
			new Request(`${origin}${path}`),
			disclosed,
		);
		assert.equal(response.status, 200, path);
		const body = await response.text();
		const escaped =
			"Example Brokerage LLC, Licensed Real Estate Broker &lt;script&gt;alert(1)&lt;/script&gt; &amp; Co";
		if (path.endsWith("/thanks")) {
			assert.ok(
				body.includes(`<footer class="disclosure">${escaped}</footer></main>`),
			);
		} else {
			assert.ok(
				body.includes(
					`<p class="disclosure">${escaped}</p>\n<button type="submit">Send</button>`,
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
		assert.equal(response.headers.get("referrer-policy"), "no-referrer", path);
		assert.equal(
			response.headers.get("x-content-type-options"),
			"nosniff",
			path,
		);
	}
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
	const result = await refused(() => routeInquiry(sixth, env, siteverify));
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
	databases.writer = { connectionString };
	assertThanks(await post(form, prospect), "aud0001");
	leakFree();
});
