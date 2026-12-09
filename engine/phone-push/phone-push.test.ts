import assert from "node:assert/strict";
import {
	createDecipheriv,
	createECDH,
	createHmac,
	hkdfSync,
	randomBytes,
	randomUUID,
} from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { sql } from "kysely";
import { marketingInquiryNotice } from "../../shared/client-portal-notices.ts";
import { nextTransaction, setNextReadViewer } from "../next-connection.ts";
import { SESSION_COOKIE, withPartnerAuth } from "../partner-auth.ts";
import { readSchema } from "../test-copy.ts";
import { workingDocTurn } from "../test-doc-skill-update.ts";
import { doorTest } from "../test-door.ts";
import { runPhonePushAlarm } from "./alarm.ts";
import { pushDevices, writePushDevice } from "./devices.ts";
import {
	admitPhonePush,
	commitWithPhonePushWake,
	drainPhonePush,
} from "./outbox.ts";
import { phonePushRoutes } from "./routes.ts";
import {
	evaluateDealWatches,
	evaluateDealWatchQuery,
	setDealWatch,
} from "./watches.ts";
import {
	isSubscriptionKey,
	phonePushConfig,
	sendPhonePush,
} from "./web-push.ts";

const {
	db,
	setup,
	cleanup,
	connectionString: authDatabase,
	writerUrl: connectionString,
} = doorTest();
const origin = "https://app.example.test";
const at = new Date("2026-01-08T15:00:00Z");
const principal = {
	appUserId: randomUUID(),
	id: "session-one",
	origin,
};
const second = { ...principal, id: "session-two" };
const signOut = { ...principal, id: "session-four" };
const other = { ...principal, appUserId: randomUUID(), id: "session-three" };
const deal = randomUUID();
const newerDeal = randomUUID();
const cutoverDeal = randomUUID();
const keyVersion = "v1";
const browserKey = createECDH("prime256v1");
const devicePublic = browserKey.generateKeys().toString("base64url");
const vapid = createECDH("prime256v1");
const publicKey = vapid.generateKeys().toString("base64url");
const privateKey = Buffer.alloc(32);
vapid.getPrivateKey().copy(privateKey, 32 - vapid.getPrivateKey().length);
const bindings = {
	DATABASE_WRITER: { connectionString },
	PARTNER_AUTH_DATABASE: { connectionString: authDatabase },
	PARTNER_AUTH_SECRET: randomBytes(32).toString("hex"),
	PARTNER_APP_ORIGIN: origin,
	PHONE_PUSH_VAPID_PUBLIC_KEY: publicKey,
	PHONE_PUSH_VAPID_PRIVATE_KEY: privateKey.toString("base64url"),
	PHONE_PUSH_VAPID_SUBJECT: "mailto:alerts@example.test",
};

async function register(
	session = principal,
	endpoint = "first",
	base_generation = 0,
) {
	const input = {
		installation_id: "11111111-1111-4111-8111-111111111111",
		base_generation,
		idempotency_key: randomUUID(),
		endpoint: `https://web.push.apple.com/${endpoint}`,
		p256dh: devicePublic,
		auth: "A".repeat(22),
		vapid_key_version: keyVersion,
	};
	const run = () =>
		nextTransaction(connectionString, "save", (tx) =>
			writePushDevice(tx, session, { kind: "register", input }, at),
		);
	const first = await run();
	assert.deepEqual(await run(), { ...first, replayed: true });
	return first;
}

before(async () => {
	await setup();
	await db.query(await readSchema("partner-auth.sql"));
	await db.query(await readSchema("add-partner-push-devices.sql"));
	await db.query(`
    begin; set local engine.job = 'old_system';
    insert into party (id,kind,name) values
      ('${principal.appUserId}','person','Example One'), ('${other.appUserId}','person','Example Two');
    insert into app_user (id, slug, is_account_partner) values ('${principal.appUserId}','joe', true), ('${other.appUserId}','dell', true);
    insert into user_preference (user_id,time_zone,push_to_device)
      values ('${principal.appUserId}','America/Chicago',true), ('${other.appUserId}','America/Chicago',true);
    insert into deal (id,name,owner_user_id) values
      ('${deal}','Example Deal','${principal.appUserId}'),
      ('${newerDeal}','Another Example Deal','${principal.appUserId}'),
      ('${cutoverDeal}','Example Cutover Deal','${principal.appUserId}');
    commit;
    insert into doctorcre_auth."user"
      (id,partner_user_id,name,email,"emailVerified","createdAt","updatedAt")
      select slug,id,'Example Partner',slug || '@example.test',true,now(),now()
      from app_user where id in ('${principal.appUserId}','${other.appUserId}');
    insert into doctorcre_auth.account (id,"userId","providerId","accountId","createdAt","updatedAt")
      select id,id,'google',id,now(),now() from doctorcre_auth."user";
    insert into doctorcre_auth.session
      (id,"userId",token,origin,"csrfToken","googleAuthenticatedAt","createdAt","expiresAt","updatedAt")
      select id,owner,id,'${origin}','csrf','2026-01-01','2026-01-01','2026-01-30','2026-01-01'
      from (values ('${principal.id}','joe'), ('${second.id}','joe'), ('${signOut.id}','joe'), ('${other.id}','dell')) s(id,owner);
  `);
});
after(cleanup);
beforeEach(async () => {
	await db.query(`begin; set local engine.job = 'old_system';
		delete from partner_push_device;
		delete from partner_push_command;
		update user_preference set quiet_from = null, quiet_until = null
		where user_id = '${principal.appUserId}'; commit`);
});

// The phone's side of RFC 8291: decrypt what the push service would hand the service worker.
async function readPush(request: Request) {
	const body = Buffer.from(await request.arrayBuffer());
	const salt = body.subarray(0, 16);
	const senderLength = body[20] ?? 0;
	const sender = body.subarray(21, 21 + senderLength);
	const record = body.subarray(21 + senderLength);
	const ikm = hkdfSync(
		"sha256",
		browserKey.computeSecret(sender),
		Buffer.from("A".repeat(22), "base64url"),
		Buffer.concat([
			Buffer.from("WebPush: info\0"),
			browserKey.getPublicKey(),
			sender,
		]),
		32,
	);
	const derive = (info: string, length: number) =>
		Buffer.from(hkdfSync("sha256", ikm, salt, info, length));
	const decipher = createDecipheriv(
		"aes-128-gcm",
		derive("Content-Encoding: aes128gcm\0", 16),
		derive("Content-Encoding: nonce\0", 12),
	);
	decipher.setAuthTag(record.subarray(-16));
	const plain = Buffer.concat([
		decipher.update(record.subarray(0, -16)),
		decipher.final(),
	]);
	assert.equal(plain.at(-1), 2);
	return JSON.parse(plain.subarray(0, -1).toString("utf8"));
}

const list = (session = principal) =>
	nextTransaction(connectionString, "save", (tx) =>
		pushDevices(tx, session, at),
	);

test("the push migration can be applied again with an enrolled device", async () => {
	await register();
	const enrolled = await list();
	try {
		await db.query(await readSchema("add-partner-push-devices.sql"));
	} finally {
		await db.query("rollback");
	}
	assert.equal(enrolled[0]?.state, "active");
	assert.deepEqual(await list(), enrolled);
});

test("only the authenticated session owns a registration, with a single current owner per endpoint", async () => {
	assert.equal((await register()).generation, 1);
	assert.deepEqual(await list(second), []);
	assert.equal((await register(second, "second")).generation, 1);
	assert.equal((await register(principal, "rotated", 1)).generation, 2);
	assert.equal((await list())[0]?.state, "active");
	assert.equal((await register(second, "rotated", 1)).generation, 2);
	assert.equal((await list())[0]?.state, "expired");
	assert.equal((await list(second))[0]?.state, "active");
	const revoke = {
		installation_id: "11111111-1111-4111-8111-111111111111",
		base_generation: 2,
		idempotency_key: randomUUID(),
	};
	await nextTransaction(connectionString, "save", (tx) =>
		writePushDevice(tx, second, { kind: "revoke", input: revoke }, at),
	);
	assert.equal((await list(second))[0]?.state, "revoked");
});

test("committed events wake the drain once per recipient/device and explicit retries survive an alarm", async () => {
	await register(principal, "delivery");
	await register(second, "independent");
	await register(other, "other");
	const event = {
		id: randomUUID(),
		userId: principal.appUserId,
		targetRef: null,
	};
	const enqueue = (tx: Parameters<typeof admitPhonePush>[0]) =>
		admitPhonePush(tx, event, origin, keyVersion, at);
	const waiting: Promise<unknown>[] = [];
	const ctx = {
		waitUntil: (work: Promise<unknown>) => {
			waiting.push(work);
		},
	};
	await assert.rejects(
		commitWithPhonePushWake(
			() =>
				nextTransaction(connectionString, "save", async (tx) => {
					await enqueue(tx);
					throw Error("rolled back");
				}),
			ctx,
			async () => {
				assert.fail("Rolled back save woke push");
			},
		),
		/rolled back/,
	);
	assert.deepEqual(waiting, []);
	const calls: string[] = [];
	const topics = new Set<string>();
	const timings: number[] = [];
	const send = async ({ endpoint, id }: { endpoint: string; id: string }) => {
		calls.push(endpoint.split("/").at(-1) ?? "");
		topics.add(id);
		if (calls.length === 1) return { kind: "retry", afterMs: 60_000 } as const;
		return { kind: "accepted" } as const;
	};
	const alarm = async () => {
		const due = await drainPhonePush({
			writer: connectionString,
			origin,
			keyVersion,
			now: at,
			send,
		});
		if (due !== null) timings.push(due);
	};
	await alarm();
	assert.deepEqual(calls, []);
	await commitWithPhonePushWake(
		() => nextTransaction(connectionString, "save", enqueue),
		ctx,
		alarm,
	);
	await Promise.all(waiting);
	assert.deepEqual(calls.sort(), ["delivery", "independent"]);
	assert.deepEqual(timings, [at.getTime() + 60_000]);
	await nextTransaction(connectionString, "save", enqueue);
	await alarm();
	assert.equal(calls.length, 2);
	await drainPhonePush({
		writer: connectionString,
		origin,
		keyVersion,
		now: new Date(at.getTime() + 60_000),
		send,
	});
	assert.equal(calls.length, 3);
	assert.equal(topics.size, 1);
});

test("quiet hours, a gone endpoint, and session deletion fence subsequent sends", async () => {
	await register();
	await register(signOut, "independent");
	await nextTransaction(connectionString, "save", async (tx) => {
		await sql`select set_config('engine.user_id', ${principal.appUserId}, true)`.execute(
			tx,
		);
		await sql`update user_preference set quiet_from = '08:00', quiet_until = '10:00' where user_id = ${principal.appUserId}::uuid`.execute(
			tx,
		);
	});
	await nextTransaction(connectionString, "save", (tx) =>
		admitPhonePush(
			tx,
			{ id: randomUUID(), userId: principal.appUserId, targetRef: null },
			origin,
			keyVersion,
			at,
		),
	);
	let sends = 0;
	const attempt = (now: Date) =>
		drainPhonePush({
			writer: connectionString,
			origin,
			keyVersion,
			now,
			send: async () => {
				sends++;
				return { kind: "gone" };
			},
		});
	assert.equal(await attempt(at), Date.parse("2026-01-08T16:00:00Z"));
	assert.equal(sends, 0);
	await db.query("delete from doctorcre_auth.session where id = $1", [
		signOut.id,
	]);
	await attempt(new Date("2026-01-08T16:00:00Z"));
	assert.equal(sends, 1);
	assert.equal((await list())[0]?.state, "expired");
});

test("watch receipts follow commit visibility and dedupe across resumed overlap", async () => {
	const run = (now: Date) =>
		nextTransaction(connectionString, "save", (tx) =>
			evaluateDealWatches(tx, {
				userId: other.appUserId,
				origin,
				keyVersion,
				now,
			}),
		);
	const state = (state: "watching" | "paused", now: Date) =>
		nextTransaction(connectionString, "save", (tx) =>
			setDealWatch(tx, { userId: other.appUserId, dealId: deal, state, now }),
		);
	await run(at);
	try {
		await db.query(
			`begin; set local engine.user_id = '${principal.appUserId}'`,
		);
		await db.query("update next.deal set owner_user_id = $2 where id = $1", [
			deal,
			other.appUserId,
		]);
		await nextTransaction(connectionString, "save", async (tx) => {
			await sql`select set_config('engine.user_id', ${principal.appUserId}, true)`.execute(
				tx,
			);
			await tx
				.updateTable("deal")
				.set({ owner_user_id: other.appUserId })
				.where("id", "=", newerDeal)
				.execute();
		});
		assert.equal(await run(at), 1);
		await db.query("commit");
	} finally {
		await db.query("rollback");
	}
	assert.equal(await run(at), 1);
	assert.equal(await run(at), 0);
	await state("paused", at);
	await state("watching", at);
	await db.query(
		"update deal_watch_cursor set catch_up_after = $2 where user_id = $1",
		[other.appUserId, at],
	);
	assert.equal(await run(at), 0);
	assert.equal(
		await nextTransaction(
			connectionString,
			"save",
			async (tx) =>
				(
					await sql<{
						count: number;
					}>`select count(*)::int as count from deal_watch_delivery where user_id = ${other.appUserId}::uuid`.execute(
						tx,
					)
				).rows[0]?.count,
		),
		2,
	);
});

test("a deal save in flight at the cutover floor alerts once after commit", async () => {
	try {
		await db.query(`begin; set local engine.user_id = '${other.appUserId}'`);
		await db.query("update next.deal set owner_user_id = $2 where id = $1", [
			cutoverDeal,
			other.appUserId,
		]);
		const {
			rows: [stamp],
		} = await db.query<{ floor: string }>("select now()::text as floor");
		assert.ok(stamp);
		await nextTransaction(connectionString, "save", async (tx) => {
			await sql`
				insert into deal_watch_cursor (user_id, snapshot, material_floor, catch_up_after)
				values (${principal.appUserId}::uuid, pg_current_snapshot(), ${stamp.floor}::timestamptz,
					${stamp.floor}::timestamptz - interval '5 minutes')
				on conflict (user_id) do update set (snapshot, material_floor, catch_up_after) =
					(excluded.snapshot, excluded.material_floor, excluded.catch_up_after)
			`.execute(tx);
			await sql`
				insert into deal_watch_subscription (user_id, deal_id, state, material_floor)
				values (${principal.appUserId}::uuid, ${cutoverDeal}::uuid, 'watching', ${stamp.floor}::timestamptz)
			`.execute(tx);
		});
		await db.query("commit");
	} finally {
		await db.query("rollback");
	}
	const sweep = () =>
		nextTransaction(connectionString, "save", (tx) =>
			evaluateDealWatches(tx, {
				userId: principal.appUserId,
				origin,
				keyVersion,
				now: at,
			}),
		);
	assert.deepEqual([await sweep(), await sweep()], [1, 0]);
});

test("partner routes require an Engine session and its write proof", async () => {
	const request = (door: string, init?: RequestInit) =>
		phonePushRoutes.request(`${origin}/phone-push/${door}`, init, bindings);
	assert.equal((await request("config")).status, 401);
	const session = await withPartnerAuth(
		{
			appOrigin: origin,
			connectionString: authDatabase,
			secret: bindings.PARTNER_AUTH_SECRET,
		},
		async ({ auth }) =>
			(await auth.$context).internalAdapter.createSession("joe"),
	);
	const signature = createHmac("sha256", bindings.PARTNER_AUTH_SECRET)
		.update(session.token)
		.digest("base64");
	const headers = {
		Cookie: `${SESSION_COOKIE}=${encodeURIComponent(`${session.token}.${signature}`)}`,
		Origin: origin,
		"Sec-Fetch-Site": "same-origin",
		"Content-Type": "application/json",
	};
	const {
		rows: [proof],
	} = await db.query<{ csrf: string }>(
		'select "csrfToken" as csrf from doctorcre_auth.session where id = $1',
		[session.id],
	);
	assert.ok(proof);
	const config = await request("config", { headers });
	assert.equal(config.status, 200);
	assert.deepEqual(await config.json(), {
		ok: true,
		schema_version: "web-push-config.v1",
		public_key: publicKey,
		vapid_key_version: keyVersion,
	});
	const input = {
		installation_id: randomUUID(),
		idempotency_key: randomUUID(),
		base_generation: 0,
		endpoint: "https://web.push.apple.com/route",
		p256dh: devicePublic,
		auth: "A".repeat(22),
		vapid_key_version: keyVersion,
	};
	assert.equal(
		(
			await request("register", {
				method: "POST",
				headers,
				body: JSON.stringify(input),
			})
		).status,
		403,
	);
	const post = (door: string, body: object) =>
		request(door, {
			method: "POST",
			headers: { ...headers, "x-carr-csrf": proof.csrf },
			body: JSON.stringify(body),
		});
	assert.equal(
		(await post("register", { ...input, session_id: principal.id })).status,
		400,
	);
	const registrations = await Promise.all([
		post("register", input),
		post("register", {
			...input,
			idempotency_key: input.idempotency_key.toUpperCase(),
		}),
	]);
	for (const response of registrations) {
		assert.equal(response.status, 200);
		assert.partialDeepStrictEqual(await response.json(), {
			generation: 1,
			state: "active",
		});
	}
	const result = await request("devices", { headers });
	assert.equal(result.status, 200);
	const listed: unknown = await result.json();
	assert.partialDeepStrictEqual(listed, {
		subscriptions: [{ state: "active" }],
	});
	assert.doesNotMatch(JSON.stringify(listed), /"endpoint"|"p256dh"|"auth":/);
	const revoke = {
		installation_id: input.installation_id,
		idempotency_key: randomUUID(),
		base_generation: 1,
	};
	const revoked = await post("revoke", revoke);
	assert.equal(revoked.status, 200);
	const replayed = await post("revoke", {
		...revoke,
		idempotency_key: revoke.idempotency_key.toUpperCase(),
	});
	assert.equal(replayed.status, 200);
	assert.partialDeepStrictEqual(await replayed.json(), {
		generation: 2,
		state: "revoked",
		replayed: true,
	});
	await db.query("delete from doctorcre_auth.session where id = $1", [
		session.id,
	]);
	assert.equal((await request("devices", { headers })).status, 401);
});

test("a committed Doc event wakes the native alarm and a provider timeout stays terminal", async (t) => {
	const log = t.mock.method(console, "warn", () => {});
	const deadline = new AbortController();
	t.mock.method(AbortSignal, "timeout", (ms: number) => {
		assert.ok(ms > 0 && ms <= 10_000);
		return deadline.signal;
	});
	await register();
	const turn = await workingDocTurn(
		db,
		connectionString,
		principal.appUserId,
		"deal",
	);
	const pending: Promise<unknown>[] = [];
	const armed: number[] = [];
	const requests: Request[] = [];
	const tick = (now: Date) =>
		runPhonePushAlarm(bindings, {
			now,
			armEarlier: async (due) => {
				armed.push(due);
			},
			http: async (input, init) => {
				const request = new Request(input, init);
				requests.push(request);
				deadline.abort(
					new DOMException("fixture private timeout details", "TimeoutError"),
				);
				request.signal.throwIfAborted();
				return new Response(null, { status: 201 });
			},
		});
	await commitWithPhonePushWake(
		async () => {
			assert.equal(await turn.finish("result"), 204);
			await db.query(`begin; set local engine.user_id = '${principal.appUserId}';
    update home_update set created_at = '${at.toISOString()}' where event_key = '${turn.turn_id}'; commit`);
		},
		{
			waitUntil: (work) => {
				pending.push(work);
			},
		},
		() => tick(at),
	);
	await Promise.all(pending);
	assert.equal(requests.length, 1);
	assert.equal(requests[0]?.redirect, "manual");
	assert.equal(requests[0]?.signal.reason?.name, "TimeoutError");
	assert.equal(log.mock.callCount(), 1);
	assert.doesNotMatch(
		JSON.stringify(log.mock.calls[0]?.arguments),
		/fixture private timeout details/,
	);
	assert.equal(requests[0]?.headers.get("content-encoding"), "aes128gcm");
	assert.ok(requests[0]);
	assert.deepEqual(Object.keys(await readPush(requests[0])).sort(), [
		"notification_id",
		"schema_version",
		"target_ref",
	]);
	assert.match(requests[0]?.headers.get("authorization") ?? "", /^vapid t=/);
	assert.ok(armed.includes(at.getTime() + 60_000));
	await tick(new Date(at.getTime() + 60_000));
	assert.equal(requests.length, 1);
	const { rows } = await db.query(
		"select state, attempts, next_due_at from partner_push_delivery where event_id = $1",
		[turn.turn_id],
	);
	assert.deepEqual(rows, [
		{ state: "unknown", attempts: 1, next_due_at: null },
	]);
});

test("an inquiry push says only that a marketing inquiry arrived", async () => {
	await register();
	const inquiry = randomUUID();
	const plain = randomUUID();
	const account = randomUUID();
	const post = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into social_account (id, platform, handle, owner_party_id)
		values ('${account}', 'facebook', 'demo-push-facebook', '${principal.appUserId}');
		insert into post (id, social_account_id, platform, format, scheduled_at, status, published_at, platform_post_id)
		values ('${post}', '${account}', 'facebook', 'text', '2025-01-01', 'published', '2025-01-01', 'demo-push');
		insert into tracked_link (code, post_id, destination, offer)
		values ('pushdmo', '${post}', 'https://go.example.test/inquire/pushdmo', 'lease_timeline_audit');
		insert into marketing_inquiry
			(id, link_code, post_id, offer, name, email, practice_name, city, heard_about, outcome)
		values ('${inquiry}', 'pushdmo', '${post}', 'lease_timeline_audit', 'Example Prospect',
			'prospect@example.test', 'Example Practice', 'Example City', 'Saw a Reel', 'needs_review');
		commit`);
	await nextTransaction(connectionString, "save", async (tx) => {
		for (const id of [inquiry, plain]) {
			await admitPhonePush(
				tx,
				{ id, userId: principal.appUserId, targetRef: null },
				origin,
				keyVersion,
				at,
			);
		}
	});
	const config = await phonePushConfig(bindings);
	assert.ok(config);
	const payloads = new Map<string, unknown>();
	await drainPhonePush({
		writer: connectionString,
		origin,
		keyVersion,
		now: at,
		send: (job) =>
			sendPhonePush(config, job, at, async (input, init) => {
				payloads.set(job.id, await readPush(new Request(input, init)));
				return new Response(null, { status: 201 });
			}),
	});
	assert.deepEqual(Object.fromEntries(payloads), {
		[inquiry]: {
			schema_version: "web-push.v1",
			notification_id: inquiry,
			target_ref: null,
			notice: "marketing_inquiry",
		},
		[plain]: {
			schema_version: "web-push.v1",
			notification_id: plain,
			target_ref: null,
		},
	});
	// The phone takes the wording and destination from the shared constant, never the payload.
	const sent = JSON.stringify(payloads.get(inquiry));
	for (const text of [
		"Example Prospect",
		"prospect@example.test",
		"Example Practice",
		"Example City",
		"Saw a Reel",
		marketingInquiryNotice.body,
		marketingInquiryNotice.destination,
	])
		assert.ok(!sent.includes(text), text);
});

test("invalid push configuration is reported without exposing credentials", async (t) => {
	const log = t.mock.method(console, "warn", () => {});
	await runPhonePushAlarm(
		{ ...bindings, PHONE_PUSH_VAPID_PRIVATE_KEY: "synthetic-private-key" },
		{
			now: at,
			armEarlier: async () =>
				assert.fail("Unconfigured push should not arm delivery"),
		},
	);
	assert.equal(log.mock.callCount(), 1);
	assert.doesNotMatch(
		JSON.stringify(log.mock.calls[0]?.arguments),
		/synthetic-private-key/,
	);
});

test("invalid subscription keys are diagnosed without logging the key", (t) => {
	const log = t.mock.method(console, "warn", () => {});
	const invalid = "B".padEnd(87, "A");
	assert.equal(isSubscriptionKey(invalid), false);
	assert.equal(log.mock.callCount(), 1);
	assert.doesNotMatch(
		JSON.stringify(log.mock.calls[0]?.arguments),
		new RegExp(invalid),
	);
});

test("push keeps an accepted status when response cleanup fails", async (t) => {
	const log = t.mock.method(console, "warn", () => {});
	const config = await phonePushConfig(bindings);
	assert.ok(config);
	const http: typeof fetch = async () =>
		new Response(
			new ReadableStream({
				cancel() {
					throw new Error("synthetic private response body");
				},
			}),
			{ status: 201 },
		);
	assert.deepEqual(
		await sendPhonePush(
			config,
			{
				id: randomUUID(),
				device_id: randomUUID(),
				user_id: randomUUID(),
				generation: 1,
				attempts: 1,
				endpoint: "https://web.push.apple.com/example",
				p256dh: devicePublic,
				auth: "A".repeat(22),
				target_ref: null,
			},
			at,
			http,
		),
		{ kind: "accepted" },
	);
	assert.equal(log.mock.callCount(), 1);
	assert.doesNotMatch(
		JSON.stringify(log.mock.calls[0]?.arguments),
		/synthetic private/,
	);
});

test("deal watch candidates use primary-key lookups and cover late commits and catch-up history", async () => {
	const userId = randomUUID();
	const lateDeal = randomUUID();
	const freshDeal = randomUUID();
	const historicalDeal = randomUUID();
	const {
		rows: [clock],
	} = await db.query<{ floor: Date }>(
		"select clock_timestamp() + interval '1 second' as floor",
	);
	assert.ok(clock);
	const { floor } = clock;
	const historyAt = new Date(floor.getTime() + 60_000);
	await db
		.query(`
		begin;
		set local engine.job = 'old_system';
		set constraints all immediate;
		insert into party (id, kind, name) values ('${userId}', 'person', 'Example Watcher');
		insert into app_user (id, slug, is_account_partner) values ('${userId}', 'watch-fixture', true);
		insert into deal (id, name, owner_user_id) values
			('${lateDeal}', 'Example Late Deal', '${principal.appUserId}'),
			('${freshDeal}', 'Example Fresh Deal', '${principal.appUserId}'),
			('${historicalDeal}', 'Example Historical Deal', '${principal.appUserId}');
		alter table change disable trigger stamp_change;
		insert into change (table_name, record, action, new_value, changed_at, changed_by_user_id)
		select 'deal', jsonb_build_object('id', '${historicalDeal}'::uuid), 'update',
			jsonb_build_object('owner_user_id', '${userId}'::uuid),
			'${floor.toISOString()}'::timestamptz - n * interval '1 minute', '${principal.appUserId}'
		from generate_series(1, 12000) n;
		insert into change (table_name, record, action, new_value, changed_at, changed_by_user_id, saved_in)
		values ('deal', jsonb_build_object('id', '${historicalDeal}'::uuid), 'update',
			jsonb_build_object('owner_user_id', '${userId}'::uuid), '${historyAt.toISOString()}', '${principal.appUserId}', null);
		alter table change enable trigger stamp_change;
		commit;
		analyze change;
	`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
	const sweep = (now = historyAt) =>
		nextTransaction(connectionString, "save", (tx) =>
			evaluateDealWatches(tx, { userId, origin, keyVersion, now }),
		);
	const {
		rows: [history],
	} = await db.query<{ id: string }>(
		"select id from change where record = jsonb_build_object('id', $1::uuid) and saved_in is null and changed_at = $2",
		[historicalDeal, historyAt],
	);
	assert.ok(history);
	assert.equal(await sweep(floor), 0);
	await db.query(
		"update deal_watch_cursor set catch_up_after = $2 where user_id = $1",
		[userId, floor],
	);
	try {
		await db.query(
			`begin; set local engine.user_id = '${principal.appUserId}'`,
		);
		await db.query("update deal set owner_user_id = $2 where id = $1", [
			lateDeal,
			userId,
		]);
		await nextTransaction(connectionString, "save", async (tx) => {
			await setNextReadViewer(tx, principal.appUserId);
			await tx
				.updateTable("deal")
				.set({ owner_user_id: userId })
				.where("id", "=", freshDeal)
				.execute();
		});
		const plan = await nextTransaction(connectionString, "save", async (tx) => {
			await setNextReadViewer(tx, userId);
			return sql`explain (format json) ${evaluateDealWatchQuery(userId, historyAt)}`.execute(
				tx,
			);
		});
		const json = JSON.stringify(plan.rows);
		assert.match(json, /"Index Name":"change_pkey"/);
		assert.doesNotMatch(
			json,
			/"Node Type":"Seq Scan"[^{}]*"Relation Name":"change","Alias":"c0"/,
		);
		assert.equal(await sweep(), 2);
		await db.query("commit");
	} finally {
		await db.query("rollback");
	}
	assert.deepEqual([await sweep(), await sweep()], [1, 0]);
	const { rows } = await db.query<{ deal_id: string; source_key: string }>(
		"select deal_id, source_key from deal_watch_delivery where user_id = $1",
		[userId],
	);
	assert.deepEqual(
		rows.map(({ deal_id }) => deal_id).sort(),
		[lateDeal, freshDeal, historicalDeal].sort(),
	);
	assert.ok(
		rows.some(
			({ deal_id, source_key }) =>
				deal_id === historicalDeal && source_key === `engine:${history.id}`,
		),
	);
});
