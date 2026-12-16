import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { sql, type Transaction } from "kysely";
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

test("a tied task needs the partner's own choice, not only a model read", async (t) => {
	const { owner, context, as, addPlaybook, answeredTurn, read } =
		await fixture(t);
	const [first, second] = [
		await addPlaybook("Example first playbook"),
		await addPlaybook("Example second playbook"),
	];
	const { packet, digest } = await as(owner, (tx) =>
		claimGuidance(tx, context),
	);
	assert.equal(packet.task_guidance?.status, "ambiguous");
	const turn = await answeredTurn();
	const check = (choice?: { item_id: string; version: number }) =>
		as(owner, (tx) =>
			currentProposalGuidance(
				tx,
				turn,
				choice ? { ...context, playbook_choice: choice } : context,
				{ kind: "note" },
				digest,
			),
		);
	const pick = (item: typeof first) => ({
		item_id: item.item_id,
		version: item.version,
	});

	assert.equal(await check(), false, "no read and no choice");
	await read(turn, pick(first));
	assert.equal(await check(), false, "a model read alone proves no choice");
	assert.equal(
		await check(pick(second)),
		false,
		"choice differs from the read",
	);
	assert.equal(
		await check({ item_id: randomUUID(), version: 1 }),
		false,
		"choice is not one of the tied playbooks",
	);
	assert.equal(await check(pick(first)), true, "choice matches the read");
	await read(turn, pick(second));
	assert.equal(
		await check(pick(first)),
		false,
		"both tied playbooks were read",
	);
});

test("a partner's choice without a read of that playbook is refused", async (t) => {
	const { owner, context, as, addPlaybook, answeredTurn } = await fixture(t);
	const first = await addPlaybook("Example first playbook");
	await addPlaybook("Example second playbook");
	const { digest } = await as(owner, (tx) => claimGuidance(tx, context));
	const turn = await answeredTurn();
	assert.equal(
		await as(owner, (tx) =>
			currentProposalGuidance(
				tx,
				turn,
				{ ...context, playbook_choice: first },
				{ kind: "note" },
				digest,
			),
		),
		false,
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
	const first = await addPlaybook("Example first playbook");
	await addPlaybook("Example second playbook");
	const before = await as(owner, (tx) => claimGuidance(tx, context));
	assert.equal(before.packet.task_guidance?.status, "ambiguous");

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
		after.packet.task_guidance?.choices.some(
			({ item_id }) => item_id === secret,
		),
		false,
	);
	assert.doesNotMatch(
		JSON.stringify(after),
		new RegExp(`${secret}|private playbook|private steps|private locator`, "i"),
	);
	assert.equal(
		after.packet.task_guidance?.choices.some(
			({ item_id }) => item_id === first.item_id,
		),
		true,
	);
	const theirs = await as(other, (tx) => claimGuidance(tx, context));
	assert.equal(
		theirs.packet.task_guidance?.choices.some(
			({ item_id }) => item_id === secret,
		),
		true,
		"the owning partner still reads their own playbook",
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
