import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { sql } from "kysely";
import { guidanceFixture } from "./presentation.test-support.ts";
import {
	type GuidanceBody,
	presentationGuidanceReader,
	presentationGuidanceReviews,
	stagePresentationGuidance,
} from "./presentation.ts";

const copy: GuidanceBody = {
	kind: "presentation_copy",
	text: "Lead each card with the parking ratio before the rate.",
};
const alias: GuidanceBody = {
	kind: "heading_alias",
	provider: "Example Listing Co",
	heading: "Space available",
	field: "offeredArea",
	unit: "sq_ft",
};

test("only approved effective guidance reaches a turn, at its exact revision, and personal rules stay with their owner", async (t) => {
	const f = await guidanceFixture(t);
	const read = presentationGuidanceReader(f.connectionString);
	const turn = (partnerId: string, effectiveOn = f.today) =>
		read({ dealId: f.deal, partnerId, effectiveOn });

	const shared = await f.as("joe", (tx) =>
		stagePresentationGuidance(tx, {
			body: copy,
			scope: "shared",
		}),
	);
	const personal = await f.as("joe", (tx) =>
		stagePresentationGuidance(tx, {
			body: alias,
			scope: "personal",
			dealId: f.deal,
		}),
	);
	assert.equal(shared.staged, true);
	assert.deepEqual(await turn(f.joe), [], "proposals never guide a turn");

	await f.decide("dell", shared, "proposed", "approved");
	await f.decide("joe", personal, "proposed", "approved");
	assert.deepEqual(
		await turn(f.joe),
		[
			{ ...alias, itemId: personal.itemId, version: personal.version },
			{ ...copy, itemId: shared.itemId, version: shared.version },
		].sort((a, b) => (a.itemId < b.itemId ? -1 : 1)),
	);
	assert.deepEqual(
		await turn(f.dell),
		[{ ...copy, itemId: shared.itemId, version: shared.version }],
		"another partner never reads a personal rule",
	);
	assert.deepEqual(
		await f.as("dell", (tx) => presentationGuidanceReviews(tx)),
		[
			{
				itemId: shared.itemId,
				version: shared.version,
				status: "approved",
				scope: "shared",
				body: copy,
			},
		],
	);
	assert.deepEqual(
		await turn(f.joe, "2000-01-01"),
		[],
		"not yet effective on the turn's day",
	);
	assert.deepEqual(
		await read({
			dealId: randomUUID(),
			partnerId: f.joe,
			effectiveOn: f.today,
		}),
		[],
		"an unknown deal reads nothing",
	);

	const pending = await f.revise(
		"joe",
		shared.itemId,
		JSON.stringify({ ...copy, text: "Lead with the rate." }),
		"proposed",
	);
	assert.equal(pending.version, shared.version + 1);
	assert.deepEqual(
		(await turn(f.joe)).find(({ itemId }) => itemId === shared.itemId)?.version,
		shared.version,
		"a pending revision leaves the approved one in force",
	);
	await f.decide("dell", pending, "proposed", "approved");
	assert.deepEqual(
		(await turn(f.joe)).find(({ itemId }) => itemId === shared.itemId),
		{
			...copy,
			text: "Lead with the rate.",
			itemId: shared.itemId,
			version: pending.version,
		},
		"the next turn uses the newly approved revision",
	);

	await f.revise("joe", personal.itemId, JSON.stringify(alias), "retired");
	const declined = await f.as("joe", (tx) =>
		stagePresentationGuidance(tx, {
			body: { ...copy, text: "Always open with the floor plan." },
			scope: "shared",
		}),
	);
	await f.decide("dell", declined, "proposed", "declined");
	assert.deepEqual(
		(await turn(f.joe)).map(({ itemId }) => itemId),
		[shared.itemId],
		"retired and declined rows never guide a turn",
	);
	const restaged = await f.as("joe", (tx) =>
		stagePresentationGuidance(tx, {
			body: { ...copy, text: "Always open with the floor plan." },
			scope: "shared",
		}),
	);
	assert.equal(restaged.staged, true, "a declined rule can be proposed again");
	assert.notEqual(restaged.itemId, declined.itemId);
});

test("guidance follows the topic of the revision in force, never an earlier or declined one", async (t) => {
	const f = await guidanceFixture(t);
	const read = presentationGuidanceReader(f.connectionString);
	const turn = () =>
		read({ dealId: f.deal, partnerId: f.joe, effectiveOn: f.today });
	const stage = () =>
		f.as("joe", (tx) =>
			stagePresentationGuidance(tx, { body: alias, scope: "shared" }),
		);
	const first = await stage();
	await f.decide("dell", first, "proposed", "approved");
	const notes = JSON.stringify(alias);
	await f.revise("dell", first.itemId, notes, "approved", "client_education");
	assert.deepEqual(
		await turn(),
		[],
		"a revision retagged away from Doc behavior stops guiding turns",
	);
	const again = await stage();
	assert.equal(
		again.staged,
		true,
		"a retagged item no longer blocks staging the rule",
	);
	await f.revise("joe", first.itemId, notes, "declined");
	assert.deepEqual(
		await turn(),
		[],
		"a declined Doc behavior revision never promotes the approved one",
	);
});

test("concurrent saves of one lesson stage it once", async (t) => {
	const f = await guidanceFixture(t);
	const saves = await Promise.all(
		Array.from({ length: 4 }, () =>
			f.as("joe", (tx) =>
				stagePresentationGuidance(tx, { body: alias, scope: "shared" }),
			),
		),
	);
	assert.equal(new Set(saves.map(({ itemId }) => itemId)).size, 1);
	assert.equal(saves.filter(({ staged }) => staged).length, 1);
});

test("typed notes outside Doc guidance never reach a presentation turn", async (t) => {
	const f = await guidanceFixture(t);
	const key = await f.as("joe", async (tx) => {
		const {
			rows: [item],
		} = await sql<{ id: string }>`
			insert into knowledge_item (kind) values ('doctrine') returning id`.execute(
			tx,
		);
		if (!item) throw new Error("No item");
		await sql`insert into knowledge_revision (item_id, title, notes)
			values (${item.id}::uuid, 'Example', ${JSON.stringify(alias)})`.execute(
			tx,
		);
		await sql`insert into knowledge_revision_topic (item_id, version, topic)
			values (${item.id}::uuid, 1, 'client_education')`.execute(tx);
		await sql`insert into knowledge_source (item_id, version, locator, observed_on)
			values (${item.id}::uuid, 1, 'Example source', ${f.today}::date)`.execute(
			tx,
		);
		await sql`select decide_knowledge_revision(${item.id}::uuid, 1, 'draft', 'proposed')`.execute(
			tx,
		);
		return { itemId: item.id, version: 1 };
	});
	await f.decide("dell", key, "proposed", "approved");
	const read = presentationGuidanceReader(f.connectionString);
	assert.deepEqual(
		await read({ dealId: f.deal, partnerId: f.joe, effectiveOn: f.today }),
		[],
	);
});

test("guidance left unchecked past its review interval stops guiding turns", async (t) => {
	const f = await guidanceFixture(t);
	const staged = await f.as("joe", (tx) =>
		stagePresentationGuidance(tx, {
			body: copy,
			scope: "shared",
		}),
	);
	await f.db.query(
		`begin; set local session_replication_role = replica;
		update knowledge_source set observed_on = '2020-01-01' where item_id = '${staged.itemId}';
		commit`,
	);
	await f.decide("dell", staged, "proposed", "approved", "2020-01-02");
	const read = presentationGuidanceReader(f.connectionString);
	assert.deepEqual(
		(
			await read({
				dealId: f.deal,
				partnerId: f.joe,
				effectiveOn: "2020-06-01",
			})
		).map(({ itemId }) => itemId),
		[staged.itemId],
	);
	assert.deepEqual(
		await read({ dealId: f.deal, partnerId: f.joe, effectiveOn: f.today }),
		[],
		"expired",
	);
});

test("explicit save stages a rule once, with its source and scope", async (t) => {
	const f = await guidanceFixture(t);
	const stage = (user: "joe" | "dell", scope: "personal" | "shared") =>
		f.as(user, (tx) =>
			stagePresentationGuidance(
				tx,
				scope === "shared"
					? { body: alias, scope }
					: { body: alias, scope, dealId: f.deal },
			),
		);
	const first = await stage("joe", "personal");
	const again = await stage("joe", "personal");
	assert.deepEqual(again, { ...first, staged: false });
	const shared = await stage("joe", "shared");
	assert.equal(shared.staged, true);
	assert.notEqual(shared.itemId, first.itemId);
	assert.deepEqual(await stage("dell", "shared"), { ...shared, staged: false });
	const dellPersonal = await stage("dell", "personal");
	assert.equal(
		dellPersonal.staged,
		true,
		"one partner's private rule never blocks another's",
	);

	const { rows } = await f.db.query<{
		private_to_user_id: string | null;
		status: string;
		topic: string;
		locator: string | null;
		deal_id: string | null;
	}>(
		`select i.private_to_user_id, r.status, t.topic, s.locator, s.deal_id
		from knowledge_item i join knowledge_revision r on r.item_id = i.id
		join knowledge_revision_topic t using (item_id, version)
		join knowledge_source s using (item_id, version)
		where i.id = any($1) order by i.private_to_user_id nulls first`,
		[[first.itemId, shared.itemId]],
	);
	assert.deepEqual(rows, [
		{
			private_to_user_id: null,
			status: "proposed",
			topic: "doc_behavior",
			locator: "Accepted presentation corrections",
			deal_id: null,
		},
		{
			private_to_user_id: f.joe,
			status: "proposed",
			topic: "doc_behavior",
			locator: null,
			deal_id: f.deal,
		},
	]);
});

test("rows whose stored guidance would widen its typed shape never reach a turn", async (t) => {
	const f = await guidanceFixture(t);
	const staged = await f.as("joe", (tx) =>
		stagePresentationGuidance(tx, {
			body: alias,
			scope: "shared",
		}),
	);
	await f.decide("dell", staged, "proposed", "approved");
	const read = presentationGuidanceReader(f.connectionString);
	for (const widened of [
		{ ...alias, required: false },
		{ ...alias, unit: "percent" },
		{ ...alias, unit: "USD" },
		{ ...alias, field: "accessRole" },
		{ kind: "layout", template: "wide" },
		"Plain prose that is not typed guidance",
	]) {
		const notes =
			typeof widened === "string" ? widened : JSON.stringify(widened);
		await f.revise("joe", staged.itemId, notes, "approved");
		assert.deepEqual(
			await read({ dealId: f.deal, partnerId: f.joe, effectiveOn: f.today }),
			[],
			notes,
		);
	}
});
