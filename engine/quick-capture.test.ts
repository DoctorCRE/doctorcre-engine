import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import {
	type CaptureSave,
	defaultTarget,
	planSave,
	proposeCapture,
	resolveCaptureSubject,
	selectSubject,
	undoRequest,
} from "../shared/capture.ts";
import {
	SEARCH_RECORDS_VERSION,
	type SearchRecordsResponse,
} from "../shared/search.ts";
import { isArguments } from "./save-door.ts";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, request, save } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [alex, twinOne, twinTwo, solo, both, dealTwin, clientTwin, deal] = [
	id(1),
	id(2),
	id(3),
	id(4),
	id(5),
	id(6),
	id(7),
	id(8),
];

before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values
			('${alex}', 'person', 'Alex Example', null),
			('${twinOne}', 'company', 'Twin Example Clinic', 'referral'),
			('${twinTwo}', 'company', 'Twin Example Clinic', 'referral'),
			('${solo}', 'company', 'Solo Example Clinic', 'referral'),
			('${both}', 'company', 'Both Roles Clinic', 'referral'),
			('${clientTwin}', 'company', 'Mixed Example', 'referral');
		insert into app_user (id, slug, is_account_partner) values ('${alex}', 'alex', default);
		insert into role (slug, label) values ('client', 'Client'), ('vendor', 'Vendor');
		insert into party_role (party_id, role, stage) values
			('${twinOne}', 'client', null), ('${twinTwo}', 'client', null), ('${solo}', 'client', null),
			('${both}', 'client', null), ('${both}', 'vendor', null), ('${clientTwin}', 'client', null);
		insert into client (party_id) values ('${twinOne}'), ('${twinTwo}'), ('${solo}'), ('${both}'), ('${clientTwin}');
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example Deal', '${alex}'), ('${dealTwin}', 'Mixed Example', '${alex}');
		commit;`);
});
after(cleanup);

async function records(query: string) {
	const response = await request(
		{ user: "alex" },
		`find?${new URLSearchParams({ query })}`,
		{
			method: "GET",
			headers: { "x-doctorcre-search": SEARCH_RECORDS_VERSION },
		},
		{ SEARCH_READ_SCHEMA: "next" },
	);
	assert.equal(response.status, 200);
	return response.json<SearchRecordsResponse>();
}
const subjectsFor = async (name: string) =>
	resolveCaptureSubject(await records(name), name);

test("two clients with the same name require the partner to choose", async () => {
	const found = await subjectsFor("Twin Example Clinic");
	assert.equal(found.status, "choose");
	assert.deepEqual(
		found.status === "choose" && found.subjects.map((s) => s.id).sort(),
		[twinOne, twinTwo],
	);
	assert.equal(selectSubject(found), null);
	assert.equal(selectSubject(found, deal), null);
	assert.equal(selectSubject(found, twinTwo)?.id, twinTwo);
});

test("one record holding two roles is a single match, and a client and a deal sharing a name need a choice", async () => {
	const roles = await subjectsFor("both roles clinic");
	assert.equal(roles.status, "one");
	assert.deepEqual(roles.status === "one" && roles.subject.roles, [
		"client",
		"vendor",
	]);
	const mixed = await subjectsFor("Mixed Example");
	assert.equal(mixed.status, "choose");
	assert.equal(selectSubject(mixed), null);
	assert.equal((await subjectsFor("Twin Example")).status, "none");
});

const freshDeal = async () => {
	const id = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into deal (id, name, owner_user_id) values ('${id}', 'Fresh Example Deal ${id}', '${alex}'); commit;`);
	return id;
};
const create = (body: object) =>
	save({ user: "alex" }, "next-steps", {
		idempotency_key: randomUUID(),
		...body,
	});
const seen = async (step: string) =>
	Number(
		(
			await db.query(
				`select coalesce(max(id), 0) as id from change
				where table_name = 'next_step' and record = jsonb_build_object('id', $1::uuid)`,
				[step],
			)
		).rows[0].id,
	);
function stepBody(saved: CaptureSave) {
	assert.equal(saved.route, "next-steps");
	return saved.route === "next-steps" ? saved.body : assert.fail();
}

test("a captured monthly reminder keeps its first date as the repeat anchor across a short month", async () => {
	const [proposal] = proposeCapture(
		"Task: Send the rent roll every month 2031-01-31",
	);
	assert.ok(proposal);
	const subject = selectSubject(await subjectsFor("Solo Example Clinic"));
	assert.ok(subject);
	const target = defaultTarget(proposal, subject);
	assert.ok(target);
	const body = stepBody(planSave(proposal, target));
	assert.deepEqual(
		[body.due_on, body.repeat_cadence],
		["2031-01-31", "every_month"],
	);
	const [status, made] = await create(body);
	assert.equal(status, 201);
	let step = String(made.next_step_id);
	const due: unknown[] = [];
	for (const done_at of ["2031-01-31T12:00:00Z", "2031-02-28T12:00:00Z"]) {
		const [ended, receipt] = await save(
			{ user: "alex" },
			`next-steps/${step}/end`,
			{
				idempotency_key: randomUUID(),
				base_version: await seen(step),
				resolution: "done",
				done_at,
			},
		);
		assert.equal(ended, 200);
		assert.ok(isArguments(receipt.successor));
		due.push(receipt.successor.due_on);
		step = String(receipt.successor.next_step_id);
	}
	assert.deepEqual(due, ["2031-02-28", "2031-03-31"]);
});

test("a repeating capture without a date is held for one instead of sent", () => {
	const [proposal] = proposeCapture("Task: Check the rent roll monthly");
	assert.ok(proposal);
	assert.deepEqual(
		planSave(proposal, {
			scope: "record",
			subject: { kind: "party", id: solo, name: "Solo", roles: [], city: null },
		}),
		{ route: "needs-due-date" },
	);
});

test("Undo cannot remove a newer human edit", async () => {
	const [proposal] = proposeCapture("Task: Call the Example lender");
	assert.ok(proposal);
	const [status, made] = await create(
		stepBody(
			planSave(proposal, {
				scope: "record",
				subject: {
					kind: "deal",
					id: await freshDeal(),
					name: "Fresh Example Deal",
					roles: [],
					city: null,
				},
			}),
		),
	);
	assert.equal(status, 201);
	const step = String(made.next_step_id);
	const undo = undoRequest({
		next_step_id: step,
		change_id: Number(made.change_id),
	});
	assert.ok(undo);
	const [edited] = await save({ user: "alex" }, `next-steps/${step}/changes`, {
		idempotency_key: randomUUID(),
		seen_change_id: Number(made.change_id),
		what: "Call the Example lender after the tour",
	});
	assert.equal(edited, 200);
	const [conflict, refusal] = await save({ user: "alex" }, undo.path, {
		idempotency_key: randomUUID(),
		...undo.body,
	});
	assert.deepEqual([conflict, refusal.error], [409, "version_conflict"]);
	const { rows } = await db.query(
		"select status, what from next_step where id = $1",
		[step],
	);
	assert.deepEqual(rows, [
		{ status: "open", what: "Call the Example lender after the tour" },
	]);
});

test("Undo removes an untouched capture and cannot run without the capture's version", async () => {
	const [, made] = await create({
		deal_id: await freshDeal(),
		what: "Send the Example brochure",
	});
	const step = String(made.next_step_id);
	const undo = undoRequest({
		next_step_id: step,
		change_id: Number(made.change_id),
	});
	assert.ok(undo);
	const [status, refused] = await save({ user: "alex" }, undo.path, {
		idempotency_key: randomUUID(),
		...undo.body,
	});
	assert.equal(status, 200, JSON.stringify(refused));
	const { rows } = await db.query(
		"select status from next_step where id = $1",
		[step],
	);
	assert.deepEqual(rows, [{ status: "cancelled" }]);
	assert.equal(undoRequest({ next_step_id: step, change_id: null }), null);
});

test("a private reminder stays off every shared record until the partner files it", async () => {
	const text = "Private: renew my example parking permit 2031-05-01";
	const [proposal] = proposeCapture(text);
	assert.equal(proposal?.kind, "private_reminder");
	const subject = selectSubject(await subjectsFor("Both Roles Clinic"));
	assert.ok(proposal && subject);
	const target = defaultTarget(proposal, subject);
	assert.deepEqual(target, { scope: "private" });
	assert.deepEqual(planSave(proposal, target ?? { scope: "private" }), {
		route: "none",
	});
	const find = (table: string, column: string) =>
		db.query(
			`select count(*)::int as n from ${table} where ${column} like '%parking permit%'`,
		);
	assert.equal((await find("next_step", "what")).rows[0].n, 0);
	assert.equal((await find("activity", "summary")).rows[0].n, 0);
	const filed = stepBody(planSave(proposal, { scope: "record", subject }));
	const [status] = await create(filed);
	assert.equal(status, 201);
	assert.equal((await find("next_step", "what")).rows[0].n, 1);
});

test("a dictated sequence becomes separate proposals", () => {
	assert.deepEqual(
		proposeCapture(
			"1. Call the example lender\n2. Send the lease draft 2031-06-01\nNote: Dell prefers email\nPrivate: book my example dentist\nReview the lease expiration for Example Deal\nThe tour went well",
		).map((p) => p.kind),
		["task", "task", "note", "private_reminder", "date_review", "note"],
	);
});
