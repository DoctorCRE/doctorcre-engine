import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, describe, test } from "node:test";
import { z } from "zod";
import { definitionIdentity } from "./ontology/connections.ts";
import { readSchema } from "./test-copy.ts";
import {
	claim,
	client,
	connectionString,
	db,
	issue,
	owner,
	sharedDeal,
} from "./test-doc.ts";
import worker from "./worker.ts";

before(async () => {
	await db.query(await readSchema("add-doc-ontology-revisions.sql"));
	await db.query(await readSchema("propose-doc-ontology.sql"));
	await db.query("select set_config('engine.user_id', $1, false)", [owner]);
	try {
		await db.query(await readSchema("approve-doc-ontology.sql"));
	} finally {
		await db.query("reset engine.user_id");
	}
});

function note(time: string, summary: string) {
	return { happened_at: `2026-01-10T${time}:00.000Z`, summary };
}

const rent = note("09:00", "Discrepancy: quoted rent differs");
const suite = note("10:00", "Discrepancy: suite area differs");
const settled = note("10:00", "Settled");
const namedSettlement = note(
	"11:00",
	"Settled: quoted rent confirmed at $32/sf",
);

async function recordActivity(
	deal: string,
	{ happened_at, summary }: ReturnType<typeof note>,
	kind: "note" | "call" = "note",
	id: string = randomUUID(),
) {
	const {
		rows: [saved],
	} = await db.query<{ activity_id: string }>(
		`with stamp as (select set_config('engine.job', 'old_system', true)),
			saved as (
				insert into activity (id, kind, happened_at, summary)
				select $5::uuid, $2, $3::timestamptz, $4 from stamp returning id
			)
			insert into activity_about (activity_id, deal_id)
			select id, $1::uuid from saved returning activity_id`,
		[deal, kind, happened_at, summary, id],
	);
	assert.ok(saved);
	return saved.activity_id;
}

async function savedActivity(deal: string, ids: string[]) {
	const { rows } = await db.query(
		`select to_jsonb(a) as activity, to_jsonb(link) as link
		from activity a left join activity_about link on link.activity_id = a.id
		where a.id = any($2::uuid[]) or link.deal_id = $1
		order by a.id, link.deal_id, link.party_id, link.property_id`,
		[deal, ids],
	);
	return rows;
}

async function call(
	credential: string,
	claimId: string,
	name: string,
	args: object,
) {
	const binding = { connectionString };
	const response = await worker.request(
		"/api/engine/doc/mcp",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Doc-Claim-Id": claimId,
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name, arguments: args },
			}),
		},
		{ DATABASE: binding, DATABASE_WRITER: binding },
	);
	assert.equal(response.status, 200);
	const { result } = await response.json<{
		result: { isError?: boolean; content: { text: string }[] };
	}>();
	assert.ok(result && !result.isError, JSON.stringify(result));
	return JSON.parse(result.content[0]?.text ?? "null") as unknown;
}

const dealSource = z.object({
	ref: z.object({ kind: z.literal("deal"), id: z.guid() }),
	source: z.string(),
});
const datedActivity = z.object({
	happened_at: z.string().transform((value) => new Date(value).toISOString()),
	summary: z.string(),
});
const dealRead = z.object({
	ref: dealSource.shape.ref.optional(),
	activity: z.array(datedActivity),
	open_discrepancies: z.array(datedActivity).optional(),
	path_evidence: z.array(definitionIdentity).optional(),
});
const forms = ["ordinary", "mapped", "Catch me up"] as const;
const activityPath = "deal_recent_activity";

async function dealReader(form: (typeof forms)[number], id: string) {
	const send = client();
	const credential = await issue(owner);
	const ref = { kind: "deal", id };
	const idempotency_key = randomUUID();
	if (form === "Catch me up") {
		await send(`/skill-sessions/deal/${id}/catch_me_up`, 200, {
			idempotency_key,
		});
	} else {
		await send("/turns", 202, {
			question: "Which discrepancies are open on this deal?",
			idempotency_key,
		});
	}
	const work = await claim(credential);
	const source = `deal:${id}`;
	if (form === "Catch me up") {
		assert.deepEqual(work.turn.context, { ...ref, skill: "catch_me_up" });
	} else {
		const matches = await call(credential, work.claim_id, "find", {
			kind: "deal",
			query: id,
		});
		assert.deepEqual(z.array(dealSource).parse(matches), [{ ref, source }]);
	}
	return async () => {
		const facts = dealRead.parse(
			await call(credential, work.claim_id, "read", {
				source,
				...(form === "mapped" && { paths: [activityPath] }),
			}),
		);
		if (form === "mapped") {
			assert.ok(
				facts.path_evidence?.some(
					(entry) =>
						entry.kind === "relationship" &&
						entry.key === activityPath &&
						entry.release_key === "doc-reasoning-1" &&
						entry.version === 1,
				),
			);
		}
		return facts;
	};
}

function expectOpen(
	{ ref, open_discrepancies }: z.infer<typeof dealRead>,
	id: string,
	expected: ReturnType<typeof note>[],
) {
	assert.deepEqual(
		{ ref, open_discrepancies },
		{ ref: { kind: "deal", id }, open_discrepancies: expected },
	);
}

async function seedDeal(...notes: ReturnType<typeof note>[]) {
	const {
		ref: { id },
	} = await sharedDeal(`Example Cedar Lease ${randomUUID()}`);
	for (const entry of notes) await recordActivity(id, entry);
	return id;
}

for (const form of forms) {
	describe(`Doc ${form} deal read`, () => {
		test("reports the exact dated open discrepancy", async () => {
			const deal = await seedDeal(rent);
			const read = await dealReader(form, deal);
			expectOpen(await read(), deal, [rent]);
		});

		test("closes a discrepancy and preserves the two saved notes and their links", async () => {
			const deal = await seedDeal();
			const ids = [
				await recordActivity(deal, rent),
				await recordActivity(deal, settled),
			];
			const read = await dealReader(form, deal);
			const beforeRead = await savedActivity(deal, ids);
			assert.equal(beforeRead.length, 2);
			const facts = await read();
			assert.deepEqual(await savedActivity(deal, ids), beforeRead);
			assert.deepEqual(facts.activity, [settled, rent]);
			expectOpen(facts, deal, []);
		});

		for (const summary of ["Settled", "Settled — confirmed with landlord"]) {
			test(`${summary} closes only the latest earlier discrepancy`, async () => {
				const deal = await seedDeal(rent, suite, note("11:00", summary));
				const read = await dealReader(form, deal);
				expectOpen(await read(), deal, [rent]);
			});
		}

		test("a named settlement closes the rent discrepancy while the suite discrepancy stays open", async () => {
			const deal = await seedDeal(rent, suite, namedSettlement);
			const read = await dealReader(form, deal);
			expectOpen(await read(), deal, [suite]);
		});

		test("a named settlement without a matching discrepancy leaves the suite discrepancy open", async () => {
			const deal = await seedDeal(suite, namedSettlement);
			const read = await dealReader(form, deal);
			expectOpen(await read(), deal, [suite]);
		});

		for (const time of ["08:59", "09:00"]) {
			test(`a ${time} settlement leaves the 09:00 discrepancy open`, async () => {
				const deal = await seedDeal();
				const idTail = randomUUID().slice(1);
				await recordActivity(deal, rent, "note", `0${idTail}`);
				await recordActivity(deal, note(time, "Settled"), "note", `f${idTail}`);
				const read = await dealReader(form, deal);
				expectOpen(await read(), deal, [rent]);
			});
		}

		test("a settlement linked to a same-name deal leaves this deal's discrepancy open", async () => {
			const deal = await seedDeal(rent);
			const otherDeal = randomUUID();
			await db.query(`begin; set local engine.job = 'old_system';
				insert into phase (slug, label) values ('closed', 'Closed') on conflict do nothing;
				insert into deal (id, name, owner_user_id)
					select '${otherDeal}', name, owner_user_id from deal where id = '${deal}';
				insert into deal_phase_change (deal_id, happened_at, phase)
					values ('${otherDeal}', '2026-01-09T10:00Z', 'closed');
				commit;`);
			await recordActivity(otherDeal, settled);
			const read = await dealReader(form, deal);
			expectOpen(await read(), deal, [rent]);
		});

		test("a later call summary leaves the discrepancy open", async () => {
			const deal = await seedDeal(rent);
			await recordActivity(deal, settled, "call");
			const read = await dealReader(form, deal);
			expectOpen(await read(), deal, [rent]);
		});

		test("a discrepancy outside the five recent activities stays open until settled", async () => {
			const updates = [10, 11, 12, 13, 14].map((hour, index) =>
				note(`${hour}:00`, `Routine update ${index + 1}`),
			);
			const deal = await seedDeal(rent, ...updates);
			const read = await dealReader(form, deal);
			const first = await read();
			const laterSettlement = note("15:00", "Settled");
			await recordActivity(deal, laterSettlement);
			const second = await read();
			const newestFirst = updates.toReversed();
			assert.deepEqual(first.activity, newestFirst);
			assert.deepEqual(second.activity, [
				laterSettlement,
				...newestFirst.slice(0, 4),
			]);
			expectOpen(first, deal, [rent]);
			expectOpen(second, deal, []);
		});

		test("a new discrepancy on the same topic opens after settlement and all three notes remain recent", async () => {
			const reopened = note("11:00", rent.summary);
			const deal = await seedDeal(rent, settled, reopened);
			const read = await dealReader(form, deal);
			const facts = await read();
			assert.deepEqual(facts.activity, [reopened, settled, rent]);
			expectOpen(facts, deal, [reopened]);
		});
	});
}
