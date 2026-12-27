import assert from "node:assert/strict";
import { createECDH, randomUUID } from "node:crypto";
import { test } from "node:test";
import {
	partnerThread,
	sendPartnerMessage,
} from "../deals/client-portal/messages.ts";
import { readHomeUpdates } from "../home-inbox-reviews-updates.ts";
import { nextPartnerRead } from "../next-connection.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import type { PortalViewer } from "./home.ts";
import {
	type NoticeBindings,
	retryPortalNotice,
	sendFileRequestNotice,
	sendFileReuploadNotice,
	sendMessageNotices,
	sendPortalInvite,
	sendTourPublishedNotices,
	sendWebsitePublishedNotices,
} from "./notices.ts";
import { type PortalBindings, routePortal } from "./router.ts";
import { cookieNames, randomToken, tokenDigest } from "./session.ts";
import { laneCFixture } from "./uploads.test-support.ts";

const origin = "https://client.example.test";
const appOrigin = "https://app.example.test";

type Thread = {
	viewer: PortalViewer;
	deal: PortalViewer["deals"][number];
	unread: number;
	last_seen_at: string | null;
	messages: { id: string; author: string; author_kind: string; body: string }[];
	composer: { csrf: string; idempotency_key: string } | null;
};
const read = async (response: Response) => (await response.json()) as Thread;
function assertGeneric(message: EmailMessageBuilder, ...hidden: string[]) {
	const shown = `${message.subject}\n${message.text}`;
	for (const leak of ["Example Deal", "broker", "DoctorCRE", "$", ...hidden])
		assert.ok(!shown.includes(leak), leak);
}
const vapid = createECDH("prime256v1");
const publicKey = vapid.generateKeys().toString("base64url");
const privateKey = Buffer.alloc(32);
vapid.getPrivateKey().copy(privateKey, 32 - vapid.getPrivateKey().length);

test("CP8 client messages land once in Activity and Home, and notices stay generic", async (t) => {
	const fixture = doorTest();
	const { db, setup, cleanup, connectionString } = fixture;
	await setup();
	t.after(cleanup);
	const portalLogin = new URL(connectionString);
	portalLogin.username = "engine_client_portal";
	portalLogin.password = "";
	const [owner, deal, contactA, contactB, emailA, emailB, ownerEmail, note] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	const otherPartner = randomUUID();
	const staff = randomUUID();
	const firstLine = `Example question ${"a".repeat(170)}`;
	const clientMessage = `${firstLine}\nabout zebra orchids`;
	const summary = `Example Contact A sent a portal message: "${firstLine.slice(0, 159)}…"`;
	await db.query(await readSchema("partner-auth.sql"));
	await db.query(await readSchema("add-partner-push-devices.sql"));
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Jordan Patel'), ('${otherPartner}', 'person', 'Sam Rivera'),
			('${contactA}', 'person', 'Example Contact A'),
			('${contactB}', 'person', 'Example Contact B'), ('${staff}', 'person', 'Example staff');
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', 'joe', true), ('${otherPartner}', 'dell', true), ('${staff}', 'staff', false);
		insert into role (slug, label) values ('client_contact', 'Client contact');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${owner}');
		insert into deal_party (deal_id, party_id, role) values
			('${deal}', '${contactA}', 'client_contact'), ('${deal}', '${contactB}', 'client_contact');
		insert into party_email (id, party_id, address, label, is_primary) values
			('${emailA}', '${contactA}', 'contact-a@example.test', 'work', true),
			('${emailB}', '${contactB}', 'contact-b@example.test', 'work', true),
			('${ownerEmail}', '${owner}', 'broker@example.test', 'work', true),
			(gen_random_uuid(), '${otherPartner}', 'other-broker@example.test', 'work', true);
		insert into portal_contact (party_id, email_id) values ('${contactA}', '${emailA}'), ('${contactB}', '${emailB}');
		insert into portal_enrollment (deal_id, party_id, deal_party_role, enrolled_by)
			select deal_id, party_id, role, '${owner}' from deal_party;
		insert into activity (id, kind, happened_at, summary) values ('${note}', 'note', now(), 'Example internal note');
		insert into activity_about (activity_id, deal_id) values ('${note}', '${deal}');
		commit;
	`);

	const published: {
		notices: { topic: string; audience: unknown; deal_id?: string | null }[];
		phonePushDueAt?: number;
	}[] = [];
	const sent: EmailMessageBuilder[] = [];
	const work: Promise<void>[] = [];
	const env: PortalBindings & NoticeBindings = {
		PORTAL_TURNSTILE_SITE_KEY: "fixture-widget",
		PORTAL_TURNSTILE_SECRET: "fixture-siteverify",
		PORTAL_SIGN_IN_LIMIT: { limit: async () => ({ success: true }) },
		CLIENT_PORTAL_ORIGIN: origin,
		CLIENT_PORTAL_DATABASE: { connectionString: portalLogin.href },
		PORTAL_SESSION_SECRET: randomToken(32),
		PARTNER_APP_ORIGIN: appOrigin,
		DATABASE_WRITER: { connectionString },
		PHONE_PUSH_VAPID_PUBLIC_KEY: publicKey,
		PHONE_PUSH_VAPID_PRIVATE_KEY: privateKey.toString("base64url"),
		PHONE_PUSH_VAPID_SUBJECT: "mailto:alerts@example.test",
		LIVE_CHANNEL: {
			getByName: () => ({
				fetch: async (request: Request) => {
					published.push(await request.json());
					return new Response(null, { status: 204 });
				},
			}),
		},
		PORTAL_MAIL: {
			async send(message) {
				assert.ok("subject" in message);
				sent.push(message);
				return { messageId: randomUUID() };
			},
		},
	};
	const tokens = { a: randomToken(32), b: randomToken(32) };
	await db.query(
		`insert into portal_session (digest, kind, party_id, email_id, expires_at) values
			($1, 'client', $2, $3, now() + interval '1 day'), ($4, 'client', $5, $6, now() + interval '1 day')`,
		[
			await tokenDigest(tokens.a),
			contactA,
			emailA,
			await tokenDigest(tokens.b),
			contactB,
			emailB,
		],
	);
	const check = (path: string, token: string, init: RequestInit = {}) =>
		routePortal(
			new Request(`${origin}${path}`, {
				...init,
				headers: { cookie: `${cookieNames.client}=${token}`, ...init.headers },
			}),
			env,
			(task) => {
				work.push(task);
			},
		);
	const thread = async (token: string) => {
		const response = await check(`/deals/${deal}/messages`, token);
		assert.equal(response.status, 200);
		return read(response);
	};
	const send = (token: string, csrf: string, body: string, key: string) =>
		check(`/deals/${deal}/messages`, token, {
			method: "POST",
			headers: { origin, "sec-fetch-site": "same-origin" },
			body: new URLSearchParams({ csrf, body, idempotency_key: key }),
		});
	const counts = async () =>
		(
			await db.query(`select
				(select count(*) from portal_message)::int as messages,
				(select count(*) from activity where summary = 'New client portal message')::int as activity,
				(select count(*) from home_update)::int as home,
				(select count(*) from partner_push_event)::int as pushes`)
		).rows[0];

	await t.test(
		"V-MS-01 a retried key saves one message and notifies both partners once",
		async () => {
			const opened = await thread(tokens.a);
			assert.deepEqual(opened.deal, {
				id: deal,
				name: "Example Deal",
				has_website: false,
				partner_first_name: "Joe",
			});
			assert.deepEqual(opened.messages, []);
			assert.ok(opened.composer);
			const { csrf, idempotency_key: key } = opened.composer;
			for (let attempt = 0; attempt < 2; attempt++) {
				const response = await send(tokens.a, csrf, clientMessage, key);
				assert.equal(response.status, 303);
				assert.equal(
					response.headers.get("location"),
					`/deals/${deal}/messages`,
				);
			}
			await Promise.all(work.splice(0));
			assert.deepEqual(await counts(), {
				messages: 1,
				activity: 1,
				home: 2,
				pushes: 2,
			});
			const [notice] = published;
			assert.ok(notice);
			assert.equal(published.length, 1, "the replay announces nothing");
			assert.ok(notice.phonePushDueAt);
			const {
				rows: [message],
			} = await db.query<{ id: string }>("select id from portal_message");
			assert.ok(message);
			for (const [user, userId] of [
				["joe", owner],
				["dell", otherPartner],
			] as const) {
				assert.ok(
					notice.notices.some(
						({ topic, audience }) =>
							topic === "home_update" &&
							JSON.stringify(audience) ===
								JSON.stringify({ kind: "user_tabs", userId }),
					),
				);
				const cards = await nextPartnerRead(fixture.readerUrl, user, (tx) =>
					readHomeUpdates(tx, userId, 20, "dashboard"),
				);
				assert.equal(cards.length, 1);
				assert.partialDeepStrictEqual(cards[0], {
					title: summary,
					tile: "inbox",
					kind_label: "Client portal",
					open_url: `/deals?deal=${deal}&tab=client-portal`,
					checklist_item_ref: `client-portal:message:${message.id}`,
					due_on: null,
					late_target: false,
				});
				const [status, updates] = await fixture.save(
					{ user },
					"updates?tab=client_portal",
					{},
					"GET",
				);
				assert.equal(status, 200);
				assert.partialDeepStrictEqual(updates, {
					unread_count: 1,
					updates: [{ source_id: cards[0]?.source_id, title: summary }],
					next_before: null,
				});
			}
			assert.ok(
				notice.notices.some(
					({ topic, deal_id }) => topic === "activity" && deal_id === deal,
				),
			);
			const { rows } = await db.query(
				`select a.summary, a.from_party_id from portal_message m join activity a on a.id = m.activity_id`,
			);
			assert.deepEqual(rows, [
				{ summary: "New client portal message", from_party_id: contactA },
			]);
			const changed = await db.query(
				`select count(*)::int as count from change where new_value::text like '%zebra%' or old_value::text like '%zebra%'`,
			);
			assert.equal(
				changed.rows[0].count,
				0,
				"the change history holds no message body",
			);
		},
	);

	await t.test("a refused send announces nothing", async () => {
		const { composer } = await thread(tokens.a);
		assert.ok(composer);
		const { csrf } = composer;
		assert.equal((await send(tokens.a, csrf, "   ", randomUUID())).status, 400);
		assert.equal(
			(await send(tokens.a, csrf, "Example", "not-a-key")).status,
			400,
		);
		assert.equal(
			(await send(tokens.a, "wrong", "Example", randomUUID())).status,
			403,
		);
		assert.equal(work.length, 0);
		assert.equal((await counts()).messages, 1);
	});

	await t.test(
		"MS-2 and MS-7 HEAD leaves the thread unread and GET marks it seen for just that contact",
		async () => {
			const path = `/deals/${deal}/messages`;
			const markers = async () =>
				(
					await db.query<{ party_id: string; last_seen_at: string }>(
						"select party_id, last_seen_at::text from portal_message_seen where deal_id = $1 order by party_id",
						[deal],
					)
				).rows;
			const before = await markers();
			assert.equal(
				(await read(await check(`/deals/${deal}`, tokens.b))).unread,
				1,
			);
			const head = await check(path, tokens.b, { method: "HEAD" });
			assert.equal(head.status, 200);
			assert.equal(head.headers.get("cache-control"), "private, no-store");
			assert.ok(head.headers.get("x-portal-csrf"));
			assert.equal(head.body, null);
			assert.deepEqual(await markers(), before);

			const get = await check(path, tokens.b);
			assert.equal(get.status, 200);
			assert.deepEqual([...get.headers], [...head.headers]);
			const first = await read(get);
			assert.ok(first.composer);
			assert.equal(first.last_seen_at, null);
			assert.equal(first.unread, 1);
			const after = await markers();
			assert.ok(after.some(({ party_id }) => party_id === contactB));
			assert.deepEqual(
				after.filter(({ party_id }) => party_id !== contactB),
				before,
			);
			assert.deepEqual(
				first.messages.map(
					({ author, author_kind, body }: Record<string, string>) => ({
						author,
						author_kind,
						body,
					}),
				),
				[
					{
						author: "Example Contact A",
						author_kind: "client",
						body: clientMessage,
					},
				],
			);
			const again = await thread(tokens.b);
			assert.ok(again.last_seen_at);
			assert.equal(again.unread, 0);
			const unread = await check(`/deals/${deal}`, tokens.b);
			assert.equal((await read(unread)).unread, 0);
		},
	);

	await t.test(
		"V-MS-04 an internal note never reaches the portal thread",
		async () => {
			const { messages } = await thread(tokens.a);
			assert.ok(
				messages.every(
					({ body }: { body: string }) => !body.includes("internal"),
				),
			);
			assert.equal(
				(await partnerThread(connectionString, deal)).messages.length,
				1,
			);
		},
	);

	await t.test(
		"MS-1, MS-5 and MS-6 a partner reply notifies each contact once, generically",
		async () => {
			const id = await sendPartnerMessage(
				connectionString,
				deal,
				owner,
				"Example reply\nwith details",
			);
			assert.ok(id);
			const partner = await partnerThread(connectionString, deal);
			assert.deepEqual(partner.visible_to, [
				"Example Contact A",
				"Example Contact B",
			]);
			assert.deepEqual(
				partner.messages.map(({ author_kind }) => author_kind),
				["client", "broker"],
			);
			await sendMessageNotices(env, id);
			await sendMessageNotices(env, id);
			assert.deepEqual(
				sent.map(({ to }) => to),
				["contact-a@example.test", "contact-b@example.test"],
			);
			for (const message of sent) {
				assert.deepEqual(message.from, {
					name: "Jordan Patel",
					email: "portal@doctorcre.com",
				});
				assert.equal(message.subject, "New message from Jordan Patel");
				assert.equal(
					message.text,
					`Jordan Patel sent you a new message in your client portal.\n\n${origin}/m/${id}\n\nSign in with this email address to read it.`,
				);
				assert.equal(message.replyTo, "broker@example.test");
				assert.equal(message.cc, "other-broker@example.test");
				assertGeneric(message, "Example reply");
			}
			const leaked = await db.query(
				`select count(*)::int as count from change where new_value::text like '%Example reply%'`,
			);
			assert.equal(leaked.rows[0].count, 0);
			const unread = await read(await check(`/deals/${deal}`, tokens.b));
			assert.equal(unread.unread, 1);
			const landing = await check(`/m/${id}`, tokens.b);
			assert.equal(landing.status, 303);
			assert.equal(landing.headers.get("location"), `/deals/${deal}/messages`);
			const signedOut = await check(`/m/${id}`, randomToken(32));
			assert.equal(signedOut.headers.get("location"), `/sign-in?next=${id}`);
			const afterSignIn = await check(`/?next=${id}`, tokens.b);
			assert.equal(
				afterSignIn.headers.get("location"),
				`/deals/${deal}/messages`,
			);
		},
	);

	await t.test(
		"staging notices and invites leave from the staging sender",
		async () => {
			env.ENGINE_ENVIRONMENT = "staging";
			sent.length = 0;
			const id = await sendPartnerMessage(
				connectionString,
				deal,
				otherPartner,
				"Example staging reply",
			);
			assert.ok(id);
			await sendMessageNotices(env, id);
			await sendPortalInvite(env, deal, contactA, otherPartner);
			await db.query(`delete from portal_mail_delivery where kind = 'invite';
				delete from save_receipt where verb = 'portal-invite'`);
			delete env.ENGINE_ENVIRONMENT;
			assert.equal(sent.length, 3);
			for (const message of sent) {
				assert.deepEqual(message.from, {
					name: "Sam Rivera",
					email: "portal-staging@doctorcre.com",
				});
				assert.equal(message.replyTo, "broker@example.test");
				assert.equal(message.cc, "broker@example.test");
			}
			assert.equal(sent[2]?.subject, "Sam Rivera shared your client portal");
		},
	);

	await t.test(
		"SH-1 concurrent and retried invites send once without a deal name or credential",
		async () => {
			sent.length = 0;
			await Promise.all([
				sendPortalInvite(env, deal, contactA, owner),
				sendPortalInvite(env, deal, contactA, owner),
			]);
			await sendPortalInvite(env, deal, contactA, owner);
			const [invite] = sent;
			assert.ok(invite);
			assert.equal(sent.length, 1);
			assert.equal(invite.to, "contact-a@example.test");
			assert.equal(invite.replyTo, "broker@example.test");
			assert.equal(invite.cc, "other-broker@example.test");
			assert.deepEqual(invite.from, {
				name: "Jordan Patel",
				email: "portal@doctorcre.com",
			});
			assert.equal(invite.subject, "Jordan Patel shared your client portal");
			assert.equal(
				invite.text,
				`Jordan Patel invited you to your client portal.\n\n${origin}/sign-in\n\nSign in with this email address. We'll email you a one-time sign-in link.`,
			);
			assertGeneric(invite);
			assert.ok(!/\/l\//.test(invite.text ?? ""));
			const { rows: deliveries } = await db.query(
				`select status from portal_mail_delivery where kind = 'invite' and (deal_id, party_id) = ($1, $2)`,
				[deal, contactA],
			);
			assert.deepEqual(deliveries, [{ status: "sent" }]);
			await db.query(
				`
				insert into save_receipt (idempotency_key, verb, request_hash, answer)
				select left(hash, 32)::uuid, 'portal-invite', hash, '{}'::jsonb from (
					select encode(sha256(convert_to('portal-invite:' || id::text, 'UTF8')), 'hex') as hash
					from portal_enrollment where (deal_id, party_id) = ($1, $2) and revoked_at is null
				) legacy`,
				[deal, contactB],
			);
			await sendPortalInvite(env, deal, contactB, owner);
			assert.equal(
				sent.length,
				1,
				"a legacy invite claim is still deduplicated",
			);
		},
	);

	await t.test(
		"an invite from a partner with a blank name uses the owner's name",
		async () => {
			sent.length = 0;
			await db.query(`
				begin; set local engine.job = 'old_system';
				update party set name = ' ' where id = '${otherPartner}';
				delete from portal_mail_delivery where kind = 'invite';
				delete from save_receipt where verb = 'portal-invite';
				commit;`);
			await sendPortalInvite(env, deal, contactA, otherPartner);
			assert.deepEqual(
				sent.map(({ from, subject }) => ({ from, subject })),
				[
					{
						from: { name: "Jordan Patel", email: "portal@doctorcre.com" },
						subject: "Jordan Patel shared your client portal",
					},
				],
			);
		},
	);
	const [plan, property, nextTour] = [randomUUID(), randomUUID(), randomUUID()];
	await t.test(
		"portal updates come from the acting partner, generically, once per active contact",
		async () => {
			sent.length = 0;
			const [website, tour, request, upload] = [
				randomUUID(),
				randomUUID(),
				randomUUID(),
				randomUUID(),
			];
			await db.query(`
				begin; set local engine.job = 'old_system';
				update party set name = 'Sam Rivera' where id = '${otherPartner}';
				insert into deal_client_website (slug, deal_id, client_party_id, password_hash, disabled_at)
					values ('example-update', '${deal}', '${contactA}', '$2b$12$' || repeat('a', 53), now());
				insert into deal_client_website_revision (slug, revision) values ('example-update', 1);
				insert into portal_release (id, deal_id, kind, website_slug, website_revision, released_by)
					values ('${website}', '${deal}', 'website_revision', 'example-update', 1, '${otherPartner}');
				insert into property (id, name, address) values ('${property}', 'Example property', '1 Example Way');
				insert into tour_plan (id, deal_id, planned_on) values ('${plan}', '${deal}', '2030-01-01');
				insert into tour_stop (tour_plan_id, property_id, position) values ('${plan}', '${property}', 1);
				insert into portal_tour_revision (id, tour_plan_id, plan_revision, itinerary)
					values ('${tour}', '${plan}', 1, '{"stops": []}');
				insert into portal_release (deal_id, kind, subject_id, released_by)
					values ('${deal}', 'tour_revision', '${tour}', '${otherPartner}');
				insert into portal_document_request (id, deal_id, party_id, label, requested_by)
					values ('${request}', '${deal}', '${contactB}', 'Example private label', '${otherPartner}');
				insert into portal_upload (id, request_id, deal_id, uploaded_by, attempt, quarantine_key, bytes, sha256,
					mime, state, review_note)
					values ('${upload}', '${request}', '${deal}', '${contactB}', gen_random_uuid(),
						'portal-quarantine/' || gen_random_uuid(), 10, repeat('b', 64), 'application/pdf',
						'needs_reupload', 'Example private note');
				commit;`);
			const twice = (send: () => Promise<void>) =>
				Promise.all([send(), send()]).then(send);
			const setContactB = (revoked: string) =>
				db.query(`begin; set local engine.job = 'old_system';
					update portal_contact set revoked_at = ${revoked} where party_id = '${contactB}'; commit;`);
			await setContactB("now()");
			await twice(() => sendWebsitePublishedNotices(env, deal, website));
			await setContactB("null");
			await twice(() => sendWebsitePublishedNotices(env, deal, website));
			await twice(() => sendTourPublishedNotices(env, deal, tour));
			await twice(() => sendFileRequestNotice(env, deal, request));
			await twice(() => sendFileReuploadNotice(env, deal, upload, owner));
			const from = (name: string) => ({ name, email: "portal@doctorcre.com" });
			const link = (page: string) =>
				`\n\n${origin}/deals/${deal}/${page}\n\nSign in with this email address to see it.`;
			const websiteUpdate = {
				from: from("Sam Rivera"),
				cc: "broker@example.test",
				subject: "Sam Rivera updated your property website",
				text: `Sam Rivera published an update to your property website in your client portal.${link("website")}`,
			};
			const tourUpdate = {
				from: from("Sam Rivera"),
				cc: "broker@example.test",
				subject: "Sam Rivera shared a tour plan",
				text: `Sam Rivera shared an updated tour plan in your client portal.${link("tours")}`,
			};
			assert.deepEqual(
				sent.map(({ from, to, cc, replyTo, subject, text }) => ({
					from,
					to,
					cc,
					replyTo,
					subject,
					text,
				})),
				[
					{ ...websiteUpdate, to: "contact-a@example.test" },
					{ ...websiteUpdate, to: "contact-b@example.test" },
					{ ...tourUpdate, to: "contact-a@example.test" },
					{ ...tourUpdate, to: "contact-b@example.test" },
					{
						from: from("Sam Rivera"),
						to: "contact-b@example.test",
						cc: "broker@example.test",
						subject: "Sam Rivera requested a document",
						text: `Sam Rivera asked you for a document in your client portal.${link("documents")}`,
					},
					{
						from: from("Jordan Patel"),
						to: "contact-b@example.test",
						cc: "other-broker@example.test",
						subject: "Jordan Patel needs another copy of a document",
						text: `Jordan Patel reviewed a document you uploaded and asked for a new copy.${link("documents")}`,
					},
				].map((message) => ({ ...message, replyTo: "broker@example.test" })),
			);
			for (const message of sent)
				assertGeneric(
					message,
					"Example private label",
					"Example private note",
					"example-update",
					"/l/",
				);

			sent.length = 0;
			const nextRequest = randomUUID();
			await db.query(`
				begin; set local engine.job = 'old_system';
				update portal_contact set revoked_at = now() where party_id = '${contactB}';
				update portal_enrollment set revoked_at = now() where party_id = '${contactA}';
				insert into portal_tour_revision (id, tour_plan_id, plan_revision, itinerary)
					values ('${nextTour}', '${plan}', 2, '{"stops": []}');
				update portal_release set withdrawn_at = now() where subject_id = '${tour}';
				insert into portal_release (deal_id, kind, subject_id, released_by)
					values ('${deal}', 'tour_revision', '${nextTour}', '${owner}');
				insert into portal_document_request (id, deal_id, party_id, label, requested_by)
					values ('${nextRequest}', '${deal}', '${contactA}', 'Example later label', '${owner}');
				commit;`);
			await sendTourPublishedNotices(env, deal, nextTour);
			await sendFileRequestNotice(env, deal, nextRequest);
			await sendWebsitePublishedNotices(env, deal, randomUUID());
			assert.deepEqual(
				sent,
				[],
				"revoked contacts and unknown releases get no mail",
			);
		},
	);

	await t.test(
		"one failed recipient still lets the others through and reports the failure",
		async () => {
			sent.length = 0;
			const tour = randomUUID();
			await db.query(`
				begin; set local engine.job = 'old_system';
				update portal_contact set revoked_at = null;
				update portal_enrollment set revoked_at = null;
				insert into portal_tour_revision (id, tour_plan_id, plan_revision, itinerary)
					values ('${tour}', '${plan}', 3, '{"stops": []}');
				insert into portal_release (deal_id, kind, subject_id, released_by)
					values ('${deal}', 'tour_revision', '${tour}', '${owner}');
				commit;`);
			await assert.rejects(
				sendTourPublishedNotices(
					{
						...env,
						PORTAL_MAIL: {
							async send(message) {
								assert.ok("subject" in message);
								if (message.to === "contact-a@example.test")
									throw new Error("Example bounce");
								sent.push(message);
								return { messageId: randomUUID() };
							},
						},
					},
					deal,
					tour,
				),
				/Portal notice unavailable/,
			);
			assert.deepEqual(
				sent.map(({ to }) => to),
				["contact-b@example.test"],
			);
			const [request, upload] = [randomUUID(), randomUUID()];
			await db.query(`
				begin; set local engine.job = 'old_system';
				update portal_release set withdrawn_at = now() where subject_id = '${nextTour}';
				insert into portal_document_request (id, deal_id, party_id, label, requested_by, state)
					values ('${request}', '${deal}', '${contactB}', 'Example pending label', '${owner}', 'in_review');
				insert into portal_upload (id, request_id, deal_id, uploaded_by, attempt, quarantine_key, bytes, sha256,
					mime, state)
					values ('${upload}', '${request}', '${deal}', '${contactB}', gen_random_uuid(),
						'portal-quarantine/' || gen_random_uuid(), 10, repeat('c', 64), 'application/pdf', 'in_review');
				commit;`);
			await sendTourPublishedNotices(env, deal, nextTour);
			await sendFileReuploadNotice(env, deal, upload, owner);
			assert.deepEqual(
				sent.map(({ to }) => to),
				["contact-b@example.test"],
				"a withdrawn tour and an upload still in review mail nobody",
			);
			const {
				rows: [failed],
			} = await db.query<{ id: string }>(
				"select id from portal_mail_delivery where kind = 'tour' and subject_ref = $1 and status = 'failed'",
				[tour],
			);
			assert.ok(failed);
			assert.equal(
				(await retryPortalNotice(env, deal, contactA, failed.id))?.status,
				"sent",
			);
			assert.equal(
				await retryPortalNotice(env, deal, contactA, failed.id),
				undefined,
			);
			assert.deepEqual(
				sent.map(({ to }) => to),
				["contact-b@example.test", "contact-a@example.test"],
			);
			assert.deepEqual(sent[1]?.from, {
				name: "Jordan Patel",
				email: "portal@doctorcre.com",
			});
		},
	);
});

test("S03 two contacts' differing replies both stay visible and reach both partners", async (t) => {
	const f = await laneCFixture(t);
	const partnerB = randomUUID();
	await f.db.query(`
		begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${partnerB}', 'person', 'Example second partner');
		insert into app_user (id, slug, is_account_partner) values ('${partnerB}', 'partner_b', true);
		commit;`);
	const reply = (who: "member" | "other", body: string) =>
		f.client(
			`/deals/${f.deal}/messages`,
			{
				method: "POST",
				headers: { "Content-Type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({ body, idempotency_key: randomUUID() }),
			},
			who,
		);
	assert.equal(
		(await reply("member", "Example yes, the lease works")).status,
		303,
	);
	assert.equal(
		(await reply("other", "Example no, wait for the new terms")).status,
		303,
	);
	await f.pending();

	const thread = await partnerThread(f.connectionString, f.deal);
	assert.deepEqual(
		thread.messages.map(({ author, author_kind, body }) => ({
			author,
			author_kind,
			body,
		})),
		[
			{
				author: "Example client",
				author_kind: "client",
				body: "Example yes, the lease works",
			},
			{
				author: "Example co-contact",
				author_kind: "client",
				body: "Example no, wait for the new terms",
			},
		],
	);
	assert.deepEqual(thread.awaiting_reply, [
		"Example client",
		"Example co-contact",
	]);
	for (const who of ["member", "other"] as const) {
		const seen = await read(
			await f.client(`/deals/${f.deal}/messages`, {}, who),
		);
		assert.deepEqual(
			seen.messages.map(({ author, body }) => `${author}: ${body}`),
			[
				"Example client: Example yes, the lease works",
				"Example co-contact: Example no, wait for the new terms",
			],
		);
	}
	const { rows } = await f.db.query(
		"select user_id, what from home_update where deal_id = $1 order by user_id, what",
		[f.deal],
	);
	assert.deepEqual(
		rows,
		[f.owner, partnerB].sort().flatMap((user_id) => [
			{
				user_id,
				what: 'Example client sent a portal message: "Example yes, the lease works"',
			},
			{
				user_id,
				what: 'Example co-contact sent a portal message: "Example no, wait for the new terms"',
			},
		]),
	);

	assert.ok(
		await sendPartnerMessage(
			f.connectionString,
			f.deal,
			f.owner,
			"Example both noted",
		),
	);
	assert.deepEqual(
		(await partnerThread(f.connectionString, f.deal)).awaiting_reply,
		[],
	);
});
