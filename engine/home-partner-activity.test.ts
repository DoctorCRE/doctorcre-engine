import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import type { PartnerActivityFeed } from "../shared/partner-activity.ts";
import type { NextSaveEnv } from "./next-door.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";
import { doorTest } from "./test-door.ts";
import { partnerApi } from "./worker.ts";

const routePath = "/api/engine/home/partner-activity";

function sha256(label: string) {
	return createHash("sha256").update(label).digest("hex");
}

async function fixture(t: TestContext) {
	const { db, setup, cleanup, readerUrl, writerUrl } = doorTest();
	await setup();
	t.after(cleanup);

	const joe = randomUUID();
	const dell = randomUUID();
	const staff = randomUUID();
	const client = randomUUID();
	const dealA = randomUUID();
	const dealB = randomUUID();

	await db.query(`
		set local engine.job = 'old_system';
		insert into phase (slug, label) values
			('research', 'Research'),
			('negotiation', 'Negotiation'),
			('closing', 'Closing')
		on conflict do nothing;
		insert into document_kind (slug, label) values
			('loi', 'LOI'),
			('lease', 'Lease'),
			('other', 'Other')
		on conflict do nothing;
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Joe Example'),
			('${dell}', 'person', 'Dell Example'),
			('${staff}', 'person', 'Staff Example'),
			('${client}', 'company', 'Northstar Dental');
		insert into app_user (id, slug, is_account_partner) values
			('${joe}', 'joe', true),
			('${dell}', 'dell', true),
			('${staff}', 'staff', false);
		insert into deal (id, name, owner_user_id) values
			('${dealA}', 'Northstar Lease', '${joe}'),
			('${dealB}', 'Harbor Clinic Expansion', '${dell}');
	`);

	const app = (slug: string, userId: string, readOnly: boolean) =>
		new Hono<NextSaveEnv & PartnerSessionEnv>()
			.use("*", async (c, next) => {
				const actor = { slug, display: slug === "joe" ? "Joe" : "Dell" };
				c.set("partner", actor);
				c.set("partnerSession", {
					actor,
					id: "example",
					appUserId: userId,
					csrfToken: "",
					googleAuthenticatedAt: new Date(),
					expiresAt: new Date(),
					lastSeenAt: null,
					readOnly,
				});
				await next();
			})
			.route("/", partnerApi);

	const read = async (slug: "joe" | "dell", readOnly = false) => {
		const userId = slug === "joe" ? joe : dell;
		const response = await app(slug, userId, readOnly).request(
			routePath,
			{},
			{
				DATABASE: { connectionString: readerUrl },
				DATABASE_WRITER: { connectionString: writerUrl },
			},
		);
		const text = await response.text();
		assert.equal(response.status, 200, text);
		return { response, body: JSON.parse(text) as PartnerActivityFeed };
	};

	const post = async (
		slug: "joe" | "dell",
		path: string,
		payload: Record<string, unknown>,
		expectedStatus = 200,
	) => {
		const userId = slug === "joe" ? joe : dell;
		const response = await app(slug, userId, false).request(
			path,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(payload),
			},
			{
				DATABASE: { connectionString: readerUrl },
				DATABASE_WRITER: { connectionString: writerUrl },
			},
		);
		const text = await response.text();
		assert.equal(response.status, expectedStatus, text);
		return JSON.parse(text) as Record<string, unknown>;
	};

	return { db, joe, dell, staff, client, dealA, dealB, read, post };
}

test("Joe sees Dell's recent phase move, completed step, deal note/call, and filed document; Dell sees Joe's", async (t) => {
	const { db, joe, dell, dealA, dealB, read } = await fixture(t);

	const noteId = randomUUID();
	const callId = randomUUID();
	const joeNoteId = randomUUID();
	const docId = randomUUID();
	const stepId = randomUUID();

	await db.query(`
		begin;
		select set_config('engine.user_id', '${dell}', true);
		insert into deal_phase_change (deal_id, happened_at, phase)
			values ('${dealA}', now() - interval '4 hours', 'negotiation');
		insert into next_step (id, deal_id, owner_party_id, what, resolution, done_at)
			values ('${stepId}', '${dealA}', '${dell}', 'Send counter LOI', 'done', now() - interval '3 hours');
		insert into activity (id, kind, happened_at, summary)
			values ('${noteId}', 'note', now() - interval '2 hours', 'Landlord agreed to 4 months free rent.');
		insert into activity_about (activity_id, deal_id) values ('${noteId}', '${dealA}');
		insert into activity (id, kind, happened_at, summary)
			values ('${callId}', 'call', now() - interval '1 hour', 'Reviewed TI allowance with broker.');
		insert into activity_about (activity_id, deal_id) values ('${callId}', '${dealB}');
		insert into document (id, deal_id, kind, name, r2_bucket, r2_key, content_type, sha256, bytes)
			values ('${docId}', '${dealB}', 'loi', 'Harbor-LOI-v2.pdf', 'deal_documents', 'sha256/${sha256("loi")}', 'application/pdf', '${sha256("loi")}', 2048);
		commit;
	`);

	await db.query(`
		begin;
		select set_config('engine.user_id', '${joe}', true);
		insert into activity (id, kind, happened_at, summary)
			values ('${joeNoteId}', 'note', now() - interval '30 minutes', 'Confirmed tour time with client.');
		insert into activity_about (activity_id, deal_id) values ('${joeNoteId}', '${dealA}');
		commit;
	`);

	// Space out changed_at so newest-first order is deterministic across all 5 Dell items.
	await db.query(`
		begin;
		alter table deal_phase_change disable trigger stamp_change;
		alter table activity disable trigger stamp_change;
		alter table document disable trigger stamp_change;
		update deal_phase_change set changed_at = now() - interval '5 hours' where deal_id = '${dealA}';
		update activity set changed_at = now() - interval '2 hours' where id = '${noteId}';
		update activity set changed_at = now() - interval '1 hour' where id = '${callId}';
		update document set changed_at = now() - interval '20 minutes' where id = '${docId}';
		update activity set changed_at = now() - interval '10 minutes' where id = '${joeNoteId}';
		alter table deal_phase_change enable trigger stamp_change;
		alter table activity enable trigger stamp_change;
		alter table document enable trigger stamp_change;
		commit;
	`);

	const { response, body: joeView } = await read("joe");
	assert.equal(response.headers.get("cache-control"), "private, no-store");
	assert.equal(joeView.total, 5);
	assert.deepEqual(
		joeView.items.map((item) => ({
			kind: item.kind,
			partner_name: item.partner_name,
			deal_id: item.deal_id,
			deal_name: item.deal_name,
			summary: item.summary,
		})),
		[
			{
				kind: "document_filed",
				partner_name: "Dell",
				deal_id: dealB,
				deal_name: "Harbor Clinic Expansion",
				summary: "Filed LOI: Harbor-LOI-v2.pdf",
			},
			{
				kind: "deal_note",
				partner_name: "Dell",
				deal_id: dealB,
				deal_name: "Harbor Clinic Expansion",
				summary: "Logged a call",
			},
			{
				kind: "deal_note",
				partner_name: "Dell",
				deal_id: dealA,
				deal_name: "Northstar Lease",
				summary: "Logged a note",
			},
			{
				kind: "step_done",
				partner_name: "Dell",
				deal_id: dealA,
				deal_name: "Northstar Lease",
				summary: "Completed: Send counter LOI",
			},
			{
				kind: "phase_move",
				partner_name: "Dell",
				deal_id: dealA,
				deal_name: "Northstar Lease",
				summary: "Moved to Negotiation",
			},
		],
	);

	// Read-only partner session sees the exact same items.
	const { body: readOnlyView } = await read("joe", true);
	assert.deepEqual(readOnlyView, joeView);

	// Dell sees only Joe's action, never Dell's own.
	const { body: dellView } = await read("dell");
	assert.equal(dellView.total, 1);
	assert.equal(dellView.items[0]?.partner_name, "Joe");
	assert.equal(dellView.items[0]?.kind, "deal_note");
	assert.equal(dellView.items[0]?.deal_id, dealA);
	assert.equal(dellView.items[0]?.summary, "Logged a note");
});

test("excludes viewer actions, background jobs, >48h items, checklist items, email sync, non-deal items, and non-partners", async (t) => {
	const { db, joe, dell, staff, client, dealA, read } = await fixture(t);

	const jobNote = randomUUID();
	const emailSync = randomUUID();
	const oldNote = randomUUID();
	const partyNote = randomUUID();
	const staffNote = randomUUID();
	const oldDoc = randomUUID();
	const jobDoc = randomUUID();

	await db.query(`
		begin;
		select set_config('engine.user_id', '${joe}', true);
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${dealA}', now() - interval '1 hour', 'research');
		commit;
	`);

	await db.query(`
		begin;
		select set_config('engine.job', 'mail_capture', true);
		select set_config('engine.user_id', '${dell}', true);
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${dealA}', now() - interval '50 minutes', 'closing');
		insert into next_step (deal_id, owner_party_id, what, resolution, done_at)
			values ('${dealA}', '${dell}', 'Job-closed step', 'done', now() - interval '40 minutes');
		insert into activity (id, kind, happened_at, summary) values ('${jobNote}', 'note', now() - interval '30 minutes', 'Auto summary');
		insert into activity_about (activity_id, deal_id) values ('${jobNote}', '${dealA}');
		insert into document (id, deal_id, kind, name, r2_bucket, r2_key, content_type, sha256, bytes)
			values ('${jobDoc}', '${dealA}', 'lease', 'Auto-Lease.pdf', 'deal_documents', 'sha256/${sha256("job-doc")}', 'application/pdf', '${sha256("job-doc")}', 512);
		commit;
	`);

	await db.query(`
		begin;
		select set_config('engine.user_id', '${dell}', true);
		-- Open step, checklist step with item_title, and >48h completed step must be excluded.
		insert into next_step (deal_id, owner_party_id, what)
			values ('${dealA}', '${dell}', 'Still open step');
		insert into next_step (deal_id, owner_party_id, what, item_title, source_ref, resolution, done_at)
			values ('${dealA}', '${dell}', 'Checklist detail', 'Review Lease Draft', 'item:1', 'done', now() - interval '1 hour');
		insert into next_step (deal_id, owner_party_id, what, resolution, done_at)
			values ('${dealA}', '${dell}', 'Old completed step', 'done', now() - interval '49 hours');
		insert into next_step (party_id, owner_party_id, what, resolution, done_at)
			values ('${client}', '${dell}', 'Non-deal party step', 'done', now() - interval '1 hour');
		-- Email activity on a deal, non-deal party note, and unfiled document must be excluded.
		insert into activity (id, kind, happened_at, summary) values ('${emailSync}', 'email', now() - interval '1 hour', 'Email sync');
		insert into activity_about (activity_id, deal_id) values ('${emailSync}', '${dealA}');
		insert into activity (id, kind, happened_at, summary) values ('${partyNote}', 'note', now() - interval '1 hour', 'Client note without deal');
		insert into activity_about (activity_id, party_id) values ('${partyNote}', '${client}');
		insert into document (name, r2_bucket, r2_key, content_type, sha256, bytes)
			values ('Unfiled.pdf', 'post_media', 'unfiled/1', 'application/pdf', '${sha256("unfiled")}', 256);
		-- Rows that will be backdated >48h.
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${dealA}', now() - interval '50 hours', 'negotiation');
		insert into activity (id, kind, happened_at, summary) values ('${oldNote}', 'note', now() - interval '50 hours', 'Old note');
		insert into activity_about (activity_id, deal_id) values ('${oldNote}', '${dealA}');
		insert into document (id, deal_id, kind, name, r2_bucket, r2_key, content_type, sha256, bytes)
			values ('${oldDoc}', '${dealA}', 'loi', 'Old-LOI.pdf', 'deal_documents', 'sha256/${sha256("old-doc")}', 'application/pdf', '${sha256("old-doc")}', 512);
		commit;
	`);

	await db.query(`
		begin;
		select set_config('engine.user_id', '${staff}', true);
		insert into activity (id, kind, happened_at, summary) values ('${staffNote}', 'note', now() - interval '10 minutes', 'Non-partner note');
		insert into activity_about (activity_id, deal_id) values ('${staffNote}', '${dealA}');
		commit;
	`);

	await db.query(`
		begin;
		alter table deal_phase_change disable trigger stamp_change;
		alter table activity disable trigger stamp_change;
		alter table document disable trigger stamp_change;
		update deal_phase_change set changed_at = now() - interval '50 hours' where deal_id = '${dealA}' and phase = 'negotiation';
		update activity set changed_at = now() - interval '50 hours' where id = '${oldNote}';
		update document set changed_at = now() - interval '50 hours' where id = '${oldDoc}';
		alter table deal_phase_change enable trigger stamp_change;
		alter table activity enable trigger stamp_change;
		alter table document enable trigger stamp_change;
		commit;
	`);

	const { body } = await read("joe");
	assert.deepEqual(body, { total: 0, items: [] });
});

test("caps returned items at 20 while reporting exact total newest-first", async (t) => {
	const { db, dell, dealA, read } = await fixture(t);

	const ids: string[] = [];
	for (let i = 1; i <= 23; i++) {
		const id = randomUUID();
		ids.push(id);
		await db.query(`
			begin;
			select set_config('engine.user_id', '${dell}', true);
			insert into activity (id, kind, happened_at, summary)
				values ('${id}', 'note', now() - interval '${24 - i} minutes', 'Note number ${i}');
			insert into activity_about (activity_id, deal_id) values ('${id}', '${dealA}');
			commit;
		`);
		await db.query(`
			begin;
			alter table activity disable trigger stamp_change;
			update activity set changed_at = now() - interval '${24 - i} minutes' where id = '${id}';
			alter table activity enable trigger stamp_change;
			commit;
		`);
	}

	const { body } = await read("joe");
	assert.equal(body.total, 23);
	assert.equal(body.items.length, 20);
	assert.equal(body.items[0]?.id, `activity:${ids[22]}:${dealA}`);
	assert.equal(body.items[0]?.summary, "Logged a note");
	assert.equal(body.items[19]?.id, `activity:${ids[3]}:${dealA}`);
	assert.equal(body.items[19]?.summary, "Logged a note");
});

test("hides free-form note and call body text including emails and UUIDs from Home", async (t) => {
	const { dealA, dealB, read, post } = await fixture(t);

	const noteEmail = "private.contact@example.test";
	const noteUuid = randomUUID();
	const callEmail = "broker.direct@example.test";
	const callUuid = randomUUID();

	await post(
		"dell",
		"/api/engine/activities",
		{
			idempotency_key: randomUUID(),
			kind: "note",
			about: [{ deal_id: dealA }],
			summary: `Spoke with ${noteEmail} about ref ${noteUuid} and private concession.`,
		},
		201,
	);
	await post(
		"dell",
		"/api/engine/activities",
		{
			idempotency_key: randomUUID(),
			kind: "call",
			about: [{ deal_id: dealB }],
			summary: `Called ${callEmail} re ${callUuid} confidential terms.`,
		},
		201,
	);

	const { body } = await read("joe");
	assert.equal(body.total, 2);
	const serialized = JSON.stringify(body);
	assert.doesNotMatch(serialized, new RegExp(noteEmail, "i"));
	assert.doesNotMatch(serialized, new RegExp(noteUuid, "i"));
	assert.doesNotMatch(serialized, new RegExp(callEmail, "i"));
	assert.doesNotMatch(serialized, new RegExp(callUuid, "i"));
	assert.doesNotMatch(serialized, /private concession|confidential terms/i);
	assert.equal(
		body.items.find((item) => item.deal_id === dealA)?.summary,
		"Logged a note",
	);
	assert.equal(
		body.items.find((item) => item.deal_id === dealB)?.summary,
		"Logged a call",
	);
});

test("credits the partner who completed a next step even after the other partner edits its wording", async (t) => {
	const { db, dealA, read, post } = await fixture(t);

	const created = await post(
		"joe",
		"/api/engine/next-steps",
		{
			idempotency_key: randomUUID(),
			deal_id: dealA,
			what: "Send revised LOI",
		},
		201,
	);
	const stepId = String(created.next_step_id);

	await post("joe", `/api/engine/next-steps/${stepId}/end`, {
		idempotency_key: randomUUID(),
		base_version: created.change_id,
		resolution: "done",
	});

	const version = (
		await db.query<{ version: number }>(
			`select max(id)::int as version from change where table_name = 'next_step' and record = jsonb_build_object('id', $1::uuid)`,
			[stepId],
		)
	).rows[0]?.version;
	assert.equal(typeof version, "number");

	await post("dell", `/api/engine/next-steps/${stepId}/changes`, {
		idempotency_key: randomUUID(),
		seen_change_id: version,
		what: "Send final revised LOI",
	});

	const { body: dellView } = await read("dell");
	assert.equal(dellView.total, 1);
	assert.equal(dellView.items[0]?.kind, "step_done");
	assert.equal(dellView.items[0]?.partner_name, "Joe");
	assert.equal(dellView.items[0]?.summary, "Completed: Send final revised LOI");

	const { body: joeView } = await read("joe");
	assert.deepEqual(joeView, { total: 0, items: [] });
});

test("does not double-count the auto-generated successor note when completing a repeating step", async (t) => {
	const { db, dealA, read, post } = await fixture(t);

	const created = await post(
		"dell",
		"/api/engine/next-steps",
		{
			idempotency_key: randomUUID(),
			deal_id: dealA,
			what: "Check landlord TI draw",
			due_on: "2026-12-28",
			repeat_cadence: "every_week",
		},
		201,
	);
	const stepId = String(created.next_step_id);

	const ended = await post("dell", `/api/engine/next-steps/${stepId}/end`, {
		idempotency_key: randomUUID(),
		base_version: created.change_id,
		resolution: "done",
	});
	const successor = ended.successor as { activity_id?: string } | undefined;
	assert.ok(successor?.activity_id, "repeating completion created a successor");

	const count = (
		await db.query<{ count: number }>(
			`select count(*)::int as count from activity where id = $1::uuid`,
			[successor.activity_id],
		)
	).rows[0]?.count;
	assert.equal(count, 1, "successor note exists in activity");

	const { body: joeView } = await read("joe");
	assert.equal(joeView.total, 1);
	assert.deepEqual(
		joeView.items.map((item) => ({
			kind: item.kind,
			partner_name: item.partner_name,
			deal_id: item.deal_id,
			summary: item.summary,
		})),
		[
			{
				kind: "step_done",
				partner_name: "Dell",
				deal_id: dealA,
				summary: "Completed: Check landlord TI draw",
			},
		],
	);
});
