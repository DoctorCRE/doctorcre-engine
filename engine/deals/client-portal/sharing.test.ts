import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import { sendMessageNotices } from "../../client-portal/notices.ts";
import type { PartnerSession } from "../../partner-auth.ts";
import { copyTest } from "../../test-copy.ts";
import type { PartnerPortalEnv } from "./access.ts";
import { partnerPortalMessages } from "./messages.ts";
import { enrollContact, partnerPortalSharing } from "./sharing.ts";

test("SH-1 enrollment takes only the deal's client contacts and one mailbox per contact", async (t) => {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	const [owner, deal, contact, other, vendor, email, sharedOther, vendorEmail] =
		[
			randomUUID(),
			randomUUID(),
			randomUUID(),
			randomUUID(),
			randomUUID(),
			randomUUID(),
			randomUUID(),
			randomUUID(),
		];
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Broker'), ('${contact}', 'person', 'Example Contact'),
			('${other}', 'person', 'Example Partner Contact'), ('${vendor}', 'person', 'Example Vendor');
		insert into app_user (id, slug) values ('${owner}', 'partner_a');
		insert into role (slug, label) values ('client_contact', 'Client contact'), ('vendor', 'Vendor');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${owner}');
		insert into deal_party (deal_id, party_id, role) values
			('${deal}', '${contact}', 'client_contact'), ('${deal}', '${other}', 'client_contact'),
			('${deal}', '${vendor}', 'vendor');
		insert into party_email (id, party_id, address, label) values
			('${email}', '${contact}', 'shared@example.test', 'work'),
			('${sharedOther}', '${other}', 'shared@example.test', 'work'),
			('${vendorEmail}', '${vendor}', 'vendor@example.test', 'work');
		commit;
	`);
	const stamp = { connection: connectionString, deal, user: owner };
	assert.equal(await enrollContact(stamp, vendor, vendorEmail), "not_found");
	assert.equal(await enrollContact(stamp, contact, vendorEmail), "not_found");
	assert.equal(await enrollContact(stamp, contact, email), "enrolled");
	assert.equal(await enrollContact(stamp, other, sharedOther), "mailbox_taken");
	const { rows } = await db.query(
		`select party_id, deal_party_role, enrolled_by from portal_enrollment where revoked_at is null`,
	);
	assert.deepEqual(rows, [
		{
			party_id: contact,
			deal_party_role: "client_contact",
			enrolled_by: owner,
		},
	]);
});

test("the partner tab routes enroll, share, stop sharing and message through the deal path", async (t) => {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	const [owner, deal, contact, email, step, copy] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	const otherPartner = randomUUID();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Jordan Patel'),
			('${otherPartner}', 'person', 'Sam Rivera'), ('${contact}', 'person', 'Example Contact');
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', 'partner_a', true), ('${otherPartner}', 'partner_b', true);
		insert into role (slug, label) values ('client_contact', 'Client contact');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${owner}');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${contact}', 'client_contact');
		insert into party_email (id, party_id, address, label) values ('${email}', '${contact}', 'contact@example.test', 'work');
		insert into party_email (party_id, address, label, is_primary) values
			('${owner}', 'broker@example.test', 'work', true), ('${otherPartner}', 'other-broker@example.test', 'work', true);
		insert into next_step (id, deal_id, what, owner_party_id) values ('${step}', '${deal}', 'Pick tour dates', '${owner}');
		insert into playbook_snapshot (id, deal_id, prepared_by_user_id, content, input_hash, released_by_user_id, released_at)
			values ('${copy}', '${deal}', '${owner}', 'Example copy', repeat('a', 64), '${owner}', now());
		commit;
	`);
	const path = "/api/engine/deals/:deal/client-portal";
	let readOnly = false;
	const app = new Hono<PartnerPortalEnv>()
		.use(async (c, next) => {
			c.set("partnerSession", {
				id: "fixture-session",
				appUserId: owner,
				readOnly,
			} as PartnerSession);
			await next();
		})
		.all(`${path}/sharing/*`, partnerPortalSharing)
		.all(`${path}/messages/*`, partnerPortalMessages);
	const background: Promise<unknown>[] = [];
	const mails: EmailMessageBuilder[] = [];
	let mailFails = false;
	let provider: Promise<void> | undefined;
	const providerStarted = Promise.withResolvers<void>();
	const portalMail: Pick<SendEmail, "send"> = {
		async send(message) {
			assert.ok("subject" in message);
			mails.push(message);
			if (provider) {
				providerStarted.resolve();
				await provider;
			}
			if (mailFails) throw new Error("Synthetic provider diagnostic");
			return { messageId: randomUUID() };
		},
	};
	const call = (route: string, body?: unknown, dealId = deal) =>
		app.request(
			`/api/engine/deals/${dealId}/client-portal/${route}`,
			body === undefined ? {} : { method: "POST", body: JSON.stringify(body) },
			{
				DATABASE_WRITER: { connectionString },
				CLIENT_PORTAL_ORIGIN: "https://client.example.test",
				PORTAL_MAIL: portalMail,
			},
			{
				waitUntil: (work: Promise<unknown>) => background.push(work),
				passThroughOnException() {},
				props: {},
			},
		);

	assert.equal(
		(await call("sharing/enroll", { party: contact, email, invite: true }))
			.status,
		204,
	);
	assert.equal(background.length, 1);
	await background.shift();
	assert.deepEqual(
		mails.map(({ from, to, cc, replyTo, subject }) => ({
			from,
			to,
			cc,
			replyTo,
			subject,
		})),
		[
			{
				from: { name: "Jordan Patel", email: "portal@doctorcre.com" },
				to: "contact@example.test",
				cc: "other-broker@example.test",
				replyTo: "broker@example.test",
				subject: "Jordan Patel shared your client portal",
			},
		],
	);
	assert.match(mails[0]?.text ?? "", /^Jordan Patel invited you/);
	await db.query(`
		insert into portal_session (digest, kind, party_id, email_id, created_at, last_seen_at, expires_at)
		values (repeat('a', 64), 'client', '${contact}', '${email}',
			'2026-12-01T10:00:00Z', '2026-12-01T11:00:00Z', '2026-12-02T10:00:00Z');
		insert into portal_session (digest, kind, party_id, deal_id, partner_user_id, partner_session_ref, expires_at)
		values (repeat('b', 64), 'preview', '${contact}', '${deal}', '${owner}', 'fixture-session', now() + interval '30 minutes');
	`);
	const shared = await call("sharing/releases", {
		kind: "next_step",
		subject: step,
	});
	assert.equal(shared.status, 201);
	const { id } = (await shared.json()) as { id: string };
	assert.equal(
		(
			await call("sharing/releases", {
				kind: "website_revision",
				subject: step,
			})
		).status,
		404,
	);
	assert.equal(
		(await call("sharing/releases", { kind: "client_copy", subject: copy }))
			.status,
		404,
		"a client copy reaches the portal only through its revalidated release",
	);
	type State = {
		portal_url: string;
		contacts: {
			enrolled: boolean;
			invited_at: string;
			last_email_at: string;
			last_email_kind: string;
			last_email_status: string;
			last_sign_in_at: string;
			failed_notices: {
				count: number;
				notices: { id: string; kind: string }[];
			};
		}[];
		releases: { id: string }[];
	};
	const readState = async () => {
		const response = await call("sharing/state");
		assert.equal(response.status, 200);
		const state = (await response.json()) as State;
		assert.doesNotMatch(
			JSON.stringify(state),
			/digest|fixture-session|Synthetic provider diagnostic/,
		);
		return state;
	};
	const state = await readState();
	assert.equal(state.portal_url, `https://client.example.test/deals/${deal}`);
	assert.deepEqual(
		state.contacts.map(({ enrolled }) => enrolled),
		[true],
	);
	assert.deepEqual(
		state.releases.map((release) => release.id),
		[id],
	);
	const [enrolled] = state.contacts;
	assert.ok(enrolled?.invited_at);
	assert.equal(enrolled.last_email_at, enrolled.invited_at);
	assert.equal(enrolled.last_email_kind, "invite");
	assert.equal(enrolled.last_email_status, "sent");
	assert.equal(
		new Date(enrolled.last_sign_in_at).toISOString(),
		"2026-12-01T10:00:00.000Z",
	);
	assert.deepEqual(enrolled.failed_notices, { count: 0, notices: [] });
	readOnly = true;
	assert.equal(
		(await call("sharing/resend-invite", { party: contact })).status,
		403,
	);
	readOnly = false;
	assert.equal(
		(await call("sharing/resend-invite", { party: randomUUID() })).status,
		404,
	);
	const resent = await call("sharing/resend-invite", { party: contact });
	assert.equal(resent.status, 200);
	assert.partialDeepStrictEqual(await resent.json(), { status: "sent" });
	assert.equal(mails[1]?.subject, mails[0]?.subject);
	assert.equal((await call(`sharing/releases/${id}/withdraw`, {})).status, 204);
	assert.equal((await call(`sharing/releases/${id}/withdraw`, {})).status, 404);
	assert.equal((await call("messages/send", { body: " " })).status, 400);
	mailFails = true;
	const finish = Promise.withResolvers<void>();
	provider = finish.promise;
	const sent = await call("messages/send", { body: "Example reply" });
	assert.equal(sent.status, 201);
	const message = (await sent.json()) as { id: string };
	assert.equal(background.length, 1, "client notices wait for the commit");
	await Promise.race([
		providerStarted.promise,
		background[0]?.then(() =>
			assert.fail("the provider did not receive the notice"),
		),
	]);
	try {
		assert.equal((await readState()).contacts[0]?.last_email_status, "pending");
		await sendMessageNotices(
			{
				DATABASE_WRITER: { connectionString },
				CLIENT_PORTAL_ORIGIN: "https://client.example.test",
				PORTAL_MAIL: portalMail,
			},
			message.id,
		);
		assert.equal(mails.length, 3, "the pending attempt owns the notice");
	} finally {
		finish.resolve();
	}
	await background.shift();
	provider = undefined;
	const failed = (await readState()).contacts[0];
	assert.equal(failed?.last_email_kind, "message");
	assert.equal(failed?.last_email_status, "failed");
	assert.equal(failed.failed_notices.count, 1);
	const [failure] = failed.failed_notices.notices;
	assert.equal(failure?.kind, "message");
	const attempt = { party: contact, delivery: failure.id };
	readOnly = true;
	assert.equal((await call("sharing/retry-notice", attempt)).status, 403);
	readOnly = false;
	assert.equal(
		(await call("sharing/retry-notice", { ...attempt, party: randomUUID() }))
			.status,
		404,
	);
	assert.equal(
		(await call("sharing/retry-notice", attempt, randomUUID())).status,
		404,
	);
	mailFails = false;
	const retries = await Promise.all([
		call("sharing/retry-notice", attempt),
		call("sharing/retry-notice", attempt),
	]);
	assert.deepEqual(
		retries.map((response) => response.status).sort(),
		[200, 404],
	);
	await sendMessageNotices(
		{
			DATABASE_WRITER: { connectionString },
			CLIENT_PORTAL_ORIGIN: "https://client.example.test",
			PORTAL_MAIL: portalMail,
		},
		message.id,
	);
	assert.equal(mails.length, 4);
	assert.deepEqual(mails[2], mails[3]);
	const recovered = (await readState()).contacts[0];
	assert.equal(recovered?.last_email_status, "sent");
	assert.deepEqual(recovered?.failed_notices, { count: 0, notices: [] });
	const { rows: deliveries } = await db.query(
		`
		select kind, status, error_code, sent_at is not null as sent
		from portal_mail_delivery where party_id = $1 order by attempted_at, id
	`,
		[contact],
	);
	assert.deepEqual(deliveries, [
		{ kind: "invite", status: "sent", error_code: null, sent: true },
		{ kind: "invite", status: "sent", error_code: null, sent: true },
		{
			kind: "message",
			status: "failed",
			error_code: "send_failed",
			sent: false,
		},
		{ kind: "message", status: "sent", error_code: null, sent: true },
	]);
	const thread = (await (await call("messages/thread")).json()) as {
		visible_to: string[];
	};
	assert.deepEqual(thread.visible_to, ["Example Contact"]);
	assert.equal(
		(await call("sharing/unenroll", { party: contact })).status,
		204,
	);
	assert.equal((await call("sharing/nothing")).status, 404);
	assert.equal(
		(await call("sharing/resend-invite", { party: contact })).status,
		404,
	);
});
