import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { z } from "zod";
import { withPartnerAuth } from "../partner-auth.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { partnerApp } from "../worker.ts";
import type { EvidenceRef, ProposalAction } from "./actions.ts";
import { credential, digest } from "./grants.ts";

const issuer = "https://app.example.test";
const resource = "https://engine.example.test/mcp";
const secret = randomBytes(32).toString("hex");

test("signed-in Claude proposal review", async (t) => {
	const {
		db,
		setup,
		cleanup,
		connectionString,
		readerUrl,
		writerUrl,
		request,
	} = doorTest();
	await setup();
	const authRole = `review_${randomUUID().replaceAll("-", "")}`;
	t.after(async () => {
		await db.query(`rollback; drop role if exists ${authRole}`);
		await cleanup();
	});
	await db.query(await readSchema("partner-auth.sql"));
	const authUrl = new URL(connectionString);
	authUrl.username = authRole;
	const auth = { appOrigin: issuer, connectionString: authUrl.href, secret };
	const joe = randomUUID();
	const dell = randomUUID();
	const deal = randomUUID();
	const twin = randomUUID();
	const client = randomUUID();
	const step = randomUUID();
	const followUp = randomUUID();
	const call = randomUUID();
	const date = randomUUID();
	const invoice = randomUUID();
	const noteId = randomUUID();

	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		create role ${authRole} login in role engine_partner_auth;
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Joe'), ('${dell}', 'person', 'Example Dell'),
			('${client}', 'company', 'Example Client');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into role (slug, label) values ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		update party set how_found = 'referral' where id = '${client}';
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into client (party_id) values ('${client}');
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example Office', '${joe}'), ('${twin}', 'Example Office', '${joe}');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${client}', 'client');
		insert into phase (slug, label) values ('closed', 'Closed') on conflict do nothing;
		insert into deal_phase_change (deal_id, phase, happened_at) values ('${deal}', 'closed', '2026-01-01');
		insert into activity (id, kind, happened_at, summary) values
			('${call}', 'call', '2026-01-01', 'Example call'),
			('${noteId}', 'note', '2026-01-01', 'Saved note');
		insert into activity_about (activity_id, deal_id) values ('${call}', '${deal}'), ('${noteId}', '${deal}');
		insert into next_step (id, deal_id, owner_party_id, what, call_activity_id, call_evidence_quote) values
			('${step}', '${deal}', '${joe}', 'Review terms', null, null),
			('${followUp}', '${deal}', '${joe}', 'Call back', '${call}', 'Please call back');
		insert into commission_tier (user_id, from_deal, partner_user_id, closing_share) values ('${joe}', 1, '${dell}', 0.8);
		insert into commission (deal_id, gross) values ('${deal}', 1000);
		insert into commission_payment (id, deal_id, amount, invoiced_on)
			values ('${invoice}', '${deal}', 12.34, '2026-01-02');
		insert into critical_date (id, deal_id, kind, due_on, source) values
			('${date}', '${deal}', 'other', '2026-01-03', 'manual');
		commit;`);

	async function signIn(slug: string, owner: string) {
		await db.query(
			`insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
			values ($1, $2, 'Example Partner', $1 || '@example.test', true, now(), now())`,
			[slug, owner],
		);
		await db.query(
			`insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
			values ($1, $1, 'google', $1, now(), now())`,
			[slug],
		);
		const { token } = await withPartnerAuth(auth, async ({ auth }) =>
			(await auth.$context).internalAdapter.createSession(slug),
		);
		const signature = createHmac("sha256", secret)
			.update(token)
			.digest("base64");
		return `__Host-doctorcre_session=${encodeURIComponent(`${token}.${signature}`)}`;
	}
	const joeCookie = await signIn("joe", joe);
	const dellCookie = await signIn("dell", dell);
	const env = {
		PARTNER_APP_ORIGIN: issuer,
		PARTNER_AUTH_SECRET: secret,
		PARTNER_AUTH_DATABASE: { connectionString: authUrl.href },
		DATABASE: { connectionString: readerUrl },
		DATABASE_WRITER: { connectionString: writerUrl },
		OWN_CLAUDE_RESOURCE: resource,
	};
	const path = (id: string) => `${issuer}/api/engine/claude/review/${id}`;
	async function open(id: string, cookie = joeCookie, status = 200) {
		const response = await partnerApp.request(
			path(id),
			{ headers: { Cookie: cookie } },
			env,
		);
		assert.equal(response.status, status);
		assert.equal(response.headers.get("Cache-Control"), "no-store");
		return response.json();
	}

	async function grant() {
		const {
			rows: [row],
		} = await db.query<{ id: string }>(
			`insert into doctorcre_auth.claude_grant
			(id, partner_id, client_id, client_name, callback, issuer, resource, scopes, created_at, expires_at)
			values (gen_random_uuid(), $1, 'example', 'Example Claude', 'https://example.test/callback', $2, $3,
				array['mcp:propose'], now(), now() + interval '720 hours')
			returning id`,
			[joe, issuer, resource],
		);
		assert.ok(row);
		return row.id;
	}

	const connection = await grant();
	const dealHref = (id: string) => `${issuer}/deals?deal=${id}`;
	type Evidence = EvidenceRef & { label: string; href: string };
	const record = (id: string): Evidence => ({
		kind: "deal",
		id,
		label: "Example Office",
		href: dealHref(id),
	});
	const ordinary: Evidence = {
		kind: "step",
		id: step,
		label: "Review terms",
		href: dealHref(deal),
	};
	const postCall: Evidence = {
		kind: "step",
		id: followUp,
		label: "Call back",
		href: dealHref(deal),
	};
	const invoiceEvidence: Evidence = {
		kind: "payment",
		id: invoice,
		label: "Invoice · 2026-01-02",
		href: `${issuer}/invoices`,
	};
	const dateEvidence: Evidence = {
		kind: "critical_date",
		id: date,
		label: "Other · 2026-01-03",
		href: dealHref(deal),
	};
	const note = {
		kind: "add_deal_note",
		deal_id: deal,
		text: "Keep <these> exact words",
	} satisfies ProposalAction;

	async function propose(
		action: ProposalAction,
		{
			evidence = [record(action.deal_id)],
			stepEvidence = [],
			grantId = connection,
			age = "0 minutes",
		}: {
			evidence?: Evidence[];
			stepEvidence?: Evidence[];
			grantId?: string;
			age?: string;
		} = {},
	) {
		const {
			rows: [row],
		} = await db.query<{ id: string; save_key: string; expires_at: Date }>(
			`insert into claude_proposal
			 (owner_user_id, grant_id, issuer, resource, request_id, request_hash, deal_id, action, evidence, step_evidence, created_at, expires_at)
			 values ($1, $2, $3, $4, gen_random_uuid(), repeat('0', 64), $5, $6, $7, $8,
				now() - $9::interval, now() - $9::interval + interval '30 minutes')
			 returning id, save_key, expires_at`,
			[
				joe,
				grantId,
				issuer,
				resource,
				action.deal_id,
				action,
				JSON.stringify(evidence),
				JSON.stringify(stepEvidence),
				age,
			],
		);
		assert.ok(row);
		return row;
	}
	async function version(table: string, id: string) {
		const {
			rows: [row],
		} = await db.query<{ version: number }>(
			"select max(id)::float8 as version from change where table_name = $1 and record = jsonb_build_object('id', $2::uuid)",
			[table, id],
		);
		assert.ok(row?.version);
		return row.version;
	}

	await t.test(
		"opens the exact proposal created through the connector",
		async () => {
			const access = credential();
			await db.query(
				`insert into doctorcre_auth.claude_token
			 (digest, grant_id, grant_expires_at, kind, created_at, expires_at)
			 select $1, id, expires_at, 'access', now(), now() + interval '5 minutes'
			 from doctorcre_auth.claude_grant where id = $2`,
				[digest(access), connection],
			);
			const response = await request(
				{ job: "fixture" },
				"/mcp",
				{
					method: "POST",
					headers: {
						Authorization: `Bearer ${access}`,
						Accept: "application/json, text/event-stream",
						"Content-Type": "application/json",
					},
					body: JSON.stringify({
						jsonrpc: "2.0",
						id: 1,
						method: "tools/call",
						params: {
							name: "propose_save",
							arguments: {
								request_id: randomUUID(),
								action: note,
								evidence: [{ kind: "deal", id: deal }],
							},
						},
					}),
				},
				env,
			);
			assert.equal(response.status, 200);
			const {
				result: { structuredContent: pending },
			} = z
				.object({
					result: z.object({
						structuredContent: z.object({
							status: z.literal("pending"),
							proposal_id: z.uuid(),
							review_url: z.string(),
							expires_at: z.iso.datetime(),
						}),
					}),
				})
				.parse(await response.json());
			assert.equal(
				pending.review_url,
				`${issuer}/claude/review/${pending.proposal_id}`,
			);
			const review = z
				.object({
					proposal_id: z.uuid(),
					expires_at: z.iso.datetime(),
					action: z.unknown(),
					evidence: z.unknown(),
				})
				.parse(await open(pending.proposal_id));
			assert.equal(review.proposal_id, pending.proposal_id);
			assert.equal(review.expires_at, pending.expires_at);
			assert.deepEqual(review.action, note);
			assert.deepEqual(review.evidence, [record(deal)]);
		},
	);

	await t.test(
		"requires the owner session and hides unknown, malformed and foreign IDs",
		async () => {
			const { id } = await propose(note);
			assert.deepEqual(await open(id, "", 401), {
				error: "unauthorized",
				state: "sign_in_required",
			});
			const unavailable = { error: "unavailable" };
			assert.deepEqual(await open(id, dellCookie, 404), unavailable);
			assert.deepEqual(await open(randomUUID(), joeCookie, 404), unavailable);
			assert.deepEqual(await open("not-a-uuid", joeCookie, 404), unavailable);
			assert.deepEqual(await open("%E0", joeCookie, 404), unavailable);
		},
	);

	await t.test(
		"shows the exact five actions and both kinds of step without writes",
		async () => {
			const stepVersion = await version("next_step", step);
			const callVersion = await version("next_step", followUp);
			const snapshot = async () =>
				(
					await db.query(`select
			(select jsonb_agg(d order by id) from deal d) deals,
			(select jsonb_agg(s order by id) from next_step s) steps,
			(select jsonb_agg(p order by id) from commission_payment p) payments,
			(select jsonb_agg(d order by id) from critical_date d) dates,
			(select jsonb_agg(p order by id) from claude_proposal p) proposals,
			(select count(*) from activity) activities,
			(select count(*) from change) changes,
			(select count(*) from save_receipt) receipts`)
				).rows;
			const complete = {
				kind: "complete_deal_actions",
				deal_id: deal,
				ordinary_step: { next_step_id: step, base_version: stepVersion },
				post_call_actions: [
					{ next_step_id: followUp, base_version: callVersion },
				],
				outcome: "Terms reviewed",
			} satisfies ProposalAction;
			const cases = [
				{ action: note, effects: ["Add a note to the deal's activity."] },
				{
					action: { ...note, deal_id: twin },
					effects: ["Add a note to the deal's activity."],
				},
				{
					action: {
						kind: "set_next_step",
						deal_id: deal,
						what: "Send the terms",
						due_on: null,
						seen_current_step: { next_step_id: step, change_id: stepVersion },
						seen_call_follow_up: {
							next_step_id: followUp,
							change_id: callVersion,
						},
					},
					stepEvidence: [ordinary, postCall],
					effects: ["Cancel the reviewed steps and add the new next step."],
				},
				{
					action: complete,
					stepEvidence: [ordinary, postCall],
					effects: [
						"Complete the reviewed actions and record the quoted outcome on each.",
					],
				},
				{
					action: { ...complete, ordinary_step: null },
					stepEvidence: [postCall],
					effects: [
						"Complete the reviewed actions and record the quoted outcome on each.",
					],
				},
				{
					action: {
						kind: "add_critical_date",
						deal_id: deal,
						kind_label: "Other",
						due_on: "2026-01-05",
						source: "Example source",
						note: "Example date note",
					},
					evidence: [record(deal), dateEvidence],
					effects: ["Add and open the critical date on the deal."],
				},
				{
					action: {
						kind: "mark_paid",
						deal_id: deal,
						commission_id: invoice,
						base_version: await version("commission_payment", invoice),
						received_on: "2026-01-05",
					},
					evidence: [record(deal), invoiceEvidence],
					payment: {
						commission_id: invoice,
						invoiced_on: "2026-01-02",
						amount: "12.34",
						href: invoiceEvidence.href,
					},
					effects: ["Mark the selected invoice paid on the received date."],
				},
			] satisfies Array<{
				action: ProposalAction;
				evidence?: Evidence[];
				stepEvidence?: Evidence[];
				effects: string[];
				payment?: object;
			}>;

			for (const {
				action,
				evidence = [record(action.deal_id)],
				stepEvidence = [],
				effects,
				payment,
			} of cases) {
				const { id, save_key, expires_at } = await propose(action, {
					evidence,
					stepEvidence,
				});
				const before = await snapshot();
				const expected = {
					status: "pending",
					proposal_id: id,
					can_decide: true,
					record: record(action.deal_id),
					action,
					evidence,
					step_evidence: stepEvidence,
					effects,
					save_key,
					expires_at: expires_at.toISOString(),
					...(payment && { payment }),
				};
				assert.deepEqual(await open(id), expected);
				assert.deepEqual(await open(id), expected);
				assert.deepEqual(await snapshot(), before);
			}
		},
	);

	await t.test(
		"withholds all details on expiry, revocation, and access loss",
		async () => {
			const retired = randomUUID();
			const removedDate = randomUUID();
			await db.query(`begin;
				select set_config('engine.job', 'old_system', true);
				insert into deal (id, name, owner_user_id) values ('${retired}', 'Retired office', '${joe}');
				insert into critical_date (id, deal_id, kind, due_on, source) values
					('${removedDate}', '${deal}', 'other', '2026-01-03', 'manual');
				commit;`);
			const revokedGrant = await grant();
			const revoked = await propose(note, { grantId: revokedGrant });
			await db.query(
				"update doctorcre_auth.claude_grant set revoked_at = now() where id = $1",
				[revokedGrant],
			);
			const expiredGrant = await grant();
			const grantEnded = await propose(note, { grantId: expiredGrant });
			await db.query(
				`update doctorcre_auth.claude_grant
				set created_at = now() - interval '721 hours', expires_at = now() - interval '1 hour'
				where id = $1`,
				[expiredGrant],
			);
			const expired = await propose(note, { age: "31 minutes" });
			const lostDeal = await propose({ ...note, deal_id: retired });
			const lostEvidence = await propose(note, {
				evidence: [record(deal), { ...dateEvidence, id: removedDate }],
			});
			const denied = await propose(note);
			await db.query(
				"update claude_proposal set status = 'denied' where id = $1",
				[denied.id],
			);
			await db.query(`begin;
			select set_config('engine.job', 'old_system', true);
			delete from deal where id = '${retired}';
			delete from critical_date where id = '${removedDate}';
			commit;`);
			for (const [status, { id }] of [
				["revoked", revoked],
				["revoked", grantEnded],
				["expired", expired],
				["unavailable", lostDeal],
				["unavailable", lostEvidence],
				["denied", denied],
			] as const) {
				assert.deepEqual(await open(id), {
					status,
					proposal_id: id,
					can_decide: false,
				});
			}
		},
	);

	await t.test(
		"shows the committed receipt only while its evidence, target and result are accessible",
		async (t) => {
			t.after(async () => {
				await db.query(`begin;
					select set_config('engine.job', 'old_system', true);
					insert into activity_about (activity_id, deal_id) values ('${noteId}', '${deal}') on conflict do nothing;
					update next_step set owner_party_id = '${joe}' where id = '${step}' and owner_party_id <> '${joe}';
					commit;`);
			});
			const evidence = [record(deal), ordinary];
			const { id, save_key } = await propose(note, {
				evidence,
				age: "31 minutes",
			});
			const result = { kind: "activity", id: noteId, href: dealHref(deal) };
			const {
				rows: [receipt],
			} = await db.query<{ created_at: Date }>(
				`insert into save_receipt (idempotency_key, verb, request_hash, answer, knowledge_user_id)
			values ($1, 'claude', repeat('0', 64), $2, $3) returning created_at`,
				[save_key, { result }, joe],
			);
			assert.ok(receipt);
			await db.query(
				"update claude_proposal set status = 'saved' where id = $1",
				[id],
			);
			const saved = { status: "saved", proposal_id: id, can_decide: false };
			assert.deepEqual(await open(id), {
				...saved,
				confirmed_at: receipt.created_at.toISOString(),
				result,
			});
			await db.query(`begin;
			select set_config('engine.job', 'old_system', true);
			delete from activity_about where activity_id = '${noteId}' and deal_id = '${deal}';
			commit;`);
			assert.deepEqual(await open(id), {
				...saved,
				confirmed_at: receipt.created_at.toISOString(),
			});
			await db.query(`begin;
			select set_config('engine.job', 'old_system', true);
			insert into activity_about (activity_id, deal_id) values ('${noteId}', '${deal}');
			update next_step set owner_party_id = '${dell}' where id = '${step}';
			commit;`);
			assert.deepEqual(await open(id), {
				...saved,
				confirmed_at: receipt.created_at.toISOString(),
			});
		},
	);
});
