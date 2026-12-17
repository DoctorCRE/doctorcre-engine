import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { mock } from "node:test";
import { URL } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import pg from "pg";
import {
	type PortalBindings,
	routePortal,
} from "../../engine/client-portal/router.ts";
import { cookieNames } from "../../engine/client-portal/session.ts";
import { memoryBucket } from "../../engine/client-portal/uploads.test-support.ts";
import { failureKind } from "../../engine/failure.ts";
import { readSchema } from "../../engine/test-copy.ts";
import { closeTestPools } from "../../engine/test-pool.ts";
import { partnerApp } from "../../engine/worker.ts";
import { asAdmin, loadNextSection, withSnapshot } from "../test-database.ts";

const appOrigin = "https://app.example.test";
const portalOrigin = "https://client.example.test";
const secret = "perf-fixture-secret-with-32-bytes";
const deal = fixtureId("deal", 2);
const client = fixtureId("party", 2);
const lead = fixtureId("party", 101);
const chat = fixtureId("chat", 1);
const release = fixtureId("release", 1);

const routes = {
	home: {
		today: { path: "/home/today", reads: /\b(next_step|calendar_agenda)\b/ },
		inbox: {
			path: "/home/inbox?view=dashboard&contract=home-inbox.v6",
			reads: /\b(home_update|proposal|next_step)\b/,
		},
	},
	updates: {
		list: { path: "/updates", reads: /\b(home_update|activity|change)\b/ },
		count: {
			path: "/updates/count",
			reads: /\b(home_update|activity|change)\b/,
		},
	},
	deals: {
		list: {
			path: "/deals",
			reads: /\b(deal|deal_phase_change)\b/,
			verify: (body: Buffer) => {
				const { deals }: { deals: { timeline: Plan | null }[] } = JSON.parse(
					body.toString(),
				);
				assert(
					deals.length > 0 &&
						deals.every(({ timeline }) => hasWorkflowPlan(timeline)),
					"Expected approved workflow to-dos on every deals.list row",
				);
			},
		},
		home: {
			path: "/deals/home-context",
			reads: /\b(deal|next_step|activity)\b/,
		},
		detail: {
			path: `/deals/${deal}`,
			reads: /\b(deal|activity|next_step)\b/,
			verify: (body: Buffer) => {
				const { plan }: { plan: Plan } = JSON.parse(body.toString());
				assert(
					hasWorkflowPlan(plan),
					"Expected approved workflow to-dos in deals.detail",
				);
			},
		},
	},
	clients: {
		list: { path: "/clients", reads: /\b(client|party_role)\b/ },
		detail: { path: `/clients/${client}`, reads: /\b(client|party_role)\b/ },
	},
	leads: {
		list: { path: "/leads", reads: /\b(party|party_role)\b/ },
		detail: { path: `/leads/${lead}`, reads: /\b(party|party_role)\b/ },
	},
	vendors: {
		list: { path: "/vendors", reads: /\b(party_role|vendor_vertical)\b/ },
		summary: { path: "/vendors/summary", reads: /\b(party_role|role)\b/ },
	},
	calendar: {
		meetings: {
			path: "/calendar/meetings?from=2026-01-19&to=2026-02-01",
			reads:
				/\b(activity|calendar_agenda|calendar_occurrence|tour_plan|party_email)\b/,
		},
		"critical-dates": {
			path: "/calendar/critical-dates",
			reads: /\bcritical_date\b/,
		},
	},
	doc: {
		conversations: {
			path: "/doc/conversations",
			reads: /\bdoc_conversation\b/,
		},
		conversation: {
			path: `/doc/conversations/${chat}`,
			reads: /\b(doc_conversation|doc_turn)\b/,
		},
	},
	portal: {
		home: {
			path: `/deals/${deal}`,
			reads:
				/\bportal_(deals|deal_summaries|next_steps|critical_dates|unread)\b/,
		},
		documents: {
			path: `/deals/${deal}/documents`,
			reads: /\bportal_(requests|uploads|documents)\b/,
		},
		file: { path: `/files/${release}`, reads: /\bportal_files\b/ },
	},
};

type Group = keyof typeof routes;
type Route = { path: string; reads: RegExp; verify?: (body: Buffer) => void };
type Plan = { workflow?: { state: string }; rows: { kind: string }[] };
type Login = "auth" | "read" | "writer" | "portal";
type Logins = Map<string, Login>;

function hasWorkflowPlan(plan: Plan | null | undefined) {
	return (
		plan?.workflow?.state === "current" &&
		plan.rows.some(({ kind }) => kind === "todo")
	);
}

function isGroup(value: string): value is Group {
	return Object.hasOwn(routes, value);
}

function fixtureId(kind: string, n: number) {
	const hash = createHash("md5").update(`${kind}:${n}`).digest("hex");
	return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20)}`;
}

function binding(url: string, user: string) {
	const login = new URL(url);
	login.username = user;
	login.password = "";
	return { connectionString: login.href };
}

async function seed(url: string) {
	const db = new pg.Client({
		connectionString: url,
		options: "-c TimeZone=UTC",
	});
	await db.connect();
	try {
		const {
			rows: [version],
		} = await db.query<{ version: string; jit: boolean }>(
			"select current_setting('server_version_num') as version, pg_jit_available() as jit",
		);
		assert(
			version && Math.floor(Number(version.version) / 10000) === 18,
			"Expected PostgreSQL 18",
		);
		assert(version.jit, "Expected a PostgreSQL build with JIT support");
		await db.query(await readSchema("partner-auth.sql"));
		await db.query(await readSchema("enforce-workflow-proposal-key.sql"));
		await db.query(
			await readFile(new URL("engine-fixture.sql", import.meta.url), "utf8"),
		);
	} finally {
		await db.end();
	}
}

type Query = { text: string; values: unknown[] };

function queryParts(args: unknown[]): Query | undefined {
	const [input, positional] = args;
	if (typeof input === "string") {
		if (positional === undefined || Array.isArray(positional)) {
			return { text: input, values: positional ?? [] };
		}
	}
	if (
		input &&
		typeof input === "object" &&
		"text" in input &&
		typeof input.text === "string"
	) {
		const values = "values" in input ? input.values : undefined;
		if (args.length === 1 && (values === undefined || Array.isArray(values))) {
			return { text: input.text, values: values ?? [] };
		}
	}
}

const explainFields = [
	"Plan",
	"JIT",
	"Functions",
	"Plans",
	"Parent Relationship",
	"Actual Loops",
	"Shared Hit Blocks",
	"Shared Read Blocks",
];

type ExplainQuery = (
	this: pg.Client,
	config: pg.QueryConfig,
) => Promise<pg.QueryResult<{ "QUERY PLAN": unknown }>>;

async function explain(read: Query, db: pg.Client, query: ExplainQuery) {
	const {
		rows: [row],
	} = await query.call(db, {
		text: `EXPLAIN (ANALYZE, BUFFERS, SETTINGS, TIMING OFF, FORMAT JSON) ${read.text}`,
		values: read.values,
	});
	const plan: unknown = row?.["QUERY PLAN"];
	assert(Array.isArray(plan) && plan.length === 1, "Unexpected EXPLAIN result");
	return {
		...JSON.parse(JSON.stringify(plan[0], explainFields)),
		fingerprint: createHash("sha256").update(read.text).digest("hex"),
	};
}

async function trace(
	route: Route,
	loginNames: Logins,
	portal: boolean,
	request: (observeR2: () => void) => Response | Promise<Response>,
) {
	const query = pg.Client.prototype.query;
	const callsByLogin = { auth: 0, read: 0, writer: 0, portal: 0 };
	const plans: unknown[] = [];
	const transactions = new Set<pg.Client>();
	let identityReads = 0;
	let r2InsideTransaction = 0;
	let r2Calls = 0;
	let explainFailed = false;
	const patch = mock.method(
		pg.Client.prototype,
		"query",
		function (this: pg.Client, ...args: unknown[]) {
			const login = this.user ? loginNames.get(this.user) : undefined;
			if (!login) return Reflect.apply(query, this, args);
			callsByLogin[login]++;
			const statement = queryParts(args);
			const text = statement?.text.trim() ?? "";
			if (/^(begin|start transaction)\b/i.test(text)) transactions.add(this);
			const result = Reflect.apply(query, this, args);
			if (/^(commit|rollback)\b/i.test(text)) {
				return Promise.resolve(result).finally(() => transactions.delete(this));
			}
			if (login === "portal" && text.includes('from "portal_identity"'))
				identityReads++;
			// Reuse the live transaction, including role, search path and session settings.
			if (
				login === "auth" ||
				!statement ||
				!transactions.has(this) ||
				!(/^(select|with)\b/i.test(text) && route.reads.test(text)) ||
				/\b(insert into|update\s+["\w]|delete from|for (?:no key )?update)\b/i.test(
					text,
				)
			)
				return result;

			return Promise.resolve(result).then(async (rows) => {
				try {
					plans.push(await explain(statement, this, query));
				} catch {
					explainFailed = true;
				}
				return rows;
			});
		},
	);
	try {
		const response = await request(() => {
			r2Calls++;
			r2InsideTransaction += Number(transactions.size > 0);
		});
		assert(!explainFailed, "EXPLAIN failed in the route transaction");
		const bytes = Buffer.from(await response.arrayBuffer());
		if (response.ok) route.verify?.(bytes);
		return {
			status: response.status,
			driverCalls: Object.values(callsByLogin).reduce(
				(total, value) => total + value,
				0,
			),
			callsByLogin,
			rawBytes: bytes.length,
			gzipBytes: gzipSync(bytes, { level: 9 }).length,
			plans,
			...(portal && { identityReads, r2Calls, r2InsideTransaction }),
		};
	} finally {
		patch.mock.restore();
	}
}

async function measure(url: string, groups: Group[], loginNames: Logins) {
	const auth = [...loginNames].find(([, login]) => login === "auth")?.[0];
	const reader = [...loginNames].find(([, login]) => login === "read")?.[0];
	const writer = [...loginNames].find(([, login]) => login === "writer")?.[0];
	assert(auth && reader && writer);
	const partnerEnv = {
		PARTNER_AUTH_DATABASE: binding(url, auth),
		DATABASE: binding(url, reader),
		DATABASE_WRITER: binding(url, writer),
		PARTNER_AUTH_SECRET: secret,
		PARTNER_APP_ORIGIN: appOrigin,
		DEALS_READ_SCHEMA: "next",
		DIRECTORY_READ_SCHEMA: "next",
		HOME_INBOX_READ_SCHEMA: "next",
		LEADS_READ_SCHEMA: "next",
	};
	const signature = createHmac("sha256", secret)
		.update("fixture-token")
		.digest("base64");
	const headers = {
		Cookie: `__Host-doctorcre_session=${encodeURIComponent(`fixture-token.${signature}`)}`,
	};
	const { bucket } = memoryBucket();
	await bucket.put(
		"fixture/site-plan.pdf",
		new TextEncoder().encode("sample pdf"),
		{
			httpMetadata: { contentType: "application/pdf" },
		},
	);
	const portalEnv = {
		CLIENT_PORTAL_DATABASE: binding(url, "engine_client_portal"),
		CLIENT_PORTAL_ORIGIN: portalOrigin,
		PARTNER_APP_ORIGIN: appOrigin,
		PORTAL_SESSION_SECRET: secret,
		PORTAL_TURNSTILE_SITE_KEY: "fixture-site",
		PORTAL_TURNSTILE_SECRET: "fixture-secret",
		PORTAL_SIGN_IN_LIMIT: {
			limit: async () => {
				throw new Error("Unexpected sign-in");
			},
		},
		PORTAL_MAIL: {
			send: async () => {
				throw new Error("Unexpected email");
			},
		},
	} satisfies PortalBindings;
	const report: Record<
		string,
		Record<string, Awaited<ReturnType<typeof trace>>>
	> = {};
	for (const group of groups) {
		const results: Record<string, Awaited<ReturnType<typeof trace>>> = {};
		for (const [name, route] of Object.entries(routes[group])) {
			const portal = group === "portal";
			results[name] = await trace(route, loginNames, portal, (observeR2) => {
				if (!portal)
					return partnerApp.request(
						`${appOrigin}/api/engine${route.path}`,
						{ headers },
						partnerEnv,
					);
				const request = new Request(`${portalOrigin}${route.path}`, {
					headers: { Cookie: `${cookieNames.client}=${"a".repeat(43)}` },
				});
				const wrapped = new Proxy(bucket, {
					get(target, property: keyof R2Bucket) {
						return (...args: unknown[]) => {
							observeR2();
							return Reflect.apply(target[property], target, args);
						};
					},
				});
				return routePortal(
					request,
					{ ...portalEnv, DEAL_DOCUMENTS: wrapped },
					() => {},
				);
			});
		}
		report[group] = results;
	}
	return report;
}

async function main() {
	const { values } = parseArgs({ options: { groups: { type: "string" } } });
	const groups = values.groups?.split(",") ?? Object.keys(routes);
	assert(groups.every(isGroup), "Unknown Engine performance group");
	await withSnapshot(async (url, name) => {
		const reader = `perf_${name.slice(-32)}_read`;
		const writer = `perf_${name.slice(-32)}_writer`;
		const auth = `perf_${name.slice(-32)}_auth`;
		const logins: Logins = new Map([
			[reader, "read"],
			[writer, "writer"],
			[auth, "auth"],
			["engine_client_portal", "portal"],
		]);
		try {
			await loadNextSection(url);
			await asAdmin(
				`create role ${reader} login in role engine_reader;
				create role ${writer} login in role engine;
				create role ${auth} login in role engine_partner_auth;
				alter database "${name}" set jit = on;
				alter role ${reader} in database "${name}" set jit_above_cost = 0;
				alter role ${reader} in database "${name}" set jit_inline_above_cost = -1;
				alter role ${reader} in database "${name}" set jit_optimize_above_cost = -1`,
			);
			await seed(url);
			process.stdout.write(
				`${JSON.stringify(await measure(url, groups, logins))}\n`,
			);
		} finally {
			await closeTestPools(name);
			await asAdmin(`drop role if exists ${reader}, ${writer}, ${auth}`);
		}
	});
}

await main().catch((error: unknown) => {
	console.error(
		"Engine performance adapter failed:",
		error instanceof assert.AssertionError ? error.message : failureKind(error),
	);
	process.exitCode = 2;
});
