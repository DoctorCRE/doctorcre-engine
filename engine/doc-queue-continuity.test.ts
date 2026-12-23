import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type CompiledQuery,
	DummyDriver,
	Kysely,
	PostgresAdapter,
	PostgresIntrospector,
	PostgresQueryCompiler,
} from "kysely";
import * as docContinuity from "./doc-continuity.ts";
import { docContinuityPrefix } from "./doc-history.ts";
import { docHistoryLimit, docLinkPromptBoundary } from "./doc-prompt.ts";
import {
	type DocTurnClaimState,
	discardDocReuse,
	omitDebriefLines,
	planDocContinuity,
	readClaimContextAccess,
} from "./doc-queue-continuity.ts";
import { comparisonContext } from "./doc-reads.ts";
import type { DB } from "./next-database.d.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const owner = id(1);
const chat = id(2);
const parent = id(3);
const deal = { kind: "deal", id: id(4) };
const otherDeal = { kind: "deal", id: id(5) };
const boundary = docLinkPromptBoundary;
const link = "synthetic-link-hash";
const session = "synthetic-session";
const turn = {
	id: id(6),
	conversation_id: chat,
	owner_user_id: owner,
	has_question_files: false,
	context: null,
};
const readers = {
	comparisonContext,
	docContinuityPrefix,
	sources: docContinuity,
};
const runner = { mac: true, continuity: true, boundary };

function priorTurn(position: number, conversation_id = chat) {
	return {
		id: id(100 + position),
		conversation_id,
		position,
		answered_by: "codex",
		working_state: null,
		share_sources: [],
		continuity_sources_complete: true,
		context: null,
		question: `Question ${position}`,
		answer: { text: `Answer ${position}`, sources: [] },
	};
}

const pair = ({ question, answer }: ReturnType<typeof priorTurn>) => ({
	question,
	answer,
});

function providerThread(conversation_id: string, last_synced_turn_id: string) {
	return {
		conversation_id,
		owner_user_id: owner,
		provider: "codex",
		last_synced_turn_id,
		native_session_id: session,
		link_credential_hash: link,
		prompt_boundary: boundary,
		unexpired: true,
		observed_sources: [] as (typeof deal)[],
	};
}

type Thread = ReturnType<typeof providerThread>;

function fixture({
	prior = [],
	threads = [],
	parentId = null,
	visible = [],
}: {
	prior?: ReturnType<typeof priorTurn>[];
	threads?: Thread[];
	parentId?: string | null;
	visible?: (typeof deal)[];
} = {}) {
	const stored = new Set(threads);
	function rows({ sql, parameters }: CompiledQuery) {
		if (sql.includes("anchor.conversation_id as parent_id"))
			return [{ position: prior.length + 1, parent_id: parentId }];
		if (sql.includes("t.continuity_sources_complete")) return prior;
		if (sql.includes("select wanted.*")) {
			const requested = JSON.parse(String(parameters[0])) as (typeof deal)[];
			return visible
				.filter(({ kind, id }) =>
					requested.some((ref) => ref.kind === kind && ref.id === id),
				)
				.map((ref) => ({ ...ref, version: null }));
		}
		if (sql.includes("engine.doc_link_hash")) return [{ hash: link }];
		if (sql.includes('"doc_provider_thread"')) {
			const matches = [...stored].filter((thread) =>
				[
					thread.conversation_id,
					thread.owner_user_id,
					thread.provider,
					thread.native_session_id,
				]
					.slice(0, parameters.length)
					.every((value, index) => value === parameters[index]),
			);
			if (sql.startsWith("select")) return matches;
			if (sql.startsWith("delete")) {
				for (const match of matches) stored.delete(match);
				return [];
			}
		}
		throw new Error(`Unexpected fixture query: ${sql}`);
	}

	const db = new Kysely<DB>({
		dialect: {
			createAdapter: () => new PostgresAdapter(),
			createDriver: () =>
				new (class extends DummyDriver {
					override async acquireConnection() {
						const connection = await super.acquireConnection();
						connection.executeQuery = async <Row>(query: CompiledQuery) => ({
							rows: rows(query) as Row[],
						});
						return connection;
					}
				})(),
			createIntrospector: (db) => new PostgresIntrospector(db),
			createQueryCompiler: () => new PostgresQueryCompiler(),
		},
	});
	return { transaction: db.transaction(), stored };
}

test("omits only debrief proposals from dispatch history", () => {
	const history = [
		{
			question: "First",
			answer: { text: "One", proposal: { kind: "debrief" } },
		},
		{
			question: "Second",
			answer: { text: "Two", proposal: { kind: "draft" } },
		},
		{ question: "Third", answer: { text: "Three", proposal: "legacy" } },
	];
	omitDebriefLines(history);
	assert.deepEqual(
		history.map(({ answer }) => answer),
		[
			{ text: "One", proposal: null },
			{ text: "Two", proposal: { kind: "draft" } },
			{ text: "Three", proposal: "legacy" },
		],
	);
});

const evidence = { covered_reads: 0, verified: [], observed: [] };
const native = {
	provider: "codex" as const,
	link_hash: link,
	prompt_boundary: boundary,
	fallback_sources: [],
};
function claim(mode?: "resume" | "fork"): DocTurnClaimState {
	const reuse = mode && {
		mode,
		conversation_id: chat,
		native_session_id: session,
	};
	return {
		reads: 0,
		knowledge_reads: 0,
		sources: {},
		continuity: {
			working_state: null,
			stale_refs: [],
			required_refs: [],
			inherited: [],
			evidence,
			native: { ...native, ...(reuse && { reuse }) },
		},
	};
}

test("discards the exact resumed session or an explicitly unusable fork parent", async () => {
	const candidate = providerThread(chat, id(100));
	const replacement = { ...candidate, native_session_id: "replacement" };
	const { transaction, stored } = fixture({
		threads: [candidate, replacement],
	});
	await transaction.execute(async (tx) => {
		await discardDocReuse(tx, owner, null, true);
		await discardDocReuse(tx, owner, claim(), true);
		assert.deepEqual([...stored], [candidate, replacement]);

		await discardDocReuse(tx, owner, claim("fork"));
		assert.deepEqual([...stored], [candidate, replacement]);
		await discardDocReuse(tx, owner, claim("fork"), true);
		assert.deepEqual([...stored], [replacement]);

		stored.add(candidate);
		await discardDocReuse(tx, owner, claim("resume"));
		assert.deepEqual([...stored], [replacement]);
	});
});

test("reports visibility and completeness for record and comparison contexts", async () => {
	const { transaction } = fixture({ visible: [deal] });
	await transaction.execute(async (tx) => {
		assert.deepEqual(await readClaimContextAccess(tx, owner, deal, readers), {
			record: deal,
			visibleContext: [deal],
			unavailable: null,
			complete: true,
		});
		assert.deepEqual(
			await readClaimContextAccess(tx, owner, otherDeal, readers),
			{
				record: otherDeal,
				visibleContext: [],
				unavailable: { kind: "deal", unavailable: true },
				complete: false,
			},
		);
		const comparison = { kind: "comparison", records: [deal, otherDeal] };
		assert.deepEqual(
			await readClaimContextAccess(tx, owner, comparison, readers),
			{
				record: undefined,
				visibleContext: [deal],
				unavailable: { kind: "comparison", unavailable: true },
				complete: false,
			},
		);
		assert.equal(
			(await readClaimContextAccess(tx, owner, { kind: "unknown" }, readers))
				.complete,
			false,
		);
		await fixture({ visible: [deal, otherDeal] }).transaction.execute(
			async (both) => {
				assert.deepEqual(
					await readClaimContextAccess(both, owner, comparison, readers),
					{
						record: undefined,
						visibleContext: [deal, otherDeal],
						unavailable: null,
						complete: true,
					},
				);
			},
		);
	});
});

test("isolates second opinions, standing jobs, attachments and older prompt boundaries", async () => {
	const previous = priorTurn(1);
	const candidate = { ...providerThread(chat, previous.id), unexpired: false };
	const { transaction, stored } = fixture({
		prior: [previous],
		threads: [candidate],
	});
	await transaction.execute(async (tx) => {
		const access = await readClaimContextAccess(tx, owner, null, readers);
		for (const [current, run, opinion] of [
			[turn, runner, true],
			[{ ...turn, context: { standing_job: true } }, runner, false],
			[{ ...turn, has_question_files: true }, runner, false],
			[turn, { ...runner, boundary: "older" }, false],
		] as const) {
			const { dispatch, continuity } = await planDocContinuity(
				tx,
				current,
				run,
				"codex",
				opinion,
				access,
				readers,
			);
			assert.deepEqual(dispatch, {
				mode: "fresh",
				ephemeral: true,
				history: opinion ? [] : [pair(previous)],
				working_state: null,
				stale_refs: [],
			});
			assert.equal(continuity.native, undefined);
			assert.deepEqual([...stored], [candidate]);
		}
	});
});

test("supplies fresh history with legacy or native continuity metadata as appropriate", async () => {
	const previous = priorTurn(1);
	const { transaction } = fixture({ prior: [previous] });
	await transaction.execute(async (tx) => {
		const access = await readClaimContextAccess(tx, owner, null, readers);
		for (const continuityEnabled of [false, true]) {
			const { dispatch, continuity } = await planDocContinuity(
				tx,
				turn,
				{ ...runner, continuity: continuityEnabled },
				"codex",
				false,
				access,
				readers,
			);
			assert.deepEqual(dispatch, {
				mode: "fresh",
				history: [pair(previous)],
				working_state: null,
				stale_refs: [],
			});
			assert.equal(continuity.legacy, continuityEnabled ? undefined : true);
			assert.deepEqual(
				continuity.native,
				continuityEnabled ? native : undefined,
			);
		}
	});
});

test("resumes with turns after the saved cursor and the bounded history for fallback", async () => {
	const earlier = Array.from({ length: docHistoryLimit + 2 }, (_, i) =>
		priorTurn(i + 1),
	);
	const cursor = priorTurn(docHistoryLimit);
	const candidate = {
		...providerThread(chat, cursor.id),
		observed_sources: [deal],
	};
	const { transaction, stored } = fixture({
		prior: earlier,
		threads: [candidate],
		visible: [deal],
	});
	await transaction.execute(async (tx) => {
		const access = await readClaimContextAccess(tx, owner, null, readers);
		const { dispatch, continuity } = await planDocContinuity(
			tx,
			turn,
			runner,
			"codex",
			false,
			access,
			readers,
		);
		assert.deepEqual(dispatch, {
			mode: "resume",
			native_session_id: session,
			delta_turns: earlier.slice(docHistoryLimit).map(pair),
			fallback_history: earlier.slice(2).map(pair),
			working_state: null,
			stale_refs: [],
		});
		assert.deepEqual(continuity.native?.reuse, {
			mode: "resume",
			conversation_id: chat,
			native_session_id: session,
		});
		assert.deepEqual(continuity.inherited, [deal]);
		assert.deepEqual(continuity.native?.fallback_sources, []);
		assert.deepEqual([...stored], [candidate]);
	});
});

test("forks from a parent synchronized through the last visible turn", async () => {
	const previous = priorTurn(1, parent);
	const candidate = providerThread(parent, previous.id);
	const { transaction, stored } = fixture({
		prior: [previous],
		parentId: parent,
		threads: [candidate],
	});
	await transaction.execute(async (tx) => {
		const access = await readClaimContextAccess(tx, owner, null, readers);
		const { dispatch, continuity } = await planDocContinuity(
			tx,
			turn,
			runner,
			"codex",
			false,
			access,
			readers,
		);
		assert.deepEqual(dispatch, {
			mode: "fork",
			native_session_id: session,
			delta_turns: [],
			fallback_history: [pair(previous)],
			working_state: null,
			stale_refs: [],
		});
		assert.deepEqual(continuity.native?.reuse, {
			mode: "fork",
			conversation_id: parent,
			native_session_id: session,
		});
		assert.deepEqual([...stored], [candidate]);
	});
});

for (const [reason, overrides] of Object.entries({
	expired: { unexpired: false },
	"credential mismatch": { link_credential_hash: "old-link" },
	"prompt boundary mismatch": { prompt_boundary: "older" },
	"invisible provider source": { observed_sources: [otherDeal] },
})) {
	test(`deletes a stale provider thread after ${reason} and supplies fresh history`, async () => {
		const previous = priorTurn(1);
		const candidate = { ...providerThread(chat, previous.id), ...overrides };
		const unrelated = providerThread(parent, previous.id);
		const { transaction, stored } = fixture({
			prior: [previous],
			threads: [candidate, unrelated],
		});
		await transaction.execute(async (tx) => {
			const access = await readClaimContextAccess(tx, owner, null, readers);
			const { dispatch, continuity } = await planDocContinuity(
				tx,
				turn,
				runner,
				"codex",
				false,
				access,
				readers,
			);
			assert.deepEqual(dispatch, {
				mode: "fresh",
				history: [pair(previous)],
				working_state: null,
				stale_refs: [],
			});
			assert.equal(continuity.native?.reuse, undefined);
			assert.deepEqual([...stored], [unrelated]);
		});
	});
}

test("an incomplete current context precludes reuse but preserves a valid provider thread", async () => {
	const previous = priorTurn(1);
	const candidate = providerThread(chat, previous.id);
	const { transaction, stored } = fixture({
		prior: [previous],
		threads: [candidate],
	});
	await transaction.execute(async (tx) => {
		const access = await readClaimContextAccess(tx, owner, otherDeal, readers);
		const { dispatch, continuity } = await planDocContinuity(
			tx,
			turn,
			runner,
			"codex",
			false,
			access,
			readers,
		);
		assert.equal(dispatch.mode, "fresh");
		assert.equal(continuity.evidence.incomplete, true);
		assert.equal(continuity.native?.reuse, undefined);
		assert.deepEqual([...stored], [candidate]);
	});
});
