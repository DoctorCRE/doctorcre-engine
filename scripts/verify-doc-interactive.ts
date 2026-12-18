import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
	copyFile,
	mkdir,
	mkdtemp,
	mkdtempDisposable,
	readFile,
	writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";

import type { Client } from "pg";
import type { DocTurnClaim } from "../engine/doc-queue.ts";
import { UUID } from "../engine/uuid.ts";

// The engine type check runs without App packages, so it reads Playwright
// through a declaration and never compiles the App launcher itself.
type ProofBrowser = typeof import("../app/scripts/proof-browser-launch.d.ts");
const proofBrowser = "../app/scripts/proof-browser.ts";
type Browser = Awaited<ReturnType<ProofBrowser["chromium"]["launch"]>>;
type BrowserContext = Awaited<ReturnType<Browser["newContext"]>>;
type Page = Awaited<ReturnType<BrowserContext["newPage"]>>;

type Stage = "wake" | "claim" | "started" | "answered" | "other";
type TransportEvent = {
	stage: Stage;
	status: number | "received";
	turnId?: string;
	claimId?: string;
	live?: boolean;
};

export function observeLink(send: typeof fetch) {
	const events: TransportEvent[] = [];
	const ready = Promise.withResolvers<void>();
	const finished = Promise.withResolvers<void>();
	const fetch: typeof globalThis.fetch = async (url, init) => {
		const request = new Request(url, init);
		const path = new URL(request.url).pathname;
		const wake = events.findLast((event) => event.stage === "wake");
		const body = path.endsWith("/result")
			? await request.clone().json<{ kind: string; claim_id: string }>()
			: null;
		const response = await send(request);
		const { status } = response;
		if (path.endsWith("/claim")) {
			if (status === 200) {
				const { claim_id, turn } = await response.clone().json<DocTurnClaim>();
				events.push({
					stage: "claim",
					status,
					turnId: turn.id,
					claimId: claim_id,
					live: wake?.turnId === turn.id,
				});
			} else {
				events.push({ stage: "claim", status });
				ready.resolve();
			}
		}
		if (body) {
			const stage =
				body.kind === "started" || body.kind === "answered"
					? body.kind
					: "other";
			events.push({ stage, status, claimId: body.claim_id });
			if (stage !== "started" || status !== 204) finished.resolve();
		}
		return response;
	};
	return {
		events,
		fetch,
		ready: ready.promise,
		finished: finished.promise,
		notice(frame: { type: string; topic?: string; id?: string }) {
			if (frame.type === "notice" && frame.topic === "doc_work" && frame.id)
				events.push({ stage: "wake", status: "received", turnId: frame.id });
		},
		verify(turnId: string) {
			assert.ok(!events.some((e) => e.status === 401), "authorization failed");
			const claim = events.find(
				(e) => e.stage === "claim" && e.turnId === turnId,
			);
			assert.ok(
				events.some((e) => e.stage === "wake" && e.turnId === turnId),
				"live wake missing",
			);
			assert.ok(claim?.claimId, "claim missing");
			assert.ok(claim.live, "live wake arrived after claim");
			const [first, last] = events.filter(
				(e) => e.claimId === claim.claimId && e.stage !== "claim",
			);
			assert.ok(
				first?.stage === "started" && first.status === 204,
				"first result missing",
			);
			assert.ok(
				last?.stage === "answered" && last.status === 204,
				"answer missing",
			);
			return { transport: "websocket", claimId: claim.claimId };
		},
	};
}

type Receipt = {
	item_id: string;
	version: number;
	status: string;
	kind: string;
	action: string;
	href: string;
};
export function verifyRevision(
	saved: Receipt,
	reopened: unknown,
	revision: unknown,
	title: string,
) {
	const { item_id, version } = saved;
	assert.match(item_id, UUID);
	assert.deepEqual(saved, {
		item_id,
		version: 1,
		kind: "knowledge_draft",
		action: "save_draft",
		status: "draft",
		href: `/knowledge?item=${item_id}&version=1`,
	});
	assert.deepEqual(reopened, saved);
	assert.partialDeepStrictEqual(revision, {
		item_id,
		version,
		status: "draft",
		title,
	});
}

const prefix = "/api/engine/doc";
const title = "Lead with the decision and the due date";
const answer = {
	kind: "answer",
	text: "Review this procedure before adding it to Knowledge.",
	sources: [],
	proposal: {
		kind: "knowledge_draft",
		knowledge_kind: "procedure",
		revision: {
			title: "Lead with the decision",
			notes: "Put the decision before the supporting details.",
		},
		scopes: [],
		topics: ["doc_behavior"],
		sources: [{ locator: "Synthetic coaching example" }],
	},
};

function command(file: string, ...args: string[]) {
	return execFileSync(file, args, {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "inherit"],
	}).trim();
}

async function serve(
	connectionString: string,
	work: string,
	head: string,
	cleanup: AsyncDisposableStack,
) {
	const wrangler = createRequire(import.meta.resolve("wrangler"));
	const { Miniflare, convertV4MiniflareOptions } = wrangler("miniflare");
	const secret = randomBytes(32).toString("hex");
	const local = new URL(connectionString);
	local.password ||= "trust";
	const options = (origin: string, port: number) =>
		convertV4MiniflareOptions({
			host: "127.0.0.1",
			port,
			https: true,
			workers: [
				{
					name: "app",
					modules: true,
					scriptPath: join(work, "app.js"),
					compatibilityDate: "2026-09-14",
					bindings: { APP_ENV: "fixture", GIT_SHA: head },
					assets: {
						directory: "app/dist/site",
						binding: "ASSETS",
						run_worker_first: true,
						routerConfig: { has_user_worker: true },
					},
					serviceBindings: {
						PARTNER_APP: { name: "engine", entrypoint: "PartnerApp" },
					},
				},
				{
					name: "engine",
					modules: true,
					scriptPath: join(work, "worker-entry.js"),
					compatibilityDate: "2026-11-11",
					compatibilityFlags: ["nodejs_compat"],
					unsafeDirectSockets: [{ host: "127.0.0.1", port: 0 }],
					bindings: {
						PARTNER_APP_ORIGIN: origin,
						PARTNER_AUTH_SECRET: secret,
						CF_VERSION_METADATA: { id: head },
					},
					hyperdrives: {
						DATABASE: local.href,
						DATABASE_WRITER: local.href,
						PARTNER_AUTH_DATABASE: local.href,
					},
					durableObjects: {
						LIVE_CHANNEL: { className: "LiveChannel", useSQLite: true },
					},
					serviceBindings: {
						LIVE_DOOR: { name: "engine", entrypoint: "LiveDoor" },
					},
				},
			],
		});
	const server = new Miniflare(options("", 0));
	cleanup.defer(() => server.dispose());
	// Bind the synthetic sessions to the HTTPS origin that workerd actually allocated.
	const { origin, port }: URL = await server.ready;
	await server.setOptions(options(origin, Number(port)));
	const engine: string = (await server.unsafeGetDirectURL("engine")).origin;
	return { engine, appOrigin: origin, secret, connectionString };
}

async function partner(
	browser: Browser,
	config: Awaited<ReturnType<typeof serve>>,
	slug: "joe" | "dell",
) {
	const { withPartnerAuth, SESSION_COOKIE } = await import(
		"../engine/partner-auth.ts"
	);
	const { token } = await withPartnerAuth(config, async ({ auth }) =>
		(await auth.$context).internalAdapter.createSession(slug),
	);
	const signature = createHmac("sha256", config.secret)
		.update(token)
		.digest("base64");
	const context = await browser.newContext({
		ignoreHTTPSErrors: true,
		baseURL: config.appOrigin,
		viewport: { width: 1440, height: 900 },
	});
	await context.addCookies([
		{
			name: SESSION_COOKIE,
			value: encodeURIComponent(`${token}.${signature}`),
			url: config.appOrigin,
			secure: true,
			httpOnly: true,
		},
	]);
	const session = await context.request.get("/auth/session");
	assert.equal(session.status(), 200, "session");
	const { actor, csrf_token } = await session.json();
	assert.equal(actor.slug, slug);
	const headers = {
		"x-carr-csrf": csrf_token,
		Origin: config.appOrigin,
		"Sec-Fetch-Site": "same-origin",
	};
	return {
		context,
		post: (path: string, data: object) =>
			context.request.post(prefix + path, { headers, data }),
	};
}

async function ask(page: Page, question: string) {
	await page.getByLabel("Question for Doc").fill(question);
	const [response] = await Promise.all([
		page.waitForResponse(/\/doc\/turns\?/),
		page.getByRole("button", { name: "Send", exact: true }).click(),
	]);
	assert.equal(response.status(), 202, "queue");
	const { conversation_id, turn } = await response.json();
	assert.match(conversation_id, UUID);
	assert.match(turn.id, UUID);
	assert.match(turn.idempotency_key, UUID);
	assert.equal(turn.state, "queued");
	assert.equal(
		turn.idempotency_key,
		response.request().postDataJSON().idempotency_key,
	);
	return {
		chat: String(conversation_id),
		turnId: String(turn.id),
		requestId: String(turn.idempotency_key),
	};
}

async function chat(context: BrowserContext, id: string) {
	const response = await context.request.get(
		`${prefix}/conversations/${id}?knowledge_draft=1`,
	);
	assert.equal(response.status(), 200);
	return (await response.json()).turns;
}

async function review(
	page: Page,
	db: Client,
	dell: Awaited<ReturnType<typeof partner>>,
	chatId: string,
	turnId: string,
	out: string,
) {
	const path = `/turns/${turnId}/confirmation`;
	const field = page.getByRole("textbox", { name: "Title", exact: true });
	assert.equal(await field.inputValue(), answer.proposal.revision.title);
	await field.fill(title);
	const read = await dell.context.request.get(
		`${prefix}/conversations/${chatId}?knowledge_draft=1`,
	);
	const write = await dell.post(path, {
		idempotency_key: randomUUID(),
		action: "save_draft",
	});
	assert.equal(read.status(), 404, "private read");
	assert.equal(write.status(), 404, "private confirmation");
	assert.equal(
		(await db.query("select from knowledge_revision limit 1")).rowCount,
		0,
	);
	const [response] = await Promise.all([
		page.waitForResponse(`**${path}`),
		page.getByRole("button", { name: "Save draft for review" }).click(),
	]);
	assert.equal(response.status(), 200, "confirmation");
	const { result } = await response.json();
	await page.goto(`/doc-chats?mode=live&chat=${chatId}`);
	const link = page.getByRole("link", { name: "Open Knowledge revision" });
	await link.waitFor();
	assert.equal(await link.getAttribute("href"), result.href);
	const [turn] = await chat(page.context(), chatId);
	assert.equal(turn.id, turnId);
	assert.equal(turn.state, "answered");
	assert.equal(turn.answer.text, answer.text);
	const saved = await page.request.get(
		`/api/engine/knowledge/${result.item_id}/${result.version}`,
	);
	assert.equal(saved.status(), 200);
	const { revision } = await saved.json();
	verifyRevision(result, turn.confirmation, revision, title);
	await page.screenshot({ path: join(out, "desktop.png") });
	return {
		result,
		confirmationId: response.request().postDataJSON().idempotency_key,
		denied: { read: read.status(), write: write.status() },
	};
}

async function runTurn(
	engine: string,
	credential: string,
	work: string,
	out: string,
	page: Page,
) {
	const { claude, codex, managedSettingsIn, signedInFixture } = await import(
		"../engine/test-doc-link.ts"
	);
	const { connectDocSocket, runDocLink } = await import("./doc-link.ts");
	const cli = join(work, "fake-doc-claude.ts");
	await copyFile(claude, cli);
	await copyFile(codex, join(work, "fake-doc-codex.ts"));
	await writeFile(
		join(work, "user-settings.json"),
		JSON.stringify({ fixtureReply: JSON.stringify(answer) }),
	);
	const binary = await signedInFixture("claude", cli, work);
	await using cleanup = new AsyncDisposableStack();
	const trace = observeLink(fetch);
	const stop = new AbortController();
	const runner = runDocLink(
		{
			engine,
			credential,
			default_backend: "claude",
			backends: [{ backend: "claude", binary }],
		},
		{
			managedSettings: managedSettingsIn(join(work, "managed")),
			managedCodexPolicy: [],
			now: Date.now,
			fetch: trace.fetch,
			async wait() {
				throw new Error("unexpected Link retry");
			},
			live: {
				signal: stop.signal,
				connect(url, headers) {
					const socket = connectDocSocket(url, headers);
					socket.addEventListener("message", (event) => {
						if (typeof event.data === "string" && event.data !== "pong")
							trace.notice(JSON.parse(event.data));
					});
					return socket;
				},
			},
		},
	);

	cleanup.defer(() =>
		writeFile(
			join(out, "transport.json"),
			JSON.stringify(trace.events, null, 2),
		),
	);
	cleanup.defer(async () => {
		stop.abort();
		await runner;
	});
	const waitForLink = (event: Promise<void>) =>
		Promise.race([event, runner, delay(15000, undefined, { ref: false })]);
	await waitForLink(trace.ready);
	assert.equal(
		trace.events.at(-1)?.status,
		204,
		"Link authorization or startup failed",
	);
	await page.goto("/doc-chats?mode=live");
	const queued = await ask(
		page,
		"Propose a Knowledge procedure for writing decision summaries.",
	);
	await waitForLink(trace.finished);
	return { ...queued, ...trace.verify(queued.turnId) };
}

async function interactive(
	db: Client,
	config: Awaited<ReturnType<typeof serve>>,
	work: string,
	out: string,
	cleanup: AsyncDisposableStack,
) {
	const { chromium }: ProofBrowser = await import(proofBrowser);
	const browser = await chromium.launch({
		handleSIGINT: false,
		handleSIGTERM: false,
	});
	cleanup.defer(() => browser.close());
	const joe = await partner(browser, config, "joe");
	const dell = await partner(browser, config, "dell");
	const registration = await joe.post("/link", {});
	assert.equal(registration.status(), 201, "register Link");
	const { credential } = await registration.json();
	const page = await joe.context.newPage();
	page.setDefaultTimeout(15000);
	await joe.context.tracing.start({ screenshots: true });
	cleanup.defer(() =>
		joe.context.tracing.stop({ path: join(out, "trace.zip") }),
	);
	const queued = await runTurn(config.engine, credential, work, out, page);
	const reviewResult = await review(
		page,
		db,
		dell,
		queued.chat,
		queued.turnId,
		out,
	);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.reload();
	await page.getByRole("link", { name: "Open Knowledge revision" }).waitFor();
	await page.screenshot({ path: join(out, "phone.png") });
	const cancelled = await ask(page, "Stop this follow-up.");
	await page.getByRole("button", { name: "Stop", exact: true }).click();
	await page.getByText("Stopped", { exact: true }).waitFor();
	assert.equal(cancelled.chat, queued.chat);
	const rows = await db.query(`
		select t.id, t.idempotency_key, t.state, t.confirmation_key, t.conversation_id, u.slug
		from doc_turn t join app_user u on u.id = t.owner_user_id order by t.position limit 3`);
	assert.deepEqual(rows.rows, [
		{
			slug: "joe",
			conversation_id: queued.chat,
			id: queued.turnId,
			idempotency_key: queued.requestId,
			state: "answered",
			confirmation_key: reviewResult.confirmationId,
		},
		{
			slug: "joe",
			conversation_id: queued.chat,
			id: cancelled.turnId,
			idempotency_key: cancelled.requestId,
			state: "cancelled",
			confirmation_key: null,
		},
	]);
	const revisions = await db.query(
		"select item_id, version, status, title, notes from knowledge_revision limit 2",
	);
	assert.deepEqual(revisions.rows, [
		{
			item_id: reviewResult.result.item_id,
			notes: answer.proposal.revision.notes,
			version: 1,
			status: "draft",
			title,
		},
	]);
	return {
		...queued,
		...reviewResult,
		owner: "joe",
		provider: "claude-stub",
		state: "answered",
		cancelled: { ...cancelled, state: "cancelled" },
		counts: { turns: rows.rowCount, revisions: revisions.rowCount },
	};
}

async function main() {
	// Keep the normal cleanup path active while a child command or browser is running.
	process.on("SIGINT", () => {
		process.exitCode = 130;
	});
	process.on("SIGTERM", () => {
		process.exitCode = 143;
	});
	const { values } = parseArgs({ options: { out: { type: "string" } } });
	const out = values.out
		? resolve(values.out)
		: await mkdtemp(resolve(".scratch."));
	await mkdir(out, { recursive: true });
	console.log(out);
	await using scratch = await mkdtempDisposable(resolve(".scratch."));
	const work = scratch.path;
	process.env.TMPDIR = work;
	process.env.PLAYWRIGHT_SKIP_BROWSER_GC = "1";
	assert.equal(
		process.versions.node.split(".")[0],
		(await readFile(".node-version", "utf8")).trim(),
	);
	const head = command("git", "rev-parse", "HEAD");
	if (!existsSync("node_modules/.bin/wrangler")) command("npm", "ci");
	if (!existsSync("app/node_modules/.bin/playwright"))
		command("npm", "--prefix", "app", "ci");
	command(
		"app/node_modules/.bin/playwright",
		"install",
		"chromium",
		"--only-shell",
	);
	const { loadNextSection, withSnapshot } = await import("./test-database.ts");
	const { Client } = await import("pg");
	const { seedDocTestPartners } = await import("../engine/test-doc-mcp.ts");
	await using resources = new AsyncDisposableStack();
	if (!process.env.TEST_DATABASE_URL) {
		const id = command(
			"docker",
			"run",
			"--rm",
			"-d",
			"-p",
			"127.0.0.1::5432",
			"-e",
			"POSTGRES_HOST_AUTH_METHOD=trust",
			"postgres:18",
			"-c",
			"fsync=off",
			"-c",
			"synchronous_commit=off",
			"-c",
			"full_page_writes=off",
			"-c",
			"max_locks_per_transaction=256",
		);
		resources.defer(() => {
			command("docker", "stop", id);
		});
		process.env.TEST_DATABASE_URL = `postgres://postgres@${command("docker", "port", id, "5432")}/postgres`;
	}
	command("npm", "--prefix", "app", "run", "build");
	command(
		"app/node_modules/.bin/esbuild",
		"app/src/worker.ts",
		"--bundle",
		"--format=esm",
		`--outfile=${join(work, "app.js")}`,
	);
	command(
		"node_modules/.bin/wrangler",
		"deploy",
		"--dry-run",
		"--env=",
		"--outdir",
		work,
	);
	delete process.env.TEST_SNAPSHOT;
	await withSnapshot(async (connectionString) => {
		await using cleanup = new AsyncDisposableStack();
		await loadNextSection(connectionString);
		const db = new Client({
			connectionString,
			options: "-c search_path=next,public",
		});
		await db.connect();
		cleanup.defer(() => db.end());
		for (const file of ["partner-auth", "add-doc-preferences"])
			await db.query(await readFile(`schema/${file}.sql`, "utf8"));
		await seedDocTestPartners(db, randomUUID(), randomUUID());
		await db.query(`set local engine.job = 'old_system';
			insert into knowledge_topic (slug, label) values ('doc_behavior', 'Doc behavior') on conflict do nothing;
			insert into doctorcre_auth."user"(id,partner_user_id,name,email,"emailVerified","createdAt","updatedAt")
			select slug,id,slug,slug||'@example.test',true,now(),now() from app_user;
			insert into doctorcre_auth.account(id,"userId","providerId","accountId","createdAt","updatedAt")
			select slug,slug,'google',slug,now(),now() from app_user`);
		const config = await serve(connectionString, work, head, cleanup);
		const readback = await interactive(db, config, work, out, cleanup);
		await writeFile(
			join(out, "readback.json"),
			JSON.stringify({ head, ...readback }, null, 2),
		);
	});
}
if (import.meta.main) {
	await main();
	console.log(
		"Verified the live Ask Doc turn, saved revision, private access and cancellation.",
	);
}
