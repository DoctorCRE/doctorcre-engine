import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, save } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ALEX, BLAIR, CLIENT, CONTACT] = [id(1), id(2), id(3), id(4)];
const [OWN, PARKED, THEIRS] = [id(10), id(11), id(12)];
const [OWN_STEP, THEIR_STEP, PARTY_STEP, OLD_STEP] = [
	id(20),
	id(21),
	id(22),
	id(23),
];
const [CANCELED, THEIR_MAIL, EARLY] = [id(30), id(31), id(32)];
const alex = { job: "mail_capture", for_user: "alex" };
const SUBJECT = "Canceled: Example site tour";
const BODY = "The example site tour is canceled for this week.";

before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
 insert into role (slug, label) values ('client', 'Client');
 insert into how_found (slug, label) values ('inbound', 'Inbound');
 insert into party (id, kind, name) values ('${ALEX}', 'person', 'Alex Example'), ('${BLAIR}', 'person', 'Blair Example'),
  ('${CLIENT}', 'company', 'Example Clinic'), ('${CONTACT}', 'person', 'Morgan Example');
 update party set how_found = 'inbound' where id = '${CONTACT}';
 insert into app_user (id, slug, is_account_partner) values ('${ALEX}', 'alex', true), ('${BLAIR}', 'blair', true);
 insert into party_role (party_id, role) values ('${CONTACT}', 'client');
 insert into party_company (person_id, company_id) values ('${CONTACT}', '${CLIENT}');
 insert into deal (id, name, owner_user_id) values ('${OWN}', 'Own Example', '${ALEX}'),
  ('${PARKED}', 'Parked Example', '${ALEX}'), ('${THEIRS}', 'Their Example', '${BLAIR}');
 insert into deal_party (deal_id, party_id, role) values ('${THEIRS}', '${CONTACT}', 'client');
 insert into next_step (id, what, owner_party_id, deal_id, party_id, due_on, created_at) values
  ('${OWN_STEP}', 'Follow up on the Dec 3 meeting: Example site tour', '${ALEX}', '${OWN}', null, '2026-12-03', now() - interval '1 day'),
  ('${THEIR_STEP}', 'Send the example plan', '${BLAIR}', '${THEIRS}', null, '2026-12-03', now() - interval '1 day'),
  ('${PARTY_STEP}', 'Send the example survey', '${ALEX}', null, '${CLIENT}', null, now() - interval '1 day'),
  ('${OLD_STEP}', 'Call the example clinic', '${ALEX}', null, '${CONTACT}', null, now());
 select set_config('engine.user_id', '${ALEX}', true);
 update deal set parking_reason = 'client_paused' where id = '${PARKED}';
 select set_config('engine.job', 'mail_capture', true);
 insert into activity (id, kind, happened_at) values ('${CANCELED}', 'email', now() - interval '1 hour'),
  ('${THEIR_MAIL}', 'email', now() - interval '1 hour'), ('${EARLY}', 'email', now() - interval '3 hours');
 insert into activity_about (activity_id, deal_id) values ('${CANCELED}', '${OWN}'), ('${THEIR_MAIL}', '${THEIRS}'), ('${EARLY}', '${OWN}');
 insert into email (activity_id, message_id, sender, subject, body) values
  ('${CANCELED}', 'canceled@example.test', 'clinic@example.test', '${SUBJECT}', '${BODY}'),
  ('${THEIR_MAIL}', 'theirs@example.test', 'clinic@example.test', 'Example plan sent', 'The example plan is attached here.'),
  ('${EARLY}', 'early@example.test', 'clinic@example.test', 'Example survey sent', 'The example survey is attached here.');
 insert into email_mailbox (activity_id, user_id) values ('${CANCELED}', '${ALEX}'), ('${EARLY}', '${ALEX}');
 select set_config('engine.user_id', '${BLAIR}', true);
 insert into email_mailbox (activity_id, user_id) values ('${THEIR_MAIL}', '${BLAIR}');
 commit;`);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

const reconcile = (step: string, args: object, caller = alex) =>
	save(caller, `next-steps/${step}/reconcile`, {
		idempotency_key: randomUUID(),
		activity_id: CANCELED,
		resolution: "cancelled",
		evidence: SUBJECT,
		reason: "The meeting was canceled.",
		...args,
	});

const step = async (stepId: string) =>
	(
		await db.query<{
			status: string;
			resolution_event_id: string | null;
			resolution_reason: string | null;
			done_at: string | null;
			changed_by_job: string | null;
		}>(
			`select status, resolution_event_id, resolution_reason, done_at::text, changed_by_job from next_step where id = $1`,
			[stepId],
		)
	).rows[0];

test("the router queue says who owns each open deal and lists the mailbox partner's open steps", async () => {
	const [status, body] = await save(alex, "router-queue", {}, "GET");
	assert.equal(status, 200, JSON.stringify(body));
	const deals = body.open_deals as Record<string, unknown>[];
	const deal = (dealId: string) => deals.find((d) => d.deal_id === dealId);
	assert.partialDeepStrictEqual(deal(OWN), {
		owner_user_id: ALEX,
		owned_by_mailbox_user: true,
		parked: false,
	});
	assert.partialDeepStrictEqual(deal(PARKED), {
		owned_by_mailbox_user: true,
		parked: true,
	});
	assert.partialDeepStrictEqual(deal(THEIRS), {
		owner_user_id: BLAIR,
		owned_by_mailbox_user: false,
		parked: false,
	});
	assert.deepEqual(deal(THEIRS)?.party_ids, [CLIENT, CONTACT]);
	assert.deepEqual(deal(OWN)?.party_ids, []);
	const steps = body.open_steps as Record<string, unknown>[];
	assert.deepEqual(
		steps.map((s) => s.id),
		[OWN_STEP, PARTY_STEP, OLD_STEP],
	);
	assert.partialDeepStrictEqual(steps[0], {
		deal_id: OWN,
		party_id: null,
		what: "Follow up on the Dec 3 meeting: Example site tour",
		due_on: "2026-12-03",
	});
	assert.ok(typeof steps[0]?.created_at === "string");
});

test("a reconciliation refuses wrong owners, other mailboxes, earlier mail and unquoted evidence", async () => {
	await assert.rejects(
		db.query(`begin; set local role engine;
			select set_config('engine.user_id', '${BLAIR}', true);
			select next.settle_next_step_by_email('${OWN_STEP}', '${CANCELED}', 'cancelled', '${SUBJECT}', 'Example');`),
		{ constraint: "next_step_settled_open" },
	);
	await db.query("rollback");
	for (const [label, stepId, args, error] of [
		["another partner's step", THEIR_STEP, {}, "not_found"],
		[
			"another mailbox's email",
			OWN_STEP,
			{ activity_id: THEIR_MAIL, evidence: "The example plan is attached" },
			"next_step_settling_email_quoted",
		],
		[
			"an email older than the step",
			OLD_STEP,
			{ activity_id: EARLY, evidence: "The example survey is attached" },
			"next_step_settling_email_after_step",
		],
		[
			"paraphrased evidence",
			OWN_STEP,
			{ evidence: "The tour was called off entirely." },
			"next_step_settling_email_quoted",
		],
		[
			"short evidence",
			OWN_STEP,
			{ evidence: "Canceled" },
			"invalid_field_value",
		],
		[
			"a cancellation without reason",
			OWN_STEP,
			{ reason: undefined },
			"missing_required",
		],
	] as const) {
		const [status, body] = await reconcile(stepId, args);
		assert.equal(
			body.rule ?? body.error,
			error,
			`${label}: ${status} ${JSON.stringify(body)}`,
		);
	}
	assert.equal((await step(OWN_STEP))?.status, "open");
	assert.equal((await step(THEIR_STEP))?.status, "open");
});

test("a reconciliation cancels a step from a quoted email once and records the email", async () => {
	const key = randomUUID();
	const first = await reconcile(OWN_STEP, { idempotency_key: key });
	assert.partialDeepStrictEqual(first, [
		200,
		{ next_step_id: OWN_STEP, status: "cancelled" },
	]);
	assert.deepEqual(await reconcile(OWN_STEP, { idempotency_key: key }), [
		200,
		{ ...first[1], replayed: true },
	]);
	assert.deepEqual(await step(OWN_STEP), {
		status: "cancelled",
		resolution_event_id: CANCELED,
		resolution_reason: "The meeting was canceled.",
		done_at: null,
		changed_by_job: "mail_capture",
	});
	const { rows } = await db.query(
		"select from next_step where id = $1 and resolved_at is not null",
		[OWN_STEP],
	);
	assert.equal(rows.length, 1);
	assert.partialDeepStrictEqual(await reconcile(OWN_STEP, {}), [
		200,
		{ next_step_id: OWN_STEP, status: "cancelled", already_resolved: true },
	]);
});

test("a reconciliation completes a step at the email's time from body evidence", async () => {
	const [status, body] = await reconcile(PARTY_STEP, {
		resolution: "done",
		evidence: "tour is canceled for this week",
		reason: undefined,
	});
	assert.equal(status, 200, JSON.stringify(body));
	assert.equal(body.status, "done");
	const settled = await step(PARTY_STEP);
	assert.equal(settled?.status, "done");
	assert.equal(settled?.resolution_event_id, CANCELED);
	const {
		rows: [email],
	} = await db.query<{ happened_at: string }>(
		`select happened_at::text from activity where id = $1`,
		[CANCELED],
	);
	assert.equal(settled?.done_at, email?.happened_at);
});

test("an email-completed deal step records one change, shows on Home and can be undone", async () => {
	const [deal, once, repeating] = [id(40), id(41), id(42)];
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
 insert into deal (id, name, owner_user_id) values ('${deal}', 'Settled Example', '${ALEX}');
 insert into next_step (id, what, owner_party_id, deal_id, due_on, created_at, repeat_cadence) values
  ('${once}', 'Send the example tour notes', '${ALEX}', '${deal}', '2026-12-03', now() - interval '1 day', null);
 commit;`);
	const partner = { user: "alex" };
	const settle = async (stepId: string) => {
		const [status, body] = await reconcile(stepId, {
			resolution: "done",
			evidence: SUBJECT,
			reason: undefined,
		});
		assert.equal(status, 200, JSON.stringify(body));
		const { rows } = await db.query<{ id: string; new_value: object }>(
			`select id, new_value from change where table_name = 'next_step'
			 and record = jsonb_build_object('id', $1::uuid) and action = 'update'`,
			[stepId],
		);
		assert.equal(rows.length, 1, JSON.stringify(rows));
		assert.partialDeepStrictEqual(rows[0]?.new_value, {
			resolution: "done",
			resolution_event_id: CANCELED,
		});
		const [, home] = await save(partner, "home/held-steps", {}, "GET");
		const shown = (
			home.automatic_resolutions as { next_step_id: string }[]
		).find((s) => s.next_step_id === stepId);
		assert.ok(shown, JSON.stringify(home));
		return Number(rows[0]?.id);
	};
	const undo = (stepId: string, change_id: number) =>
		save(partner, `next-steps/${stepId}/undo-automatic-resolution`, {
			idempotency_key: randomUUID(),
			change_id,
		});
	const [undone] = await undo(once, await settle(once));
	assert.equal(undone, 200);
	assert.equal((await step(once))?.status, "open");
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
 update next_step set resolution = 'cancelled', resolution_reason = 'Replaced', resolved_at = now() where id = '${once}';
 insert into next_step (id, what, owner_party_id, deal_id, due_on, created_at, repeat_cadence, purpose) values
  ('${repeating}', 'Check in on the example tour', '${ALEX}', '${deal}', '2026-12-03', now() - interval '1 day', 'every_week', 'follow_up');
 commit;`);
	const settled = await settle(repeating);
	const successor = async () =>
		(
			await db.query(
				"select purpose, status from next_step where repeat_predecessor_id = $1",
				[repeating],
			)
		).rows;
	assert.deepEqual(await successor(), [
		{ purpose: "follow_up", status: "open" },
	]);
	const [undoneRepeat, receipt] = await undo(repeating, settled);
	assert.equal(undoneRepeat, 200, JSON.stringify(receipt));
	assert.equal((await step(repeating))?.status, "open");
	assert.deepEqual(await successor(), [
		{ purpose: "follow_up", status: "expired" },
	]);
});

test("a completion from an email refuses a cancellation reason", async () => {
	const [status, body] = await reconcile(OLD_STEP, {
		resolution: "done",
		evidence: SUBJECT,
	});
	assert.deepEqual(
		[status, body.error, body.fields],
		[400, "invalid_field_value", ["reason"]],
	);
	assert.equal((await step(OLD_STEP))?.status, "open");
});
