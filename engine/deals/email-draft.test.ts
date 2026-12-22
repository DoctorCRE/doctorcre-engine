import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import type { DealEmailDraftReceipt } from "../../shared/deals.ts";
import { docRoutes } from "../doc.ts";
import { type NextSaveEnv, userStamp } from "../next-door.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { partnerApp } from "../worker.ts";

const { db, setup, cleanup, save, writerUrl, readerUrl } = doorTest();
const authSecret = "test-secret-for-deal-email-draft-0001";
const joeId = randomUUID();
const dellId = randomUUID();
const dealId = randomUUID();
const attorneyId = randomUUID();
const blockedAttorneyId = randomUUID();
const companyId = randomUUID();
const companyContactId = randomUUID();
const dealFirmId = randomUUID();
const dealFirmContactId = randomUUID();
const outsidePartyId = randomUUID();

const joe = { user: "joe" };
const dell = { user: "dell" };
const cc = "partner-copy@example.test";
const appOrigin = "https://app.example.test";
const key = () => ({ idempotency_key: randomUUID() });

const docApp = new Hono<NextSaveEnv>()
	.use("/api/engine/doc/*", async (c, next) => {
		const slug = c.req.header("x-test-partner") ?? "joe";
		c.set("partner", { slug, display: slug });
		await next();
	})
	.use("/api/engine/doc/*", userStamp)
	.route("/api/engine/doc", docRoutes());

function docRequest(partner: string, path: string, init: RequestInit = {}) {
	return docApp.request(
		`https://engine.example.test/api/engine/doc${path}`,
		{
			...init,
			headers: { "x-test-partner": partner, ...init.headers },
		},
		{
			DATABASE_WRITER: { connectionString: writerUrl },
			DATABASE: { connectionString: readerUrl },
		},
	);
}

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug, label, category_of) values
			('vendor', 'Vendor', null),
			('attorney', 'Attorney', 'vendor');
		insert into party (id, kind, name) values
			('${joeId}', 'person', 'Joe Example'),
			('${dellId}', 'person', 'Dell Example'),
			('${attorneyId}', 'person', 'Example Counsel'),
			('${blockedAttorneyId}', 'person', 'Blocked Counsel'),
			('${companyId}', 'company', 'Blocked Firm LLC'),
			('${companyContactId}', 'person', 'Firm Associate'),
			('${dealFirmId}', 'company', 'Example Advisory LLC'),
			('${dealFirmContactId}', 'person', 'Example Associate'),
			('${outsidePartyId}', 'person', 'Outside Property Broker');
		insert into app_user (id, slug, is_account_partner) values
			('${joeId}', 'joe', true),
			('${dellId}', 'dell', true);
		insert into party_role (party_id, role) values
			('${attorneyId}', 'vendor'), ('${attorneyId}', 'attorney'),
			('${blockedAttorneyId}', 'vendor'), ('${blockedAttorneyId}', 'attorney');
		insert into party_company (person_id, company_id) values
			('${companyContactId}', '${companyId}'),
			('${dealFirmContactId}', '${dealFirmId}');
		insert into party_email (party_id, address, label, is_primary) values
			('${dellId}', '${cc}', 'work', true),
			('${attorneyId}', 'counsel@example.test', 'work', true),
			('${blockedAttorneyId}', 'blocked@example.test', 'work', true),
			('${companyContactId}', 'associate@blocked-firm.test', 'work', true),
			('${dealFirmContactId}', 'associate@deal-firm.test', 'work', true),
			('${outsidePartyId}', 'outside@example.test', 'work', true);
		insert into do_not_contact (party_id, reason) values
			('${blockedAttorneyId}', 'Client asked not to email'),
			('${companyId}', 'Firm requested no email');
		insert into deal (id, name, owner_user_id) values
			('${dealId}', 'Example Clinic Lease', '${joeId}');
		insert into deal_party (deal_id, party_id, role) values
			('${dealId}', '${attorneyId}', 'attorney'),
			('${dealId}', '${blockedAttorneyId}', 'attorney'),
			('${dealId}', '${dealFirmId}', 'vendor');
	commit;`);
	await db.query(await readSchema("partner-auth.sql"));
	await db.query(`insert into doctorcre_auth."user"
			(id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
		select slug, id, 'Example', slug || '@example.test', true, now(), now()
		from app_user where is_account_partner;
		insert into doctorcre_auth.account
			(id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
		select id, id, 'google', id, now(), now() from doctorcre_auth."user"`);
});

after(async () => {
	await db.query("rollback").catch(() => undefined);
	await cleanup();
});

test("saves a deal document draft into the acting partner's mailbox and exposes it at /doc/email-drafts/:id", async () => {
	const payload = {
		...key(),
		source_kind: "closing_room",
		label: "Closing coordination packet",
		recipients: ["Counsel@Example.Test"],
		subject: "  Example Clinic: closing coordination  ",
		body: "Hello,\n\nHere is where closing stands.",
	};
	const [status, draft] = await save(
		joe,
		`deals/${dealId}/email-draft`,
		payload,
	);
	assert.equal(status, 201);
	const saved = draft as unknown as DealEmailDraftReceipt;
	assert.equal(saved.draft_id, saved.turn_id);
	assert.equal(saved.version, 1);
	assert.equal(saved.state, "pending");
	assert.equal(saved.approved, false);
	assert.equal(saved.mailbox_user_id, joeId);
	assert.deepEqual(saved.target, { kind: "deal", id: dealId });
	assert.deepEqual(saved.recipients, ["counsel@example.test"]);
	assert.equal(saved.subject, "Example Clinic: closing coordination");
	assert.equal(saved.body, payload.body);
	assert.equal(
		saved.review_href,
		`/api/engine/doc/email-drafts/${saved.draft_id}`,
	);

	const { rows: turns } = await db.query<{
		context: Record<string, unknown>;
		answer: Record<string, unknown>;
	}>("select context, answer from doc_turn where id = $1", [saved.turn_id]);
	assert.equal(turns.length, 1);
	assert.deepEqual(turns[0]?.context, {
		kind: "deal",
		id: dealId,
		source_kind: "closing_room",
		label: "Closing coordination packet",
	});
	const proposal = (turns[0]?.answer as { proposal?: Record<string, unknown> })
		?.proposal;
	assert.equal(proposal?.kind, "new_email");
	assert.deepEqual(proposal?.target, {
		ref: { kind: "deal", id: dealId },
		label: "Example Clinic Lease",
		href: `/deals?deal=${dealId}`,
	});

	const joeCardRes = await docRequest("joe", `/email-drafts/${saved.draft_id}`);
	assert.equal(joeCardRes.status, 200);
	const card = (await joeCardRes.json()) as {
		id: string;
		conversation_id: string;
		mailbox_user_id: string;
		target_kind: string;
		target_id: string;
		recipients: string[];
		subject: string;
		body: string;
		version: number;
		approved: boolean;
		copies: unknown[];
	};
	assert.equal(card.id, saved.draft_id);
	assert.equal(card.conversation_id, saved.conversation_id);
	assert.equal(card.mailbox_user_id, joeId);
	assert.equal(card.target_kind, "deal");
	assert.equal(card.target_id, dealId);
	assert.deepEqual(card.recipients, ["counsel@example.test"]);
	assert.equal(card.subject, "Example Clinic: closing coordination");
	assert.equal(card.body, payload.body);
	assert.equal(card.version, 1);
	assert.equal(card.approved, false);
	assert.deepEqual(card.copies, []);

	// Partner mailbox privacy: Dell cannot read Joe's draft.
	const dellCardRes = await docRequest(
		"dell",
		`/email-drafts/${saved.draft_id}`,
	);
	assert.equal(dellCardRes.status, 404);

	// Replaying with the exact same idempotency key and payload returns the original draft.
	const [replayStatus, replay] = await save(
		joe,
		`deals/${dealId}/email-draft`,
		payload,
	);
	assert.equal(replayStatus, 201);
	assert.equal(replay.replayed, true);
	assert.equal(replay.draft_id, saved.draft_id);
	assert.equal(replay.conversation_id, saved.conversation_id);

	// Reusing the same idempotency key with a changed payload is refused with 409 key_reuse.
	const [conflictStatus, conflict] = await save(
		joe,
		`deals/${dealId}/email-draft`,
		{ ...payload, subject: "Changed subject" },
	);
	assert.equal(conflictStatus, 409);
	assert.equal(conflict.error, "key_reuse");

	const { rows: drafts } = await db.query(
		"select id from doc_email_draft where conversation_id = $1",
		[saved.conversation_id],
	);
	assert.equal(drafts.length, 1);
});

test("supports the three deal-party document source kinds and round-trips through approval", async () => {
	const cases = [
		{
			source_kind: "closing_room" as const,
			recipient: "counsel@example.test",
		},
		{
			source_kind: "contract_review" as const,
			recipient: "associate@deal-firm.test",
		},
		{
			source_kind: "buildout" as const,
			recipient: "counsel@example.test",
		},
	];
	for (const { source_kind, recipient } of cases) {
		const [status, draft] = await save(joe, `deals/${dealId}/email-draft`, {
			...key(),
			source_kind,
			label: `Draft from ${source_kind}`,
			recipients: [recipient],
			subject: `Subject for ${source_kind}`,
			body: `Body for ${source_kind}`,
		});
		assert.equal(status, 201);
		const saved = draft as unknown as DealEmailDraftReceipt;
		assert.equal(saved.state, "pending");

		const cardRes = await docRequest("joe", `/email-drafts/${saved.draft_id}`);
		assert.equal(cardRes.status, 200);

		const approvalRes = await docRequest(
			"joe",
			`/email-drafts/${saved.draft_id}/approval`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					idempotency_key: randomUUID(),
					version: saved.version,
					cc,
					recipients: saved.recipients,
					subject: saved.subject,
					body: saved.body,
					rewrite_id: null,
				}),
			},
		);
		assert.equal(approvalRes.status, 200);
		const approved = (await approvalRes.json()) as {
			approved: boolean;
			version: number;
			copies: Array<{ recipient: string }>;
		};
		assert.equal(approved.approved, true);
		assert.equal(approved.version, 2);
		assert.deepEqual(
			approved.copies.map((copy) => copy.recipient),
			[recipient],
		);
	}
});

test("refuses non-deal-party recipients at create time and rolls back draft rows", async () => {
	const beforeDrafts = Number(
		(await db.query<{ count: string }>("select count(*) from doc_email_draft"))
			.rows[0]?.count,
	);
	const beforeTurns = Number(
		(await db.query<{ count: string }>("select count(*) from doc_turn")).rows[0]
			?.count,
	);

	const [status, body] = await save(joe, `deals/${dealId}/email-draft`, {
		...key(),
		source_kind: "closing_room",
		label: "Outside counterparty note",
		recipients: ["outside@example.test"],
		subject: "Unlinked recipient draft",
		body: "Should not save.",
	});
	assert.equal(status, 409);
	assert.equal(body.error, "draft_changed");
	assert.equal(body.reason, "recipient_blocked");
	assert.equal(body.hold_reason, null);

	const afterDrafts = Number(
		(await db.query<{ count: string }>("select count(*) from doc_email_draft"))
			.rows[0]?.count,
	);
	const afterTurns = Number(
		(await db.query<{ count: string }>("select count(*) from doc_turn")).rows[0]
			?.count,
	);
	assert.equal(afterDrafts, beforeDrafts);
	assert.equal(afterTurns, beforeTurns);
});

test("refuses blocked direct and company-held recipients with 409 recipient_blocked", async () => {
	const [directStatus, directBody] = await save(
		joe,
		`deals/${dealId}/email-draft`,
		{
			...key(),
			source_kind: "contract_review",
			label: "Note to counsel",
			recipients: ["blocked@example.test"],
			subject: "Blocked counsel review",
			body: "Please review.",
		},
	);
	assert.equal(directStatus, 409);
	assert.equal(directBody.error, "draft_changed");
	assert.equal(directBody.reason, "recipient_blocked");
	assert.equal(directBody.hold_reason, "Client asked not to email");

	const [companyStatus, companyBody] = await save(
		joe,
		`deals/${dealId}/email-draft`,
		{
			...key(),
			source_kind: "buildout",
			label: "Missing-bid request",
			recipients: ["associate@blocked-firm.test"],
			subject: "Missing bid",
			body: "Please send pricing.",
		},
	);
	assert.equal(companyStatus, 409);
	assert.equal(companyBody.error, "draft_changed");
	assert.equal(companyBody.reason, "recipient_blocked");
	assert.equal(companyBody.hold_reason, "Firm requested no email");
});

test("refuses unknown deals with 404 and invalid inputs with 400", async () => {
	const valid = {
		source_kind: "contract_review",
		label: "Note to counsel",
		recipients: ["counsel@example.test"],
		subject: "Review package",
		body: "Attached is the review note.",
	};

	const [missingStatus, missingBody] = await save(
		joe,
		`deals/${randomUUID()}/email-draft`,
		{ ...key(), ...valid },
	);
	assert.equal(missingStatus, 404);
	assert.equal(missingBody.error, "not_found");

	const [badPathStatus] = await save(joe, "deals/not-a-uuid/email-draft", {
		...key(),
		...valid,
	});
	assert.equal(badPathStatus, 404);

	for (const bad of [
		{ ...key(), ...valid, recipients: [] },
		{ ...key(), ...valid, recipients: ["not-an-email"] },
		{
			...key(),
			...valid,
			recipients: ["counsel@example.test", "COUNSEL@EXAMPLE.TEST"],
		},
		{ ...key(), ...valid, source_kind: "unknown_source" },
		{ ...key(), ...valid, source_kind: "rfp_loi" },
		{ ...key(), ...valid, label: "   " },
		{ ...key(), ...valid, label: "a".repeat(161) },
		{ ...key(), ...valid, subject: "   " },
		{ ...key(), ...valid, body: "   " },
		{ ...key(), ...valid, extra: true },
	]) {
		const [status, body] = await save(joe, `deals/${dealId}/email-draft`, bad);
		assert.equal(status, 400);
		assert.equal(body.error, "invalid_field_value");
	}
});

test("refuses unauthenticated, missing CSRF, and read-only partner sessions through partnerApp", async () => {
	const url = `${appOrigin}/api/engine/deals/${dealId}/email-draft`;
	const body = JSON.stringify({
		...key(),
		source_kind: "closing_room",
		label: "Closing coordination packet",
		recipients: ["counsel@example.test"],
		subject: "Closing update",
		body: "Here is the closing packet.",
	});
	const authUrl = (await db.query("select current_database() as name")).rows[0]
		?.name;
	const adminUrl = new URL(writerUrl);
	adminUrl.username = "postgres";
	adminUrl.password = "";
	adminUrl.pathname = `/${authUrl}`;
	const env = {
		PARTNER_APP_ORIGIN: appOrigin,
		PARTNER_AUTH_SECRET: authSecret,
		PARTNER_AUTH_DATABASE: { connectionString: adminUrl.href },
		DATABASE: { connectionString: readerUrl },
		DATABASE_WRITER: { connectionString: writerUrl },
	};

	const unauth = await partnerApp.request(
		url,
		{
			method: "POST",
			headers: { "content-type": "application/json", origin: appOrigin },
			body,
		},
		env,
	);
	assert.equal(unauth.status, 401);

	async function cookieFor(slug: string, csrf: string, readOnly: boolean) {
		const token = randomUUID();
		await db.query(
			`insert into doctorcre_auth.session
				(id, "userId", token, origin, "csrfToken", "googleAuthenticatedAt", "createdAt", "expiresAt", "updatedAt", read_only)
			values ($1, $2, $1, $3, $4, now(), now(), now() + interval '15 minutes', now(), $5)`,
			[token, slug, appOrigin, csrf, readOnly],
		);
		const sig = createHmac("sha256", authSecret).update(token).digest("base64");
		return `__Host-doctorcre_session=${encodeURIComponent(`${token}.${sig}`)}`;
	}

	const roCsrf = randomUUID();
	const roCookie = await cookieFor("dell", roCsrf, true);
	const readOnlyRes = await partnerApp.request(
		url,
		{
			method: "POST",
			headers: {
				"content-type": "application/json",
				cookie: roCookie,
				origin: appOrigin,
				"sec-fetch-site": "same-origin",
				"x-carr-csrf": roCsrf,
			},
			body,
		},
		env,
	);
	assert.equal(readOnlyRes.status, 403);
	const roPayload = (await readOnlyRes.json()) as { error?: string };
	assert.equal(roPayload.error, "read_only_session");

	const rwCsrf = randomUUID();
	const rwCookie = await cookieFor("dell", rwCsrf, false);
	const missingCsrf = await partnerApp.request(
		url,
		{
			method: "POST",
			headers: {
				"content-type": "application/json",
				cookie: rwCookie,
				origin: appOrigin,
				"sec-fetch-site": "same-origin",
			},
			body,
		},
		env,
	);
	assert.equal(missingCsrf.status, 403);

	const rwRes = await partnerApp.request(
		url,
		{
			method: "POST",
			headers: {
				"content-type": "application/json",
				cookie: rwCookie,
				origin: appOrigin,
				"sec-fetch-site": "same-origin",
				"x-carr-csrf": rwCsrf,
			},
			body,
		},
		env,
	);
	assert.equal(rwRes.status, 201);
	const rwDraft = (await rwRes.json()) as DealEmailDraftReceipt;
	assert.equal(rwDraft.mailbox_user_id, dellId);

	// Confirm Dell's own writable session cannot collide with Joe's receipts and writes to Dell's mailbox.
	const [dellStatus, dellDraft] = await save(
		dell,
		`deals/${dealId}/email-draft`,
		{
			...key(),
			source_kind: "buildout",
			label: "Build-out · Missing bid",
			recipients: ["counsel@example.test"],
			subject: "Build-out package",
			body: "Attached is the build-out note.",
		},
	);
	assert.equal(dellStatus, 201);
	assert.equal(dellDraft.mailbox_user_id, dellId);
});
