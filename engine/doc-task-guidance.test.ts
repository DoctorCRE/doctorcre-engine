import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { sql, type Transaction } from "kysely";
import { readTaskGuidance } from "./doc-knowledge.ts";
import {
	knowledgeDraftProposal,
	saveKnowledgeDraftConfirmation,
} from "./doc-knowledge-draft.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { claimGuidance, currentProposalGuidance } from "./doc-task-guidance.ts";
import type { DB } from "./next-database.d.ts";
import { copyTest } from "./test-copy.ts";

const playbook = (title: string) =>
	knowledgeDraftProposal.parse({
		kind: "knowledge_draft",
		knowledge_kind: "playbook",
		revision: { title, notes: "Example outreach steps." },
		scopes: [],
		topics: ["prospecting"],
		sources: [{ locator: "Example handbook", observed_on: "2025-09-14" }],
	});

async function fixture(t: TestContext) {
	const { db, setup, cleanup, connectionString } = copyTest();
	t.after(cleanup);
	await setup();
	const owner = randomUUID();
	const other = randomUUID();
	await db.query("begin");
	await db.query("select set_config('engine.job', 'old_system', true)");
	for (const [id, slug, name] of [
		[owner, "joe", "Example Partner"],
		[other, "dell", "Other Partner"],
	]) {
		await db.query(
			"insert into party (id, kind, name) values ($1, 'person', $2)",
			[id, name],
		);
		await db.query(
			"insert into app_user (id, slug, is_account_partner) values ($1, $2, true)",
			[id, slug],
		);
	}
	await db.query(
		`insert into knowledge_topic (slug, label) values ('prospecting', 'Prospecting')
		on conflict (slug) do nothing`,
	);
	await db.query("commit");
	const context = { kind: "lead", id: randomUUID(), skill: "lead_outreach" };
	const as = <T>(user: string, run: (tx: Transaction<DB>) => Promise<T>) =>
		docLinkOwnerTransaction(connectionString, user, run);
	const addPlaybook = (title: string) =>
		as(owner, (tx) =>
			saveKnowledgeDraftConfirmation(
				tx,
				playbook(title),
				"approve_live",
				undefined,
			),
		);
	const answeredTurn = () =>
		as(owner, async (tx) => {
			const turn = randomUUID();
			await sql`with chat as (insert into doc_conversation (owner_user_id) values (${owner}) returning id)
				insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key,
					request_hash, question, state, answer)
				select ${turn}, id, ${owner}, 1, gen_random_uuid(), 'example', 'Prepare a note.',
					'answered', '{"kind":"answer","text":"Review this note."}' from chat`.execute(
				tx,
			);
			return turn;
		});
	const read = (turn: string, item: { item_id: string; version: number }) =>
		as(owner, (tx) =>
			tx
				.insertInto("doc_knowledge_revision")
				.values({ turn_id: turn, ...item })
				.execute(),
		);
	return { db, owner, other, context, as, addPlaybook, answeredTurn, read };
}

test("a tied task deterministically selects the latest playbook and validates against its digest", async (t) => {
	const { owner, context, as, addPlaybook, answeredTurn } = await fixture(t);
	const first = await addPlaybook("Example first playbook");
	const before = await as(owner, (tx) => claimGuidance(tx, context));
	assert.equal(before.packet.task_guidance?.status, "current");
	assert.deepEqual(
		before.packet.task_guidance?.guidance.map(({ item_id }) => item_id),
		[first.item_id],
	);

	const second = await addPlaybook("Example second playbook");
	const after = await as(owner, (tx) => claimGuidance(tx, context));
	assert.equal(after.packet.task_guidance?.status, "current");
	assert.deepEqual(after.packet.task_guidance?.choices, []);
	assert.deepEqual(
		after.packet.task_guidance?.guidance.map(({ item_id }) => item_id),
		[second.item_id],
	);

	const turn = await answeredTurn();
	assert.equal(
		await as(owner, (tx) =>
			currentProposalGuidance(
				tx,
				turn,
				context,
				{ kind: "note" },
				before.digest,
			),
		),
		false,
		"earlier pin is refused after a newer playbook wins",
	);
	assert.equal(
		await as(owner, (tx) =>
			currentProposalGuidance(
				tx,
				turn,
				context,
				{ kind: "note" },
				after.digest,
			),
		),
		true,
		"current pin passes without requiring a manual tiebreaker",
	);
});

test("retiring the only playbook leaves no guidance and refuses the earlier pin", async (t) => {
	const { owner, context, as, addPlaybook, answeredTurn, read } =
		await fixture(t);
	const book = await addPlaybook("Example retiring playbook");
	const before = await as(owner, (tx) => claimGuidance(tx, context));
	assert.equal(before.packet.task_guidance?.status, "current");
	const turn = await answeredTurn();
	const check = (digest: string) =>
		as(owner, (tx) =>
			currentProposalGuidance(tx, turn, context, { kind: "note" }, digest),
		);
	assert.equal(await check(before.digest), true);

	await as(owner, async (tx) => {
		await sql`insert into knowledge_revision (item_id, title, notes)
			values (${book.item_id}::uuid, 'Example retiring playbook', 'Retired for a newer approach.')`.execute(
			tx,
		);
		await sql`insert into knowledge_source (item_id, version, locator)
			values (${book.item_id}::uuid, 2, 'Example handbook')`.execute(tx);
		await sql`insert into knowledge_revision_topic (item_id, version, topic)
			values (${book.item_id}::uuid, 2, 'prospecting')`.execute(tx);
		await sql`select decide_knowledge_revision(${book.item_id}::uuid, 2, 'draft', 'proposed')`.execute(
			tx,
		);
		await sql`select decide_knowledge_revision(${book.item_id}::uuid, 2, 'proposed', 'retired',
			knowledge_business_day(), knowledge_business_day())`.execute(tx);
	});
	const after = await as(owner, (tx) => claimGuidance(tx, context));
	assert.equal(after.packet.task_guidance?.status, "missing");
	assert.deepEqual(after.packet.task_guidance?.guidance, []);
	assert.equal(await check(before.digest), false, "earlier pin is refused");
	await read(turn, { item_id: book.item_id, version: book.version });
	assert.equal(
		await check(after.digest),
		false,
		"a read of the retired version is refused",
	);
});

test("another partner's private playbook neither leaks nor changes the packet", async (t) => {
	const { owner, other, context, as, addPlaybook, db } = await fixture(t);
	await addPlaybook("Example first playbook");
	const second = await addPlaybook("Example second playbook");
	const before = await as(owner, (tx) => claimGuidance(tx, context));
	assert.equal(before.packet.task_guidance?.status, "current");

	const secret = randomUUID();
	await db.query("begin");
	await db.query("select set_config('engine.user_id', $1, true)", [other]);
	await db.query(
		"insert into knowledge_item (id, kind, private_to_user_id) values ($1, 'playbook', $2)",
		[secret, other],
	);
	await db.query(
		`insert into knowledge_revision (item_id, title, notes)
		values ($1, 'Example private playbook', 'Example private steps.')`,
		[secret],
	);
	await db.query(
		"insert into knowledge_revision_topic (item_id, version, topic) values ($1, 1, 'prospecting')",
		[secret],
	);
	await db.query(
		"insert into knowledge_source (item_id, version, locator) values ($1, 1, 'Example private locator')",
		[secret],
	);
	await db.query(
		"select decide_knowledge_revision($1, 1, 'draft', 'proposed')",
		[secret],
	);
	await db.query(
		`select decide_knowledge_revision($1, 1, 'proposed', 'approved',
			knowledge_business_day(), knowledge_business_day())`,
		[secret],
	);
	await db.query("commit");

	const after = await as(owner, (tx) => claimGuidance(tx, context));
	assert.equal(after.digest, before.digest);
	assert.deepEqual(after.packet, before.packet);
	assert.equal(
		after.packet.task_guidance?.guidance.some(
			({ item_id }) => item_id === secret,
		),
		false,
	);
	assert.doesNotMatch(
		JSON.stringify(after),
		new RegExp(`${secret}|private playbook|private steps|private locator`, "i"),
	);
	assert.equal(
		after.packet.task_guidance?.guidance.some(
			({ item_id }) => item_id === second.item_id,
		),
		true,
	);
	const theirs = await as(other, (tx) => claimGuidance(tx, context));
	assert.equal(
		theirs.packet.task_guidance?.guidance.some(
			({ item_id }) => item_id === secret,
		),
		true,
		"the owning partner still reads their own newer private playbook",
	);
});

test("both partners get the exact sourced prose guidance until day 365", async (t) => {
	const { as, db, owner, other } = await fixture(t);
	const revision = {
		title: "Lead with the answer",
		notes: "Use short paragraphs and a warm, direct tone.",
	};
	const { item_id, version } = await as(owner, (tx) =>
		saveKnowledgeDraftConfirmation(
			tx,
			knowledgeDraftProposal.parse({
				kind: "knowledge_draft",
				knowledge_kind: "procedure",
				revision,
				topics: ["doc_behavior"],
				scopes: [],
				sources: [{ locator: "Synthetic style handbook" }],
			}),
			"approve_live",
			undefined,
		),
	);
	const {
		rows: [stored],
	} = await db.query(
		`select i.private_to_user_id, r.measure, r.unit, r.amount, r.upper_amount,
			r.denominator, r.denominator_unit, r.age_band, r.vendor_party_id, r.loan_program, r.expires_on,
			exists (select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version)) as scoped
			from knowledge_item i join knowledge_revision r on r.item_id = i.id
			where (r.item_id, r.version) = ($1, $2)`,
		[item_id, version],
	);
	assert.deepEqual(stored, {
		private_to_user_id: null,
		measure: null,
		unit: null,
		amount: null,
		upper_amount: null,
		denominator: null,
		denominator_unit: null,
		age_band: null,
		vendor_party_id: null,
		loan_program: null,
		expires_on: null,
		scoped: false,
	});
	const expected = [{ item_id, version, kind: "procedure", ...revision }];
	for (const age of [364, 365]) {
		const { rows } = await db.query<{ day: string }>(
			`select (last_checked_on + $3::int)::text as day
			 from knowledge_revision where (item_id, version) = ($1, $2)`,
			[item_id, version, age],
		);
		const day = rows[0]?.day;
		assert.match(day ?? "", /^\d{4}-\d{2}-\d{2}$/);
		await db.query(`create or replace function knowledge_business_day()
			returns date language sql stable as $$ select date '${day}' $$`);
		for (const user of [owner, other]) {
			const { packet } = await as(user, (tx) => claimGuidance(tx, null));
			assert.deepEqual(
				packet.standing_guidance ?? [],
				age === 364 ? expected : [],
			);
		}
	}
});

test("readTaskGuidance takes top 5 most specific items instead of returning narrow when >10 match", async (t) => {
	const { db, owner, as } = await fixture(t);
	const dealId = randomUUID();
	const clientId = randomUUID();
	await db.query("begin");
	await db.query("select set_config('engine.job', 'old_system', true)");
	await db.query(
		"insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict (slug) do nothing",
	);
	await db.query(
		"insert into role (slug, label) values ('client', 'Client') on conflict (slug) do nothing",
	);
	await db.query(
		"insert into how_found (slug, label) values ('inbound', 'Inbound') on conflict (slug) do nothing",
	);
	await db.query(
		"insert into party (id, kind, name, how_found) values ($1, 'company', 'Example Client', 'inbound')",
		[clientId],
	);
	await db.query(
		"insert into party_role (party_id, role) values ($1, 'client')",
		[clientId],
	);
	await db.query(
		"insert into deal (id, name, kind, owner_user_id) values ($1, 'Example Deal', 'lease', $2)",
		[dealId, owner],
	);
	await db.query(
		"insert into deal_party (deal_id, party_id, role) values ($1, $2, 'client')",
		[dealId, clientId],
	);
	await db.query(
		"insert into knowledge_topic (slug, label) values ('deal_follow_up', 'Deal follow-up') on conflict (slug) do nothing",
	);
	await db.query("commit");

	const addItem = (
		kind: "playbook" | "company_rule" | "procedure",
		title: string,
		scopes: Record<string, string>[] = [],
	) =>
		as(owner, (tx) =>
			saveKnowledgeDraftConfirmation(
				tx,
				knowledgeDraftProposal.parse({
					kind: "knowledge_draft",
					knowledge_kind: kind,
					revision: { title, notes: `Notes for ${title}.` },
					scopes,
					topics: ["deal_follow_up"],
					sources: [{ locator: "Example handbook", observed_on: "2025-09-14" }],
				}),
				"approve_live",
				undefined,
			),
		);

	const dealRule = await addItem("company_rule", "Deal rule", [
		{ deal_id: dealId },
	]);
	const clientRule = await addItem("procedure", "Client rule", [
		{ client_party_id: clientId },
	]);
	const globalPlaybook = await addItem("playbook", "Global playbook");
	const globals: { item_id: string }[] = [];
	for (let i = 1; i <= 10; i++) {
		globals.push(await addItem("procedure", `Global rule ${i}`));
	}

	const result = await as(owner, (tx) =>
		readTaskGuidance(tx, "deal_follow_up", dealId),
	);
	assert.equal(result.status, "current");
	assert.deepEqual(result.choices, []);
	assert.equal(result.guidance.length, 5);
	assert.deepEqual(
		result.guidance.map(({ item_id }) => item_id),
		[
			dealRule.item_id,
			clientRule.item_id,
			globalPlaybook.item_id,
			globals[9]?.item_id,
			globals[8]?.item_id,
		],
	);
});

test("readTaskGuidance drops stale items instead of failing with stale, and returns missing if all are stale", async (t) => {
	const { db, owner, as } = await fixture(t);
	const dealId = randomUUID();
	await db.query("begin");
	await db.query("select set_config('engine.job', 'old_system', true)");
	await db.query(
		"insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict (slug) do nothing",
	);
	await db.query(
		"insert into deal (id, name, kind, owner_user_id) values ($1, 'Example Stale Deal', 'lease', $2)",
		[dealId, owner],
	);
	await db.query(
		"insert into knowledge_topic (slug, label) values ('deal_follow_up', 'Deal follow-up') on conflict (slug) do nothing",
	);
	await db.query("commit");

	const addDated = async (
		kind: "playbook" | "procedure",
		title: string,
		checkedDaysAgo: number,
		scopes: Record<string, string>[] = [],
	) => {
		const id = randomUUID();
		await db.query("begin");
		await db.query("select set_config('engine.user_id', $1, true)", [owner]);
		await db.query("insert into knowledge_item (id, kind) values ($1, $2)", [
			id,
			kind,
		]);
		await db.query(
			"insert into knowledge_revision (item_id, title, notes) values ($1, $2, $3)",
			[id, title, `Body for ${title}.`],
		);
		await db.query(
			"insert into knowledge_revision_topic (item_id, version, topic) values ($1, 1, 'deal_follow_up')",
			[id],
		);
		await db.query(
			"insert into knowledge_source (item_id, version, locator) values ($1, 1, 'Example handbook')",
			[id],
		);
		for (const scope of scopes) {
			if (scope.deal_id) {
				await db.query(
					"insert into knowledge_scope (item_id, version, deal_id) values ($1, 1, $2)",
					[id, scope.deal_id],
				);
			}
		}
		await db.query(
			"select decide_knowledge_revision($1, 1, 'draft', 'proposed')",
			[id],
		);
		await db.query(
			`select decide_knowledge_revision($1, 1, 'proposed', 'approved',
				knowledge_business_day() - $2::int, knowledge_business_day() - $2::int)`,
			[id, checkedDaysAgo],
		);
		await db.query("commit");
		return id;
	};

	const stalePlaybook = await addDated("playbook", "Stale deal playbook", 400, [
		{ deal_id: dealId },
	]);
	await addDated("procedure", "Stale global rule", 400);

	const allStale = await as(owner, (tx) =>
		readTaskGuidance(tx, "deal_follow_up", dealId),
	);
	assert.equal(allStale.status, "missing");
	assert.deepEqual(allStale.guidance, []);

	const freshPlaybook = await addDated("playbook", "Fresh global playbook", 5);
	const freshRule = await addDated("procedure", "Fresh global rule", 2);

	const mixed = await as(owner, (tx) =>
		readTaskGuidance(tx, "deal_follow_up", dealId),
	);
	assert.equal(mixed.status, "current");
	assert.deepEqual(
		mixed.guidance.map(({ item_id }) => item_id),
		[freshPlaybook, freshRule],
	);
	assert.ok(!mixed.guidance.some(({ item_id }) => item_id === stalePlaybook));
});

test("readTaskGuidance deterministically picks one playbook on ties by recency then item_id", async (t) => {
	const { db, owner, as, addPlaybook } = await fixture(t);
	const first = await addPlaybook("Example older playbook");
	const second = await addPlaybook("Example newer playbook");

	const byApproval = await as(owner, (tx) =>
		readTaskGuidance(tx, "prospecting"),
	);
	assert.equal(byApproval.status, "current");
	assert.deepEqual(byApproval.choices, []);
	assert.deepEqual(
		byApproval.guidance.map(({ item_id }) => item_id),
		[second.item_id],
	);

	await db.query(`create or replace function pg_catalog.statement_timestamp()
		returns timestamptz language sql stable
		as $$ select timestamptz '2100-01-01 00:00:00+00' $$`);
	const tiedA = await addPlaybook("Tied A");
	const tiedB = await addPlaybook("Tied B");
	const expectedWinner = [tiedA.item_id, tiedB.item_id].sort()[0];
	const byId = await as(owner, (tx) => readTaskGuidance(tx, "prospecting"));
	assert.equal(byId.status, "current");
	assert.deepEqual(byId.choices, []);
	assert.deepEqual(
		byId.guidance.map(({ item_id }) => item_id),
		[expectedWinner],
	);
	assert.notEqual(first.item_id, expectedWinner);
});
