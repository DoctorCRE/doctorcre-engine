import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { Hono } from "hono";
import { type CompiledQuery, PostgresDriver } from "kysely";
import { runDocLink } from "../scripts/doc-link.ts";
import { backends } from "../scripts/doc-link-backends.ts";
import { docLinkOwnerTransaction, docLinkPresence } from "./doc-link.ts";
import { claimDocLink, completeDocLink } from "./doc-link-routes.ts";
import { docLinkPromptBoundary } from "./doc-prompt.ts";
import { readDocRecord } from "./doc-reads.ts";
import { connectLiveMac } from "./live/mac.ts";
import { channelTest } from "./live/test-channel.ts";
import { nextTransaction } from "./next-connection.ts";
import {
	askDoc,
	backupEnv,
	chatTurn,
	claim,
	complete,
	connectionString,
	db,
	docClientRequest,
	exampleClient,
	exampleLead,
	expire,
	issue,
	owner,
	poll,
	queueMailJudgment,
	reply,
	sharedDeal,
	tick,
} from "./test-doc.ts";

const engine = "https://engine.example.test";
const mac = new Hono()
	.post("/api/engine/doc/link/claim", claimDocLink)
	.post("/api/engine/doc/link/result", completeDocLink);

function lanePoll(credential: string, lane: "chat" | "mail" | "any") {
	return mac.request(
		"/api/engine/doc/link/claim",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Doc-Link-Prompt-Boundary": docLinkPromptBoundary,
				"Doc-Link-Readiness": "ready",
				"Doc-Link-Work": "judgment, lead_children",
				"Doc-Link-Lane": lane,
			},
		},
		backupEnv,
	);
}

test("an active chat leaves lead research in its own working slot", async () => {
	const credential = await issue(owner);
	const parent = await askDoc();
	const lead = await exampleLead("Example Practice");
	const queued = await docClientRequest()(
		`/conversations/${parent.conversation_id}/turns/${parent.turn.id}/child-jobs`,
		{
			jobs: [
				{
					idempotency_key: randomUUID(),
					lead_id: lead.ref.id,
					prompt: "Research the practice",
				},
			],
		},
	);
	assert.equal(queued.status, 202);
	const chat = await lanePoll(credential, "chat");
	assert.partialDeepStrictEqual(await chat.json(), {
		lane: "chat",
		kind: "turn",
	});
	const busy = await lanePoll(credential, "chat");
	assert.equal(busy.status, 204);
	assert.ok(Number(busy.headers.get("Retry-After")) > 0);
	const child = await (await lanePoll(credential, "any")).json<{
		kind: string;
		claim_id: string;
		lane?: string;
	}>();
	assert.equal(child.kind, "lead_child");
	assert.equal(child.lane, undefined);
	const renewed = await complete(credential, {
		kind: "renew",
		job: "lead_child",
		claim_id: child.claim_id,
	});
	assert.equal(renewed.status, 200);
});

for (const failure of ["ordinary", "renewal", "expiry"]) {
	test(`ambiguous mail keeps one manual filing choice after ${failure} failure`, async () => {
		const credential = await issue(owner);
		const first = await sharedDeal();
		const second = await sharedDeal();
		const job = await queueMailJudgment(owner, first.ref.id);
		await db.query(
			"insert into doc_judgment_destination (job_id,position,deal_id) values ($1,2,$2)",
			[job.id, second.ref.id],
		);
		const work = await (await lanePoll(credential, "mail")).json<{
			kind: string;
			claim_id: string;
		}>();
		assert.equal(work.kind, "email_filing");
		if (failure === "expiry") {
			await db.query(
				"update doc_judgment_job set claim_id = uuidv7(interval '-181 seconds') where id = $1",
				[job.id],
			);
			await db.query(
				"update doc_judgment_job set claim_until = uuid_extract_timestamp(claim_id) + interval '180 seconds' where id = $1",
				[job.id],
			);
			const next = await queueMailJudgment();
			const claimed = await lanePoll(credential, "mail");
			assert.equal(claimed.status, 200);
			assert.partialDeepStrictEqual(await claimed.json(), {
				activity_id: next.activity,
			});
		} else if (failure === "renewal") {
			const refused = await complete(credential, {
				kind: "renew",
				lane: "mail",
				claim_id: work.claim_id,
				spent_cents: 25,
			});
			assert.deepEqual(await refused.json(), {
				error: "ceiling_reached",
				reason: "ceiling",
			});
		} else {
			const failed = await complete(credential, {
				kind: "judgment",
				claim_id: work.claim_id,
				outcome: { kind: "failed" },
			});
			assert.equal(failed.status, 204);
		}
		assert.deepEqual(
			(
				await db.query(
					"select state,result from doc_judgment_job where id=$1",
					[job.id],
				)
			).rows,
			[{ state: "failed", result: null }],
		);
		assert.deepEqual(
			(
				await db.query(
					"select kind,status,filing_scope from proposal where activity_id=$1",
					[job.activity],
				)
			).rows,
			[{ kind: "possible_new_deal", status: "pending", filing_scope: "deal" }],
		);
	});
}

for (const lane of ["chat", "mail"] as const) {
	const other = lane === "chat" ? "mail" : "chat";
	test(`a working ${lane} claim leaves ${other} available for the same partner`, async () => {
		const credential = await issue(owner);
		await askDoc();
		await queueMailJudgment();
		const first = await lanePoll(credential, lane);
		assert.equal(first.status, 200);
		assert.partialDeepStrictEqual(await first.json(), { lane });
		const second = await lanePoll(credential, "any");
		assert.equal(second.status, 200);
		const work = await second.json<object>();
		assert.partialDeepStrictEqual(work, {
			lane: other,
			kind: other === "chat" ? "turn" : "email_summary",
		});
		if (other === "mail") {
			assert.ok(!("tools" in work));
			assert.ok(!("brief" in work));
		}
		await askDoc();
		await queueMailJudgment();
		for (const busy of [lane, other] as const) {
			const retry = await lanePoll(credential, busy);
			assert.equal(retry.status, 204);
			assert.ok(Number(retry.headers.get("Retry-After")) > 0);
		}
	});

	const table = lane === "chat" ? "doc_turn" : "doc_judgment_job";
	const seconds = lane === "chat" ? 600 : 180;
	test(`a ${lane} claim that expires at the ceiling cannot be taken again`, async () => {
		const credential = await issue(owner);
		if (lane === "chat") await askDoc();
		else await queueMailJudgment();
		const work = await (await lanePoll(credential, lane)).json<{
			claim_id: string;
		}>();
		const renewed = await complete(credential, {
			kind: "renew",
			lane,
			claim_id: work.claim_id,
		});
		assert.equal(renewed.status, 200);
		await db.query(
			`update ${table} set claim_id = uuidv7(-make_interval(secs => $1))`,
			[seconds + 1],
		);
		await db.query(
			`update ${table} set claim_until = uuid_extract_timestamp(claim_id) + make_interval(secs => $1)`,
			[seconds],
		);
		assert.equal((await lanePoll(credential, lane)).status, 204);
		assert.deepEqual((await db.query(`select state from ${table}`)).rows, [
			{ state: "failed" },
		]);
	});

	for (const limit of ["time", "spend"]) {
		test(`${lane} renews after 45 seconds and fails at its ${limit} ceiling`, async () => {
			const credential = await issue(owner);
			if (lane === "chat") await askDoc();
			else await queueMailJudgment();
			const result = await lanePoll(credential, lane);
			const work = await result.json<{
				claim_id: string;
				run_ceiling_seconds: number;
			}>();
			assert.equal(work.run_ceiling_seconds, seconds);
			const age = async (claim: string, elapsed: number) => {
				const {
					rows: [row],
				} = await db.query(
					`update ${table} set claim_id = uuidv7(-make_interval(secs => $2)),
					claim_until = clock_timestamp() + interval '5 seconds'
					where claim_id = $1 returning claim_id, claim_until`,
					[claim, elapsed],
				);
				return row;
			};
			const current = await age(work.claim_id, 55);
			const renew = { kind: "renew", lane, claim_id: current.claim_id };
			for (const stale of [
				{ ...renew, lane: other },
				{ ...renew, claim_id: work.claim_id },
			]) {
				assert.deepEqual(await (await complete(credential, stale)).json(), {
					error: "claim_lost",
				});
			}
			const renewed = await complete(credential, renew);
			assert.equal(renewed.status, 200);
			assert.ok(
				Date.parse(
					(await renewed.json<{ claim_until: string }>()).claim_until,
				) -
					current.claim_until.getTime() >
					50_000,
			);
			const near = await age(current.claim_id, seconds - 15);
			const capped = await complete(credential, {
				...renew,
				claim_id: near.claim_id,
			});
			assert.ok(
				Date.parse((await capped.json<{ claim_until: string }>()).claim_until) -
					near.claim_until.getTime() <=
					10_000,
			);
			const last = limit === "time" ? await age(near.claim_id, seconds) : near;
			const refusal = await complete(credential, {
				...renew,
				claim_id: last.claim_id,
				spent_cents: limit === "spend" ? 25 : 0,
			});
			assert.equal(refusal.status, 409);
			assert.deepEqual(await refusal.json(), {
				error: "ceiling_reached",
				reason: "ceiling",
			});
			assert.deepEqual(
				(
					await db.query(
						`select state, claim_id, claim_until, ${lane === "chat" ? "answer" : "result"} as output from ${table}`,
					)
				).rows,
				[{ state: "failed", claim_id: null, claim_until: null, output: null }],
			);
		});
	}
}

function macSocket() {
	const events = new EventTarget();
	return Object.assign(events, {
		readyState: WebSocket.OPEN,
		close() {
			this.readyState = WebSocket.CLOSED;
		},
		send(frame: string) {
			if (frame === "ping")
				events.dispatchEvent(new MessageEvent("message", { data: "pong" }));
		},
	});
}

for (const first of ["mail", "chat"] as const) {
	test(`Mac runs both lanes with ${first} first and drops the refused answer`, async (t) => {
		t.mock.timers.enable({
			apis: ["Date", "setInterval", "setTimeout"],
			now: 0,
		});
		const stop = new AbortController();
		const socket = macSocket();
		const finish = Promise.withResolvers<void>();
		const tasks = new Map<string, Parameters<typeof backends.claude.run>[2]>();
		const claims = [first, first === "chat" ? "mail" : "chat"];
		const renewals: string[] = [];
		const outputs: string[] = [];
		t.mock.method(backends.claude, "signIn", async () => "ready");
		const runModel: typeof backends.claude.run = async (
			_binary,
			timeout,
			task,
		) => {
			if (task.input === '{"readiness":true}')
				return { kind: "answered", answer: { ready: true } };
			const lane = task.chat ? "chat" : "mail";
			tasks.set(lane, task);
			assert.ok(timeout > 45_000);
			await Promise.race([
				finish.promise,
				new Promise<void>((resolve) =>
					task.signal?.addEventListener("abort", () => resolve(), {
						once: true,
					}),
				),
			]);
			return { kind: "answered", answer: { text: "Example answer" } };
		};
		t.mock.method(backends.claude, "run", runModel);
		const run = runDocLink(
			{ engine, credential: "a".repeat(43), claude: "/synthetic/claude" },
			{
				now: Date.now,
				wait: async () => assert.fail("unexpected retry"),
				live: { signal: stop.signal, connect: () => socket },
				async fetch(url, init) {
					const request = new Request(url, init);
					if (request.url.endsWith("/work/claim"))
						return Response.json({ claim: null });
					if (request.url.endsWith("/claim")) {
						const lane = claims.shift();
						if (!lane) return new Response(null, { status: 204 });
						const lease = {
							claim_id: randomUUID(),
							claim_until: new Date(60_000).toISOString(),
							lane,
							run_ceiling_seconds: lane === "chat" ? 600 : 180,
						};
						return Response.json(
							lane === "chat"
								? {
										...lease,
										kind: "turn",
										turn: { question: "Review?", context: null },
										preference_details: [],
										history: [],
									}
								: {
										...lease,
										kind: "email_summary",
										activity_id: randomUUID(),
										subject: "Visit",
										body: "Thursday",
									},
						);
					}
					if (request.url.endsWith("/progress"))
						return Response.json({ cancel: false });
					const body = await request.json<{ kind: string; lane: string }>();
					if (body.kind === "renew") {
						renewals.push(body.lane);
						if (Date.now() >= 70_000 && body.lane === first)
							return Response.json(
								{ error: first === "mail" ? "claim_lost" : "ceiling_reached" },
								{ status: 409 },
							);
						return Response.json({
							claim_until: new Date(Date.now() + 60_000).toISOString(),
						});
					}
					outputs.push(body.kind);
					return new Response(null, { status: 204 });
				},
			},
		);
		t.after(async () => {
			finish.resolve();
			stop.abort();
			await run;
		});
		socket.dispatchEvent(new Event("open"));
		await setImmediate();
		assert.equal(tasks.size, 2);
		assert.equal(tasks.get("chat")?.allowTools, true);
		assert.ok(tasks.get("chat")?.chat);
		assert.equal(tasks.get("mail")?.allowTools, false);
		assert.equal(tasks.get("mail")?.chat, undefined);
		for (let i = 0; i < 7; i++) {
			t.mock.timers.tick(10_000);
			await setImmediate();
			assert.deepEqual(renewals.splice(0).sort(), ["chat", "mail"]);
		}
		assert.equal(tasks.get(first)?.signal?.aborted, true);
		finish.resolve();
		await setImmediate();
		assert.deepEqual(outputs, [first === "mail" ? "answered" : "judgment"]);
	});
}

for (const kind of ["chat", "mail"] as const) {
	test(`a connected Mac claims queued work after an earlier ${kind} lease expires`, async (t) => {
		const credential = await issue(owner);
		let expireLease: () => Promise<unknown>;
		if (kind === "chat") {
			const previous = await askDoc();
			const active = await claim(credential);
			assert.equal(
				(
					await complete(credential, {
						kind: "started",
						claim_id: active.claim_id,
					})
				).status,
				204,
			);
			expireLease = () => expire(previous.turn.id);
		} else {
			const job = await queueMailJudgment();
			assert.equal((await poll(credential, "ready", "judgment")).status, 200);
			expireLease = () =>
				db.query(
					"update doc_judgment_job set claim_until = '-infinity' where id = $1",
					[job.id],
				);
		}
		const queued = kind === "chat" ? await askDoc() : null;
		// Mocked clearTimeout can't cancel real idle timers on shared pool clients.
		t.mock.property(process, "env", {
			...process.env,
			TEST_CONNECTION_POOL: "0",
		});
		t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
		t.mock.method(backends.claude, "signIn", async () => "ready");
		t.mock.method(backends.claude, "run", async () => ({
			kind: "answered",
			answer: { ready: true },
		}));
		const stop = new AbortController();
		const socket = macSocket();
		const first = Promise.withResolvers<Response>();
		const second = Promise.withResolvers<Response>();
		let claims = 0;
		const run = runDocLink(
			{ engine, credential, claude: "/synthetic/claude" },
			{
				now: Date.now,
				wait: async () =>
					assert.fail("An accepted claim should not need an HTTP retry"),
				fetch: async (url, init) => {
					const request = new Request(url, init);
					if (request.url.endsWith("/work/claim"))
						return Response.json({ claim: null });
					const call = request.url.endsWith("/claim") ? ++claims : 0;
					const response = await mac.request(request, undefined, backupEnv);
					if (call === 1) first.resolve(response.clone());
					if (call === 2) {
						second.resolve(response.clone());
						stop.abort();
					}
					return response;
				},
				live: { signal: stop.signal, connect: () => socket },
			},
		);
		t.after(async () => {
			stop.abort();
			await run;
		});
		socket.dispatchEvent(new Event("open"));
		assert.equal((await first.promise).status, 204);
		await setImmediate();
		await expireLease();
		t.mock.timers.tick(60_000);
		await setImmediate();
		assert.equal(claims, 2, "The lease timer wakes the idle Mac");
		const claimed = await second.promise;
		assert.equal(claimed.status, 200);
		assert.partialDeepStrictEqual(
			await claimed.json(),
			!queued
				? { kind: "email_summary" }
				: {
						kind: "turn",
						mode: "fresh",
						turn: { id: queued.turn.id },
					},
		);
	});
}

test("an unreleased chat lease expiring after settlement still wakes the Mac", async (t) => {
	const credential = await issue(owner);
	const previous = await askDoc();
	await claim(credential);
	let expired = false;
	const acquire = PostgresDriver.prototype.acquireConnection;
	t.mock.method(
		PostgresDriver.prototype,
		"acquireConnection",
		async function (this: PostgresDriver) {
			const connection = await acquire.call(this);
			const execute = connection.executeQuery.bind(connection);
			t.mock.method(
				connection,
				"executeQuery",
				async <Row>(query: CompiledQuery) => {
					if (!expired && query.sql.trimStart().startsWith("with pending as")) {
						await db.query(
							"update doc_turn set claim_until = clock_timestamp() where id = $1",
							[previous.turn.id],
						);
						expired = true;
					}
					return execute<Row>(query);
				},
			);
			return connection;
		},
	);
	const blocked = await poll(credential);
	assert.ok(expired, "The lease expired between settlement and selection");
	assert.equal(blocked.status, 204);
	assert.equal(blocked.headers.get("Retry-After"), "1");
	assert.equal((await claim(credential)).turn.id, previous.turn.id);
});

for (const kind of ["fallback chat", "mail"] as const) {
	test(`a signed-out default chat does not take the grace period from ready ${kind}`, async (t) => {
		const credential = await issue(owner);
		const mail = kind === "mail";
		if (!mail)
			await db.query(
				"insert into doc_model_choice (owner_user_id, first_provider, second_provider) values ($1, 'claude', 'codex')",
				[owner],
			);
		const report = await mac.request(
			"/api/engine/doc/link/claim",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Doc-Link-Prompt-Boundary": "4",
					"Doc-Link-Backend": "claude",
				},
				body: JSON.stringify({
					providers: [
						{
							provider: "claude",
							readiness: "signed_out",
							mail_readiness: mail ? "ready" : null,
							resets_at: null,
							models: [],
						},
						{
							provider: "codex",
							readiness: mail ? null : "ready",
							resets_at: null,
							models: [],
						},
					],
				}),
			},
			backupEnv,
		);
		assert.equal(report.status, 204);
		await db.query(
			"update doc_link set last_seen_at = clock_timestamp() - interval '31 seconds' where owner_user_id = $1",
			[owner],
		);
		const channel = channelTest(t);
		const LIVE_CHANNEL = { getByName: () => ({ fetch: channel.fetch }) };
		const linkId = createHash("sha256").update(credential).digest("hex");
		assert.equal(
			(await connectLiveMac(LIVE_CHANNEL, owner, linkId)).status,
			101,
		);
		const [, socket] = channel.lastPair();
		assert.ok(socket);
		await channel.message(
			socket,
			JSON.stringify({ type: "readiness", readiness: "signed_out" }),
		);
		if (mail) await queueMailJudgment();
		else await askDoc();
		const model = t.mock.method(globalThis, "fetch", async () => reply());
		const env = { ...backupEnv, LIVE_CHANNEL };
		await tick(env);
		assert.equal(
			model.mock.callCount(),
			0,
			"A scalar report describes default chat only",
		);
		await channel.message(
			socket,
			JSON.stringify({
				type: "readiness",
				readiness: "signed_out",
				ready: [mail ? "mail" : "codex"],
			}),
		);
		await tick(env);
		assert.equal(model.mock.callCount(), 0);
	});
}

for (const { readiness, ready, status, readiness_code, kept } of [
	{
		readiness: "signed_out",
		ready: [],
		status: "signed_out",
		readiness_code: "doc_signed_out",
		kept: { claude: null, codex: null, mail: null },
	},
	{
		readiness: "plan_limited",
		ready: ["mail"],
		status: "plan_limited",
		readiness_code: "doc_plan_limit",
		kept: { claude: null, codex: null, mail: "ready" },
	},
	{
		readiness: "signed_out",
		ready: ["codex"],
		status: "ready",
		readiness_code: "doc_ready",
		kept: { claude: null, codex: "ready", mail: null },
	},
]) {
	test(`an open ${readiness} socket ready for ${ready.join() || "nothing"} limits a stale ready report`, async (t) => {
		const credential = await issue(owner);
		const report = await mac.request(
			"/api/engine/doc/link/claim",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Doc-Link-Prompt-Boundary": docLinkPromptBoundary,
				},
				body: JSON.stringify({
					providers: ["claude", "codex"].map((provider) => ({
						provider,
						readiness: "ready",
						mail_readiness: "ready",
						resets_at: null,
						models: [],
					})),
				}),
			},
			backupEnv,
		);
		assert.equal(report.status, 204);
		await db.query(
			"update doc_link set last_seen_at = clock_timestamp() - interval '31 seconds' where owner_user_id = $1",
			[owner],
		);
		const channel = channelTest(t);
		const LIVE_CHANNEL = { getByName: () => ({ fetch: channel.fetch }) };
		const linkId = createHash("sha256").update(credential).digest("hex");
		await connectLiveMac(LIVE_CHANNEL, owner, linkId);
		const [, socket] = channel.lastPair();
		assert.ok(socket);
		await channel.message(
			socket,
			JSON.stringify({ type: "readiness", readiness, ready }),
		);
		const presence = await docLinkOwnerTransaction(
			connectionString,
			owner,
			(tx) => docLinkPresence(tx, owner, { liveChannel: LIVE_CHANNEL }),
		);
		assert.partialDeepStrictEqual(presence, {
			connected: true,
			status,
			readiness_code,
			providers: [
				{
					provider: "claude",
					readiness: kept.claude,
					mail_readiness: kept.mail,
				},
				{
					provider: "codex",
					readiness: kept.codex,
					mail_readiness: kept.mail,
				},
			],
		});
	});
}

for (const readiness of [
	"ready",
	"signed_out",
	"plan_limited",
	"disconnected",
] as const) {
	test(`prepaid backup honors the Mac grace period based on a ${readiness} socket`, async (t) => {
		const credential = await issue(owner);
		assert.equal((await poll(credential)).status, 204);
		const channel = channelTest(t);
		const LIVE_CHANNEL = { getByName: () => ({ fetch: channel.fetch }) };
		if (readiness !== "disconnected") {
			const linkId = createHash("sha256").update(credential).digest("hex");
			assert.equal(
				(await connectLiveMac(LIVE_CHANNEL, owner, linkId)).status,
				101,
			);
			const [, socket] = channel.lastPair();
			assert.ok(socket);
			await channel.message(
				socket,
				JSON.stringify({ type: "readiness", readiness }),
			);
		}
		if (readiness === "ready" || readiness === "disconnected")
			await db.query(
				"update doc_link set last_seen_at = clock_timestamp() - interval '31 seconds' where owner_user_id = $1",
				[owner],
			);
		const { conversation_id, turn } = await askDoc();
		const model = t.mock.method(globalThis, "fetch", async () => reply());
		const env = { ...backupEnv, LIVE_CHANNEL };
		await tick(env);
		if (readiness === "ready") {
			assert.equal(model.mock.callCount(), 0);
			assert.equal((await chatTurn(conversation_id))?.state, "queued");
			await db.query(
				"update doc_turn set created_at = clock_timestamp() - interval '2 minutes' where id = $1",
				[turn.id],
			);
			await tick(env);
		}
		assert.equal(model.mock.callCount(), 1);
		assert.equal((await chatTurn(conversation_id))?.answered_by, "backup");
	});
}

test("Doc's ordinary exact-deal read cites lease dates and the executed version's document", async () => {
	const deal = randomUUID();
	const property = randomUUID();
	const lease = randomUUID();
	const first = randomUUID();
	const current = randomUUID();
	const original = randomUUID();
	const signed = randomUUID();
	const earlier = randomUUID();
	const successor = randomUUID();
	const tenant = await exampleClient("Example Tenant");
	await db.query(`begin;
		set local engine.user_id = '${owner}';
		insert into deal_reason values ('relocation', 'Relocation');
		insert into deal (id, owner_user_id, name, reason)
			values ('${deal}', '${owner}', 'Example deal with a signed lease', 'relocation');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${tenant}', 'client');
		insert into property (id, address) values ('${property}', '100 Example Way');
		insert into deal_property (deal_id, property_id) values ('${deal}', '${property}');
		insert into document (id, name, r2_key) values
			('${original}', 'Example original lease.pdf', 'example-original'),
			('${signed}', 'Example executed amendment.pdf', 'example-signed');
		insert into lease (id, party_id, property_id, deal_id)
			values ('${lease}', '${tenant}', '${property}', '${deal}');
		insert into lease_version (id, lease_id, version, document_id, executed_on, commencement_on, expiration_on) values
			('${first}', '${lease}', 1, '${original}', '2026-10-01', '2026-12-01', '2036-12-01'),
			('${current}', '${lease}', 2, '${signed}', '2026-10-15', '2027-01-01', '2037-01-01');
		insert into critical_date (id, deal_id, kind, due_on, source, lease_version_id) values
			('${earlier}', '${deal}', 'lease_commencement', '2026-12-01', 'Signed lease', '${first}'),
			('${successor}', '${deal}', 'lease_commencement', '2027-01-01', 'Signed lease', '${current}');
		update critical_date set status = 'open' where id = '${earlier}';
		commit;`);
	const result = await nextTransaction(connectionString, "read", (tx) =>
		readDocRecord(
			tx,
			{
				ref: { kind: "deal", id: deal },
				label: "Example deal with a signed lease",
				href: `/deals?deal=${deal}`,
			},
			"joe",
		),
	);
	assert.partialDeepStrictEqual(result, {
		critical_dates: [
			{
				kind: "lease_commencement",
				status: "open",
				due_on: "2026-12-01",
				document: { id: original, name: "Example original lease.pdf" },
			},
			{
				kind: "lease_commencement",
				status: "proposed",
				due_on: "2027-01-01",
				document: { id: signed, name: "Example executed amendment.pdf" },
			},
		],
	});
	assert.ok(result && "workflow_steps" in result);
	assert.partialDeepStrictEqual(
		result.workflow_steps?.find(
			({ todo_key }) => todo_key === "executed_lease",
		),
		{
			state: "proved_on_day",
			source: {
				source_kind: "current_lease",
				source_id: current,
				occurred_on: "2026-10-15",
			},
			evidence_ref: "Example executed amendment.pdf",
		},
	);
	assert.deepEqual(
		(
			await db.query(
				"select status, confirmed_by_user_id from critical_date where id = $1",
				[earlier],
			)
		).rows,
		[{ status: "open", confirmed_by_user_id: owner }],
	);
});
