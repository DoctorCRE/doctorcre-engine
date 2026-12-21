import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { type TestContext, test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { unstable_readConfig } from "wrangler";
import { INTERNAL_DOOR_ORIGIN, routeAppDoor } from "./app-door.ts";
import type { PortalBindings } from "./client-portal/router.ts";
import type { InquiryBindings } from "./marketing/inquiries/page.ts";

const DOOR_HEADER = "x-doctorcre-door";
const DOOR_KEY = "made-up-placed-door-key-0123456789abcdef";
const PARTNER_ORIGIN = "https://app.example.test";
const PORTAL_ORIGIN = "https://portal.example.test";
const INQUIRY_ORIGIN = "https://go.example.test";
const PUBLIC_ORIGIN = "https://doctorcre-engine.example.workers.dev";

const workerEntrypointStub =
	"data:text/javascript,export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }";

type EntryModule = typeof import("./worker-entry.ts");
type TestEnv = PortalBindings &
	InquiryBindings & {
		CF_VERSION_METADATA: { id: string; tag?: string };
		APP_DOOR_KEY?: string;
	};
type FetchContext = NonNullable<Parameters<EntryModule["default"]["fetch"]>[2]>;

const ctx: FetchContext = {
	waitUntil() {},
	passThroughOnException() {},
	props: {},
};

function makeEnv(overrides: Partial<TestEnv> = {}): TestEnv {
	return {
		CF_VERSION_METADATA: { id: "made-up-version-id" },
		APP_DOOR_KEY: DOOR_KEY,
		PARTNER_APP_ORIGIN: PARTNER_ORIGIN,
		CLIENT_PORTAL_ORIGIN: PORTAL_ORIGIN,
		MARKETING_INQUIRY_ORIGIN: INQUIRY_ORIGIN,
		CLIENT_PORTAL_DATABASE: { connectionString: "unused" },
		PORTAL_TURNSTILE_SITE_KEY: "made-up-portal-site-key",
		PORTAL_TURNSTILE_SECRET: "made-up-portal-secret",
		PORTAL_SESSION_SECRET: "made-up-portal-session-secret-0123456789",
		PORTAL_SIGN_IN_LIMIT: { limit: async () => ({ success: true }) },
		PORTAL_MAIL: { send: async () => ({ messageId: "made-up-message-id" }) },
		INQUIRY_TURNSTILE_SITE_KEY: "made-up-inquiry-site-key",
		INQUIRY_TURNSTILE_SECRET: "made-up-inquiry-secret",
		INQUIRY_FORM_SECRET: "made-up-inquiry-form-secret",
		INQUIRY_SUBMIT_LIMIT: { limit: async () => ({ success: true }) },
		...overrides,
	};
}

async function loadEntry(
	t: TestContext,
	query: string,
	overrides?: Map<string, string>,
): Promise<EntryModule> {
	const entry = new URL(`./worker-entry.ts${query}`, import.meta.url);
	const hooks = registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier === "cloudflare:workers")
				return { url: workerEntrypointStub, shortCircuit: true };
			const stub =
				context.parentURL === entry.href
					? overrides?.get(specifier)
					: undefined;
			if (stub) return { url: stub, shortCircuit: true };
			return nextResolve(specifier, context);
		},
	});
	t.after(() => hooks.deregister());
	return import(entry.href);
}

test("requests without x-doctorcre-door stay on the public router", async (t) => {
	const { default: entry } = await loadEntry(t, "?public");
	const env = makeEnv();

	const whoami = await entry.fetch(
		new Request(`${PUBLIC_ORIGIN}/api/engine/whoami`),
		env,
		ctx,
	);
	assert.equal(whoami.status, 401);
	assert.deepEqual(await whoami.json(), {
		error: "unauthorized",
		state: "sign_in_required",
	});

	for (const url of [
		`${PUBLIC_ORIGIN}/auth/login`,
		`${PUBLIC_ORIGIN}/auth/session`,
		`${PUBLIC_ORIGIN}/sign-in`,
		`${PARTNER_ORIGIN}/auth/login`,
		`${PARTNER_ORIGIN}/auth/session`,
		`${PORTAL_ORIGIN}/sign-in`,
		`${INQUIRY_ORIGIN}/privacy`,
	]) {
		const res = await entry.fetch(new Request(url), env, ctx);
		assert.deepEqual(
			[res.status, await res.text()],
			[404, '{"error":"not_found"}'],
			url,
		);
	}

	const health = await entry.fetch(
		new Request(`${PUBLIC_ORIGIN}/health`),
		env,
		ctx,
	);
	assert.equal(health.status, 200);
	assert.deepEqual(await health.json(), {
		ok: true,
		version: "made-up-version-id",
	});
});

test("valid key rejects workers.dev and unknown origins with 404 without falling through", async (t) => {
	const { default: entry } = await loadEntry(t, "?unknown-origin");
	const env = makeEnv();

	for (const url of [
		`${PUBLIC_ORIGIN}/api/engine/whoami`,
		`${PUBLIC_ORIGIN}/health`,
		"https://unknown.example.test/auth/session",
		`${PARTNER_ORIGIN}:8443/auth/session`,
		"http://app.example.test/auth/session",
	]) {
		const res = await entry.fetch(
			new Request(url, { headers: { [DOOR_HEADER]: DOOR_KEY } }),
			env,
			ctx,
		);
		assert.deepEqual([res.status, await res.text()], [404, "Not found"], url);
	}
});

test("valid key dispatches each configured origin to its matching router", async (t) => {
	t.mock.method(console, "warn", () => {});
	const { default: entry } = await loadEntry(t, "?dispatch");
	const env = makeEnv();

	const login = await entry.fetch(
		new Request(`${PARTNER_ORIGIN}/auth/login`, {
			headers: { [DOOR_HEADER]: DOOR_KEY },
		}),
		env,
		ctx,
	);
	assert.equal(login.status, 503);
	assert.deepEqual(await login.json(), { error: "sign_in_unavailable" });
	assert.equal(login.headers.get("Cache-Control"), "no-store");

	const session = await entry.fetch(
		new Request(`${PARTNER_ORIGIN}/auth/session`, {
			headers: { [DOOR_HEADER]: DOOR_KEY },
		}),
		env,
		ctx,
	);
	assert.equal(session.status, 503);
	const sessionBody: unknown = await session.json();
	assert.ok(typeof sessionBody === "object" && sessionBody !== null);
	assert.deepEqual(Object.keys(sessionBody).sort(), [
		"correlation_id",
		"error",
	]);

	const live = await entry.fetch(
		new Request(`${PARTNER_ORIGIN}/api/engine/live`, {
			headers: {
				[DOOR_HEADER]: DOOR_KEY,
				Origin: PARTNER_ORIGIN,
				Upgrade: "websocket",
				Connection: "Upgrade",
				"Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
				"Sec-WebSocket-Version": "13",
			},
		}),
		env,
		ctx,
	);
	assert.equal(live.status, 503);

	const portal = await entry.fetch(
		new Request(`${PORTAL_ORIGIN}/sign-in`, {
			headers: { [DOOR_HEADER]: DOOR_KEY },
		}),
		env,
		ctx,
	);
	assert.equal(portal.status, 200);
	assert.equal(portal.headers.get("Referrer-Policy"), "strict-origin");
	const portalBody: unknown = await portal.json();
	assert.equal(
		typeof portalBody === "object" &&
			portalBody !== null &&
			"siteKey" in portalBody &&
			portalBody.siteKey,
		"made-up-portal-site-key",
	);

	const inquiry = await entry.fetch(
		new Request(`${INQUIRY_ORIGIN}/privacy`, {
			headers: { [DOOR_HEADER]: DOOR_KEY },
		}),
		env,
		ctx,
	);
	assert.equal(inquiry.status, 200);
	assert.match(inquiry.headers.get("Content-Type") ?? "", /^text\/html\b/);
	assert.equal(inquiry.headers.get("Referrer-Policy"), "no-referrer");
});

test("door key, origin matching, header stripping, and streaming/upgrade preservation", async (t) => {
	const spyStub = `data:text/javascript,${encodeURIComponent(`
		export const calls = [];
		const record = (name) => async (req) => {
			calls.push({
				name,
				url: req.url,
				method: req.method,
				hasDoor: req.headers.has("x-doctorcre-door"),
				upgrade: req.headers.get("upgrade"),
				connection: req.headers.get("connection"),
				wsKey: req.headers.get("sec-websocket-key"),
				wsVersion: req.headers.get("sec-websocket-version"),
				body: req.body ? await req.text() : null,
			});
			return new Response(name, { status: 200 });
		};
		export const partnerApp = { fetch: record("partner") };
		export const partnerPortal = { fetch: record("partnerPortal") };
		export const routePortal = record("portal");
		export const routeInquiry = record("inquiry");
		export const recordWorkerStart = () => {};
		export class ClientPortal {}
		export class MarketingInquiry {}
		export default {
			fetch: record("public"),
			request: () => new Response("public"),
		};
	`)}`;
	const overrides = new Map([
		["./worker.ts", spyStub],
		["./client-portal/entrypoint.ts", spyStub],
		["./client-portal/router.ts", spyStub],
		["./marketing/inquiries/entrypoint.ts", spyStub],
		["./marketing/inquiries/router.ts", spyStub],
	]);
	const {
		calls,
	}: {
		calls: Array<{
			name: string;
			url: string;
			method: string;
			hasDoor: boolean;
			upgrade: string | null;
			connection: string | null;
			wsKey: string | null;
			wsVersion: string | null;
			body: string | null;
		}>;
	} = await import(spyStub);
	const { default: entry } = await loadEntry(t, "?spy", overrides);

	const envWithoutKey = makeEnv();
	delete envWithoutKey.APP_DOOR_KEY;
	const badCases: Array<[string, TestEnv, string]> = [
		["wrong key same length", makeEnv(), "x".repeat(DOOR_KEY.length)],
		["wrong key different length", makeEnv(), "short"],
		["empty header", makeEnv(), ""],
		["unset APP_DOOR_KEY", envWithoutKey, DOOR_KEY],
		["empty APP_DOOR_KEY", makeEnv({ APP_DOOR_KEY: "" }), DOOR_KEY],
		["blank APP_DOOR_KEY", makeEnv({ APP_DOOR_KEY: "   " }), DOOR_KEY],
	];

	for (const [label, env, headerValue] of badCases) {
		calls.length = 0;
		const res = await entry.fetch(
			new Request(`${PARTNER_ORIGIN}/health`, {
				headers: { [DOOR_HEADER]: headerValue },
			}),
			env,
			ctx,
		);
		assert.deepEqual([res.status, await res.text()], [404, "Not found"], label);
		assert.deepEqual(calls, [], label);
	}

	for (const [label, env, url] of [
		[
			"blank partner origin",
			makeEnv({ PARTNER_APP_ORIGIN: "   " }),
			`${PARTNER_ORIGIN}/api/engine/whoami`,
		],
		[
			"empty portal origin",
			makeEnv({ CLIENT_PORTAL_ORIGIN: "" }),
			`${PORTAL_ORIGIN}/sign-in`,
		],
		[
			"blank inquiry origin",
			makeEnv({ MARKETING_INQUIRY_ORIGIN: "  " }),
			`${INQUIRY_ORIGIN}/privacy`,
		],
	] as const) {
		calls.length = 0;
		const res = await entry.fetch(
			new Request(url, { headers: { [DOOR_HEADER]: DOOR_KEY } }),
			env,
			ctx,
		);
		assert.equal(res.status, 404, label);
		assert.deepEqual(calls, [], label);
	}

	for (const [url, method, expectedName] of [
		[`${PARTNER_ORIGIN}/check`, "GET", "partner"],
		[`${PARTNER_ORIGIN}/auth/signout`, "POST", "partnerPortal"],
		[
			`${PARTNER_ORIGIN}/api/engine/deals/00000000-0000-4000-8000-000000000001/client-portal/sharing/summary`,
			"GET",
			"partnerPortal",
		],
		[`${PORTAL_ORIGIN}/check`, "GET", "portal"],
		[`${INQUIRY_ORIGIN}/check`, "GET", "inquiry"],
	] as const) {
		calls.length = 0;
		const res = await entry.fetch(
			new Request(url, {
				method,
				headers: { "X-DoctorCRE-Door": DOOR_KEY },
			}),
			makeEnv(),
			ctx,
		);
		assert.deepEqual([res.status, await res.text()], [200, expectedName], url);
		assert.equal(calls.length, 1, url);
		assert.equal(calls[0]?.name, expectedName, url);
		assert.equal(calls[0]?.hasDoor, false, url);
	}

	calls.length = 0;
	const stream = new ReadableStream({
		start(controller) {
			controller.enqueue(new TextEncoder().encode('{"hello":"world"}'));
			controller.close();
		},
	});
	const streamInit: RequestInit & { duplex: "half" } = {
		method: "POST",
		headers: {
			[DOOR_HEADER]: DOOR_KEY,
			"Content-Type": "application/json",
		},
		body: stream,
		duplex: "half",
	};
	const postRes = await entry.fetch(
		new Request(`${PARTNER_ORIGIN}/api/engine/test`, streamInit),
		makeEnv(),
		ctx,
	);
	assert.equal(postRes.status, 200);
	assert.equal(calls.length, 1);
	assert.equal(calls[0]?.method, "POST");
	assert.equal(calls[0]?.hasDoor, false);
	assert.equal(calls[0]?.body, '{"hello":"world"}');

	calls.length = 0;
	const wsRes = await entry.fetch(
		new Request(`${PARTNER_ORIGIN}/api/engine/live`, {
			headers: {
				[DOOR_HEADER]: DOOR_KEY,
				Upgrade: "websocket",
				Connection: "Upgrade",
				"Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
				"Sec-WebSocket-Version": "13",
			},
		}),
		makeEnv(),
		ctx,
	);
	assert.equal(wsRes.status, 200);
	assert.equal(calls.length, 1);
	assert.equal(calls[0]?.hasDoor, false);
	assert.equal(calls[0]?.upgrade, "websocket");
	assert.equal(calls[0]?.connection, "Upgrade");
	assert.equal(calls[0]?.wsKey, "dGhlIHNhbXBsZSBub25jZQ==");
	assert.equal(calls[0]?.wsVersion, "13");
});

test("routeAppDoor rejects undefined env and unset origins without calling any router", async () => {
	let routerCalls = 0;
	const routers = {
		partner: () => {
			routerCalls++;
			return new Response("partner");
		},
		portal: () => {
			routerCalls++;
			return new Response("portal");
		},
		inquiry: () => {
			routerCalls++;
			return new Response("inquiry");
		},
		internal: () => {
			routerCalls++;
			return new Response("internal");
		},
	};
	for (const env of [undefined, { APP_DOOR_KEY: DOOR_KEY }]) {
		const res = await routeAppDoor(
			new Request(`${PARTNER_ORIGIN}/check`, {
				headers: { [DOOR_HEADER]: DOOR_KEY },
			}),
			env,
			routers,
		);
		assert.ok(res instanceof Response);
		assert.equal(res.status, 404);
	}
	assert.equal(routerCalls, 0);
});

test("INTERNAL_DOOR_ORIGIN rejects missing, empty, or wrong door auth with 404 and never falls through", async (t) => {
	const { default: entry } = await loadEntry(t, "?internal-auth");
	const envWithoutKey = makeEnv();
	delete envWithoutKey.APP_DOOR_KEY;

	const cases: Array<[string, TestEnv, string, HeadersInit]> = [
		[
			"no door header on /health",
			makeEnv(),
			`${INTERNAL_DOOR_ORIGIN}/health`,
			{},
		],
		[
			"no door header on internal route",
			makeEnv(),
			`${INTERNAL_DOOR_ORIGIN}/_internal/scheduled`,
			{},
		],
		[
			"wrong key on /health",
			makeEnv(),
			`${INTERNAL_DOOR_ORIGIN}/health`,
			{ [DOOR_HEADER]: "x".repeat(DOOR_KEY.length) },
		],
		[
			"empty door header",
			makeEnv(),
			`${INTERNAL_DOOR_ORIGIN}/_internal/scheduled`,
			{ [DOOR_HEADER]: "" },
		],
		[
			"unset APP_DOOR_KEY",
			envWithoutKey,
			`${INTERNAL_DOOR_ORIGIN}/_internal/scheduled`,
			{ [DOOR_HEADER]: DOOR_KEY },
		],
		[
			"blank APP_DOOR_KEY",
			makeEnv({ APP_DOOR_KEY: "   " }),
			`${INTERNAL_DOOR_ORIGIN}/_internal/scheduled`,
			{ [DOOR_HEADER]: DOOR_KEY },
		],
		[
			"wrong scheme on internal host",
			makeEnv(),
			`${INTERNAL_DOOR_ORIGIN.replace("https://", "http://")}/_internal/scheduled`,
			{ [DOOR_HEADER]: DOOR_KEY },
		],
		[
			"non-default port on internal host",
			makeEnv(),
			`${INTERNAL_DOOR_ORIGIN}:8443/_internal/scheduled`,
			{ [DOOR_HEADER]: DOOR_KEY },
		],
	];

	for (const [label, env, url, headers] of cases) {
		const res = await entry.fetch(
			new Request(url, { method: "POST", headers, body: "{}" }),
			env,
			ctx,
		);
		assert.deepEqual([res.status, await res.text()], [404, "Not found"], label);
	}

	let seenHasDoor: boolean | undefined;
	const dispatched = await routeAppDoor(
		new Request(`${INTERNAL_DOOR_ORIGIN}/_internal/scheduled`, {
			method: "POST",
			headers: { [DOOR_HEADER]: DOOR_KEY },
			body: "{}",
		}),
		makeEnv(),
		{
			partner: () => new Response("partner"),
			portal: () => new Response("portal"),
			inquiry: () => new Response("inquiry"),
			internal: (req) => {
				seenHasDoor = req.headers.has(DOOR_HEADER);
				return new Response("internal", { status: 200 });
			},
		},
	);
	assert.ok(dispatched instanceof Response);
	assert.equal(dispatched.status, 200);
	assert.equal(await dispatched.text(), "internal");
	assert.equal(seenHasDoor, false);
});

test("/api/engine/doc/link/claim reaches public without header and partner with valid key", async (t) => {
	t.mock.method(console, "warn", () => {});
	const { default: entry } = await loadEntry(t, "?doc-link-claim");
	const env = makeEnv();

	const publicRes = await entry.fetch(
		new Request(`${PUBLIC_ORIGIN}/api/engine/doc/link/claim`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "{}",
		}),
		env,
		ctx,
	);
	assert.equal(publicRes.status, 401);
	assert.deepEqual(await publicRes.json(), { error: "unauthorized" });

	const oversizedBody = JSON.stringify("a".repeat(524_289));
	const publicOversized = await entry.fetch(
		new Request(`${PUBLIC_ORIGIN}/api/engine/doc/link/claim`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: oversizedBody,
		}),
		env,
		ctx,
	);
	assert.equal(publicOversized.status, 413);

	const partnerRes = await entry.fetch(
		new Request(`${PARTNER_ORIGIN}/api/engine/doc/link/claim`, {
			method: "POST",
			headers: {
				[DOOR_HEADER]: DOOR_KEY,
				"Content-Type": "application/json",
			},
			body: oversizedBody,
		}),
		env,
		ctx,
	);
	assert.equal(partnerRes.status, 503);
	const partnerBody: unknown = await partnerRes.json();
	assert.ok(typeof partnerBody === "object" && partnerBody !== null);
	assert.deepEqual(Object.keys(partnerBody).sort(), [
		"correlation_id",
		"error",
	]);
});

test("PartnerApp named entrypoint remains exported and working", async (t) => {
	const {
		PartnerApp,
		ClientPortal,
		MarketingInquiry,
		LiveChannel,
		default: entry,
	} = await loadEntry(t, "?compat");
	assert.equal(typeof PartnerApp, "function");
	assert.equal(typeof ClientPortal, "function");
	assert.equal(typeof MarketingInquiry, "function");
	assert.equal(typeof LiveChannel, "function");
	assert.equal(typeof entry.scheduled, "function");

	const instance: unknown = Reflect.construct(PartnerApp, [ctx, makeEnv()]);
	assert.ok(instance instanceof PartnerApp);
	const login = await instance.fetch(
		new Request(`${PARTNER_ORIGIN}/auth/login`),
	);
	assert.equal(login.status, 503);
	assert.deepEqual(await login.json(), { error: "sign_in_unavailable" });
});

test("Engine and App Wrangler configs require APP_DOOR_KEY in production and staging", () => {
	const configs = [
		["Engine", fileURLToPath(new URL("../wrangler.jsonc", import.meta.url))],
		["App", fileURLToPath(new URL("../app/wrangler.jsonc", import.meta.url))],
	] as const;

	for (const [worker, config] of configs) {
		for (const env of ["", "staging"] as const) {
			const loaded = unstable_readConfig(env ? { config, env } : { config }, {
				hideWarnings: true,
			});
			const required = loaded.secrets?.required ?? [];
			const release = env || "production";
			assert.ok(
				required.includes("APP_DOOR_KEY"),
				`${worker} ${release} must declare APP_DOOR_KEY in secrets.required`,
			);
		}
	}
});

test("Engine Wrangler config binds PLACED_ENGINE to the default entrypoint in production and staging", () => {
	const config = fileURLToPath(new URL("../wrangler.jsonc", import.meta.url));
	for (const [env, expectedService] of [
		["", "doctorcre-engine"],
		["staging", "doctorcre-engine-staging"],
	] as const) {
		const loaded = unstable_readConfig(env ? { config, env } : { config }, {
			hideWarnings: true,
		});
		const binding = loaded.services?.find(
			(service) => service.binding === "PLACED_ENGINE",
		);
		const release = env || "production";
		assert.ok(binding, `Engine ${release} must bind PLACED_ENGINE`);
		assert.equal(binding.service, expectedService);
		assert.equal(
			binding.entrypoint,
			undefined,
			`Engine ${release} PLACED_ENGINE must target the default entrypoint`,
		);
	}
});
