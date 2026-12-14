import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { z } from "zod";
import { readSchema } from "../test-copy.ts";
import { type Caller, doorTest } from "../test-door.ts";
import { countDriverCalls } from "../test-driver-calls.ts";
import worker from "../worker.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const { db, setup, cleanup, request, writerUrl } = doorTest();
const callCapture = { job: "call_capture", for_user: "joe" };

before(async () => {
	await setup();
	const captureMigration = await readSchema("add-call-capture-sessions.sql");
	await db.query(captureMigration);
	await db.query(captureMigration);
	await db.query(`
		insert into public.actor (id, slug, kind, display_name) values
			('${id(1)}', 'joe', 'human', 'Example First Partner'),
			('${id(2)}', 'dell', 'human', 'Example Second Partner'),
			('${id(3)}', 'example-observer', 'human', 'Example Observer');
		insert into public.contact_state (slug, label, contactable, sort)
			values ('active', 'Active', true, 1);
		insert into public.party (id, kind, name, ref, email, created_by, updated_by) values
			('${id(4)}', 'person', 'Example Broker', 'P-101', 'broker@example.test', '${id(1)}', '${id(1)}'),
			('${id(5)}', 'person', 'Example Former Broker', 'P-102', null, '${id(1)}', '${id(1)}'),
			('${id(6)}', 'org', 'Example Practice', 'P-103', null, '${id(1)}', '${id(1)}');
		insert into public.client_status (slug, label) values ('engaged', 'Engaged');
		insert into public.client (id, party_id, status, created_by, updated_by)
			values ('${id(7)}', '${id(6)}', 'engaged', '${id(1)}', '${id(1)}');
		insert into public.deal_type_ref (slug, label, sort) values ('lease', 'Lease', 1);
		insert into public.deal_phase (slug, label) values ('touring', 'Touring'), ('closed', 'Closed');
		insert into public.participant_role (slug, label) values ('support', 'Support'), ('listing_side', 'Listing side');
		insert into public.deal (id, client_id, name, deal_type, phase, owner, created_by, updated_by, created_at)
			values ('${id(10)}', '${id(7)}', 'Example copied deal', 'lease', 'touring', 'joe', '${id(1)}', '${id(1)}', '2025-01-01');
		insert into public.deal_participant (deal_id, actor_id, party_id, role, from_at, to_at, set_by) values
			('${id(10)}', null, '${id(4)}', 'listing_side', '2025-01-01', null, '${id(1)}'),
			('${id(10)}', null, '${id(5)}', 'listing_side', '2025-01-01', '2025-01-02', '${id(1)}'),
			('${id(10)}', '${id(2)}', null, 'support', '2025-01-01', null, '${id(1)}');
	`);
	for (const file of [
		"copy-parties.sql",
		"copy-leads-clients.sql",
		"copy-deals.sql",
	])
		await db.query(`begin; ${await readSchema(file)} commit;`);
	await db.query(`begin;
		select set_config('engine.user_id', '${id(2)}', true);
		insert into job values ('call_capture', 'Example call capture');
		insert into party (id, kind, name) values ('${id(8)}', 'person', 'Example New Broker');
		insert into party_email (party_id, address, label, is_primary)
			values ('${id(8)}', 'new-broker@example.test', 'work', true),
				('${id(8)}', 'other@example.test', 'personal', false);
		insert into deal (id, name, owner_user_id) values
			('${id(11)}', 'Example new deal', '${id(2)}'),
			('${id(12)}', 'Example parked deal', '${id(2)}'),
			('${id(13)}', 'Example closed deal', '${id(2)}'),
			('${id(14)}', 'Example deal without participants', '${id(2)}');
		update deal set parking_reason = 'client_paused' where id = '${id(12)}';
		insert into deal_phase_change (deal_id, phase, happened_at)
			values ('${id(13)}', 'closed', '2025-01-03');
		insert into party_email (party_id, address, label, is_primary)
			values ('${id(4)}', 'broker@example.test', 'work', true) on conflict do nothing;
		insert into deal_party (deal_id, party_id, role) values
			('${id(11)}', '${id(8)}', 'listing_agent'), ('${id(11)}', '${id(8)}', 'market_agent');
		commit;
	`);
});
after(cleanup);

function get(
	ids: string[],
	caller: Caller = { user: "joe" },
	headers: Record<string, string> = {},
) {
	const params = new URLSearchParams();
	for (const dealId of ids) params.append("deal_id", dealId);
	return request(caller, `call-context?${params}`, { headers });
}

test("either partner can read exact context and current participants for copied and new deals", async () => {
	const newId = id(11).toUpperCase();
	const broker = {
		party_id: id(8),
		ref: id(8),
		name: "Example New Broker",
		email: "new-broker@example.test",
	};
	for (const partner of ["joe", "dell"]) {
		const response = await get([newId, id(10)], { user: partner });
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), {
			deals: [
				{
					id: newId,
					name: "Example new deal",
					owner: "dell",
					operating_state: "active",
					participants: [
						{ ...broker, role: "listing_agent" },
						{ ...broker, role: "market_agent" },
					],
				},
				{
					id: id(10),
					name: "Example copied deal",
					owner: "joe",
					operating_state: "active",
					participants: [
						{
							party_id: id(6),
							ref: "P-103",
							name: "Example Practice",
							email: null,
							role: "client",
						},
						{
							party_id: id(4),
							ref: "P-101",
							name: "Example Broker",
							email: "broker@example.test",
							role: "listing_agent",
						},
					],
				},
			],
			unavailable_deal_ids: [],
		});
	}
});

test("missing, parked and closed deals leave the rest of the batch available", async () => {
	const response = await get([id(99), id(14), id(12), id(13)]);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), {
		deals: [
			{
				id: id(14),
				name: "Example deal without participants",
				owner: "dell",
				operating_state: "active",
				participants: [],
			},
		],
		unavailable_deal_ids: [id(99), id(12), id(13)],
	});
});

for (const caller of [{ user: "joe" }, callCapture]) {
	test(`${"job" in caller ? "Jobs" : "Signed-in"} call context accepts 50 distinct deal IDs and refuses invalid batches`, async () => {
		const max = Array.from({ length: 50 }, (_, index) => id(index + 100));
		const response = await get(max, caller);
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), {
			deals: [],
			unavailable_deal_ids: max,
		});
		for (const ids of [
			[],
			["not-a-uuid"],
			[id(11), id(11).toUpperCase()],
			[...max, id(300)],
		]) {
			const refused = await get(ids, caller);
			assert.equal(refused.status, 400);
			assert.partialDeepStrictEqual(await refused.json(), {
				error: "invalid_field_value",
				fields: ["deal_id"],
			});
		}
	});
}

test("call context requires a signed-in partner", async () => {
	const anonymous = await worker.request(
		`https://app.example.test/api/engine/call-context?deal_id=${id(10)}`,
	);
	assert.equal(anonymous.status, 401);
	assert.equal((await get([id(10)], { user: "example-observer" })).status, 403);
});

test("Studio receives the same call context bytes as a signed-in partner", async () => {
	const ids = [id(11).toUpperCase(), id(99), id(10), id(12), id(13)];
	const signedIn = await get(ids);
	const studio = await get(ids, callCapture);
	assert.equal(signedIn.status, 200);
	assert.equal(studio.status, 200);
	assert.equal(await studio.text(), await signedIn.text());
});

test("Studio call context refuses a missing Jobs token", async () => {
	const response = await get([id(10)], callCapture, {
		"Cf-Access-Jwt-Assertion": "",
	});
	assert.equal(response.status, 401);
});

test("Studio call context requires the call capture job and a provisioned partner", async () => {
	for (const [caller, status, error] of [
		[{ ...callCapture, job: "old_system" }, 403, "AUTHORIZATION_REFUSED"],
		[{ job: "call_capture" }, 403, "AUTHORIZATION_REFUSED"],
		[
			{ ...callCapture, for_user: "example-observer" },
			403,
			"AUTHORIZATION_REFUSED",
		],
		[
			{ ...callCapture, for_user: "example-unknown" },
			422,
			"actor_not_provisioned",
		],
	] as const) {
		const response = await get([id(10)], caller);
		assert.equal(response.status, status);
		assert.partialDeepStrictEqual(await response.json(), { error });
	}
});

const reportHash = "1".repeat(64);
const contentHash = "2".repeat(64);
const startedAt = "2026-01-07T15:00:00Z";
const draft = (
	effect_key: string,
	deal_id: string,
	recipient_party_id: string,
) => ({
	effect_key,
	deal_id,
	recipient_party_id,
	kind: "email_draft",
	content_hash: contentHash,
});

function nativeCall(source: string, claim = id(900), started_at = startedAt) {
	const path = `call-captures/${source}`;
	const call = async (
		suffix = "",
		body?: object,
		caller: Caller = callCapture,
		token = claim,
	) => {
		const response = await request(caller, `${path}${suffix}`, {
			method: body ? "POST" : "GET",
			headers: { "Capture-Claim": token },
			...(body && { body: JSON.stringify(body) }),
		});
		return {
			status: response.status,
			body: z.record(z.string(), z.unknown()).parse(await response.json()),
		};
	};
	return {
		call,
		claim: () => call("", { started_at, deal_ids: [id(10), id(11)] }),
		upload: (items: object[]) =>
			call("/candidates", {
				consent: "all_participants",
				transfer_hash: reportHash,
				candidates: items,
			}),
		file: (extra: object = {}) =>
			call("/report", {
				transfer_hash: reportHash,
				deal_ids: [id(10), id(11)],
				summary: "Example two-deal call.",
				consent: "all_participants",
				...extra,
			}),
	};
}

test("native capture refuses another claim and validates every recipient against its exact deal", async () => {
	const session = nativeCall(id(901));
	assert.equal((await session.claim()).status, 201);
	assert.equal((await session.claim()).status, 200);
	assert.equal(
		(await session.call("", undefined, { ...callCapture, for_user: "dell" }))
			.status,
		404,
	);
	assert.equal(
		(await session.call("", undefined, callCapture, id(999))).status,
		404,
	);
	assert.equal(
		(
			await session.call("", undefined, {
				job: "mail_capture",
				for_user: "joe",
			})
		).status,
		403,
	);
	assert.equal(
		(await session.call("", undefined, { job: "call_capture" })).status,
		403,
	);
	for (const party of [id(999), id(8), "P-101"]) {
		const outcome = await session.upload([draft("bad", id(10), party)]);
		assert.equal(outcome.status, party.startsWith("P-") ? 400 : 422);
	}
	assert.equal((await session.file()).status, 409);
	assert.equal(
		(
			await session.upload([
				draft("old", id(10), id(4)),
				draft("native", id(11), id(8)),
			])
		).status,
		201,
	);
	assert.equal(
		(await session.file({ summary: "Example mixed recipients." })).status,
		201,
	);
});

test("concurrent capture retries save one call and record all effect outcomes in one batch", async (t) => {
	const session = nativeCall(id(902));
	const claims = await Promise.all([session.claim(), session.claim()]);
	assert.deepEqual(claims.map(({ status }) => status).sort(), [200, 201]);
	assert.deepEqual(claims[0]?.body, claims[1]?.body);
	assert.equal(
		(await session.call("", { started_at: startedAt, deal_ids: [id(10)] }))
			.status,
		409,
	);
	const candidates = [
		{
			kind: "next_step",
			effect_key: "step",
			deal_id: id(10),
			evidence: "Send the plans.",
			what: "Send the plans",
		},
		{
			kind: "log_call",
			effect_key: "note",
			deal_id: id(11),
			evidence: "Timing is firm.",
			what: "Timing is firm.",
		},
	];
	const uploads = await Promise.all([
		session.upload(candidates),
		session.upload(candidates),
	]);
	assert.deepEqual(uploads.map((result) => result.status).sort(), [200, 201]);
	assert.equal(
		(
			await session.upload([
				candidates[0] ?? {},
				{ ...candidates[1], what: "Changed" },
			])
		).status,
		409,
	);
	assert.equal((await session.file({ deal_ids: [id(10)] })).status, 422);
	assert.equal(
		(await session.file({ transfer_hash: contentHash })).status,
		409,
	);

	await db.query(
		"alter table proposal add constraint example_filing_failure check (what is distinct from 'Timing is firm.')",
	);
	try {
		assert.equal((await session.file()).status, 503);
		assert.equal(
			(
				await db.query(
					"select from activity where summary = 'Example two-deal call.'",
				)
			).rowCount,
			0,
		);
	} finally {
		await db.query(
			"alter table proposal drop constraint example_filing_failure",
		);
	}

	const { result: filings, calls } = await countDriverCalls(t, writerUrl, () =>
		Promise.all([session.file(), session.file()]),
	);
	assert.ok(calls <= 38, `Filing and its replay sent ${calls} driver calls`);
	assert.deepEqual(filings.map((result) => result.status).sort(), [200, 201]);
	const report = z
		.object({ activity_id: z.uuid(), about: z.unknown() })
		.loose()
		.parse(filings[0]?.body);
	assert.deepEqual(filings[1]?.body, report);
	assert.deepEqual(report.about, [{ deal_id: id(10) }, { deal_id: id(11) }]);
	assert.equal((await session.file({ summary: "Different data" })).status, 409);

	const rows = await db.query(
		"select id, deal_id, what from proposal where activity_id = $1 order by deal_id",
		[report.activity_id],
	);
	assert.deepEqual(
		rows.rows.map(({ deal_id, what }) => ({ deal_id, what })),
		[
			{ deal_id: id(10), what: "Send the plans" },
			{ deal_id: id(11), what: "Timing is firm." },
		],
	);
	const activity = await db.query(
		"select id from activity where kind = 'call' and summary = 'Example two-deal call.' and id = $1",
		[report.activity_id],
	);
	assert.equal(activity.rowCount, 1);
	assert.deepEqual(
		report.effects,
		rows.rows.toReversed().map(({ id: proposal_id, deal_id }, i) => ({
			effect_key: ["note", "step"][i],
			deal_id,
			kind: ["log_call", "next_step"][i],
			proposal_id,
			applied: null,
			refusal: null,
		})),
	);
	for (const [index, decision] of ["accept", "dismiss"].entries()) {
		const proposal = rows.rows[index];
		const response = await request(
			{ user: "joe" },
			`proposals/${proposal.id}/decision`,
			{
				method: "POST",
				body: JSON.stringify({ idempotency_key: id(930 + index), decision }),
			},
		);
		assert.equal(response.status, 200);
		assert.equal(
			z.object({ status: z.string() }).parse(await response.json()).status,
			decision === "accept" ? "accepted" : "dismissed",
		);
	}
});

test("only the recorder can approve exact draft content after filing", async () => {
	const source = id(903);
	const session = nativeCall(source);
	await session.claim();
	await session.upload([
		draft("example-draft", id(11), id(8)),
		draft("skip-draft", id(11), id(8)),
	]);
	const effect = "/drafts/example-draft";
	const decide = (user: string, hash: string, decision = "approve") =>
		request({ user }, `call-captures/${source}${effect}/decision`, {
			method: "POST",
			body: JSON.stringify({ content_hash: hash, decision }),
		});
	assert.equal((await decide("joe", contentHash)).status, 404);
	await session.file();
	assert.equal((await session.call(effect)).body.status, "pending");
	assert.equal((await decide("dell", contentHash)).status, 404);
	assert.equal((await decide("joe", reportHash)).status, 409);
	assert.equal((await session.call(effect)).body.status, "pending");
	assert.equal((await decide("joe", contentHash)).status, 200);
	assert.equal((await decide("joe", contentHash, "dismiss")).status, 409);
	const skipped = await request(
		{ user: "joe" },
		`call-captures/${source}/drafts/skip-draft/decision`,
		{
			method: "POST",
			body: JSON.stringify({ content_hash: contentHash, decision: "dismiss" }),
		},
	);
	assert.equal(skipped.status, 200);
	assert.equal(
		(await session.call("/drafts/skip-draft")).body.status,
		"dismissed",
	);
	assert.deepEqual((await session.call(effect)).body, {
		status: "approved",
		content_hash: contentHash,
		deal_id: id(11),
		recipient_party_id: id(8),
		recipient_email: "new-broker@example.test",
	});
});

test("plain phase and next-step changes go on the call and can be undone once", async () => {
	const source = id(904);
	const automaticDeal = id(11);
	const priorStep = id(912);
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into phase (slug, label) values ('research', 'Research'), ('negotiation', 'Negotiation') on conflict do nothing;
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${automaticDeal}', '2025-01-01', 'research');
		insert into activity (id, kind, happened_at) values ('${id(911)}', 'call', '2025-01-01');
		insert into activity_about (activity_id, deal_id) values ('${id(911)}', '${automaticDeal}');
		insert into next_step (id, deal_id, owner_party_id, what, call_activity_id, call_evidence_quote)
			values ('${priorStep}', '${automaticDeal}', '${id(1)}', 'Prior follow-up', '${id(911)}', 'Prior follow-up');
		commit;`);
	const {
		rows: [clock],
	} = await db.query<{ now: Date }>("select clock_timestamp() as now");
	assert.ok(clock);
	const session = nativeCall(source, id(910), clock.now.toISOString());
	assert.equal((await session.claim()).status, 201);
	assert.equal(
		(
			await session.upload([
				{
					effect_key: "move",
					kind: "phase_move",
					deal_id: automaticDeal,
					evidence: "Move to negotiation.",
					to: "negotiation",
					automatic: true,
				},
				{
					effect_key: "step",
					kind: "next_step",
					deal_id: automaticDeal,
					evidence: "Call the office.",
					what: "Call the office",
					automatic: true,
				},
			])
		).status,
		201,
	);
	const filed = await session.file({
		deal_ids: [automaticDeal],
		summary: "Example automatic changes.",
	});
	assert.equal(filed.status, 201, JSON.stringify(filed.body));
	const review = z
		.array(
			z.object({
				effect_key: z.string(),
				applied: z.object({ kind: z.string() }),
			}),
		)
		.parse(filed.body.effects);
	assert.deepEqual(
		review.map(({ effect_key, applied }) => [effect_key, applied.kind]),
		[
			["move", "phase_move"],
			["step", "next_step"],
		],
	);
	const undo = (effect: string, user: string) =>
		request({ user }, `call-captures/${source}/effects/${effect}/undo`, {
			method: "POST",
			body: "{}",
		});
	assert.equal((await undo("move", "dell")).status, 404);
	for (const effect of ["move", "step"]) {
		const replies = await Promise.all([
			undo(effect, "joe"),
			undo(effect, "joe"),
		]);
		for (const response of replies) {
			assert.equal(response.status, 200);
			assert.deepEqual(await response.json(), {
				effect_key: effect,
				status: "undone",
			});
		}
	}
	assert.deepEqual((await session.call()).body.undone_effects, [
		"move",
		"step",
	]);
	assert.deepEqual(
		(
			await db.query(
				"select phase from deal_phase_change where deal_id = $1 order by happened_at",
				[automaticDeal],
			)
		).rows,
		[{ phase: "research" }, { phase: "negotiation" }, { phase: "research" }],
	);
	assert.deepEqual(
		(
			await db.query(
				"select what, status from next_step where deal_id = $1 order by what",
				[automaticDeal],
			)
		).rows,
		[
			{ what: "Call the office", status: "cancelled" },
			{ what: "Prior follow-up", status: "open" },
		],
	);
});

test("PostgreSQL protects both established capture batch hashes from the engine role", async () => {
	const source = id(905);
	const session = nativeCall(source);
	assert.equal((await session.claim()).status, 201);
	assert.equal((await session.upload([])).status, 201);
	for (const column of ["transfer_hash", "candidates_hash"]) {
		await db.query("begin; set local role engine");
		try {
			await assert.rejects(
				db.query(
					`update call_capture_session set ${column} = $1 where source_session_id = $2`,
					[contentHash, source],
				),
				{ code: "23514", constraint: "call_capture_batch_hashes_immutable" },
			);
		} finally {
			await db.query("rollback");
		}
	}
	assert.equal((await session.upload([])).status, 200);
});

test("the candidate and report each require consent before writing a call effect", async () => {
	const session = nativeCall(id(922));
	assert.equal((await session.claim()).status, 201);
	const candidates = [
		{
			kind: "next_step",
			automatic: true,
			effect_key: "one",
			deal_id: id(10),
			evidence: "Example",
			what: "Example action",
		},
	];
	for (const consent of [undefined, "not_obtained"]) {
		assert.equal(
			(
				await session.call("/candidates", {
					consent,
					transfer_hash: reportHash,
					candidates,
				})
			).status,
			422,
		);
	}
	assert.equal((await session.upload(candidates)).status, 201);
	for (const consent of [undefined, "not_obtained"])
		assert.equal((await session.file({ consent })).status, 422);
	assert.deepEqual(
		(
			await db.query(
				"select activity_id from call_capture_session where source_session_id=$1",
				[id(922)],
			)
		).rows,
		[{ activity_id: null }],
	);
});

test("a consented call proves only the named deal and replay cannot change its purpose", async () => {
	const session = nativeCall(id(920), id(900), "2026-11-19T02:00:00Z");
	assert.equal((await session.claim()).status, 201);
	assert.equal((await session.upload([])).status, 201);
	const purpose = {
		deal_id: id(10),
		todo_key: "requirements",
		participant_party_ids: [id(4)],
	};
	const consent = "all_participants";
	for (const input of [
		{ consent: undefined, purposes: [purpose] },
		{ consent, purposes: [{ ...purpose, deal_id: id(14) }] },
		{
			consent,
			purposes: [{ ...purpose, participant_party_ids: [id(4), id(8)] }],
		},
		{ consent, purposes: [{ ...purpose, participant_party_ids: [] }] },
		{ consent, purposes: [{ ...purpose, todo_key: "example_unknown" }] },
	]) {
		const rejected = await session.file(input);
		assert.equal(rejected.status, 422);
		assert.equal(rejected.body.error, "invalid_field_value");
	}

	const input = { consent, purposes: [purpose] };
	const saved = await session.file(input);
	assert.equal(saved.status, 201, JSON.stringify(saved.body));
	assert.deepEqual(await session.file(input), { ...saved, status: 200 });
	assert.equal(
		(await session.file({ ...input, consent: "not_obtained" })).status,
		409,
	);
	const activityId = saved.body.activity_id;
	assert.deepEqual(
		(
			await db.query(
				`select deal_id, todo_key, participant_party_ids from call_purpose
			where activity_id = $1`,
				[activityId],
			)
		).rows,
		[purpose],
	);
	const evidence = (dealId: string) =>
		db.query(
			`select todo_key, source_kind, source_id, occurred_on::text, detail
			from deal_step_evidence($1) where source_kind = 'call_report'`,
			[dealId],
		);
	assert.deepEqual((await evidence(id(10))).rows, [
		{
			todo_key: "requirements",
			source_kind: "call_report",
			source_id: activityId,
			occurred_on: "2026-11-18",
			detail: "Call with consent and a named purpose",
		},
	]);
	assert.deepEqual((await evidence(id(11))).rows, []);
	await db.query(
		`insert into call_purpose (activity_id, deal_id, todo_key, participant_party_ids)
			values ($1, $2, 'requirements', array[$3::uuid])`,
		[activityId, id(14), id(4)],
	);
	assert.deepEqual((await evidence(id(14))).rows, []);

	const withoutConsent = nativeCall(id(921));
	assert.equal((await withoutConsent.claim()).status, 201);
	assert.equal((await withoutConsent.upload([])).status, 201);
	const filed = await withoutConsent.file({
		consent: "not_obtained",
		purposes: [purpose],
	});
	assert.equal(filed.status, 422);
	assert.deepEqual(
		(
			await db.query(
				"select activity_id from call_capture_session where source_session_id=$1",
				[id(921)],
			)
		).rows,
		[{ activity_id: null }],
	);
});
