import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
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
	const app = new Hono<PartnerPortalEnv>()
		.use(async (c, next) => {
			c.set("partnerSession", {
				id: "fixture-session",
				appUserId: owner,
			} as PartnerSession);
			await next();
		})
		.all(`${path}/sharing/*`, partnerPortalSharing)
		.all(`${path}/messages/*`, partnerPortalMessages);
	const background: Promise<unknown>[] = [];
	const mails: EmailMessageBuilder[] = [];
	const portalMail: Pick<SendEmail, "send"> = {
		async send(message) {
			assert.ok("subject" in message);
			mails.push(message);
			return { messageId: randomUUID() };
		},
	};
	const call = (route: string, body?: unknown) =>
		app.request(
			`/api/engine/deals/${deal}/client-portal/${route}`,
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
	const state = (await (await call("sharing/state")).json()) as {
		portal_url: string;
		contacts: { enrolled: boolean }[];
		releases: { id: string }[];
	};
	assert.equal(state.portal_url, `https://client.example.test/deals/${deal}`);
	assert.deepEqual(
		state.contacts.map(({ enrolled }) => enrolled),
		[true],
	);
	assert.deepEqual(
		state.releases.map((release) => release.id),
		[id],
	);
	assert.equal((await call(`sharing/releases/${id}/withdraw`, {})).status, 204);
	assert.equal((await call(`sharing/releases/${id}/withdraw`, {})).status, 404);
	assert.equal((await call("messages/send", { body: " " })).status, 400);
	const sent = await call("messages/send", { body: "Example reply" });
	assert.equal(sent.status, 201);
	assert.equal(background.length, 1, "client notices wait for the commit");
	await background.shift();
	const thread = (await (await call("messages/thread")).json()) as {
		visible_to: string[];
	};
	assert.deepEqual(thread.visible_to, ["Example Contact"]);
	assert.equal(
		(await call("sharing/unenroll", { party: contact })).status,
		204,
	);
	assert.equal((await call("sharing/nothing")).status, 404);
});
