import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import type { NextSaveEnv } from "./next-door.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";
import { doorTest } from "./test-door.ts";
import { partnerApi } from "./worker.ts";

const boot = "/api/engine/home/boot";
const dashboard =
	"/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6";
const handled = "/api/engine/doc/handled?view=updates";
const dailyBatch = "/api/engine/lead-management/outreach/daily-batch";

async function fixture(t: TestContext) {
	const { db, setup, cleanup, readerUrl, writerUrl } = doorTest();
	await setup();
	t.after(cleanup);
	const partner = randomUUID();
	const email = randomUUID();
	await db.query(`
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${partner}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${partner}', 'joe', true);
		insert into activity (id, kind, happened_at) values ('${email}', 'email', now());
		insert into activity_about (activity_id, party_id) values ('${email}', '${partner}');
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${email}', 'boot@example.test', 'sender@example.test', 'Example plan', 'Please review.');
		insert into email_mailbox (activity_id, user_id) values ('${email}', '${partner}');
		insert into reply_draft (email_activity_id, owner_user_id, proposed_by_job, evidence, subject, body)
			values ('${email}', '${partner}', 'old_system', 'Please review.', 'Re: Example plan', 'I will review.');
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
			.route("/", partnerApi);
	const answer = (path: string, readOnly = false, slug = "joe") =>
		app(readOnly, slug).request(
			path,
			{},
			{
				DATABASE: { connectionString: readerUrl },
				DATABASE_WRITER: { connectionString: writerUrl },
				HOME_INBOX_READ_SCHEMA: "next",
				DEALS_READ_SCHEMA: "next",
			},
		);
	const read = async (path: string, readOnly = false) => {
		const response = await answer(path, readOnly);
		const body = await response.text();
		assert.equal(response.status, 200, `${path}: ${body}`);
		return { response, body: JSON.parse(body) as Record<string, unknown> };
	};
	return { db, read, answer };
}

test("a read-only session's boot matches its own Home reads and leaves private Doc notes out", async (t) => {
	const { read } = await fixture(t);
	const viewer = (await read(boot, true)).body;
	assert.deepEqual(viewer[dashboard], (await read(dashboard, true)).body);
	assert.deepEqual(viewer[handled], (await read(handled, true)).body);
	assert.equal("doc_notes" in (viewer[dashboard] as object), false);
	assert.equal("home_notes" in (viewer[handled] as object), false);
	const partner = (await read(boot)).body;
	assert.deepEqual(partner[dashboard], (await read(dashboard)).body);
	assert.deepEqual(partner[handled], (await read(handled)).body);
	assert.equal("doc_notes" in (partner[dashboard] as object), true);
	assert.equal("home_notes" in (partner[handled] as object), true);
});

test("a failed boot read is left out and the rest still answer", async (t) => {
	const { db, read } = await fixture(t);
	const healthy = (await read(boot)).body;
	assert.ok(dailyBatch in healthy);
	await db.query("revoke select on lead_outreach_control from engine_reader");
	try {
		const { response, body } = await read(boot);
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
});

test("a partner without an account is refused, not shown an outage", async (t) => {
	const { answer } = await fixture(t);
	for (const path of [boot, "/api/engine/home/held-steps"]) {
		const response = await answer(path, false, "unknown");
		assert.equal(response.status, 422, path);
		assert.partialDeepStrictEqual(await response.json(), {
			error: "actor_not_provisioned",
		});
	}
});
