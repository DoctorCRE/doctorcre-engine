import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import pg from "pg";
import { docRoutes } from "./doc.ts";
import type { NextSaveEnv } from "./next-door.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";
import { doorTest } from "./test-door.ts";
import worker, { partnerApi } from "./worker.ts";

const boot = "/api/engine/home/boot";
const dashboard =
	"/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6";
const criticalDates = "/api/engine/calendar/critical-dates";
const handled =
	"/api/engine/doc/handled?view=updates&deal_facts=1&deal_contacts=1";
const handledWeek = `${handled}&days=7`;
const callList = "/api/engine/leads/call-list";
const watches = "/api/engine/doc/watches?view=decisions";
const dailyBatch = "/api/engine/lead-management/outreach/daily-batch";
const dealDecisions = "/api/engine/doc/deal-decisions";
const pauseOffers = "/api/engine/doc/work/pause-offers";
const partnerActivity = "/api/engine/home/partner-activity";
const ndjson = "application/x-ndjson";
const streamRequest = { headers: { accept: ndjson } };

function streamedReads(text: string): Record<string, unknown> {
	return Object.fromEntries(
		text
			.trim()
			.split("\n")
			.filter(Boolean)
			.map((line) => {
				const { path, body } = JSON.parse(line) as {
					path: string;
					body: unknown;
				};
				return [path, body];
			}),
	);
}

async function fixture(t: TestContext) {
	const { db, setup, cleanup, readerUrl, writerUrl } = doorTest();
	await setup();
	t.after(cleanup);
	const partner = randomUUID();
	const email = randomUUID();
	const watchId = randomUUID();
	await db.query(`
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${partner}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${partner}', 'joe', true);
		insert into activity (id, kind, happened_at) values ('${email}', 'email', now());
		insert into activity_about (activity_id, party_id) values ('${email}', '${partner}');
		insert into email (activity_id, message_id, conversation_id, sender, subject, body)
			values ('${email}', 'boot@example.test', 'boot-thread', 'sender@example.test', 'Example plan', 'Please review.');
		insert into email_mailbox (activity_id, user_id) values ('${email}', '${partner}');
		insert into reply_draft (email_activity_id, owner_user_id, proposed_by_job, evidence, subject, body)
			values ('${email}', '${partner}', 'old_system', 'Please review.', 'Re: Example plan', 'I will review.');
		insert into next.doc_watch (id, owner_user_id, target, settings)
			values ('${watchId}', '${partner}', 'thread:${email}', '${JSON.stringify({
				action: "create",
				key: `thread:${email}`,
				detail: "the revised plan",
				due: "2026-12-10T15:00:00.000Z",
			})}');
	`);
	const app = (readOnly: boolean, slug: string) =>
		new Hono<NextSaveEnv & PartnerSessionEnv>()
			.use("*", async (c, next) => {
				const actor = { slug, display: "Example Partner" };
				c.set("partner", actor);
				c.set("partnerSession", {
					actor,
					id: "example",
					appUserId: partner,
					csrfToken: "",
					googleAuthenticatedAt: new Date(),
					expiresAt: new Date(),
					lastSeenAt: null,
					readOnly,
				});
				await next();
			})
			.route("/", partnerApi)
			.route("/api/engine/doc", docRoutes());
	const answer = (
		path: string,
		readOnly = false,
		slug = "joe",
		init: RequestInit = {},
	) =>
		app(readOnly, slug).request(path, init, {
			DATABASE: { connectionString: readerUrl },
			DATABASE_WRITER: { connectionString: writerUrl },
		});
	const read = async (path: string, readOnly = false, init?: RequestInit) => {
		const response = await answer(path, readOnly, "joe", init);
		const body = await response.text();
		assert.equal(response.status, 200, `${path}: ${body}`);
		const streaming = init === streamRequest;
		assert.equal(
			response.headers.get("content-type"),
			streaming ? `${ndjson}; charset=utf-8` : "application/json",
		);
		return {
			response,
			body: streaming
				? streamedReads(body)
				: (JSON.parse(body) as Record<string, unknown>),
		};
	};
	return { db, partner, watchId, read, answer, readerUrl, writerUrl };
}

test("boot streams critical dates before the ranked owner read completes", {
	timeout: 5_000,
}, async (t) => {
	const { answer, read } = await fixture(t);
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	const baseline = (await read(boot, true)).body;
	const held = Promise.withResolvers<void>();
	const blocked = Promise.withResolvers<void>();
	const query = pg.Client.prototype.query;
	t.mock.method(
		pg.Client.prototype,
		"query",
		function (this: pg.Client, ...args: unknown[]) {
			if (!String(args[0]).includes("as pending_letters"))
				return Reflect.apply(query, this, args);
			blocked.resolve();
			return held.promise.then(() => Reflect.apply(query, this, args));
		},
	);
	t.signal.addEventListener("abort", () => held.resolve(), { once: true });
	const pending = answer(boot, true, "joe", streamRequest);
	let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
	try {
		await blocked.promise;
		const response = await pending;
		assert.equal(response.status, 200);
		assert.equal(
			response.headers.get("content-type"),
			`${ndjson}; charset=utf-8`,
		);
		assert.equal(response.headers.get("cache-control"), "private, no-store");
		assert.equal(response.headers.get("x-content-type-options"), "nosniff");
		assert.ok(response.body);
		reader = response.body.getReader();
		const decoder = new TextDecoder();
		let text = "";
		while (!text.includes(`"${criticalDates}"`)) {
			const chunk = await reader.read();
			assert.equal(chunk.done, false);
			text += decoder.decode(chunk.value, { stream: true });
		}
		t.signal.throwIfAborted();
		assert.equal(text.includes(`"${dashboard}"`), false);
		assert.equal(text.includes('"/api/engine/doc/work/ranked"'), false);
		held.resolve();
		for (
			let chunk = await reader.read();
			!chunk.done;
			chunk = await reader.read()
		) {
			text += decoder.decode(chunk.value, { stream: true });
		}
		assert.deepEqual(streamedReads(text + decoder.decode()), baseline);
	} finally {
		held.resolve();
		await reader?.cancel();
		await pending;
	}
});

test("a read-only session's boot matches its own Home reads, leaves private Doc notes out, and writes no watch updates", async (t) => {
	const { db, watchId, read } = await fixture(t);
	const beforeWatch = await db.query<{
		version: number;
		checked_at: string | null;
	}>(
		`select version, checked_at::text from next.doc_watch where id = '${watchId}'`,
	);
	assert.equal(beforeWatch.rows[0]?.checked_at, null);

	const viewer = (await read(boot, true, streamRequest)).body;
	assert.deepEqual(viewer[dashboard], (await read(dashboard, true)).body);
	assert.deepEqual(
		viewer[criticalDates],
		(await read(criticalDates, true)).body,
	);
	assert.deepEqual(
		viewer[partnerActivity],
		(await read(partnerActivity, true)).body,
	);
	assert.deepEqual(viewer[handled], (await read(handled, true)).body);
	assert.deepEqual(viewer[callList], (await read(callList, true)).body);
	assert.ok(
		watches in viewer,
		"doc/watches?view=decisions should be included in boot",
	);
	const viewerWatches = viewer[watches] as {
		items: Array<{ id: string; checked: string | null }>;
		choices: unknown[];
	};
	assert.equal(viewerWatches.items.length, 1);
	assert.equal(viewerWatches.items[0]?.id, watchId);
	assert.deepEqual(viewerWatches.choices, []);
	const afterReadOnly = await db.query<{
		version: number;
		checked_at: string | null;
	}>(
		`select version, checked_at::text from next.doc_watch where id = '${watchId}'`,
	);
	assert.deepEqual(afterReadOnly.rows[0], beforeWatch.rows[0]);

	// Today's handled feed is empty, so boot also prefetches the last week's handled feed.
	assert.ok(
		handledWeek in viewer,
		`expected ${handledWeek} in boot when today is empty`,
	);
	assert.deepEqual(viewer[handledWeek], (await read(handledWeek, true)).body);

	assert.equal("doc_notes" in (viewer[dashboard] as object), false);
	assert.equal("home_notes" in (viewer[handled] as object), false);

	const partner = (await read(boot)).body;
	assert.deepEqual(partner[dashboard], (await read(dashboard)).body);
	assert.deepEqual(
		partner[partnerActivity],
		(await read(partnerActivity)).body,
	);
	assert.deepEqual(partner[handled], (await read(handled)).body);
	assert.deepEqual(partner[callList], (await read(callList)).body);
	const routeWatches = (await read(watches)).body;
	// First check returns ISO Z while a subsequent read reads Postgres +00:00; both represent the same instant.
	assert.deepEqual((await read(boot)).body[watches], routeWatches);
	assert.equal(
		Date.parse(
			(partner[watches] as { items: Array<{ checked: string }> }).items[0]
				?.checked ?? "",
		),
		Date.parse(
			(routeWatches as { items: Array<{ checked: string }> }).items[0]
				?.checked ?? "",
		),
	);
	assert.equal("doc_notes" in (partner[dashboard] as object), true);
	assert.equal("home_notes" in (partner[handled] as object), true);
	const afterPartner = await db.query<{
		version: number;
		checked_at: string | null;
	}>(
		`select version, checked_at::text from next.doc_watch where id = '${watchId}'`,
	);
	assert.notEqual(afterPartner.rows[0]?.checked_at, null);
});

test("a failed boot read in either a partner or owner group is left out and the rest still answer", async (t) => {
	const { db, read } = await fixture(t);
	// Prime the watch's initial check so subsequent reads return the stored timestamp identically.
	await read(watches);
	const healthy = (await read(boot)).body;
	assert.ok(dailyBatch in healthy);
	assert.ok(pauseOffers in healthy);
	assert.ok(watches in healthy);

	await db.query("revoke select on lead_outreach_control from engine_reader");
	try {
		const { response, body } = await read(boot, false, streamRequest);
		assert.equal(response.headers.get("cache-control"), "private, no-store");
		assert.deepEqual(
			Object.keys(body).sort(),
			Object.keys(healthy)
				.filter((path) => path !== dailyBatch)
				.sort(),
		);
		assert.deepEqual(body[dashboard], healthy[dashboard]);
	} finally {
		await db.query("grant select on lead_outreach_control to engine_reader");
	}

	await db.query(
		"alter table next.doc_preference_signal rename to doc_preference_signal_off",
	);
	try {
		const { body } = await read(boot, false, streamRequest);
		assert.deepEqual(
			Object.keys(body).sort(),
			Object.keys(healthy)
				.filter((path) => path !== pauseOffers)
				.sort(),
		);
		assert.deepEqual(body[dashboard], healthy[dashboard]);
		assert.deepEqual(body[watches], healthy[watches]);
	} finally {
		await db.query(
			"alter table next.doc_preference_signal_off rename to doc_preference_signal",
		);
	}

	await db.query("alter table next.doc_watch rename to doc_watch_off");
	try {
		const { body } = await read(boot, false, streamRequest);
		// Both doc/watches and doc/deal-decisions query doc_watch; doc/handled in the same owner lane still answers.
		assert.deepEqual(
			Object.keys(body).sort(),
			Object.keys(healthy)
				.filter((path) => path !== watches && path !== dealDecisions)
				.sort(),
		);
		assert.deepEqual(body[dashboard], healthy[dashboard]);
		assert.deepEqual(body[handled], healthy[handled]);
	} finally {
		await db.query("alter table next.doc_watch_off rename to doc_watch");
	}
});

test("when today's handled feed has items, boot omits the week's handled read", async (t) => {
	const { db, partner, read } = await fixture(t);
	const deal = randomUUID();
	const filedEmail = randomUUID();
	await db.query(`
		set local engine.job = 'mail_capture';
		set local engine.for_user_id = '${partner}';
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Practice', '${partner}');
		insert into activity (id, kind, happened_at) values ('${filedEmail}', 'email', now());
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${filedEmail}', 'filed@example.test', 'sender@example.test', 'Filed note', 'Body.');
		insert into email_mailbox (activity_id, user_id) values ('${filedEmail}', '${partner}');
		insert into activity_about (activity_id, deal_id) values ('${filedEmail}', '${deal}');
		insert into doc_handled_mail (owner_user_id, activity_id, change_id, reason)
			select '${partner}', '${filedEmail}', c.id, 'conversation'
			from change c where c.table_name = 'activity_about' and c.action = 'insert'
				and c.new_value->>'activity_id' = '${filedEmail}' and c.new_value->>'deal_id' = '${deal}'
			order by c.id desc limit 1;
	`);
	const body = (await read(boot)).body;
	const today = body[handled] as { items: unknown[] };
	assert.equal(today.items.length, 1);
	assert.equal(handledWeek in body, false);
});

test("boot's handled updates include automatic deal facts matching doc/handled?view=updates&deal_facts=1&deal_contacts=1", async (t) => {
	const { db, partner, read } = await fixture(t);
	const deal = randomUUID();
	const sourceMail = randomUUID();
	const work = randomUUID();
	await db.query(`
		set local engine.job = 'doc_work';
		insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict do nothing;
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Fact Deal', '${partner}');
		insert into activity (id, kind, happened_at) values ('${sourceMail}', 'email', now());
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${sourceMail}', 'fact@example.test', 'sender@example.test', 'Lease terms', 'Lease.');
		insert into activity_about (activity_id, deal_id) values ('${sourceMail}', '${deal}');
		with event as (
			insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
			values (gen_random_uuid(), 'boot-fact:${work}', 'email_unanswered', '${partner}', 'email', '${sourceMail}', '1')
			returning id
		)
		insert into doc_work (id, event_id, owner_user_id, lane, state, attempts, runner, claim_id, claim_until,
			run_ceiling_seconds, spend_ceiling_cents)
		select '${work}', id, '${partner}', 'background', 'working', 1, 'mac', uuidv7(), now() + interval '60 seconds', 1200, 25
		from event;
		insert into doc_handled_deal_fact
			(doc_work_id, owner_user_id, deal_id, field_name, filled_value, display_value, evidence_summary, source_activity_id)
		select '${work}', '${partner}', '${deal}', 'kind', w.filled_value, w.display_value, 'Stated in the email.', '${sourceMail}'
		from write_auto_deal_fact('${deal}'::uuid, 'kind', 'lease') w
		where w.status = 'saved';
	`);
	const body = (await read(boot)).body;
	const today = body[handled] as { items: Array<{ reason: string }> };
	assert.equal(
		today.items.some((item) => item.reason === "deal_fact"),
		true,
	);
	assert.deepEqual(body[handled], (await read(handled)).body);
});

test("boot reads today's and the week's handled feeds in one statement", async (t) => {
	const { read } = await fixture(t);
	const sent: string[] = [];
	const query = pg.Client.prototype.query;
	t.mock.method(
		pg.Client.prototype,
		"query",
		function (this: pg.Client, ...args: unknown[]) {
			sent.push(String(args[0]));
			return Reflect.apply(query, this, args);
		},
	);
	const body = (await read(boot)).body;
	assert.ok(handledWeek in body);
	assert.equal(sent.filter((text) => /doc_handled_mail/.test(text)).length, 1);
});

test("homeBoot is mounted on partnerApi and absent from the unstamped compare router", async (t) => {
	const { readerUrl, writerUrl } = await fixture(t);
	const team = "https://example.cloudflareaccess.com";
	const aud = "made-up-boot-aud";
	const keys = await generateKeyPair("RS256", { extractable: true });
	t.mock.method(globalThis, "fetch", async (url: string) => {
		assert.equal(url, `${team}/cdn-cgi/access/certs`);
		const key = await exportJWK(keys.publicKey);
		return Response.json({ keys: [{ ...key, kid: "boot-kid" }] });
	});
	const jwt = await new SignJWT({})
		.setProtectedHeader({ alg: "RS256", kid: "boot-kid" })
		.setIssuer(team)
		.setAudience(aud)
		.setExpirationTime("5 minutes")
		.sign(keys.privateKey);
	const response = await worker.request(
		"https://engine.example.test/compare/joe/engine/home/boot",
		{ headers: { "Cf-Access-Jwt-Assertion": jwt } },
		{
			DATABASE: { connectionString: readerUrl },
			DATABASE_WRITER: { connectionString: writerUrl },
			ACCESS_TEAM_DOMAIN: team,
			ACCESS_AUD: aud,
		},
	);
	assert.equal(response.status, 404);
});

test("a partner without an account is refused, not shown an outage", async (t) => {
	const { answer } = await fixture(t);
	for (const [path, init] of [
		[boot, {}],
		[boot, streamRequest],
		["/api/engine/home/held-steps", {}],
	] as const) {
		const response = await answer(path, false, "unknown", init);
		assert.equal(response.status, 422, path);
		assert.partialDeepStrictEqual(await response.json(), {
			error: "actor_not_provisioned",
		});
	}
});

test("S06 read-only Home and direct Calls cap due work at ten and annotate the same warm reply once", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-28T18:00:00Z"),
	});
	const { db, read, partner } = await fixture(t);
	const lead = randomUUID();
	const enrollment = randomUUID();
	await db.query(`
		set engine.job='old_system';
		insert into how_found values ('referral','Referral');
		insert into role values ('lead','Lead');
		insert into stage values ('lead','opportunity','Opportunity');
		insert into party(id,kind,name,how_found)
			select case when n=1 then '${lead}'::uuid else gen_random_uuid() end,'person','Example lead '||n,'referral'
			from generate_series(1,12) n;
		insert into party_role(party_id,role,stage,owner_user_id)
			select id,'lead','opportunity','${partner}' from party where how_found='referral';
		insert into party_email(party_id,address,label,is_primary)
			select id, case when id='${lead}' then 'lead@example.test' else id||'@example.test' end,'work',true
			from party where how_found='referral';
		set engine.job='';
		set engine.user_id='${partner}';
		insert into next_step(party_id,what,due_on,owner_party_id)
			select party_id,'Example call',case when party_id='${lead}' then date '2026-12-27' else date '2026-12-28' end,
				'${partner}' from party_role;
		insert into lead_sequence(slug,name,play_category) values ('fixture','Example follow-up','expansion');
		insert into lead_sequence_enrollment(id,sequence_id,party_id,owner_user_id,recipient_email,status,stopped_at,batch_id)
			select '${enrollment}',id,'${lead}','${partner}','lead@example.test','stopped_reply','2026-12-24T15:00Z',gen_random_uuid()
			from lead_sequence where slug='fixture'`);
	const direct = (await read(callList, true)).body;
	assert.deepEqual((await read(boot, true)).body[callList], direct);
	assert.deepEqual(
		(await read(boot, true, streamRequest)).body[callList],
		direct,
	);
	assert.ok(Array.isArray(direct.items));
	assert.equal(direct.items.length, 10);
	assert.equal(new Set(direct.items.map((row) => row.party_id)).size, 10);
	assert.partialDeepStrictEqual(direct.items[0], {
		party_id: lead,
		reason_kind: "overdue_next_step",
		insight: { kind: "warm_reply", source_id: enrollment },
	});
});
