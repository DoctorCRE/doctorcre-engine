import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { mailDue } from "./activity/mail-task.ts";
import { withPartnerAuth } from "./partner-auth.ts";
import { copyTest, PRE_PARTY_MAIL_FILING, readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";
import { blockedBy } from "./test-lock.ts";
import { partnerApp } from "./worker.ts";

const { db, setup, cleanup, save, request, writerUrl, connectionString } =
	doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [USER, CLIENT, DEAL, EMAIL, OTHER, PARTNER, IMPORTED] = [
	id(1),
	id(2),
	id(3),
	id(4),
	id(5),
	id(6),
	id(7),
];
const job = { job: "mail_capture", for_user: "partner_a" };
before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
 insert into how_found (slug, label) values ('inbound', 'Inbound'), ('not_recorded', 'Not recorded');
 insert into role (slug, label) values ('client', 'Client'), ('lead', 'Lead');
 insert into stage (role, slug, label) values ('lead', 'new', 'New'), ('lead', 'qualified', 'Qualified');
 insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase');
 insert into phase (slug, label) values ('research', 'Research'), ('site_selection', 'Site Selection'), ('negotiation', 'Negotiating'), ('legal', 'Legal'), ('closing', 'Closing');
 insert into party (id, kind, name, how_found) values ('${USER}', 'person', 'Alex Example', null), ('${CLIENT}', 'company', 'Example Clinic', 'inbound');
 insert into app_user (id, slug, is_account_partner) values ('${USER}', 'partner_a', true);
 insert into party (id, kind, name) values ('${PARTNER}', 'person', 'Casey Example');
 insert into app_user (id, slug, is_account_partner) values ('${PARTNER}', 'partner_b', true);
 insert into party (id, kind, name, how_found, how_found_detail) values ('${IMPORTED}', 'person', 'Imported Example', 'not_recorded', 'Legacy import note');
 insert into outside_id (source, value, party_id) values ('old_system', 'example-import', '${IMPORTED}');
 insert into party_role (party_id, role) values ('${CLIENT}', 'client');
 insert into party_email (party_id, address, label) values ('${USER}', 'alex@example.test', 'work'), ('${CLIENT}', 'clinic@example.test', 'work');
 insert into party_email (party_id, address, label, is_primary) values ('${PARTNER}', 'partner-copy@example.test', 'work', true);
 insert into deal (id, name, kind, owner_user_id) values ('${DEAL}', 'Example Deal', 'lease', '${USER}'), ('${OTHER}', 'Other Example', 'purchase', '${USER}');
 insert into deal_party (deal_id, party_id, role) values ('${DEAL}', '${CLIENT}', 'client');
 insert into deal_phase_change (deal_id, happened_at, phase) values ('${DEAL}', now() - interval '2 days', 'research');
 select set_config('engine.job', 'mail_capture', true), set_config('engine.user_id', '${USER}', true);
 insert into activity (id, kind, happened_at) values ('${EMAIL}', 'email', now() - interval '1 hour');
 insert into activity_about (activity_id, party_id) values ('${EMAIL}', '${CLIENT}');
 insert into email (activity_id, message_id, sender, subject, body) values ('${EMAIL}', 'example-624@example.test', 'clinic@example.test', 'Example tour', 'The tour is confirmed.');
 insert into email_mailbox (activity_id, user_id) values ('${EMAIL}', '${USER}'); commit;`);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});
const propose = (args: object) =>
	save(job, "proposals", {
		idempotency_key: randomUUID(),
		activity_id: EMAIL,
		evidence: "The tour is confirmed.",
		...args,
	});
const decide = (p: unknown, args: object, user = "partner_a") =>
	save({ user }, `proposals/${p}/decision`, {
		idempotency_key: randomUUID(),
		decision: "accept",
		...args,
	});

test("client email skips only redundant confirmation of a recorded deal event", async (t) => {
	await db.query(`begin; set local engine.job = 'old_system';
		insert into property (id, address) values ('${id(80)}', '1 Example Way');
		with plans as (
			insert into tour_plan (deal_id, planned_on) values
				('${DEAL}', '2027-11-08'), ('${DEAL}', '2027-11-10'), ('${DEAL}', '2027-11-10')
			returning id
		)
		insert into tour_stop (tour_plan_id, property_id, position)
		select id, '${id(80)}', 1 from plans;
		insert into activity (id, kind, happened_at) values ('${id(81)}', 'meeting', '2027-11-06T15:00Z');
		insert into activity_about (activity_id, deal_id) values ('${id(81)}', '${DEAL}');
		insert into critical_date (deal_id, kind, due_on, source) values
			('${DEAL}', 'lease_commencement', '2027-12-01', 'Example lease'),
			('${DEAL}', 'lease_commencement', '2027-12-02', 'Example proposal');
		set local engine.job = '';
		set local engine.user_id = '${USER}';
		update critical_date set status = 'open' where deal_id = '${DEAL}' and due_on = '2027-12-01';
		commit;`);
	const confirmation = "November 8 works for the tour.";
	for (const example of [
		{ label: "confirmed tour", body: confirmation, skip: true },
		{
			label: "confirmed recorded meeting",
			body: "I confirm the meeting on 2027-11-06.",
			what: "Confirm the meeting",
			skip: true,
		},
		{
			label: "already confirmed lease commencement",
			body: "The lease commencement date is confirmed for December 1.",
			what: "Confirm the lease commencement date",
			skip: true,
		},
		{
			label: "proposed lease commencement",
			body: "The lease commencement date is confirmed for December 2.",
			what: "Confirm the lease commencement date",
		},
		{ label: "conditional reply", body: "November 8 might work for the tour." },
		{ label: "reschedule", body: "November 9 works for the tour." },
		{ label: "two possible tours", body: "November 10 works for the tour." },
		{
			label: "new meeting",
			body: "I confirm the meeting on 2027-11-09.",
			what: "Confirm the meeting",
		},
		{
			label: "quoted confirmation",
			body: `Could we change the date?\n\n> ${confirmation}`,
		},
		{
			label: "additional request",
			body: `${confirmation} Could you call about access?`,
		},
		{
			label: "unknown sender",
			body: confirmation,
			sender: "unknown@example.test",
		},
		{
			label: "separate action",
			body: confirmation,
			what: "Send the tour itinerary",
		},
	]) {
		await t.test(example.label, async () => {
			const email = randomUUID();
			await db.query("begin; set local engine.job = 'old_system'");
			try {
				await db.query(
					"insert into activity (id, kind, happened_at) values ($1, 'email', '2027-11-05T15:00Z')",
					[email],
				);
				await db.query(
					`insert into email (activity_id, message_id, sender, subject, body)
					values ($1, $1::uuid::text || '@example.test', $2, 'Example event', $3)`,
					[email, example.sender ?? "clinic@example.test", example.body],
				);
				await db.query(
					"insert into activity_about (activity_id, deal_id) values ($1, $2)",
					[email, DEAL],
				);
				await db.query(
					"insert into email_mailbox (activity_id, user_id) values ($1, $2)",
					[email, USER],
				);
				await db.query("commit");
			} catch (error) {
				await db.query("rollback");
				throw error;
			}
			const args = {
				kind: "next_step",
				deal_id: DEAL,
				activity_id: email,
				evidence: example.body,
				what: example.what ?? "Confirm the tour",
			};
			const [status, result] = await propose(args);
			const { rows } = await db.query(
				"select status from proposal where activity_id = $1",
				[email],
			);
			if (example.skip) {
				assert.deepEqual(
					[status, result, rows],
					[200, { status: "already_confirmed" }, []],
				);
				assert.deepEqual(await propose(args), [status, result]);
			} else {
				assert.equal(status, 201, JSON.stringify(result));
				assert.deepEqual(rows, [{ status: "pending" }]);
			}
		});
	}
});

test("a requirement draft line uses its exact existing deal and releases nothing on plan approval", async () => {
	const partnerA = USER;
	const partnerB = PARTNER;
	const turnId = randomUUID();
	const conversationId = randomUUID();
	const target = {
		ref: { kind: "deal", id: DEAL },
		label: "Example Deal",
		href: `/deals?deal=${DEAL}`,
	};
	const fields = {
		recipients: ["broker@example.test"],
		subject: "Space requirements",
		body: "Example requirement for a clinic.",
	};
	const answer = {
		kind: "answer",
		text: "Draft an email for the exact deal.",
		sources: [target],
		proposal: {
			kind: "save_plan",
			lines: [{ line_id: "mail", kind: "requirement_email", target, fields }],
		},
	};
	await db.query(
		`with conversation as (
			insert into doc_conversation (id, owner_user_id) values ($1, $2) returning id
		)
		insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key,
			request_hash, question, state, answer)
		select $3, id, $2, 1, gen_random_uuid(), 'example', 'Sample', 'answered', $4
		from conversation`,
		[conversationId, partnerA, turnId, answer],
	);
	await db.query(await readSchema("partner-auth.sql"));
	const appOrigin = "https://app.example.test";
	const secret = randomBytes(32).toString("hex");
	const login = async (slug: string, owner: string) => {
		await db.query(
			`insert into doctorcre_auth."user"
				(id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
				values ($1, $2, 'Example Partner', $1 || '@example.test', true, now(), now())`,
			[slug, owner],
		);
		await db.query(
			`insert into doctorcre_auth.account
				(id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
				values ($1, $1, 'google', $1, now(), now())`,
			[slug],
		);
		const session = await withPartnerAuth(
			{ appOrigin, connectionString, secret },
			async ({ auth }) =>
				(await auth.$context).internalAdapter.createSession(slug),
		);
		const signature = createHmac("sha256", secret)
			.update(session.token)
			.digest("base64");
		const Cookie = `__Host-doctorcre_session=${encodeURIComponent(`${session.token}.${signature}`)}`;
		const stored = await withPartnerAuth(
			{ appOrigin, connectionString, secret },
			({ resolveSession }) =>
				resolveSession({ origin: appOrigin, headers: new Headers({ Cookie }) }),
		);
		assert.ok(stored);
		return {
			Cookie,
			Origin: appOrigin,
			"x-carr-csrf": stored.csrfToken,
			"Sec-Fetch-Site": "same-origin",
		};
	};
	const ownerHeaders = await login("partner_a", partnerA);
	const otherHeaders = await login("partner_b", partnerB);
	const callDoc = async (headers: HeadersInit, path: string, args?: object) => {
		const response = await partnerApp.request(
			`${appOrigin}/api/engine/${path}`,
			{
				method: args ? "POST" : "GET",
				headers,
				...(args && { body: JSON.stringify(args) }),
			},
			{
				PARTNER_APP_ORIGIN: appOrigin,
				PARTNER_AUTH_DATABASE: { connectionString },
				PARTNER_AUTH_SECRET: secret,
				DATABASE_WRITER: { connectionString: writerUrl },
			},
		);
		return [
			response.status,
			await response.json<Record<string, unknown>>(),
		] as const;
	};
	const confirm = `doc/turns/${turnId}/confirmation`;
	const draft = `doc/email-drafts/${turnId}`;
	const body = "Example edited requirement for a clinic.";
	const approval = {
		idempotency_key: randomUUID(),
		edits: { lines: [{ line_id: "mail", edits: { body } }] },
	};
	assert.equal((await callDoc(otherHeaders, confirm, approval))[0], 404);
	const [status, confirmed] = await callDoc(ownerHeaders, confirm, approval);
	assert.equal(status, 200, JSON.stringify(confirmed));
	assert.partialDeepStrictEqual(confirmed.result, {
		kind: "save_plan",
		lines: [
			{
				line_id: "mail",
				status: "applied",
				result: { kind: "requirement_email", id: turnId, deal_id: DEAL },
			},
		],
	});
	assert.deepEqual(await callDoc(ownerHeaders, confirm, approval), [
		200,
		{ ...confirmed, replayed: true },
	]);
	const [read, card] = await callDoc(ownerHeaders, draft);
	assert.equal(read, 200);
	assert.partialDeepStrictEqual(card, {
		id: turnId,
		target_kind: "deal",
		target_id: DEAL,
		...fields,
		body,
		approved: false,
		copies: [],
	});
	assert.equal((await callDoc(otherHeaders, draft))[0], 404);
	assert.equal(
		(
			await db.query(
				"select from reply_draft_release where doc_email_draft_id = $1",
				[turnId],
			)
		).rowCount,
		0,
	);
	const sendApproval = {
		cc: "partner-copy@example.test",
		...fields,
		body,
		version: 1,
		idempotency_key: randomUUID(),
	};
	assert.equal((await callDoc({}, `${draft}/approval`, sendApproval))[0], 401);
	assert.equal(
		(await callDoc(ownerHeaders, `${draft}/approval`, sendApproval))[0],
		200,
	);
	assert.deepEqual(
		(
			await db.query(
				`select dispatched_at, manifest ->> 'target_id' as target_id,
			manifest ->> 'body' as body from reply_draft_release where doc_email_draft_id = $1`,
				[turnId],
			)
		).rows,
		[{ dispatched_at: null, target_id: DEAL, body }],
	);
});

async function endAcceptedStep(user: string, step: unknown) {
	const { rows } = await db.query(
		"select max(id) as version from change where table_name = 'next_step' and record = jsonb_build_object('id', $1::uuid)",
		[step],
	);
	return save({ user }, `next-steps/${step}/end`, {
		idempotency_key: randomUUID(),
		resolution: "done",
		base_version: Number(rows[0].version),
	});
}

const emailLead = (address: string) => ({
	idempotency_key: randomUUID(),
	address,
	display_name: "Dr. Example",
	summary: "Asked about opening a dental office.",
	first_seen_at: "2026-11-05T17:00:00Z",
	message_ref: "example-mail-reference",
	applies_to: "new_matter",
	confidence: 0.9,
	evidence_quote: "I am opening a dental office.",
});
const suggestSender = (request: object, caller = job) =>
	save(caller, "proposals/email-lead", request);
const contact = (address: string) =>
	db.query(
		`select p.id, p.name, p.how_found, r.stage, r.owner_user_id
		from party_email e join party p on p.id = e.party_id
		left join party_role r on r.party_id = p.id and r.role = 'lead'
		where e.address = $1`,
		[address],
	);

test("mail capture stores an unknown sender once and the mailbox owner accepts it as one lead", async () => {
	const address = "dentist@example.test";
	const request = emailLead(address.toUpperCase());
	const [stored, proposal] = await suggestSender(request);
	assert.equal(stored, 201);
	assert.equal(proposal.status, "pending");
	assert.deepEqual(await suggestSender(request), [
		201,
		{ ...proposal, replayed: true },
	]);
	assert.deepEqual(
		await suggestSender({
			...request,
			idempotency_key: randomUUID(),
			address,
			message_ref: "later-mail",
		}),
		[200, { ...proposal, existing: true }],
	);
	assert.deepEqual(
		(
			await db.query(
				`select c.status, c.name, c.qualification, c.source_row, p.activity_id
		from proposal p join candidate c on c.id = p.candidate_id where p.id = $1`,
				[proposal.proposal_id],
			)
		).rows,
		[
			{
				status: "unreviewed",
				name: request.display_name,
				qualification: request.summary,
				source_row: {
					address,
					message_ref: request.message_ref,
					first_seen_at: request.first_seen_at,
					reading: {
						applies_to: request.applies_to,
						confidence: request.confidence,
						evidence_quote: request.evidence_quote,
					},
				},
				activity_id: null,
			},
		],
	);
	assert.equal((await contact(address)).rowCount, 0);
	assert.equal(
		(
			await save(
				{ user: "partner_b" },
				`proposals/${proposal.proposal_id}/decision`,
				{
					idempotency_key: randomUUID(),
					decision: "accept",
				},
			)
		)[0],
		404,
	);
	const key = randomUUID();
	const [accepted, answer] = await decide(proposal.proposal_id, {
		idempotency_key: key,
	});
	assert.equal(accepted, 200);
	assert.equal(answer.status, "accepted");
	const [lead] = (await contact(address)).rows;
	assert.deepEqual(lead, {
		id: lead.id,
		name: request.display_name,
		how_found: "inbound",
		stage: "new",
		owner_user_id: USER,
	});
	assert.deepEqual(answer.created, { party_id: lead.id });
	assert.deepEqual(
		await decide(proposal.proposal_id, { idempotency_key: key }),
		[200, { ...answer, replayed: true }],
	);
	assert.equal(
		(await decide(proposal.proposal_id, {}))[1].error,
		"already_decided",
	);
	assert.equal((await contact(address)).rowCount, 1);
	assert.equal((await suggestSender(emailLead(address)))[1].status, "accepted");
});

test("a dismissed sender stays dismissed without creating a contact", async () => {
	const address = "dismissed@example.test";
	const [, p] = await suggestSender(emailLead(address));
	const [status, decision] = await decide(p.proposal_id, {
		decision: "dismiss",
	});
	assert.equal(status, 200);
	assert.equal(decision.status, "dismissed");
	assert.deepEqual(decision.created, {});
	assert.deepEqual(await suggestSender(emailLead(address)), [
		200,
		{
			proposal_id: p.proposal_id,
			status: "dismissed",
			existing: true,
		},
	]);
	assert.equal(
		(
			await db.query(
				"select status from candidate where source_row->>'address' = $1",
				[address],
			)
		).rows[0].status,
		"declined",
	);
	assert.equal((await contact(address)).rowCount, 0);
});

test("two mailboxes can suggest the same sender, but only one acceptance creates the lead", async () => {
	const address = "shared-sender@example.test";
	const [first, p] = await suggestSender(emailLead(address));
	const [second, other] = await suggestSender(emailLead(address), {
		...job,
		for_user: "partner_b",
	});
	assert.equal(first, 201);
	assert.equal(second, 201);
	const results = await Promise.all([
		decide(p.proposal_id, {}),
		save({ user: "partner_b" }, `proposals/${other.proposal_id}/decision`, {
			idempotency_key: randomUUID(),
			decision: "accept",
		}),
	]);
	assert.deepEqual(results.map(([code]) => code).sort(), [200, 409]);
	assert.equal(
		results.find(([code]) => code === 409)?.[1].rule,
		"email_lead_sender_known",
	);
	assert.equal((await contact(address)).rowCount, 1);
});

for (const owners of [[CLIENT], [CLIENT, IMPORTED]]) {
	test(`a stale email lead can be dismissed after its sender gains ${owners.length} address owner(s)`, async () => {
		const address = `late-owner-${owners.length}@example.test`;
		const [stored, p] = await suggestSender(emailLead(address));
		assert.equal(stored, 201);
		await db.query(
			`with stamp as (select set_config('engine.job', 'old_system', true))
			insert into party_email (party_id, address, label)
			select owner, $1, 'work' from stamp, unnest($2::uuid[]) owner`,
			[address, owners],
		);
		const [status, refusal] = await decide(p.proposal_id, {});
		assert.equal(status, 409);
		assert.partialDeepStrictEqual(refusal, {
			error: "version_conflict",
			rule: "email_lead_sender_known",
		});
		const [dismissed, answer] = await decide(p.proposal_id, {
			decision: "dismiss",
		});
		assert.equal(dismissed, 200);
		assert.equal(answer.status, "dismissed");
		assert.deepEqual(answer.created, {});
		assert.deepEqual(
			(await contact(address)).rows.map(({ id }) => id).sort(),
			owners,
		);
	});
}

test("a known sender gets no new suggestion", async () => {
	assert.deepEqual(await suggestSender(emailLead(" Clinic@Example.TEST ")), [
		200,
		{ status: "known_party" },
	]);
});

test("a copied candidate keeps its place when intake proposes the same sender again", async () => {
	const candidate = id(9);
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into candidate (id, source, source_key, source_row, name, qualification)
		values ('${candidate}', 'outlook-intake', 'email-sha256:partner_a:5dc7d19c68a369e06408a0be0edcda795d8df1225bdaa66f6a57fb803fd836b6',
			'{}', 'Copied Example', 'Inbound email'); commit;`);
	assert.deepEqual(
		await suggestSender(emailLead("copied-sender@example.test")),
		[200, { candidate_id: candidate, status: "already_queued" }],
	);
});

test("accepting a new lead replaces an imported not-recorded how-found value", async () => {
	const activity = id(8);
	await db.query(`begin; select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '${USER}', true);
		insert into activity (id, kind, happened_at) values ('${activity}', 'call', '2026-11-05T17:00:00Z');
		insert into activity_about (activity_id, party_id) values ('${activity}', '${IMPORTED}'); commit;`);
	const [stored, p] = await propose({
		kind: "new_lead",
		activity_id: activity,
		party_id: IMPORTED,
		how_found: "inbound",
	});
	assert.equal(stored, 201);
	assert.equal((await decide(p.proposal_id, {}))[0], 200);
	assert.deepEqual(
		(
			await db.query(
				"select how_found, how_found_detail from party where id = $1",
				[IMPORTED],
			)
		).rows,
		[{ how_found: "inbound", how_found_detail: null }],
	);
});

test("suggestions converge across retries, edits create a step without changing its proposal, and only a user decides once", async () => {
	const args = {
		kind: "next_step",
		deal_id: DEAL,
		what: "Call the example clinic",
		owner_party_id: PARTNER,
	};
	const [status, p] = await propose(args);
	assert.equal(status, 201);
	assert.deepEqual(await propose(args), [
		200,
		{ proposal_id: p.proposal_id, status: "pending", existing: true },
	]);
	const denied = await save(job, `proposals/${p.proposal_id}/decision`, {
		idempotency_key: randomUUID(),
		decision: "accept",
	});
	assert.equal(denied[0], 403);
	assert.equal(denied[1].error, "user_decides");
	const key = randomUUID();
	const request = {
		idempotency_key: key,
		edits: {
			what: "Send the example plan",
			owner_party_id: USER,
			due_on: "2026-12-01",
		},
	};
	const [ok, answer] = await decide(p.proposal_id, request);
	assert.equal(ok, 200);
	assert.deepEqual(answer.created, { next_step_id: p.proposal_id });
	assert.deepEqual(await decide(p.proposal_id, request), [
		200,
		{ replayed: true, ...answer },
	]);
	const row = (
		await db.query(
			"select p.what as proposed, n.what, n.owner_party_id, n.due_on::text from proposal p join next_step n on n.id=p.id where p.id=$1",
			[p.proposal_id],
		)
	).rows[0];
	assert.deepEqual(row, {
		proposed: args.what,
		what: "Send the example plan",
		owner_party_id: USER,
		due_on: "2026-12-01",
	});
	assert.equal((await decide(p.proposal_id, {}))[1].error, "already_decided");
	assert.equal((await propose(args))[1].status, "accepted");
});

test("storing a call's step suggestion for another deal is refused", async () => {
	const call = id(26);
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into activity (id, kind, happened_at) values ('${call}', 'call', '2025-01-01');
		insert into activity_about (activity_id, deal_id) values ('${call}', '${DEAL}'); commit;`);
	const [status] = await propose({
		kind: "next_step",
		deal_id: OTHER,
		activity_id: call,
		what: "Send the plan",
	});
	assert.equal(status, 422);
});

test("accepting a step from a recorded call keeps the proposal's original evidence", async () => {
	const call = id(25);
	await db.query(`begin; select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '${USER}', true);
		insert into activity (id, kind, happened_at) values ('${call}', 'call', '2025-01-01');
		insert into activity_about (activity_id, deal_id) values ('${call}', '${DEAL}'); commit;`);
	const evidence = "Please send the example plan.";
	const [stored, p] = await propose({
		kind: "next_step",
		deal_id: DEAL,
		activity_id: call,
		evidence,
		what: "Send the plan",
	});
	assert.equal(stored, 201);
	const [accepted] = await decide(p.proposal_id, {
		edits: { what: "Send the revised plan" },
		seen_current_step: null,
	});
	assert.equal(accepted, 200);
	assert.deepEqual(
		(
			await db.query(
				"select call_activity_id, call_evidence_quote from home_next_step where id = $1",
				[p.proposal_id],
			)
		).rows,
		[{ call_activity_id: call, call_evidence_quote: evidence }],
	);
	assert.equal((await endAcceptedStep("partner_a", p.proposal_id))[0], 200);
});

for (const slot of ["ordinary step", "call follow-up"] as const) {
	test(`accepting a call suggestion checks the version of the matching ${slot}`, async () => {
		const deal = randomUUID();
		const call = randomUUID();
		const proposal = randomUUID();
		const what = "Send the example plan";
		await db.query(`begin;
			select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '${USER}', true);
			insert into deal (id, name, owner_user_id) values ('${deal}', 'Example call merge with ${slot}', '${USER}');
			insert into activity (id, kind, happened_at) values ('${call}', 'call', '2025-01-01');
			insert into activity_about (activity_id, deal_id) values ('${call}', '${deal}');
			insert into proposal (id, kind, activity_id, activity_kind, proposed_by_job, deal_id,
				what, evidence, owner_party_id, due_on, due_source)
			values ('${proposal}', 'next_step', '${call}', 'call', 'old_system', '${deal}',
				'${what}', 'Please send the example plan.', '${USER}', '2026-12-10', 'stated');
			commit;`);
		const [created, step] = await save({ user: "partner_a" }, "next-steps", {
			idempotency_key: randomUUID(),
			deal_id: deal,
			what,
			due_on: "2026-12-08",
			...(slot === "call follow-up" && {
				call: {
					activity_id: call,
					evidence_quote: "Please send the example plan.",
				},
			}),
		});
		assert.equal(created, 201, JSON.stringify(step));
		const editDate = (version: unknown, due_on: string) =>
			save({ user: "partner_b" }, `next-steps/${step.next_step_id}/changes`, {
				idempotency_key: randomUUID(),
				seen_change_id: version,
				strict_version: true,
				due_on,
			});
		const [edited, edit] = await editDate(step.change_id, "2026-12-09");
		assert.equal(edited, 200, JSON.stringify(edit));
		assert.notEqual(edit.change_id, step.change_id);
		const proof = {
			next_step_id: step.next_step_id,
			change_id: edit.change_id,
		};
		assert.partialDeepStrictEqual(
			await decide(proposal, { decision: "dismiss", seen_current_step: proof }),
			[400, { error: "invalid_field_value", fields: ["seen_current_step"] }],
		);
		for (const seen_current_step of [
			{ ...proof, change_id: step.change_id },
			{ ...proof, next_step_id: randomUUID() },
			null,
		]) {
			assert.partialDeepStrictEqual(
				await decide(proposal, { seen_current_step }),
				[409, { error: "version_conflict", current_version: edit.change_id }],
			);
		}
		const state = async () =>
			(
				await db.query(
					`select p.status, s.id, s.due_on::text
				from proposal p join next_step s on s.deal_id = p.deal_id
				where p.id = $1`,
					[proposal],
				)
			).rows;
		assert.deepEqual(await state(), [
			{ status: "pending", id: step.next_step_id, due_on: "2026-12-09" },
		]);

		const body = { idempotency_key: randomUUID(), seen_current_step: proof };
		const [accepted, receipt] = await decide(proposal, body);
		assert.equal(accepted, 200, JSON.stringify(receipt));
		assert.deepEqual(receipt.created, { next_step_id: step.next_step_id });
		assert.deepEqual(await state(), [
			{ status: "accepted", id: step.next_step_id, due_on: "2026-12-10" },
		]);
		assert.deepEqual(await decide(proposal, body), [
			200,
			{ ...receipt, replayed: true },
		]);
		assert.partialDeepStrictEqual(
			await decide(proposal, { ...body, seen_current_step: null }),
			[409, { error: "key_reuse" }],
		);
	});
}

test("an accepted next step keeps its proposed owner or defaults to the partner who accepts it", async () => {
	const activity = id(58);
	await db.query(`begin;
		set local engine.job = 'mail_capture';
		set local engine.user_id = '${USER}';
		insert into activity (id, kind, happened_at) values ('${activity}', 'email', '2026-01-01');
		insert into activity_about (activity_id, party_id) values ('${activity}', '${CLIENT}');
		insert into email (activity_id, message_id, sender, subject, body)
		values ('${activity}', 'example-owner@example.test', 'clinic@example.test', 'Example', 'Check the dates.');
		insert into email_mailbox (activity_id, user_id) values ('${activity}', '${USER}'), ('${activity}', '${PARTNER}');
		update deal set owner_user_id = '${PARTNER}' where id = '${OTHER}';
		commit;`);
	const cases = [
		{ owner: undefined, ownerEdit: undefined },
		{ owner: USER, ownerEdit: undefined },
		{ owner: undefined, ownerEdit: null },
		{ owner: undefined, ownerEdit: "" },
		{ owner: USER, ownerEdit: null },
	];
	for (const [index, { owner, ownerEdit }] of cases.entries()) {
		const [status, proposal] = await propose({
			kind: "next_step",
			activity_id: activity,
			deal_id: OTHER,
			what: `Check the example dates ${index}`,
			owner_party_id: owner,
		});
		assert.equal(status, 201);
		const [accepted] = await save(
			{ user: owner ? "partner_a" : "partner_b" },
			`proposals/${proposal.proposal_id}/decision`,
			{
				idempotency_key: randomUUID(),
				decision: "accept",
				edits:
					ownerEdit === undefined ? undefined : { owner_party_id: ownerEdit },
			},
		);
		assert.equal(accepted, 200);
		const { rows } = await db.query(
			"select owner_party_id from next_step where id=$1",
			[proposal.proposal_id],
		);
		assert.deepEqual(rows, [{ owner_party_id: owner ?? PARTNER }]);
		const [ended] = await endAcceptedStep("partner_b", proposal.proposal_id);
		assert.equal(ended, 200);
	}
});

test("a conflicting next-step acceptance stays pending and can use an edited owner", async () => {
	const [created, existing] = await save({ user: "partner_a" }, "next-steps", {
		idempotency_key: randomUUID(),
		party_id: CLIENT,
		what: "Call the clinic",
	});
	assert.equal(created, 201);
	const [stored, proposal] = await propose({
		kind: "next_step",
		party_id: CLIENT,
		what: "Send available times",
	});
	assert.equal(stored, 201);
	const [status, conflict] = await decide(proposal.proposal_id, {});
	assert.deepEqual(
		[status, conflict.error, conflict.next_step_id],
		[409, "open_step_exists", existing.next_step_id],
	);
	const saved = () =>
		db.query(
			`select p.status, p.owner_party_id as suggested_owner, s.owner_party_id as step_owner
		from proposal p left join next_step s using (id) where p.id=$1`,
			[proposal.proposal_id],
		);
	assert.deepEqual((await saved()).rows, [
		{ status: "pending", suggested_owner: null, step_owner: null },
	]);
	assert.equal(
		(
			await decide(proposal.proposal_id, { edits: { owner_party_id: PARTNER } })
		)[0],
		200,
	);
	assert.deepEqual((await saved()).rows, [
		{ status: "accepted", suggested_owner: null, step_owner: PARTNER },
	]);
});

test("a phase quote is derived at storage and refuses a stale acceptance", async () => {
	const [status, p] = await propose({ kind: "phase_move", deal_id: DEAL });
	assert.equal(status, 201);
	assert.equal((await decide(p.proposal_id, {}))[0], 200);
	assert.equal(
		(
			await db.query(
				"select phase from deal_phase_change where deal_id=$1 order by happened_at desc limit 1",
				[DEAL],
			)
		).rows[0].phase,
		"site_selection",
	);
	const [, stale] = await propose({
		kind: "phase_move",
		deal_id: DEAL,
		evidence: "The LOI arrived.",
	});
	await db.query(
		`begin; select set_config('engine.user_id', '${USER}', true); insert into deal_phase_change (deal_id, happened_at, phase) values ('${DEAL}', now(), 'negotiation'); commit;`,
	);
	const [conflict, body] = await decide(stale.proposal_id, {});
	assert.equal(conflict, 409);
	assert.equal(body.current_phase, "negotiation");
	assert.equal(
		(
			await db.query("select status from proposal where id=$1", [
				stale.proposal_id,
			])
		).rows[0].status,
		"pending",
	);
	assert.equal(
		(
			await propose({
				kind: "phase_move",
				deal_id: DEAL,
				evidence: "Hello there",
			})
		)[1].error,
		"phase_not_eligible",
	);
});

for (const { label, linked, related, dealId, hint, legacy } of [
	{
		label: "an email filed to another deal",
		linked: true,
		related: true,
		dealId: DEAL,
		hint: /already filed to another deal/,
	},
	{
		label: "an email without the deal's client",
		linked: false,
		related: false,
		dealId: DEAL,
		hint: /client isn't linked to this email/,
	},
	{
		label: "a legacy filing without the deal's client",
		linked: false,
		related: false,
		dealId: DEAL,
		hint: /client isn't linked to this email/,
		legacy: true,
	},
	{
		label: "an unfiled email about the deal's client",
		linked: false,
		related: true,
		dealId: DEAL,
		hint: null,
	},
]) {
	test(`the filing preview and save agree for ${label}`, async () => {
		const email = randomUUID();
		const proposal = randomUUID();
		const owner = USER;
		const ownerSlug = "partner_a";
		await db.query(`begin;
			select set_config('engine.job', 'old_system', true);
			select set_config('engine.job', 'mail_capture', true), set_config('engine.user_id', '${owner}', true);
			insert into activity (id, kind, happened_at) values ('${email}', 'email', now());
			insert into email (activity_id, message_id, sender, subject, body)
			values ('${email}', '${email}@example.test', 'clinic@example.test', 'Example tour', 'The tour is confirmed.');
			insert into email_mailbox (activity_id, user_id) values ('${email}', '${owner}');
			insert into activity_about (activity_id, party_id) values ('${email}', '${related ? CLIENT : IMPORTED}');
			${linked ? `insert into activity_about (activity_id, deal_id) values ('${email}', '${OTHER}');` : ""}
			insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, filing_scope, deal_id)
			values ('${proposal}', '${legacy ? "file_to_deal" : "possible_new_deal"}', '${email}', 'email',
				'Review the tour.', 'mail_capture', ${legacy ? "null" : "'deal'"}, ${legacy ? `'${dealId}'` : "null"});
			commit;`);
		const preview = (user: string) =>
			save({ user }, `proposals/${proposal}?deal_id=${dealId}`, {}, "GET");
		const [status, result] = await preview(ownerSlug);
		assert.equal(status, 200);
		assert.equal(result.reason_required, Boolean(hint));
		if (hint) assert.match(String(result.hint), hint);
		else assert.equal(result.hint, null);
		if (legacy) {
			const [detailStatus, detail] = await save(
				{ user: ownerSlug },
				`proposals/${proposal}`,
				{},
				"GET",
			);
			assert.equal(detailStatus, 200);
			assert.deepEqual(detail.filing_choices, [
				{ kind: "deal", label: "Choose deal" },
			]);
		}
		const [otherStatus, otherResult] = await preview("partner_b");
		assert.equal(otherStatus, 404);
		assert.equal(otherResult.error, "not_found");
		const [saved, refusal] = await decide(
			proposal,
			{ deal_id: dealId },
			ownerSlug,
		);
		assert.equal(saved, hint ? 422 : 200);
		if (hint) {
			assert.equal(refusal.rule, "proposal_filing_reason");
			assert.equal(
				(
					await decide(
						proposal,
						{
							deal_id: dealId,
							reason: "Partner confirmed the deal.",
						},
						ownerSlug,
					)
				)[0],
				200,
			);
		}
		assert.equal((await preview(ownerSlug))[0], 404);
	});
}

for (const [decision, single] of [
	["accept", true],
	["dismiss", true],
	["accept", false],
	["dismiss", false],
] as const) {
	test(`an exact linked filing can ${decision} ${single ? "one source" : "its sibling group"} without deciding unrelated reviews`, async () => {
		const ids = [randomUUID(), randomUUID(), randomUUID()] as const;
		const activities = [randomUUID(), randomUUID(), randomUUID()];
		await db.query(`begin; set local engine.job = 'mail_capture';
			select set_config('engine.user_id', '${USER}', true);
			insert into activity (id, kind, happened_at) values
				('${activities[0]}', 'email', '2026-03-01'),
				('${activities[1]}', 'email', '2026-03-02'),
				('${activities[2]}', 'email', '2026-03-03');
			insert into email (activity_id, message_id, sender, subject, body, conversation_id)
				select id, id || '@example.test', 'clinic@example.test', 'Example plans', 'Plan attached.',
				case when id = '${activities[2]}' then id::text else '${activities[0]}' end
				from activity where id in ('${activities[0]}', '${activities[1]}', '${activities[2]}');
			insert into email_mailbox (activity_id, user_id) values
				('${activities[0]}', '${USER}'), ('${activities[1]}', '${USER}'), ('${activities[2]}', '${USER}');
			insert into activity_about (activity_id, party_id) values
				('${activities[0]}', '${CLIENT}'), ('${activities[1]}', '${CLIENT}'), ('${activities[2]}', '${CLIENT}');
			insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, created_at) values
				('${ids[0]}', 'file_to_deal', '${activities[0]}', 'email', 'Plan attached.', 'mail_capture', '${DEAL}', '2026-03-01'),
				('${ids[1]}', 'file_to_deal', '${activities[1]}', 'email', 'Plan attached.', 'mail_capture', '${DEAL}', '2026-03-02'),
				('${ids[2]}', 'file_to_deal', '${activities[2]}', 'email', 'Plan attached.', 'mail_capture', '${DEAL}', '2026-03-03');
			commit;`);
		const item = `suggestion:${ids[0]}`;
		const linked = () =>
			request(
				{ user: "partner_a" },
				`home/cards/${encodeURIComponent(item)}`,
				{ method: "GET" },
				{},
			);
		const before = await linked();
		assert.equal(before.status, 200);
		assert.partialDeepStrictEqual(await before.json(), {
			requested_item_id: item,
			item_id: `suggestion:${ids[1]}`,
		});
		const key = randomUUID();
		const target = decision === "accept" ? { deal_id: OTHER } : {};
		if (decision === "accept") {
			const [status, failure] = await decide(ids[0], target);
			assert.equal(status, 422);
			assert.equal(failure.rule, "proposal_filing_reason");
		}
		const command = {
			idempotency_key: key,
			...(single && { activity_id: activities[0] }),
			decision,
			...target,
			reason: "Example filing correction.",
		};
		if (single)
			assert.equal(
				(await decide(ids[0], { ...command, activity_id: activities[1] }))[0],
				409,
			);
		const [status, receipt] = await decide(ids[0], command);
		if (single)
			assert.equal(
				(await decide(ids[0], { ...command, activity_id: activities[1] }))[1]
					.error,
				"key_reuse",
			);
		assert.equal(status, 200);
		assert.equal(receipt.proposal_id, ids[0]);
		assert.deepEqual(await decide(ids[0], command), [
			200,
			{ ...receipt, replayed: true },
		]);
		assert.equal(
			(await decide(ids[0], { ...command, idempotency_key: randomUUID() }))[1]
				.error,
			"already_decided",
		);
		const after = await linked();
		assert.equal(after.status, 200);
		assert.partialDeepStrictEqual(await after.json(), {
			item_id: item,
			state: decision === "accept" ? "done" : "dropped",
		});
		const settled = decision === "accept" ? "accepted" : "dismissed";
		const { rows } = await db.query(
			"select id, status from proposal where id = any($1::uuid[])",
			[ids],
		);
		assert.deepEqual(
			Object.fromEntries(rows.map(({ id, status }) => [id, status])),
			{
				[ids[0]]: settled,
				[ids[1]]: single ? "pending" : settled,
				[ids[2]]: "pending",
			},
		);
		assert.equal(
			(
				await db.query("select from save_receipt where idempotency_key = $1", [
					key,
				])
			).rowCount,
			1,
		);
	});
}

test("a filing card opened before the email was filed cannot move it to another deal", async () => {
	const email = randomUUID();
	const proposal = randomUUID();
	await db.query(`begin;
		select set_config('engine.job', 'mail_capture', true), set_config('engine.user_id', '${USER}', true);
		insert into activity (id, kind, happened_at) values ('${email}', 'email', now());
		insert into email (activity_id, message_id, sender, subject, body)
		values ('${email}', '${email}@example.test', 'clinic@example.test', 'Example tour', 'The tour is confirmed.');
		insert into email_mailbox (activity_id, user_id) values ('${email}', '${USER}');
		insert into activity_about (activity_id, party_id) values ('${email}', '${CLIENT}');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id)
		values ('${proposal}', 'file_to_deal', '${email}', 'email', 'Review the tour.', 'mail_capture', '${DEAL}');
		commit;`);
	await db.query(`begin;
		select set_config('engine.job', '', true), set_config('engine.user_id', '${USER}', true);
		insert into activity_about (activity_id, deal_id) values ('${email}', '${DEAL}');
		commit;`);
	assert.equal(
		(await decide(proposal, { activity_id: email, client_id: CLIENT }))[0],
		409,
	);
	const [status] = await decide(proposal, {
		deal_id: OTHER,
		reason: "Partner corrected the filing",
	});
	assert.equal(status, 409);
	const { rows } = await db.query(
		`select (select array_agg(deal_id) from activity_about where activity_id = $1 and deal_id is not null) as deals,
			(select status from proposal where id = $2) as status`,
		[email, proposal],
	);
	assert.deepEqual(rows, [{ deals: [DEAL], status: "superseded" }]);
});

test("filing accepts the suggested deal, requires a correction reason, and never creates a deal", async () => {
	const countDeals = async () =>
		(await db.query<{ count: number }>("select count(*)::int from deal"))
			.rows[0]?.count;
	const before = await countDeals();
	await db.query(
		"insert into doc_action_preference(owner_user_id,action_kind,choice) values ($1,'filing','always_ask')",
		[USER],
	);
	const [, p] = await propose({ kind: "file_to_deal", deal_id: DEAL });
	await db.query("delete from doc_action_preference where owner_user_id=$1", [
		USER,
	]);
	assert.equal((await decide(p.proposal_id, {}))[0], 200);
	const [, fresh] = await propose({ kind: "possible_new_deal" });
	assert.equal(
		(await decide(fresh.proposal_id, {}))[1].rule,
		"proposal_filing_open_deal",
	);
	assert.equal(
		(await decide(fresh.proposal_id, { deal_id: OTHER }))[1].rule,
		"proposal_filing_reason",
	);
	assert.equal(
		(
			await decide(fresh.proposal_id, {
				deal_id: OTHER,
				reason: "Partner corrected the filing",
			})
		)[0],
		200,
	);
	assert.equal(await countDeals(), before);
	assert.deepEqual(
		(
			await db.query(
				"select deal_id from activity_about where activity_id=$1 and deal_id is not null",
				[EMAIL],
			)
		).rows.map((r) => r.deal_id),
		[OTHER],
	);
	assert.equal(
		(
			await db.query(
				"select party_id from activity_about where activity_id=$1 and party_id is not null",
				[EMAIL],
			)
		).rows[0].party_id,
		CLIENT,
	);
});

test("lead suggestions require activity linkage, and dismissed suggestions stay dismissed", async () => {
	const lead = randomUUID();
	await oldSystem(`insert into party (id, kind, name) values ('${lead}', 'person', 'Example Prospect');
		insert into activity_about (activity_id, party_id) values ('${EMAIL}', '${lead}');`);
	const [, p] = await propose({
		kind: "new_lead",
		party_id: lead,
		how_found: "inbound",
	});
	assert.equal((await decide(p.proposal_id, {}))[0], 200);
	const [, move] = await propose({
		kind: "lead_stage_move",
		party_id: lead,
		from_stage: "new",
		to_stage: "qualified",
		strength: "strong",
	});
	assert.equal((await decide(move.proposal_id, {}))[0], 200);
	assert.equal(
		(
			await db.query(
				"select stage from party_role where party_id=$1 and role='lead'",
				[lead],
			)
		).rows[0].stage,
		"qualified",
	);
	const [, dismissed] = await propose({
		kind: "next_step",
		party_id: CLIENT,
		what: "Example dismissed step",
	});
	assert.equal(
		(await decide(dismissed.proposal_id, { decision: "dismiss" }))[0],
		200,
	);
	assert.equal(
		(
			await propose({
				kind: "next_step",
				party_id: CLIENT,
				what: "Example dismissed step",
			})
		)[1].status,
		"dismissed",
	);
	assert.equal(
		(
			await propose({ kind: "new_lead", party_id: USER, how_found: "inbound" })
		)[0],
		422,
	);
	assert.equal(
		(await propose({ kind: "next_step", what: "Missing target" }))[1].rule,
		"proposal_one_record",
	);
	assert.equal(
		(
			await propose({
				kind: "next_step",
				deal_id: DEAL,
				what: "Missing source",
				activity_id: id(99),
			})
		)[0],
		404,
	);
});

test("the queue pages oldest first within the mailbox stamp and excludes old mail", async () => {
	await db.query(`begin; select set_config('engine.job', 'mail_capture', true), set_config('engine.user_id', '${USER}', true);
  insert into activity (id, kind, happened_at) values ('${id(21)}', 'email', now()), ('${id(22)}', 'email', now() - interval '31 days');
  insert into activity_about (activity_id, party_id) values ('${id(21)}', '${CLIENT}'), ('${id(22)}', '${CLIENT}');
  insert into email (activity_id, message_id, sender, subject, body) values
   ('${id(21)}', 'second@example.test', 'clinic@example.test', 'Second example', 'Example'),
   ('${id(22)}', 'old@example.test', 'clinic@example.test', 'Old example', 'Example');
  insert into email_mailbox (activity_id, user_id) values
   ('${id(21)}', '${USER}'), ('${id(22)}', '${USER}');
  alter table email_mailbox disable trigger stamp_change;
  update email_mailbox set changed_at = now() - interval '31 days'
  where user_id = '${USER}' and activity_id not in ('${EMAIL}', '${id(21)}', '${id(22)}');
  alter table email_mailbox enable trigger stamp_change;
  select set_config('engine.user_id', '${PARTNER}', true);
  insert into email_mailbox (activity_id, user_id) values ('${EMAIL}', '${PARTNER}');
  alter table email_mailbox disable trigger stamp_change;
  update email_mailbox set changed_at = now() - interval '4 days' where activity_id = '${id(21)}' and user_id = '${USER}';
  alter table email_mailbox enable trigger stamp_change;
  insert into activity (id, kind, happened_at) values ('${id(23)}', 'email', now());
  insert into activity_about (activity_id, party_id) values ('${id(23)}', '${CLIENT}');
  insert into email (activity_id, message_id, sender, subject, body) values ('${id(23)}', 'other@example.test', 'clinic@example.test', 'Other mailbox', 'Example');
  insert into email_mailbox (activity_id, user_id) values ('${id(23)}', '${PARTNER}');
  select set_config('engine.user_id', '${USER}', true);
  insert into activity (id, kind, happened_at) values ('${id(24)}', 'email', now());
  insert into email (activity_id, message_id, sender, subject, body) values ('${id(24)}', 'fresh@example.test', 'clinic@example.test', 'Fresh mailbox', 'Example');
  insert into activity_about (activity_id, party_id) values ('${id(24)}', '${CLIENT}');
  insert into email_mailbox (activity_id, user_id) values ('${id(24)}', '${USER}'); commit;`);
	const [ok, body] = await save(job, "router-queue?limit=1", {}, "GET");
	assert.equal(ok, 200);
	assert.ok(Array.isArray(body.emails));
	assert.equal(body.emails.length, 1);
	assert.equal(body.emails[0].activity_id, EMAIL);
	assert.equal(body.emails[0].sender.party_id, CLIENT);
	assert.equal(body.emails[0].mailbox_user, "partner_a");
	const [partnerStatus, partner] = await save(
		{ ...job, for_user: "partner_b" },
		"router-queue",
		{},
		"GET",
	);
	assert.equal(partnerStatus, 200);
	assert.ok(Array.isArray(partner.emails));
	assert.deepEqual(
		partner.emails.map((e) => [e.activity_id, e.mailbox_user]),
		[
			[EMAIL, "partner_b"],
			[id(23), "partner_b"],
		],
	);
	assert.equal(body.next_cursor, EMAIL);
	const [, page] = await save(
		job,
		`router-queue?limit=1&after=${EMAIL}`,
		{},
		"GET",
	);
	assert.ok(Array.isArray(page.emails));
	assert.equal(page.emails.length, 1);
	assert.equal(page.emails[0].activity_id, id(24));
	assert.equal(page.next_cursor, null);
	assert.equal((await save(job, "router-queue?days=8", {}, "GET"))[0], 400);
	assert.equal(
		(await save({ user: "partner_a" }, "router-queue", {}, "GET"))[0],
		404,
	);
	assert.equal(
		(await save({ user: "partner_a" }, "proposals", {}, "POST"))[0],
		404,
	);
});

test("the queue suppresses only automatic filings removed by a partner", async () => {
	await db.query(`begin; select set_config('engine.job', 'mail_capture', true), set_config('engine.user_id', '${USER}', true);
 insert into activity (id, kind, happened_at) values ('${id(31)}', 'email', now() - interval '2 hours');
 insert into email (activity_id, message_id, sender, subject, body) values ('${id(31)}', 'suppression@example.test', 'clinic@example.test', 'Example filing', 'Example');
 insert into email_mailbox (activity_id, user_id) values ('${id(31)}', '${USER}');
 insert into activity_about (activity_id, party_id) values ('${id(31)}', '${CLIENT}');
 insert into activity_about (activity_id, deal_id) values ('${id(31)}', '${DEAL}');
 select set_config('engine.job', '', true);
 insert into activity_about (activity_id, deal_id) values ('${id(31)}', '${OTHER}');
 delete from activity_about where activity_id = '${id(31)}' and deal_id is not null; commit;`);
	const [status, body] = await save(job, "router-queue", {}, "GET");
	assert.equal(status, 200);
	assert.ok(Array.isArray(body.emails));
	assert.deepEqual(
		body.emails.find((e) => e.activity_id === id(31)).suppressed_deal_ids,
		[DEAL],
	);
});

test("shared addresses stay unknown in both queued mail and its thread", async () => {
	await db.query(`begin; select set_config('engine.user_id', '${USER}', true);
 insert into party_email (party_id, address, label) values ('${USER}', 'clinic@example.test', 'personal');
 select set_config('engine.job', 'mail_capture', true);
 insert into activity (id, kind, happened_at) values ('${id(32)}', 'email', now() - interval '5 hours'), ('${id(33)}', 'email', now() - interval '4 hours');
 insert into activity_about (activity_id, deal_id) values ('${id(32)}', '${DEAL}'), ('${id(33)}', '${DEAL}');
 insert into email (activity_id, message_id, sender, subject, body) values ('${id(32)}', 'shared-old@example.test', 'clinic@example.test', 'Shared example', 'Example'), ('${id(33)}', 'shared-new@example.test', 'clinic@example.test', 'Re: Shared example', 'Example');
 insert into email_mailbox (activity_id, user_id) values ('${id(32)}', '${USER}'), ('${id(33)}', '${USER}'); commit;`);
	try {
		const [status, body] = await save(job, "router-queue", {}, "GET");
		assert.equal(status, 200);
		assert.ok(Array.isArray(body.emails));
		assert.equal(
			body.emails.find((e) => e.activity_id === id(32)).sender.party_id,
			null,
		);
		assert.equal(
			body.emails
				.find((e) => e.activity_id === id(33))
				.thread.find((e: { activity_id: string }) => e.activity_id === id(32))
				.sender.party_id,
			null,
		);
	} finally {
		await db.query(
			`begin; select set_config('engine.user_id', '${USER}', true); delete from party_email where party_id = '${USER}' and address = 'clinic@example.test'; commit;`,
		);
	}
});

test("the queue uses work domains, company clients and the deal market", async () => {
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
 insert into market (id, name) values ('${id(40)}', 'Example Metro');
 insert into market_county (market_id, county_fips) values ('${id(40)}', '01001');
 update deal set market_id = '${id(40)}' where id = '${DEAL}';
 insert into party (id, kind, name) values ('${id(41)}', 'person', 'Morgan Example');
 insert into party_email (party_id, address, label) values ('${USER}', 'alex@public.test', 'personal'), ('${id(41)}', 'morgan@public.test', 'work');
 insert into party_company (person_id, company_id) values ('${id(41)}', '${CLIENT}');
 select set_config('engine.job', 'mail_capture', true), set_config('engine.user_id', '${USER}', true);
 insert into activity (id, kind, happened_at) values ('${id(42)}', 'email', now() - interval '3 hours'), ('${id(43)}', 'email', now() - interval '4 hours');
 insert into activity_about (activity_id, deal_id) values ('${id(42)}', '${DEAL}'), ('${id(43)}', '${DEAL}');
 insert into email (activity_id, message_id, sender, subject, body) values ('${id(42)}', 'known@example.test', 'morgan@public.test', 'Example known', 'Example'), ('${id(43)}', 'unknown@example.test', 'stranger@public.test', 'Fwd: Example known', 'Example');
 insert into email_mailbox (activity_id, user_id) values ('${id(42)}', '${USER}'), ('${id(43)}', '${USER}'); commit;`);
	const [status, body] = await save(job, "router-queue", {}, "GET");
	assert.equal(status, 200);
	assert.ok(Array.isArray(body.emails));
	const known = body.emails.find((e) => e.activity_id === id(42));
	assert.equal(known.sender.internal, false);
	assert.equal(known.sender.role, "client");
	assert.deepEqual(known.sender.client_party_ids, [CLIENT]);
	assert.equal(
		body.emails.find((e) => e.activity_id === id(43)).sender.internal,
		false,
	);
	assert.equal(
		known.thread.find((e: { activity_id: string }) => e.activity_id === id(43))
			.sender.internal,
		false,
	);
	assert.equal(
		body.emails.find((e) => e.activity_id === EMAIL).sender.internal,
		true,
	);
	assert.ok(Array.isArray(body.open_deals));
	assert.equal(
		body.open_deals.find((d) => d.deal_id === DEAL).city,
		"Example Metro",
	);
});

test("the queue follows Outlook conversations and falls back to subject for mail without an id", async () => {
	await db.query(`begin; select set_config('engine.job', 'mail_capture', true), set_config('engine.user_id', '${USER}', true);
 insert into activity (id, kind, happened_at) values
  ('${id(51)}', 'email', now() - interval '60 days'), ('${id(52)}', 'email', now() - interval '2 days'),
  ('${id(53)}', 'email', now() - interval '1 day'), ('${id(54)}', 'email', now() - interval '1 hour'),
  ('${id(55)}', 'email', now()), ('${id(56)}', 'email', now() - interval '31 days');
 insert into email (activity_id, message_id, conversation_id, sender, sender_name, subject, body) values
  ('${id(51)}', 'prior@example.test', 'Thread-A', 'prior@outside.test', 'Prior Sender', 'Changed subject', 'Example'),
  ('${id(52)}', 'other-thread@example.test', 'Thread-B', 'prior@outside.test', null, 'New space', 'Example'),
  ('${id(53)}', 'no-thread@example.test', null, 'prior@outside.test', null, 'New space', 'Example'),
  ('${id(54)}', 'same-thread@example.test', 'Thread-A', 'current@outside.test', 'Current Sender', 'New space', 'Example'),
  ('${id(55)}', 'same-subject@example.test', null, 'clinic@example.test', 'Raw Name', ' Fwd: Re:  NEW   SPACE ', 'Example'),
  ('${id(56)}', 'old-subject@example.test', null, 'prior@outside.test', null, 'New space', 'Example');
 insert into activity_about (activity_id, deal_id) select id, '${DEAL}' from activity where id between '${id(51)}' and '${id(56)}';
 insert into email_mailbox (activity_id, user_id) values ('${id(54)}', '${USER}'), ('${id(55)}', '${USER}');
 insert into email_recipient (activity_id, position, address, kind) values
  ('${id(51)}', 1, 'clinic@example.test', 'to'), ('${id(51)}', 0, 'outside@outside.test', 'cc'),
  ('${id(54)}', 1, 'outside@outside.test', 'cc'), ('${id(54)}', 0, 'clinic@example.test', 'to');
 commit;`);
	const [status, body] = await save(job, "router-queue", {}, "GET");
	assert.equal(status, 200);
	assert.ok(Array.isArray(body.emails));
	const conversation = body.emails.find((e) => e.activity_id === id(54));
	const subject = body.emails.find((e) => e.activity_id === id(55));
	assert.equal(conversation.conversation_id, "Thread-A");
	assert.equal(conversation.sender.name, "Current Sender");
	assert.equal(subject.sender.name, "Example Clinic");
	assert.deepEqual(
		conversation.thread.map(
			(entry: { activity_id: string }) => entry.activity_id,
		),
		[id(51)],
	);
	assert.deepEqual(
		subject.thread.map((entry: { activity_id: string }) => entry.activity_id),
		[id(53)],
	);
	const prior = conversation.thread[0];
	assert.equal(prior.conversation_id, "Thread-A");
	assert.equal(prior.sender.name, "Prior Sender");
	const people = (
		recipients: { address: string; kind: string; party_id: string | null }[],
	) =>
		recipients.map(({ address, kind, party_id }) => [address, kind, party_id]);
	const clinic = ["clinic@example.test", "to", CLIENT];
	const outside = ["outside@outside.test", "cc", null];
	assert.deepEqual(people(conversation.recipients), [clinic, outside]);
	assert.deepEqual(people(prior.recipients), [outside, clinic]);
	assert.deepEqual(subject.recipients, []);
});

test("dismissing any proposal kind persists a nonblank reason and refuses a blank one", async () => {
	const [call, step, leadParty, freshEmail, newDealEmail] = [
		id(60),
		id(61),
		id(62),
		id(63),
		id(64),
	];
	const heldDeal = id(65);
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into deal (id, name, owner_user_id) values ('${heldDeal}', 'Example held deal', '${USER}');
		insert into party (id, kind, name) values ('${leadParty}', 'person', 'Dismiss Example');
		select set_config('engine.user_id', '${USER}', true);
		insert into activity (id, kind, happened_at) values ('${call}', 'call', now() - interval '1 hour');
		select set_config('engine.user_id', '', true);
		insert into activity (id, kind, happened_at) values
			('${freshEmail}', 'email', now() - interval '1 hour'),
			('${newDealEmail}', 'email', now() - interval '1 hour');
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${freshEmail}', 'dismiss-test@example.test', 'clinic@example.test', 'Dismiss test', 'Example'),
			('${newDealEmail}', 'dismiss-new-deal@example.test', 'clinic@example.test', 'New deal dismiss test', 'Example');
		insert into email_mailbox (activity_id, user_id) values ('${freshEmail}', '${USER}'), ('${newDealEmail}', '${USER}');
		insert into activity_about (activity_id, deal_id) values ('${call}', '${DEAL}'), ('${call}', '${heldDeal}');
		insert into activity_about (activity_id, party_id) values
			('${call}', '${leadParty}'), ('${freshEmail}', '${CLIENT}'), ('${newDealEmail}', '${CLIENT}');
		insert into next_step (id, deal_id, owner_party_id, what, due_on)
			values ('${step}', '${heldDeal}', '${USER}', 'Overdue step for dismiss test', '2001-01-01');
		commit;`);
	const specs: object[] = [
		{
			kind: "next_step",
			activity_id: freshEmail,
			deal_id: DEAL,
			what: "Dismissed next step",
		},
		{
			kind: "next_step_done",
			deal_id: heldDeal,
			next_step_id: step,
			activity_id: call,
			evidence: "Done.",
		},
		{
			kind: "phase_move",
			deal_id: DEAL,
			activity_id: call,
			to: "legal",
			evidence: "Lease in legal.",
		},
		{
			kind: "new_lead",
			activity_id: call,
			party_id: leadParty,
			how_found: "inbound",
		},
		{
			kind: "lead_stage_move",
			activity_id: freshEmail,
			party_id: CLIENT,
			from_stage: "qualified",
			to_stage: "new",
			strength: "weak",
		},
		{ kind: "file_to_deal", activity_id: freshEmail, deal_id: DEAL },
		{ kind: "possible_new_deal", activity_id: newDealEmail },
		{
			kind: "log_call",
			activity_id: call,
			deal_id: DEAL,
			what: "Spoke briefly about timing",
		},
	];
	const proposals = [
		(await suggestSender(emailLead("dismiss-reason@example.test")))[1]
			.proposal_id,
		...(await Promise.all(
			specs.map(async (spec) => (await propose(spec))[1].proposal_id),
		)),
	];
	assert.equal(
		(await decide(proposals[1], { decision: "dismiss", reason: "   " }))[0],
		400,
	);
	assert.equal(
		(await decide(proposals[1], { decision: "dismiss", reason: "\u00a0" }))[0],
		400,
	);
	assert.equal(
		(
			await decide(proposals[1], { decision: "accept", reason: "Not a filing" })
		)[0],
		422,
	);
	for (const [index, proposalId] of proposals.entries()) {
		const reason = `Dropped reason ${index}`;
		const [status, result] = await decide(proposalId, {
			decision: "dismiss",
			reason: `  ${reason}  `,
		});
		assert.equal(status, 200, `${index}: ${JSON.stringify(result)}`);
		const {
			rows: [saved],
		} = await db.query(
			"select status, dismiss_reason, filing_reason, (select count(*)::int from doc_preference_signal where signal='drop_proposal' and source_action_id='drop_proposal/'||proposal.id) as signals from proposal where id = $1",
			[proposalId],
		);
		assert.deepEqual(saved, {
			status: "dismissed",
			dismiss_reason: reason,
			signals: 1,
			filing_reason: null,
		});
	}
});

type Spanned = { start: number; end: number; quote: string };
const spanOf = (body: string, quote: string): Spanned => {
	const start = body.indexOf(quote);
	assert.ok(start >= 0, quote);
	return { start, end: start + quote.length, quote };
};

// One stored email in the partner's mailbox, filed on its own deal, with the Doc split the router reads.
async function typedSource({
	sender = "clinic@example.test",
	to = ["alex@example.test"],
	cc = [] as string[],
	body,
	authored = body,
	history = "",
	party = false,
}: {
	sender?: string;
	to?: readonly string[];
	cc?: readonly string[];
	body: string;
	authored?: string;
	history?: string;
	party?: boolean;
}) {
	const [deal, email, outside] = [randomUUID(), randomUUID(), randomUUID()];
	const recipients = [
		...to.map((address) => [address, "to"]),
		...cc.map((address) => [address, "cc"]),
	]
		.map(
			([address, kind], position) =>
				`('${email}', ${position}, '${address}', '${kind}')`,
		)
		.join(", ");
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party_email (party_id, address, label) select '${PARTNER}', 'casey@example.test', 'work'
			where not exists (select from party_email where address = 'casey@example.test');
		insert into deal (id, name, kind, owner_user_id) values ('${deal}', 'Typed Example ${deal}', 'lease', '${USER}');
		set local engine.job='mail_capture'; set local engine.user_id='${USER}';
		insert into activity (id, kind, happened_at) values ('${email}', 'email', now() - interval '1 hour');
		${
			party
				? `insert into party (id, kind, name) values ('${outside}', 'company', 'Outside Example ${outside}');
			insert into activity_about (activity_id, party_id) values ('${email}', '${outside}');`
				: `insert into activity_about (activity_id, deal_id) values ('${email}', '${deal}');`
		}
		insert into email (activity_id, message_id, sender, subject, body, authored, history)
		values ('${email}', '<${email}@example.test>', '${sender}', 'Example plan', $b$${body}$b$, $b$${authored}$b$, $b$${history}$b$);
		${recipients ? `insert into email_recipient (activity_id, position, address, kind) values ${recipients};` : ""}
		insert into email_mailbox (activity_id, user_id) values ('${email}', '${USER}');
		commit;`);
	const [status, page] = await save(job, "router-queue?limit=200", {}, "GET");
	assert.equal(status, 200, JSON.stringify(page));
	const queued = (
		page.emails as { activity_id: string; mail_source?: { revision: string } }[]
	).find((mail) => mail.activity_id === email);
	assert.ok(queued?.mail_source);
	return {
		deal,
		party: outside,
		email,
		body,
		revision: queued.mail_source.revision,
	};
}

type Source = {
	email: string;
	deal: string;
	party: string;
	body: string;
	revision: string;
};
const INBOUND = { event: "human", intent: "other" } as const;
function typedTask(
	source: Source,
	statement: string,
	duty: {
		act: "request" | "promise";
		object: string;
		date?: string;
		draft_intent?: "chase" | "answer";
		sent?: boolean;
	},
	extra: object = {},
) {
	const proof = spanOf(source.body, statement);
	const response = duty.sent
		? { event: "sent", intent: null, proof: null }
		: { ...INBOUND, proof };
	const requestsOther = duty.act === "request";
	return {
		idempotency_key: randomUUID(),
		kind: "next_step",
		activity_id: source.email,
		deal_id: source.deal,
		evidence: statement,
		what: `Example action for ${duty.object}`,
		mail: {
			revision: source.revision,
			truncated: false,
			response,
			duty: {
				act: duty.act,
				speaker: "sender",
				obligor: requestsOther ? "to" : "sender",
				beneficiary: requestsOther ? "sender" : "to",
				polarity: "affirmed",
				condition: "unconditional",
				statement: proof,
				object: spanOf(source.body, duty.object),
				date: duty.date ? spanOf(source.body, duty.date) : null,
				draft_intent: duty.draft_intent ?? null,
			},
		},
		...extra,
	};
}

const centralDay = (instant: Date, days = 0) =>
	new Date(
		Date.parse(
			`${new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(instant)}T00:00Z`,
		) +
			days * 86_400_000,
	)
		.toISOString()
		.slice(0, 10);

test("a mailed task's direction decides who owes it while the mailbox partner always owns it", async () => {
	const examples = [
		{
			mail: { body: "Please send the plan tomorrow." },
			statement: "Please send the plan tomorrow.",
			duty: { act: "request", object: "the plan", date: "tomorrow" },
			event: "inbound_request",
			purpose: "fulfill",
			due: 1,
		},
		{
			mail: { body: "I will send the plan tomorrow." },
			statement: "I will send the plan tomorrow.",
			duty: {
				act: "promise",
				object: "the plan",
				date: "tomorrow",
				draft_intent: "chase",
			},
			event: "inbound_promise",
			purpose: "follow_up",
			due: 1,
		},
		{
			mail: {
				sender: "alex@example.test",
				to: ["clinic@example.test"],
				body: "I will send the plan on 2032-03-04.",
			},
			statement: "I will send the plan on 2032-03-04.",
			duty: {
				act: "promise",
				object: "the plan",
				date: "2032-03-04",
				sent: true,
			},
			event: "sent_promise",
			purpose: "fulfill",
			stated: "2032-03-04",
		},
		{
			mail: {
				sender: "alex@example.test",
				to: ["clinic@example.test"],
				body: "Please send the plan by Friday.",
			},
			statement: "Please send the plan by Friday.",
			duty: {
				act: "request",
				object: "the plan",
				date: "Friday",
				draft_intent: "chase",
				sent: true,
			},
			event: "sent_request",
			purpose: "follow_up",
		},
	] as const;
	for (const example of examples) {
		const source = await typedSource(example.mail);
		const [status, body] = await save(
			job,
			"proposals",
			typedTask(source, example.statement, example.duty),
		);
		assert.equal(status, 201, JSON.stringify(body));
		const {
			rows: [stored],
		} = await db.query(
			`select p.mail_event, p.owner_party_id, p.due_on::text, p.due_source, a.happened_at
			from proposal p join activity a on a.id = p.activity_id where p.id = $1`,
			[body.proposal_id],
		);
		const due =
			"stated" in example
				? example.stated
				: "due" in example
					? centralDay(stored.happened_at, example.due)
					: null;
		assert.deepEqual(
			{ ...stored, happened_at: undefined },
			{
				mail_event: example.event,
				owner_party_id: USER,
				due_on: due,
				due_source: "stated" in example ? "stated" : null,
				happened_at: undefined,
			},
			example.event,
		);
		const [decided, receipt] = await decide(body.proposal_id, {});
		assert.equal(decided, 200, JSON.stringify(receipt));
		const { rows } = await db.query(
			"select purpose, owner_party_id, due_on::text from next_step where id = $1",
			[body.proposal_id],
		);
		assert.deepEqual(
			rows,
			[{ purpose: example.purpose, owner_party_id: USER, due_on: due }],
			example.event,
		);
	}
});

test("a due word resolves on the message's Central day, never the run day", () => {
	const at = (quote: string) => ({ start: 0, end: quote.length, quote });
	assert.deepEqual(mailDue(at("tomorrow"), "2026-12-14T02:00:00Z"), {
		due_on: "2026-12-14",
		due_source: null,
	});
	assert.deepEqual(mailDue(at("Today"), "2026-12-14T02:00:00Z"), {
		due_on: "2026-12-13",
		due_source: null,
	});
	assert.deepEqual(mailDue(at("2026-02-30"), "2026-12-14T02:00:00Z"), {
		due_on: null,
		due_source: null,
	});
	assert.deepEqual(mailDue(at("Friday"), "2026-12-14T02:00:00Z"), {
		due_on: null,
		due_source: null,
	});
	assert.deepEqual(mailDue(null, "2026-12-14T02:00:00Z"), {
		due_on: null,
		due_source: null,
	});
});

test("a typed mail task refuses forged, indirect, ungrounded, stopped or stale input without saving anything", async () => {
	const statement = "Please send the plan tomorrow.";
	const plain = { act: "request", object: "the plan" } as const;
	const proposals = async (email: string) =>
		(
			await db.query(
				"select count(*)::int as n from proposal where activity_id = $1",
				[email],
			)
		).rows[0].n;
	const refused = async (
		label: string,
		source: Source,
		request: object,
		expected: [number, string],
		caller: object = job,
	) => {
		const [status, body] = await save(
			caller as typeof job,
			"proposals",
			request,
		);
		assert.deepEqual(
			[status, body.error],
			expected,
			`${label}: ${JSON.stringify(body)}`,
		);
		assert.equal(await proposals(source.email), 0, label);
	};
	const inbound = await typedSource({ body: statement });
	const invalid = [400, "invalid_field_value"] as [number, string];
	await refused(
		"forged owner",
		inbound,
		typedTask(inbound, statement, plain, { owner_party_id: PARTNER }),
		invalid,
	);
	await refused(
		"forged date",
		inbound,
		typedTask(inbound, statement, plain, { due_on: "2032-01-01" }),
		invalid,
	);
	await refused(
		"mixed targets",
		inbound,
		typedTask(inbound, statement, plain, { party_id: CLIENT }),
		invalid,
	);
	await refused(
		"wrong quote",
		inbound,
		{
			...typedTask(inbound, statement, plain),
			evidence: "Please send the plan.",
		},
		invalid,
	);
	await refused(
		"wrong job",
		inbound,
		typedTask(inbound, statement, plain),
		[403, "unknown_job"],
		{
			job: "old_system",
			for_user: "partner_a",
		},
	);
	await refused(
		"no partner",
		inbound,
		typedTask(inbound, statement, plain),
		[422, "actor_not_provisioned"],
		{
			job: "mail_capture",
		},
	);
	for (const [label, response] of [
		["decline", { event: "human", intent: "decline" }],
		["automatic reply", { event: "automatic", intent: null }],
		["bounce", { event: "bounce", intent: null }],
	] as const) {
		const request = typedTask(inbound, statement, plain);
		await refused(
			label,
			inbound,
			{
				...request,
				mail: {
					...request.mail,
					response: { ...response, proof: spanOf(statement, statement) },
				},
			},
			invalid,
		);
	}
	const unknown = typedTask(inbound, statement, plain);
	await refused(
		"unknown response",
		inbound,
		{
			...unknown,
			mail: {
				...unknown.mail,
				response: { event: "unknown", intent: null, proof: null },
			},
		},
		invalid,
	);
	const conditional = typedTask(inbound, statement, plain);
	await refused(
		"conditional",
		inbound,
		{
			...conditional,
			mail: {
				...conditional.mail,
				duty: { ...conditional.mail.duty, condition: "conditional" },
			},
		},
		invalid,
	);
	await refused(
		"chase on a request for the partner",
		inbound,
		typedTask(inbound, statement, { ...plain, draft_intent: "chase" }),
		invalid,
	);
	await refused(
		"stale revision",
		inbound,
		{
			...typedTask(inbound, statement, plain),
			mail: {
				...typedTask(inbound, statement, plain).mail,
				revision: "0".repeat(64),
			},
		},
		[409, "target_changed"],
	);

	const ccOnly = await typedSource({
		to: ["front@example.net"],
		cc: ["alex@example.test"],
		body: statement,
	});
	await refused(
		"cc only",
		ccOnly,
		typedTask(ccOnly, statement, plain),
		invalid,
	);
	const twoDirect = await typedSource({
		to: ["alex@example.test", "front@example.net"],
		body: statement,
	});
	await refused(
		"two direct recipients",
		twoDirect,
		typedTask(twoDirect, statement, plain),
		invalid,
	);
	const otherSent = await typedSource({
		sender: "casey@example.test",
		to: ["clinic@example.test"],
		body: statement,
	});
	await refused(
		"another partner's Sent",
		otherSent,
		typedTask(otherSent, statement, {
			...plain,
			sent: true,
			draft_intent: "chase",
		}),
		invalid,
	);
	const history = await typedSource({
		body: `Thanks.\n\nOn Monday someone wrote:\n${statement}`,
		authored: "Thanks.",
		history: `On Monday someone wrote:\n${statement}`,
	});
	await refused(
		"history only",
		history,
		typedTask(history, statement, plain),
		invalid,
	);
	const emoji = "Please send the 😀 plan tomorrow.";
	const surrogate = await typedSource({ body: emoji });
	const cut = typedTask(surrogate, emoji, {
		act: "request",
		object: "😀 plan",
	});
	await refused(
		"split surrogate",
		surrogate,
		{
			...cut,
			mail: {
				...cut.mail,
				duty: {
					...cut.mail.duty,
					object: {
						...cut.mail.duty.object,
						start: cut.mail.duty.object.start + 1,
					},
				},
			},
		},
		invalid,
	);
	const revoked = await typedSource({ body: statement });
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		delete from email_mailbox where activity_id = '${revoked.email}'; commit;`);
	await refused(
		"revoked mailbox",
		revoked,
		typedTask(revoked, statement, plain),
		[404, "not_found"],
	);
});

test("a typed task replays its receipt only while the mailbox can read it and refuses a changed body on the same key", async () => {
	const statement = "Please send the lease draft today.";
	const source = await typedSource({ body: statement });
	const request = typedTask(source, statement, {
		act: "request",
		object: "the lease draft",
		date: "today",
	});
	const [created, first] = await save(job, "proposals", request);
	assert.equal(created, 201, JSON.stringify(first));
	const [again, replay] = await save(job, "proposals", request);
	assert.deepEqual([again, replay.proposal_id], [201, first.proposal_id]);
	const [reused, conflict] = await save(job, "proposals", {
		...request,
		what: "Example changed action",
	});
	assert.deepEqual([reused, conflict.error], [409, "key_reuse"]);
	const [secondKey, second] = await save(job, "proposals", {
		...request,
		idempotency_key: randomUUID(),
		what: "Example paraphrase",
	});
	assert.deepEqual(
		[secondKey, second.proposal_id, second.existing],
		[200, first.proposal_id, true],
	);
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		delete from email_mailbox where activity_id = '${source.email}'; commit;`);
	const [revoked, hidden] = await save(job, "proposals", request);
	assert.deepEqual(
		[revoked, hidden.error, hidden.proposal_id],
		[404, "not_found", undefined],
	);
});

test("a dismissed or changed mail task is never resurrected or accepted against different words", async () => {
	const statement = "Please send the parking study.";
	const dismissed = await typedSource({ body: statement });
	const [, first] = await save(
		job,
		"proposals",
		typedTask(dismissed, statement, {
			act: "request",
			object: "the parking study",
		}),
	);
	assert.equal(
		(await decide(first.proposal_id, { decision: "dismiss" }))[0],
		200,
	);
	const [, paraphrase] = await save(job, "proposals", {
		...typedTask(dismissed, statement, {
			act: "request",
			object: "the parking study",
		}),
		what: "Example reworded action",
	});
	assert.deepEqual(
		[paraphrase.proposal_id, paraphrase.status],
		[first.proposal_id, "dismissed"],
	);

	const changed = await typedSource({ body: statement });
	const [, pending] = await save(
		job,
		"proposals",
		typedTask(changed, statement, {
			act: "request",
			object: "the parking study",
		}),
	);
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		update email set authored = '', history = $b$${statement}$b$ where activity_id = '${changed.email}'; commit;`);
	const [blocked, body] = await decide(pending.proposal_id, {});
	assert.deepEqual([blocked, body.error], [409, "version_conflict"]);
	assert.equal(
		(await decide(pending.proposal_id, { decision: "dismiss" }))[0],
		200,
	);
	assert.equal(
		(
			await db.query("select count(*)::int as n from next_step where id = $1", [
				pending.proposal_id,
			])
		).rows[0].n,
		0,
	);
});

test("a typed save and a Doc split serialize on the email row in either order", async () => {
	const statement = "Please send the floor plan.";
	const task = (source: Source) =>
		typedTask(source, statement, { act: "request", object: "the floor plan" });
	const moveToHistory = (
		email: string,
	) => `begin; select set_config('engine.job', 'mail_capture', true);
		update next.email set authored = '', history = $b$${statement}$b$ where activity_id = '${email}'`;
	const [doc, other] = [
		new pg.Client({ connectionString }),
		new pg.Client({ connectionString }),
	];
	await Promise.all([doc.connect(), other.connect()]);
	try {
		const pid = async (client: pg.Client) =>
			(await client.query<{ pid: number }>("select pg_backend_pid() as pid"))
				.rows[0]?.pid;

		const splitFirst = await typedSource({ body: statement });
		await doc.query(moveToHistory(splitFirst.email));
		const waiting = save(job, "proposals", task(splitFirst));
		await blockedBy(db, waiting, await pid(doc));
		await doc.query("commit");
		const [stale, refusal] = await waiting;
		assert.deepEqual([stale, refusal.error], [409, "target_changed"]);
		assert.equal(
			(
				await db.query(
					"select count(*)::int as n from proposal where activity_id = $1",
					[splitFirst.email],
				)
			).rows[0].n,
			0,
		);

		const saveFirst = await typedSource({ body: statement });
		await other.query(
			`begin; select from next.deal where id = '${saveFirst.deal}' for update`,
		);
		const holding = save(job, "proposals", task(saveFirst));
		const saver = await blockedBy(db, holding, await pid(other));
		const splitting = doc.query(`${moveToHistory(saveFirst.email)}; commit`);
		await blockedBy(db, splitting, saver);
		await other.query("commit");
		const [saved, receipt] = await holding;
		assert.equal(saved, 201, JSON.stringify(receipt));
		await splitting;
		const { rows } = await db.query(
			"select authored from email where activity_id = $1",
			[saveFirst.email],
		);
		assert.deepEqual(rows, [{ authored: "" }]);
	} finally {
		await Promise.all([doc.end(), other.end()]);
	}
});

test("a question answered by a reply alone yields only a draft, and only from a grounded inbound question", async () => {
	const statement = "Could you confirm the suite number?";
	const source = await typedSource({ body: statement });
	const answer = (extra: object = {}) => {
		const { mail } = typedTask(source, statement, {
			act: "request",
			object: "the suite number",
			draft_intent: "answer",
		});
		return {
			idempotency_key: randomUUID(),
			activity_id: source.email,
			evidence: statement,
			subject: "Re: Example plan",
			body: "Suite 200.",
			mail,
			...extra,
		};
	};
	const chase = answer();
	chase.mail = {
		...chase.mail,
		duty: { ...chase.mail.duty, draft_intent: "chase" },
	};
	const [refused, refusal] = await save(job, "reply-drafts", chase);
	assert.deepEqual([refused, refusal.error], [400, "invalid_field_value"]);
	const [stale, conflict] = await save(job, "reply-drafts", {
		...answer(),
		mail: { ...answer().mail, revision: "f".repeat(64) },
	});
	assert.deepEqual([stale, conflict.error], [409, "target_changed"]);
	const request = answer();
	const [created, draft] = await save(job, "reply-drafts", request);
	assert.equal(created, 201, JSON.stringify(draft));
	assert.equal(
		(
			await db.query(
				"select count(*)::int as n from proposal where activity_id = $1",
				[source.email],
			)
		).rows[0].n,
		0,
	);
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		delete from email_mailbox where activity_id = '${source.email}'; commit;`);
	const [replayed, hidden] = await save(job, "reply-drafts", request);
	assert.deepEqual(
		[replayed, hidden.error, hidden.draft_id],
		[404, "not_found", undefined],
	);
});

const oldSystem = (statements: string) =>
	db
		.query(
			`begin; select set_config('engine.job', 'old_system', true); ${statements} commit;`,
		)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});

test("a typed task lands only on the email's one eligible record with that slot free, and keeps its earlier answer", async () => {
	const statement = "Please send the site plan.";
	const plan = { act: "request", object: "the site plan" } as const;
	const saved = async (source: Source, extra: object = {}) =>
		save(job, "proposals", typedTask(source, statement, plan, extra));
	const refused = async (label: string, source: Source, extra: object = {}) => {
		const [status, body] = await saved(source, extra);
		assert.deepEqual([status, body.error], [409, "target_changed"], label);
	};
	const parked = await typedSource({ body: statement });
	await oldSystem(
		`select set_config('engine.job', '', true), set_config('engine.user_id', '${USER}', true); update deal set parking_reason = 'client_paused', parked_at = now() where id = '${parked.deal}';`,
	);
	await refused("parked deal", parked);
	const closed = await typedSource({ body: statement });
	await oldSystem(`insert into deal_phase_change (deal_id, happened_at, phase) values ('${closed.deal}', now(), 'closing');
		insert into phase (slug, label) values ('dead', 'Dead') on conflict do nothing;
		insert into deal_phase_change (deal_id, happened_at, phase, reason) values ('${closed.deal}', now() + interval '1 second', 'dead', 'Example reason');`);
	await refused("dead deal", closed);
	const twoDeals = await typedSource({ body: statement });
	await oldSystem(
		`insert into activity_about (activity_id, deal_id) values ('${twoDeals.email}', '${DEAL}');`,
	);
	await refused("second deal link", twoDeals);
	const occupied = await typedSource({ body: statement });
	await oldSystem(
		`insert into next_step (deal_id, what, owner_party_id) values ('${occupied.deal}', 'Example open work', '${USER}');`,
	);
	await refused("open step on the deal", occupied);
	const sentToOthers = await typedSource({
		sender: "alex@example.test",
		to: ["clinic@example.test"],
		body: "I will send the site plan.",
	});
	await oldSystem(
		`update deal set owner_user_id = '${PARTNER}' where id = '${sentToOthers.deal}';`,
	);
	const [sentStatus, sentBody] = await save(
		job,
		"proposals",
		typedTask(sentToOthers, "I will send the site plan.", {
			act: "promise",
			object: "the site plan",
			sent: true,
		}),
	);
	assert.deepEqual(
		[sentStatus, sentBody.error],
		[409, "target_changed"],
		"another partner's deal",
	);

	const party = (source: Source) => ({
		deal_id: undefined,
		party_id: source.party,
	});
	const filed = await typedSource({ body: statement, party: true });
	await oldSystem(
		`insert into activity_about (activity_id, deal_id) values ('${filed.email}', '${filed.deal}');`,
	);
	await refused("party task on a filed email", filed, party(filed));
	const crowded = await typedSource({ body: statement, party: true });
	await oldSystem(
		`insert into activity_about (activity_id, party_id) values ('${crowded.email}', '${IMPORTED}');`,
	);
	await refused("second outside party", crowded, party(crowded));
	const pendingFiling = await typedSource({ body: statement, party: true });
	await oldSystem(`select set_config('engine.job', 'mail_capture', true), set_config('engine.user_id', '${USER}', true);
		insert into proposal (kind, activity_id, activity_kind, evidence, deal_id, proposed_by_job)
		values ('file_to_deal', '${pendingFiling.email}', 'email', 'Example filing evidence', '${pendingFiling.deal}', 'mail_capture');`);
	await refused("filing still pending", pendingFiling, party(pendingFiling));
	const sole = await typedSource({ body: statement, party: true });
	const [created, first] = await saved(sole, party(sole));
	assert.equal(created, 201, JSON.stringify(first));

	const decided = await typedSource({ body: statement });
	const [, kept] = await saved(decided);
	assert.equal(
		(await decide(kept.proposal_id, { decision: "dismiss" }))[0],
		200,
	);
	await oldSystem(
		`select set_config('engine.job', '', true), set_config('engine.user_id', '${USER}', true); update deal set parking_reason = 'client_paused', parked_at = now() where id = '${decided.deal}';`,
	);
	const [replayStatus, replay] = await saved(decided);
	assert.deepEqual(
		[replayStatus, replay.proposal_id, replay.status],
		[200, kept.proposal_id, "dismissed"],
	);
});

test("acceptance rechecks the record, the partner's own address and the direction, leaving a mismatch pending", async () => {
	const statement = "Please send the lease draft.";
	const draft = { act: "request", object: "the lease draft" } as const;
	const pendingStep = async (source: Source, extra: object = {}) => {
		const [status, body] = await save(
			job,
			"proposals",
			typedTask(source, statement, draft, extra),
		);
		assert.equal(status, 201, JSON.stringify(body));
		return body.proposal_id as string;
	};
	const blocked = async (label: string, proposal: string) => {
		const [status, body] = await decide(proposal, {});
		assert.deepEqual([status, body.error], [409, "version_conflict"], label);
		assert.equal(
			(await db.query("select status from proposal where id = $1", [proposal]))
				.rows[0].status,
			"pending",
			label,
		);
	};

	const refiled = await typedSource({ body: statement, party: true });
	const partyTask = await pendingStep(refiled, {
		deal_id: undefined,
		party_id: refiled.party,
	});
	await oldSystem(
		`insert into activity_about (activity_id, deal_id) values ('${refiled.email}', '${refiled.deal}');`,
	);
	await blocked("filed to a deal after the party task", partyTask);
	assert.equal((await decide(partyTask, { decision: "dismiss" }))[0], 200);

	const reversed = await typedSource({ body: statement });
	const reversedTask = await pendingStep(reversed);
	await oldSystem(`update email set sender = 'alex@example.test' where activity_id = '${reversed.email}';
		update email_recipient set address = 'clinic@example.test' where activity_id = '${reversed.email}';`);
	await blocked("now the partner's own Sent", reversedTask);

	const shared = await typedSource({
		body: statement,
		to: ["front@example.test"],
	});
	await oldSystem(
		`insert into party_email (party_id, address, label) values ('${USER}', 'front@example.test', 'work');`,
	);
	const sharedTask = await pendingStep(shared);
	await oldSystem(
		`insert into party_email (party_id, address, label) values ('${PARTNER}', 'front@example.test', 'work');`,
	);
	await blocked("an address another partner shares", sharedTask);
	const [sharedStatus, sharedBody] = await save(
		job,
		"proposals",
		typedTask(
			await typedSource({ body: statement, to: ["front@example.test"] }),
			statement,
			draft,
		),
	);
	assert.deepEqual(
		[sharedStatus, sharedBody.error],
		[400, "invalid_field_value"],
	);
});

test("a typed task handed to the other partner on the same email can still be accepted for its mailbox owner", async () => {
	const statement = "Please send the tour notes.";
	const source = await typedSource({ body: statement });
	await oldSystem(
		`insert into email_mailbox (activity_id, user_id) values ('${source.email}', '${PARTNER}');`,
	);
	const [status, created] = await save(
		job,
		"proposals",
		typedTask(source, statement, { act: "request", object: "the tour notes" }),
	);
	assert.equal(status, 201, JSON.stringify(created));
	const {
		rows: [held],
	} = await db.query(
		"select ball_user_id, routing_revision::text from proposal where id = $1",
		[created.proposal_id],
	);
	const [handed, handoff] = await save({ user: "partner_a" }, "home/handoff", {
		idempotency_key: randomUUID(),
		proposal_id: created.proposal_id,
		expected_ball_user_id: held.ball_user_id,
		expected_routing_revision: held.routing_revision,
		recipient_id: PARTNER,
	});
	assert.equal(handed, 200, JSON.stringify(handoff));
	const [accepted, body] = await decide(created.proposal_id, {}, "partner_b");
	assert.ok([200, 201].includes(accepted), JSON.stringify(body));
	assert.deepEqual(
		(
			await db.query(
				"select owner_party_id, purpose from next_step where id = $1",
				[created.proposal_id],
			)
		).rows,
		[{ owner_party_id: USER, purpose: "fulfill" }],
	);
});

test("confirming a repeated lead follow-up keeps its original step and date", async (t) => {
	const { opportunityDatabase, weeklyFixture: f } = await import(
		"./opportunities/fixture.ts"
	);
	const { Hono } = await import("hono");
	const { proposalDecisions } = await import("./proposals.ts");
	const database = await opportunityDatabase(t);
	const app = new Hono<import("./next-door.ts").NextSaveEnv>();
	app.use("*", async (c, next) => {
		c.set("stamp", { user: "avery" });
		await next();
	});
	app.route("/", proposalDecisions);
	const {
		rows: [pending],
	} = await database.db.query("select status from proposal where id = $1", [
		f.repeat,
	]);
	assert.equal(pending?.status, "pending");
	const binding = { connectionString: database.connectionString };
	const env = { DATABASE: binding, DATABASE_WRITER: binding };
	const confirm = (due_on: string | null = "2027-03-15") =>
		app.request(
			`/proposals/${f.repeat}/decision`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					idempotency_key: randomUUID(),
					decision: "accept",
					edits: { what: "Review our space plans", due_on },
				}),
			},
			env,
		);
	assert.equal((await confirm(null)).status, 400);
	const responses = await Promise.all([confirm(), confirm()]);
	assert.ok(
		responses.some((response) => response.ok),
		await responses[0]?.clone().text(),
	);
	const { rows } = await database.db.query(
		"select id, due_on::text from next_step where party_id = $1 and status = 'open'",
		[f.harbor],
	);
	assert.deepEqual(rows, [{ id: f.proposal, due_on: "2027-03-01" }]);
	const {
		rows: [absorbed],
	} = await database.db.query(
		"select merged_step_id from proposal where id = $1",
		[f.repeat],
	);
	assert.equal(absorbed?.merged_step_id, f.proposal);
});

test("Doc confirmation of the same dated lead action reuses the ordinary step", async (t) => {
	const { opportunityDatabase, weeklyFixture: f } = await import(
		"./opportunities/fixture.ts"
	);
	const { nextTransaction } = await import("./next-connection.ts");
	const { stampNextSave } = await import("./next-save.ts");
	const { saveDocRecord } = await import("./doc-record-save.ts");
	const database = await opportunityDatabase(t);
	const saved = await nextTransaction(
		database.connectionString,
		"save",
		async (tx) => {
			await stampNextSave(tx, { user: "avery" });
			return saveDocRecord(
				tx,
				{
					proposal: {
						kind: "next_step",
						target: {
							ref: { kind: "lead", id: f.harbor },
							href: `/leads/${f.harbor}`,
						},
						what: "Review our space plans",
						due_on: "2027-03-15",
					},
				},
				{},
				randomUUID(),
			);
		},
	);
	assert.equal(saved.id, f.proposal);
	const { rows } = await database.db.query(
		"select id, due_on::text from next_step where party_id = $1 and status = 'open'",
		[f.harbor],
	);
	assert.deepEqual(rows, [{ id: f.proposal, due_on: "2027-03-01" }]);
});

test("a lead replacement exposes the existing step and accepts its reviewed change", async (t) => {
	const { opportunityDatabase, weeklyFixture: f } = await import(
		"./opportunities/fixture.ts"
	);
	const { nextPartnerRead } = await import("./next-connection.ts");
	const { readProposal } = await import("./home-inbox-review.ts");
	const { Hono } = await import("hono");
	const { proposalDecisions } = await import("./proposals.ts");
	const database = await opportunityDatabase(t);
	const app = new Hono<import("./next-door.ts").NextSaveEnv>();
	app.use("*", async (c, next) => {
		c.set("stamp", { user: "avery" });
		await next();
	});
	app.route("/", proposalDecisions);
	const binding = { connectionString: database.connectionString };
	const decide = (fields: object) =>
		app.request(
			`/proposals/${f.repeat}/decision`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					idempotency_key: randomUUID(),
					decision: "accept",
					...fields,
				}),
			},
			{ DATABASE: binding, DATABASE_WRITER: binding },
		);
	const edits = {
		what: "Review the requested floor plan",
		due_on: "2027-03-18",
	};
	const conflict = await decide({ edits });
	assert.equal(conflict.status, 409);
	const review = await nextPartnerRead(
		database.connectionString,
		"avery",
		(tx) => readProposal(tx, f.avery, f.repeat),
	);
	assert.ok("current_step" in review);
	const current = review.current_step;
	assert.equal(current?.what, "Review our space plans");
	assert.equal(current.due_on, "2027-03-01");
	assert.partialDeepStrictEqual(await conflict.json(), {
		current_step: current,
	});
	const { next_step_id, change_id } = current;
	const accepted = await decide({
		edits,
		seen_current_step: { next_step_id, change_id },
	});
	assert.equal(accepted.status, 200, await accepted.clone().text());
	const { rows } = await database.db.query(
		"select what, due_on::text from next_step where party_id = $1 and status = 'open'",
		[f.harbor],
	);
	assert.deepEqual(rows, [edits]);
});

async function namedFiling() {
	const { email, deal, party } = await typedSource({
		body: "Review this site.",
		party: true,
	});
	const proposal = randomUUID();
	await oldSystem(`
		set local engine.user_id = '${USER}';
		update party set how_found = 'inbound' where id = '${party}';
		insert into party_role(party_id, role, stage) values ('${party}', 'lead', 'new');
		insert into proposal(id, activity_id, activity_kind, kind, deal_id, evidence, proposed_by_job)
		values ('${proposal}', '${email}', 'email', 'file_to_deal', '${deal}', 'Review this site.', 'old_system');`);
	return { email, deal, party, proposal };
}

async function dealQuestion(email: string) {
	const question = randomUUID();
	await db.query(`begin; set local engine.job='mail_capture'; set local engine.user_id='${USER}';
		insert into proposal(id, activity_id, activity_kind, kind, filing_scope, evidence, proposed_by_job)
		values ('${question}', '${email}', 'email', 'possible_new_deal', 'deal', 'Needs filing review.', 'mail_capture');
		update attention_release_assignment set release_at='2026-01-01' where source_id='${question}';
		commit;`);
	return question;
}

test("filing one handoff to a Lead keeps the same partner's other ask open", async () => {
	const { email, party, proposal } = await namedFiling();
	await oldSystem(
		`insert into email_mailbox(activity_id,user_id) values ('${email}','${PARTNER}');`,
	);
	const other = await dealQuestion(email);
	for (const proposal_id of [proposal, other]) {
		const [status, result] = await save({ user: "partner_a" }, "home/handoff", {
			idempotency_key: randomUUID(),
			proposal_id,
			expected_ball_user_id: USER,
			expected_routing_revision: "0",
			recipient_id: PARTNER,
		});
		assert.equal(status, 200, JSON.stringify(result));
	}
	const [status, result] = await decide(
		proposal,
		{ activity_id: email, lead_id: party },
		"partner_b",
	);
	assert.equal(status, 200, JSON.stringify(result));
	const { rows } = await db.query(
		`select p.id, p.status, a.resolved_at is null as open
		from proposal p join partner_ask a on a.proposal_id=p.id
		where p.activity_id=$1 order by p.status`,
		[email],
	);
	assert.deepEqual(rows, [
		{ id: proposal, status: "accepted", open: false },
		{ id: other, status: "pending", open: true },
	]);
});

test("filing an older named request to a Lead preserves the deal and its later correction", async () => {
	const { email, party, proposal } = await namedFiling();
	await oldSystem(
		`insert into activity_about(activity_id,deal_id) values ('${email}','${OTHER}');`,
	);
	const correction = await dealQuestion(email);
	const [status, result] = await decide(proposal, {
		activity_id: email,
		lead_id: party,
	});
	assert.equal(status, 200, JSON.stringify(result));
	const { rows } = await db.query(
		`select p.status, f.deal_id from proposal p join activity_about f using (activity_id)
		where p.id=$1 and f.deal_id is not null`,
		[correction],
	);
	assert.deepEqual(rows, [{ status: "pending", deal_id: OTHER }]);
});

test("a named deal request accepts a lead once and keeps the original choice through conversion and merge", async () => {
	const { email, deal, party, proposal } = await namedFiling();
	const survivor = randomUUID();
	const state = async () =>
		(
			await db.query(
				`select p.status, p.deal_id, p.filed_deal_id, p.filed_party_id, p.filed_party_role,
		(select array_agg(party_id) from activity_about where activity_id=p.activity_id) as links
		from proposal p where id=$1`,
				[proposal],
			)
		).rows;
	const [status, result] = await decide(proposal, {
		activity_id: email,
		lead_id: party,
	});
	assert.equal(status, 200, JSON.stringify(result));
	const accepted = {
		status: "accepted",
		deal_id: deal,
		filed_deal_id: null,
		filed_party_id: party,
		filed_party_role: "lead",
		links: [party],
	};
	assert.deepEqual(await state(), [accepted]);
	await oldSystem(`insert into party(id,kind,name) values ('${survivor}','company','Example Survivor');
		insert into party_role(party_id, role) values ('${party}', 'client');
		insert into client(party_id) values ('${party}');`);
	for (const change of [
		"filed_party_role='client'",
		"filed_party_id=null, filed_party_role=null",
		`filed_party_id='${survivor}'`,
	]) {
		await assert.rejects(
			db.query(
				`begin; set local engine.user_id='${USER}'; update proposal set ${change} where id='${proposal}'`,
			),
			{ constraint: "proposal_final" },
		);
		await db.query("rollback");
	}
	assert.deepEqual(await state(), [accepted]);
	await db.query(
		`begin; set local engine.user_id='${USER}'; select merge_party('${party}', '${survivor}'); commit;`,
	);
	assert.deepEqual(await state(), [
		{ ...accepted, filed_party_id: survivor, links: [survivor] },
	]);
});

test("direct party filing rejects partial, conflicting and unauthorized decisions atomically", async () => {
	const { proposal, party, deal } = await namedFiling();
	const choice = `filed_party_id='${party}', filed_party_role='lead'`;
	for (const fields of [
		`filed_party_id='${party}'`,
		"filed_party_role='lead'",
		`filed_party_id='${party}', filed_party_role='client'`,
		`filed_party_id='${party}', filed_party_role='vendor'`,
		`${choice}, filed_deal_id='${deal}'`,
		`${choice}, filed_vendor_id='${party}'`,
		`${choice}, filing_reason='Wrong record'`,
	]) {
		await assert.rejects(
			db.query(`begin; set local engine.user_id='${USER}';
			update proposal set status='accepted', ${fields} where id='${proposal}'`),
			{ code: "23514" },
		);
		await db.query("rollback");
	}
	await assert.rejects(
		db.query(`begin; set local engine.user_id='${USER}'; set local engine.job='mail_capture';
		update proposal set status='accepted', ${choice} where id='${proposal}'`),
		{ constraint: "proposal_user_decides" },
	);
	await db.query("rollback");
	assert.deepEqual(
		(
			await db.query("select status, decided_at from proposal where id=$1", [
				proposal,
			])
		).rows,
		[{ status: "pending", decided_at: null }],
	);
});

test("a lead converted after lookup cannot receive a stale filing", async () => {
	const { party, email, proposal } = await namedFiling();
	await oldSystem(`insert into stage(role,slug,label) values ('lead','active_deal','Active deal') on conflict do nothing;
		set local engine.job=''; set local engine.user_id='${USER}';
		update party_role set stage='active_deal' where party_id='${party}' and role='lead';`);
	assert.equal(
		(await decide(proposal, { activity_id: email, lead_id: party }))[0],
		422,
	);
	await assert.rejects(
		db.query(`begin; set local engine.user_id='${USER}';
		update proposal set status='accepted', filed_party_id='${party}', filed_party_role='lead' where id='${proposal}'`),
		{ constraint: "proposal_filing_party" },
	);
	await db.query("rollback");
});

test("the upgrade restores the fresh proposal constraints, triggers and column grants", async (t) => {
	const copy = copyTest();
	await copy.setup();
	t.after(copy.cleanup);
	const inspect = async () =>
		(
			await copy.db.query(`
		select pg_get_constraintdef(oid) as definition from pg_constraint where conrelid='proposal'::regclass
		union all select pg_get_triggerdef(oid) from pg_trigger where tgrelid='proposal'::regclass and not tgisinternal
		union all select attname || ':' || atttypid::regtype || ':' || attacl::text from pg_attribute
			where attrelid='proposal'::regclass and not attisdropped and attnum>0
		union all select pg_get_functiondef('decide_party_filing()'::regprocedure)
		order by 1`)
		).rows;
	const fresh = await inspect();
	await copy.db.query(PRE_PARTY_MAIL_FILING);
	await copy.db.query(await readSchema("add-party-mail-filing.sql"));
	assert.deepEqual(await inspect(), fresh);
});

const reminder = "Call the designer tomorrow.";
const promise = {
	act: "promise",
	sent: true,
	object: "the designer",
	date: "tomorrow",
} as const;

test("a captured self reminder reaches Home once after automatic or partner filing", async () => {
	const deal = randomUUID(),
		vendor = randomUUID();
	await oldSystem(`insert into deal(id,name,owner_user_id) values ('${deal}','Glasswing Plaza','${USER}');
		insert into party(id,kind,name) values ('${vendor}','person','Example Designer');
		insert into role(slug,label) values ('vendor','Vendor') on conflict do nothing;
		insert into party_role(party_id,role) values ('${vendor}','vendor');`);
	for (const destination of ["deal", "vendor", "drop"]) {
		const statement =
			destination === "deal" ? reminder : "I will call the designer tomorrow.";
		const body =
			destination === "deal"
				? `Glasswing Plaza tour. The side entrance works. ${statement}`
				: statement;
		const address = "alex@example.test";
		const [captured, result] = await save(job, "activities", {
			idempotency_key: randomUUID(),
			kind: "email",
			happened_at: "2025-12-14T02:00:00Z",
			email: {
				message_id: randomUUID(),
				sender: address,
				recipients: [{ address, kind: "to" }],
				subject: "Field notes",
				body,
				authored: body,
				history: "",
			},
		});
		assert.equal(captured, 201, JSON.stringify(result));
		const email = String(result.activity_id);
		const queued = async () => {
			const [status, page] = await save(
				job,
				"router-queue?limit=200",
				{},
				"GET",
			);
			assert.equal(status, 200);
			return (
				page.emails as {
					activity_id: string;
					self_note: boolean;
					mail_source: { revision: string };
				}[]
			).filter((row) => row.activity_id === email);
		};
		if (destination !== "deal") {
			assert.deepEqual(await queued(), []);
			const {
				rows: [filing],
			} = await db.query(
				"select id from proposal where activity_id=$1 and kind='possible_new_deal'",
				[email],
			);
			await oldSystem(
				`update attention_release_assignment set release_at='2025-01-01' where source_id='${filing.id}';`,
			);
			const [status, receipt] = await decide(filing.id, {
				activity_id: email,
				...(destination === "drop"
					? { decision: "dismiss" }
					: { vendor_id: vendor }),
			});
			assert.equal(status, 200, JSON.stringify(receipt));
			if (destination === "drop") {
				assert.deepEqual(await queued(), []);
				continue;
			}
		} else assert.deepEqual(result.about, [{ deal_id: deal }]);
		const rows = await queued();
		assert.equal(rows.length, 1);
		const [row] = rows;
		assert.ok(row?.self_note);
		const task = typedTask(
			{ email, body, deal, party: vendor, revision: row.mail_source.revision },
			statement,
			promise,
			destination === "deal" ? {} : { deal_id: undefined, party_id: vendor },
		);
		const [created, proposal] = await save(job, "proposals", task);
		assert.equal(created, 201, JSON.stringify(proposal));
		const id = proposal.proposal_id;
		assert.equal((await save(job, "proposals", task))[1].proposal_id, id);
		assert.deepEqual(
			(
				await db.query(
					`select status,mail_event,evidence,owner_party_id,due_on::text from proposal
			where activity_id=$1 and kind='next_step'`,
					[email],
				)
			).rows,
			[
				{
					status: "pending",
					mail_event: "sent_promise",
					evidence: statement,
					owner_party_id: USER,
					due_on: "2025-12-14",
				},
			],
		);
		await oldSystem(
			`update attention_release_assignment set release_at='2025-01-01' where source_id='${id}';`,
		);
		const card = await request(
			{ user: "partner_a" },
			`home/cards/suggestion%3A${id}`,
			{ method: "GET" },
			{},
		);
		assert.equal(card.status, 200, await card.clone().text());
		assert.match(await card.text(), /designer/);
		assert.equal((await decide(id, {}, "partner_b"))[0], 404);
		const accept = destination === "deal";
		const [decided, receipt] = await decide(id, {
			decision: accept ? "accept" : "dismiss",
		});
		assert.equal(decided, 200, JSON.stringify(receipt));
		assert.equal(
			(
				await save(job, "proposals", { ...task, idempotency_key: randomUUID() })
			)[1].proposal_id,
			id,
		);
		assert.deepEqual(
			(
				await db.query(
					"select purpose,owner_party_id,due_on::text from next_step where status='open' and (deal_id=$1 or party_id=$2)",
					[accept ? deal : null, accept ? null : vendor],
				)
			).rows,
			accept
				? [{ purpose: "fulfill", owner_party_id: USER, due_on: "2025-12-14" }]
				: [],
		);
		assert.equal(
			(
				await db.query("select from reply_draft where email_activity_id=$1", [
					email,
				])
			).rowCount,
			0,
		);
	}
});

test("a self note cannot authorize a summary, a chase, or a stale or ungrounded task", async () => {
	const source = await typedSource({
		body: reminder,
		sender: "alex@example.test",
	});
	const task = typedTask(source, reminder, promise);
	const { mail, ...untyped } = task;
	assert.equal((await save(job, "proposals", untyped))[0], 400);
	for (const invalid of [
		typedTask(source, reminder, {
			...promise,
			act: "request",
			draft_intent: "chase",
		}),
		typedTask(source, reminder, { ...promise, draft_intent: "chase" }),
		typedTask(source, reminder, { ...promise, sent: false }),
		{ ...task, mail: { ...mail, truncated: true } },
		{
			...task,
			mail: {
				...mail,
				duty: { ...mail.duty, date: spanOf("tomorrow", "tomorrow") },
			},
		},
	]) {
		assert.equal((await save(job, "proposals", invalid))[0], 400);
	}
	assert.equal(
		(await save(job, "proposals", { ...task, deal_id: OTHER }))[0],
		409,
	);
	assert.equal(
		(
			await save(job, "proposals", {
				...task,
				mail: { ...mail, revision: "0".repeat(64) },
			})
		)[0],
		409,
	);
	assert.equal(
		(await save({ ...job, for_user: "partner_b" }, "proposals", task))[0],
		404,
	);
	await oldSystem(
		`insert into next_step(deal_id,what,owner_party_id) values ('${source.deal}','Already covered','${USER}');`,
	);
	assert.equal((await save(job, "proposals", task))[0], 409);
	for (const text of [
		{ body: reminder, authored: "", history: reminder },
		{ body: `${reminder} ${reminder}` },
	]) {
		const ambiguous = await typedSource({
			...text,
			sender: "alex@example.test",
		});
		assert.equal(
			(
				await save(job, "proposals", typedTask(ambiguous, reminder, promise))
			)[0],
			400,
		);
	}
});

test("accepting a self promise rechecks its mailbox, envelope, words and filing", async () => {
	for (const change of ["mailbox", "envelope", "words", "filing"] as const) {
		const source = await typedSource({
			body: reminder,
			sender: "alex@example.test",
		});
		const task = typedTask(source, reminder, promise);
		const [created, proposal] = await save(job, "proposals", task);
		assert.equal(created, 201, JSON.stringify(proposal));
		const email = source.email;
		await oldSystem(
			{
				mailbox: `delete from email_mailbox where activity_id='${email}';`,
				envelope: `insert into email_recipient(activity_id,position,kind,address) values ('${email}',1,'cc','other@example.test');`,
				words: `update email set authored='',history=body where activity_id='${email}';`,
				filing: `delete from activity_about where activity_id='${email}';`,
			}[change],
		);
		assert.equal(
			(await decide(proposal.proposal_id, {}))[0],
			change === "mailbox" ? 404 : 409,
			change,
		);
		assert.equal(
			(
				await db.query("select from next_step where id=$1", [
					proposal.proposal_id,
				])
			).rowCount,
			0,
		);
	}
});

test("mandatory Knowledge routes a self promise to Doc", async () => {
	const source = await typedSource({
		body: reminder,
		sender: "alex@example.test",
	});
	const rule = randomUUID();
	await db.query(`begin; set local engine.user_id='${USER}';
		insert into knowledge_item(id,kind) values ('${rule}','company_rule');
		insert into knowledge_revision(item_id,version,title,notes,gate_on)
			values ('${rule}',1,'Design review','Private example.',array['deal_save']);
		insert into knowledge_source(item_id,version,locator) values ('${rule}',1,'Example guide');
		insert into knowledge_scope(item_id,version,deal_id) values ('${rule}',1,'${source.deal}');
		insert into knowledge_topic(slug,label) values ('example_design','Design');
		insert into knowledge_revision_topic(item_id,version,topic) values ('${rule}',1,'example_design');
		select decide_knowledge_revision('${rule}',1,'draft','proposed');
		select decide_knowledge_revision('${rule}',1,'proposed','approved',knowledge_business_day(),knowledge_business_day());
		commit`);
	assert.deepEqual(
		await save(job, "proposals", typedTask(source, reminder, promise)),
		[200, { status: "review_in_doc" }],
	);
	assert.equal(
		(
			await db.query("select from proposal where activity_id=$1", [
				source.email,
			])
		).rowCount,
		0,
	);
});

test("neither an untyped task nor a stored chase can be accepted from a self note", async () => {
	for (const event of [null, "sent_request"]) {
		const { email, deal } = await typedSource({
			body: reminder,
			sender: "alex@example.test",
		});
		const id = randomUUID();
		await oldSystem(`set local engine.job='mail_capture'; set local engine.user_id='${USER}';
			insert into proposal(id,kind,activity_id,activity_kind,evidence,what,proposed_by_job,deal_id,owner_party_id,mail_event)
			values ('${id}','next_step','${email}','email','${reminder}','Call the designer','mail_capture','${deal}','${USER}',${event ? "'sent_request'" : "null"});`);
		const [status, refusal] = await decide(id, {});
		assert.deepEqual([status, refusal.reason], [409, "mail_source_changed"]);
	}
});

test("a Doc work approval applies its proposal without settling the same thread's other suggestion", async () => {
	const [work, event, mail, chosen, separate, client] = Array.from(
		{ length: 6 },
		() => randomUUID(),
	);
	await db.query(`
		set local engine.job = 'old_system';
		insert into party (id, kind, name, how_found) values ('${client}', 'company', 'Example Doc Client', 'inbound');
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into activity (id, kind, happened_at) values ('${mail}', 'email', now());
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${mail}', 'doc-proposal@example.test', 'sender@example.test', 'Example', 'Example');
		insert into email_mailbox (activity_id, user_id) values ('${mail}', '${USER}');
		insert into activity_about (activity_id, party_id) values ('${mail}', '${client}');
		insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
			values ('${event}', 'doc-proposal-example', 'email_unanswered', '${USER}', 'email', '${mail}',
				(select max(id)::text from change where table_name = 'email' and record = jsonb_build_object('activity_id', '${mail}'::uuid)));
		insert into doc_work (id, event_id, owner_user_id, state, run_ceiling_seconds, spend_ceiling_cents, title, why_now, finished_at)
			values ('${work}', '${event}', '${USER}', 'ready', 60, 0, 'Review work', 'Example reason', now());
		select set_config('engine.job', 'doc_work', true), set_config('engine.user_id', '${USER}', true);
		insert into proposal (id, kind, activity_id, activity_kind, party_id, owner_party_id, ball_user_id, evidence, what, proposed_by_job, doc_work_id)
			values
			('${chosen}', 'next_step', '${mail}', 'email', '${client}', '${USER}', '${USER}', 'Example', 'Check the sample plan', 'doc_work', '${work}'),
			('${separate}', 'next_step', '${mail}', 'email', '${client}', '${USER}', '${USER}', 'Example', 'Confirm the sample date', 'doc_work', null);
	`);
	const [readStatus, ready] = await save(
		{ user: "partner_a" },
		"doc/work/ready",
		{},
		"GET",
	);
	assert.equal(readStatus, 200);
	assert.ok(Array.isArray(ready.items));
	const item = ready.items.find((row) => row.id === work);
	assert.ok(item);
	const [status, receipt] = await save(
		{ user: "partner_a" },
		`doc/work/${work}/approve`,
		{
			version: item.version,
			idempotency_key: randomUUID(),
		},
	);
	assert.equal(status, 200, JSON.stringify(receipt));
	assert.deepEqual(
		(
			await db.query(
				"select status from proposal where id = any($1::uuid[]) order by id = $2 desc",
				[[chosen, separate], chosen],
			)
		).rows,
		[{ status: "accepted" }, { status: "pending" }],
	);
	assert.equal(receipt.can_undo, true);
	assert.ok(Array.isArray(receipt.undo));
	const undo = receipt.undo[0];
	assert.equal(undo.next_step_id, chosen);
	assert.ok(undo.change_id > 0);
	const [undone, ended] = await save(
		{ user: "partner_a" },
		`next-steps/${chosen}/end`,
		{
			idempotency_key: randomUUID(),
			resolution: "cancelled",
			base_version: undo.change_id,
			reason: "Undone from Doc work",
		},
	);
	assert.equal(undone, 200, JSON.stringify(ended));
	assert.equal(ended.status, "cancelled");
});

for (const change of ["new sibling", "edited wording"]) {
	test(`Clear all leaves a pending suggestion untouched after ${change}`, async () => {
		const email = randomUUID();
		const old = randomUUID();
		const fresh = randomUUID();
		await db.query(`begin; set local engine.job = 'old_system';
			insert into activity (id, kind, happened_at) values ('${email}', 'email', now() - interval '22 days');
			insert into email (activity_id, message_id, sender, subject, body)
				values ('${email}', '${email}@example.test', 'clinic@example.test', 'Sample plans', 'Review plans.');
			insert into email_mailbox (activity_id, user_id) values ('${email}', '${USER}');
			insert into activity_about (activity_id, party_id) values ('${email}', '${CLIENT}');
			insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, party_id, what, owner_party_id, created_at)
				values ('${old}', 'next_step', '${email}', 'email', 'Review plans.', 'old_system', '${CLIENT}', 'Original plan', '${USER}', now() - interval '22 days');
			commit;`);
		const displayed = await db.query(
			"select changed_at::text as version from proposal where id = $1",
			[old],
		);
		const edited = change === "edited wording";
		await db.query(`begin; set local engine.job = 'old_system';
			${
				edited
					? `update proposal set what = 'Edited plan' where id = '${old}'`
					: `insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, party_id, what, owner_party_id)
				values ('${fresh}', 'next_step', '${email}', 'email', 'Review plans.', 'old_system', '${CLIENT}', 'Fresh plan', '${USER}')`
			};
			commit;`);
		const [status, receipt] = await decide(old, {
			decision: "dismiss",
			expected_version: displayed.rows[0].version,
		});
		assert.equal(status, edited ? 409 : 200, JSON.stringify(receipt));
		if (edited) assert.equal(receipt.error, "version_conflict");
		const pending = await db.query(
			"select id, what from proposal where activity_id = $1 and status = 'pending'",
			[email],
		);
		assert.deepEqual(pending.rows, [
			edited
				? { id: old, what: "Edited plan" }
				: { id: fresh, what: "Fresh plan" },
		]);
	});
}

test("POST /jobs/proposals accepts next_step and phase_move backed by a note, routes to the partner, allows accept and dismiss, and refuses disallowed kinds", async () => {
	const dealId = randomUUID();
	const noteId = randomUUID();
	const agentJob = { job: "agent", for_user: "partner_a" };
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal (id, name, kind, owner_user_id) values ('${dealId}', 'Example Note Deal', 'lease', '${USER}');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${dealId}', now() - interval '2 days', 'research');
		insert into activity (id, kind, happened_at, summary) values ('${noteId}', 'note', now() - interval '1 hour', 'Tours confirmed; send the revised survey.');
		insert into activity_about (activity_id, deal_id) values ('${noteId}', '${dealId}');
		insert into activity_about (activity_id, party_id) values ('${noteId}', '${CLIENT}');
		commit;`);
	const fromNote = (args: object) =>
		save(agentJob, "proposals", {
			idempotency_key: randomUUID(),
			activity_id: noteId,
			evidence: "Tours confirmed; send the revised survey.",
			...args,
		});

	const [stepStatus, stepProposal] = await fromNote({
		kind: "next_step",
		deal_id: dealId,
		what: "Send the revised survey",
		due_on: "2034-10-15",
	});
	assert.equal(stepStatus, 201, JSON.stringify(stepProposal));
	const { rows: stepRow } = await db.query(
		"select activity_kind, ball_user_id from proposal where id = $1",
		[stepProposal.proposal_id],
	);
	assert.deepEqual(stepRow, [{ activity_kind: "note", ball_user_id: USER }]);
	const [stepAccepted, stepReceipt] = await decide(
		stepProposal.proposal_id,
		{},
	);
	assert.equal(stepAccepted, 200, JSON.stringify(stepReceipt));
	assert.equal(stepReceipt.status, "accepted");
	assert.equal(
		(
			await db.query(
				"select what from next_step where id = $1 and deal_id = $2",
				[stepProposal.proposal_id, dealId],
			)
		).rows[0]?.what,
		"Send the revised survey",
	);

	const [dismissStepStatus, dismissStepProposal] = await fromNote({
		kind: "next_step",
		deal_id: dealId,
		what: "Call the landlord about signage",
	});
	assert.equal(dismissStepStatus, 201, JSON.stringify(dismissStepProposal));
	const [stepDismissed] = await decide(dismissStepProposal.proposal_id, {
		decision: "dismiss",
		reason: "Already handled",
	});
	assert.equal(stepDismissed, 200);

	const [statedStatus, statedProposal] = await fromNote({
		kind: "phase_move",
		deal_id: dealId,
		to: "negotiation",
		evidence: "Client approved the space and wants to draft an LOI.",
	});
	assert.equal(statedStatus, 201, JSON.stringify(statedProposal));
	assert.deepEqual(
		(
			await db.query(
				"select activity_kind, phase_stated, to_phase, ball_user_id from proposal where id = $1",
				[statedProposal.proposal_id],
			)
		).rows,
		[
			{
				activity_kind: "note",
				phase_stated: true,
				to_phase: "negotiation",
				ball_user_id: USER,
			},
		],
	);
	assert.equal(
		(
			await decide(statedProposal.proposal_id, {
				decision: "dismiss",
				reason: "Wait until tours finish",
			})
		)[0],
		200,
	);

	const [acceptStatedStatus, acceptStatedProposal] = await fromNote({
		kind: "phase_move",
		deal_id: dealId,
		to: "site_selection",
		evidence: "Moving to site selection now.",
	});
	assert.equal(acceptStatedStatus, 201, JSON.stringify(acceptStatedProposal));
	assert.equal((await decide(acceptStatedProposal.proposal_id, {}))[0], 200);
	assert.equal(
		(
			await db.query(
				"select phase from deal_phase_change where deal_id = $1 order by happened_at desc limit 1",
				[dealId],
			)
		).rows[0]?.phase,
		"site_selection",
	);

	const [inferredStatus, inferredProposal] = await fromNote({
		kind: "phase_move",
		deal_id: dealId,
		evidence: "The LOI arrived.",
	});
	assert.equal(inferredStatus, 201, JSON.stringify(inferredProposal));
	assert.equal((await decide(inferredProposal.proposal_id, {}))[0], 200);
	assert.equal(
		(
			await db.query(
				"select phase from deal_phase_change where deal_id = $1 order by happened_at desc limit 1",
				[dealId],
			)
		).rows[0]?.phase,
		"negotiation",
	);

	for (const disallowed of [
		{ kind: "file_to_deal", deal_id: dealId },
		{ kind: "log_call", deal_id: dealId, what: "Logged note as call" },
		{ kind: "possible_new_deal" },
		{ kind: "new_lead", party_id: CLIENT, how_found: "inbound" },
		{
			kind: "lead_stage_move",
			party_id: CLIENT,
			from_stage: "new",
			to_stage: "qualified",
			strength: "strong",
		},
	]) {
		const [status, refusal] = await fromNote(disallowed);
		assert.deepEqual(
			[status, refusal.rule],
			[422, "proposal_activity_kind_check"],
			JSON.stringify({ disallowed, status, refusal }),
		);
	}
	const [badToStatus, badToRefusal] = await fromNote({
		kind: "next_step",
		deal_id: dealId,
		what: "Send floorplan",
		to: "legal",
	});
	assert.deepEqual(
		[badToStatus, badToRefusal.error],
		[400, "invalid_field_value"],
	);
});
