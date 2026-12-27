import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test as nodeTest } from "node:test";
import { readDocStandingGuidance } from "./doc-knowledge.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { claimDocWork } from "./doc-queue.ts";
import { prepareDocShareTurn } from "./doc-reads.ts";
import { approveOnSharedMail, readSchema } from "./test-copy.ts";
import {
	claim,
	cleanup,
	client,
	connectionString,
	db,
	deal,
	foreignMail,
	issue,
	other,
	owner,
	saveAnswer,
	send,
	setup,
	tool,
	validateAnswer,
} from "./test-doc-mcp.ts";

function test(name: string, run: () => Promise<void>) {
	nodeTest(name, async (t) => {
		t.after(cleanup);
		await setup();
		await run();
	});
}

const topic = "negotiation";
const notes =
	"# Manual\n## Review terms\nCheck the signed letter.\n### Verify dates\nConfirm with the broker.";
const vendor = randomUUID();

async function seedLender() {
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing;
		insert into party (id, kind, name, how_found) values ('${vendor}', 'company', 'Example Lender', 'referral');
		insert into party_role (party_id, role) values ('${vendor}', 'vendor');
		insert into vendor_loan_program (party_id, loan_program) values ('${vendor}', 'Example Program');
		commit;
	`);
}

async function revision({
	id = randomUUID(),
	version = 1,
	kind = "doctrine",
	title = "Example Allowance",
	text = notes,
	age = 1,
	status = kind === "lesson" ? "reference" : "approved",
	activity = null,
	privateTo = null,
	supersedes = null,
	phase = null,
	concept = null,
	expiresIn = null,
	topicSlug = topic,
	clientScope = null,
}: {
	id?: string;
	version?: number;
	kind?:
		| "playbook"
		| "doctrine"
		| "rule_of_thumb"
		| "lender_term"
		| "lesson"
		| "procedure";
	title?: string;
	text?: string;
	age?: number;
	status?: "draft" | "approved" | "reference" | "retired";
	activity?: string | null;
	privateTo?: string | null;
	supersedes?: string | null;
	phase?: string | null;
	concept?: string | null;
	expiresIn?: number | null;
	topicSlug?: string;
	clientScope?: string | null;
} = {}) {
	await db.query("begin");
	try {
		await db.query("select set_config('engine.user_id', $1, true)", [
			privateTo ?? owner,
		]);
		if (version === 1)
			await db.query(
				"insert into knowledge_item (id, kind, private_to_user_id) values ($1, $2, $3)",
				[id, kind, privateTo],
			);
		await db.query(
			`
			insert into knowledge_revision (item_id, version, title, notes, measure, unit,
				amount, vendor_party_id, loan_program, expires_on)
			values ($1, $2, $3, $4,
				case $5 when 'rule_of_thumb' then 'space_per_operatory' when 'lender_term' then 'loan_amount' end,
				case $5 when 'rule_of_thumb' then 'square_feet_per_operatory' when 'lender_term' then 'usd' end,
				case $5 when 'rule_of_thumb' then 120 when 'lender_term' then 250000 end,
				case when $5 = 'lender_term' then $6::uuid end,
				case when $5 = 'lender_term' then 'Example Program' end, knowledge_business_day() + $7::int)
		`,
			[id, version, title, text, kind, vendor, expiresIn],
		);
		const {
			rows: [source],
		} = await db.query<{ id: string; observed_on: string }>(
			`
			insert into knowledge_source (item_id, version, locator, activity_id, observed_on)
			values ($1, $2, case when $3::uuid is null then 'Example manual' end,
				$3, knowledge_business_day() - ($4::int + 1)) returning id, observed_on::text
		`,
			[id, version, activity, age],
		);
		assert.ok(source);
		await db.query(
			"insert into knowledge_revision_topic (item_id, version, topic) values ($1, $2, $3)",
			[id, version, topicSlug],
		);
		if (phase || concept || clientScope)
			await db.query(
				"insert into knowledge_scope (item_id, version, phase, concept, client_party_id) values ($1, $2, $3, $4, $5)",
				[id, version, phase, concept, clientScope],
			);
		if (supersedes)
			await db.query(
				"insert into knowledge_supersession (item_id, version, supersedes_item_id) values ($1, $2, $3)",
				[id, version, supersedes],
			);
		if (status === "reference") {
			await db.query(
				"select decide_knowledge_revision($1, $2, 'draft', 'reference')",
				[id, version],
			);
		} else if (status !== "draft") {
			await db.query(
				"select decide_knowledge_revision($1, $2, 'draft', 'proposed')",
				[id, version],
			);
			await db.query(
				`select decide_knowledge_revision($1, $2, 'proposed', $3,
				knowledge_business_day() - $4::int, knowledge_business_day() - $4::int)`,
				[id, version, status, age],
			);
		}
		await db.query("commit");
		return { id, source };
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}

async function claimState(id: string) {
	const {
		rows: [row],
	} = await db.query("select claim_state from doc_turn where claim_id = $1", [
		id,
	]);
	return row?.claim_state;
}

async function claimQueuedTurn() {
	await db.query(
		`
		with chat as (insert into doc_conversation (owner_user_id) values ($1) returning id)
		insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key,
			request_hash, question, state, created_at)
		select id, $1, 1, gen_random_uuid(), 'example', 'Sample', 'queued', now() - interval '3 minutes' from chat
	`,
		[owner],
	);
	const result = await docLinkOwnerTransaction(connectionString, owner, (tx) =>
		claimDocWork(tx, owner, "backup"),
	);
	assert.equal(result?.kind, "turn");
	return result.claim_id;
}

test("Doc tracks independent read pools across HTTP calls without artificial caps", async () => {
	const { credential } = await issue(owner);
	const newClaim = await claimQueuedTurn();
	assert.equal((await claimState(newClaim)).knowledge_reads, 0);
	const id = await claim(owner);
	assert.equal((await claimState(id)).knowledge_reads, undefined);
	const request = send(credential, id);
	for (let read = 0; read < 18; read++) {
		assert.ok(
			Array.isArray(await tool(request, "find", { query: deal, kind: "deal" })),
		);
	}
	assert.deepEqual(await tool(request, "search_knowledge", { topic }), {
		cards: [],
		active_concepts: [],
		total_matches: 0,
		truncated: false,
	});
	assert.equal((await claimState(id)).knowledge_reads, 1);
	await tool(request, "read_playbook", { topic });
	await tool(request, "read_guidance", { topic });
	await tool(request, "read_knowledge_items", { item_ids: [randomUUID()] });
	assert.deepEqual(await tool(request, "search_knowledge", { topic }), {
		cards: [],
		active_concepts: [],
		total_matches: 0,
		truncated: false,
	});
	assert.partialDeepStrictEqual(await claimState(id), {
		reads: 18,
		knowledge_reads: 5,
	});
	const reverse = send(credential, newClaim);
	for (let read = 0; read < 5; read++)
		await tool(reverse, "search_knowledge", { topic });
	for (let read = 0; read < 18; read++) {
		assert.ok(
			Array.isArray(await tool(reverse, "find", { query: deal, kind: "deal" })),
		);
	}
	assert.partialDeepStrictEqual(await claimState(newClaim), {
		reads: 18,
		knowledge_reads: 5,
	});
});

test("Doc search applies all four tiers and returns uncitable compact cards", async () => {
	await seedLender();
	const superseded = await revision({ age: 12 });
	const override = await revision({ kind: "rule_of_thumb", age: 300 });
	const scoped = await revision({
		phase: "pending",
		concept: "cash_deal_cya",
		age: 6,
	});
	const winner = await revision({ age: 1, supersedes: superseded.id });
	const peer = await revision({ age: 2 });
	const distinct = await revision({ kind: "procedure", age: 3 });
	const stale = await revision({ age: 400 });
	const lender = await revision({ kind: "lender_term", age: 100 });
	const lesson = await revision({ kind: "lesson", age: 3 });
	await revision({ kind: "lesson", age: 4 });
	await revision({ kind: "lesson", age: 5 });
	await revision({ kind: "lesson", status: "draft" });
	await approveOnSharedMail(db, foreignMail, () =>
		revision({ activity: foreignMail }),
	);
	await db.query(`
		begin;
		select set_config('engine.user_id', '${owner}', true);
		insert into deal_kind (slug, label) values ('purchase', 'Purchase') on conflict do nothing;
		update deal set kind = 'purchase' where id = '${deal}';
		insert into playbook_override (todo_key, client_party_id, item_id, version, amount, reason)
		values ('requirements', '${client}', '${override.id}', 1, 140, 'Example exception');
		commit;
	`);
	const { credential } = await issue(owner);
	const id = await claim(owner, { kind: "deal", id: deal });
	const request = send(credential, id);
	const result = await tool(request, "search_knowledge", {
		topic,
		query: "allowance",
		deal_id: deal,
	});
	assert.equal(result.total_matches, 10);
	assert.equal(result.truncated, true);
	assert.deepEqual(
		result.active_concepts.map(
			({ concept, matched_by }: { concept: string; matched_by: string }) => [
				concept,
				matched_by,
			],
		),
		[["cash_deal_cya", "structural"]],
	);
	assert.deepEqual(
		result.cards.map(
			({
				item_id,
				precedence_tier,
			}: {
				item_id: string;
				precedence_tier: string;
			}) => [item_id, precedence_tier],
		),
		[
			[override.id, "partner_override"],
			[scoped.id, "current_carr_standard"],
			[winner.id, "current_carr_standard"],
			[peer.id, "current_carr_standard"],
			[distinct.id, "current_carr_standard"],
			[lender.id, "dated_snapshot"],
			[stale.id, "dated_snapshot"],
			[lesson.id, "historical_lesson"],
		],
	);
	const winnerCard = result.cards[2];
	assert.partialDeepStrictEqual(winnerCard, {
		version: 1,
		headings: ["Review terms", "Verify dates"],
		recency_winner: true,
		newer_peer: null,
		evidence_label: "approved_knowledge",
	});
	assert.match(winnerCard.snippet, /Check the signed letter/);
	assert.equal(Object.hasOwn(winnerCard, "notes"), false);
	assert.partialDeepStrictEqual(result.cards[3], {
		recency_winner: false,
		newer_peer: {
			item_id: winner.id,
			version: 1,
			title: "Example Allowance",
			effective_on: winnerCard.effective_on,
		},
	});
	assert.partialDeepStrictEqual(result.cards[7], {
		evidence_label: "historical_lesson",
		recency_winner: false,
		newer_peer: null,
	});
	assert.partialDeepStrictEqual(await claimState(id), {
		reads: 0,
		knowledge_reads: 1,
	});
	assert.deepEqual((await claimState(id)).sources, {});
	const unread = `knowledge:${winner.id}:1`;
	assert.deepEqual(
		JSON.parse(
			String(
				await validateAnswer(
					request,
					{
						kind: "answer",
						text: "Example allowance.",
						sources: [unread],
					},
					true,
				),
			),
		),
		{ status: 422, error: "unread_knowledge_citation", missing_keys: [unread] },
	);
	assert.deepEqual(
		await tool(request, "search_knowledge", {
			topic,
			deal_id: deal,
			phase: "legal",
		}),
		{ status: "unavailable" },
	);
	const current = await tool(request, "search_knowledge", {
		topic,
		include_lessons: false,
	});
	assert.equal(current.total_matches, 6);
	assert.ok(
		current.cards.every((card: { kind: string }) => card.kind !== "lesson"),
	);
	const loaded = await tool(request, "read_knowledge_items", {
		item_ids: [winner.id, override.id],
		deal_id: deal,
	});
	assert.deepEqual(loaded.items[0].supersedes, [superseded.id]);
	assert.partialDeepStrictEqual(loaded.items[1].overrides[0], {
		amount: "140",
		evidence_label: "partner_override",
		target: "client",
	});
});

test("Doc search expands synonyms, keeps scope selectors together, and matches note text", async () => {
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into knowledge_concept (slug, label, definition, kind)
		values ('buildout_review', 'Buildout review', 'Example concept', 'term');
		insert into knowledge_concept_synonym (concept, alias)
		values ('buildout_review', 'construction allowance'), ('buildout_review', 'ti');
		commit;
	`);
	const both = await revision({
		title: "Example scoped review",
		concept: "buildout_review",
		phase: "pending",
	});
	const concept = await revision({
		title: "Example scoped advice",
		concept: "buildout_review",
	});
	const fullText = await revision({
		title: "Example timing",
		text: "## Process\nVerify insurance before occupancy.",
	});
	const { credential } = await issue(owner);
	const request = send(credential, await claim(owner));
	const forQuery = async (query: string, phase?: string) =>
		(
			await tool(request, "search_knowledge", {
				query,
				topic,
				...(phase && { phase }),
			})
		).cards.map(({ item_id }: { item_id: string }) => item_id);
	assert.deepEqual(await forQuery("Review (TI) terms", "pending"), [
		both.id,
		concept.id,
	]);
	assert.deepEqual(await forQuery("constructon allowanc"), [concept.id]);
	assert.deepEqual(await forQuery("anticipated"), []);
	assert.deepEqual(await forQuery("insurance"), [fullText.id]);
});

test("Doc loads exact citable revisions, pins reference lessons, and keeps share links", async () => {
	await seedLender();
	const lender = await revision({ kind: "lender_term" });
	const stale = await revision({ age: 400 });
	const lesson = await revision({ kind: "lesson", age: 12 });
	const reference = await revision({
		id: lesson.id,
		version: 2,
		kind: "lesson",
		age: 9,
	});
	await revision({
		id: lesson.id,
		version: 3,
		kind: "lesson",
		status: "draft",
	});
	const noAccess = await approveOnSharedMail(db, foreignMail, () =>
		revision({ activity: foreignMail }),
	);
	const privateItem = await revision({ privateTo: other });
	const superseded = await revision({ kind: "playbook" });
	const livePlaybook = await revision({
		kind: "playbook",
		supersedes: superseded.id,
	});
	const expired = await revision({
		kind: "lender_term",
		age: 10,
		expiresIn: -1,
	});
	const retired = await revision({ age: 10 });
	await revision({ id: retired.id, version: 2, status: "retired" });
	const { credential } = await issue(owner);
	const id = await claimQueuedTurn();
	const request = send(credential, id);
	const full = (item_ids: string[], error = false) =>
		tool(request, "read_knowledge_items", { item_ids }, error);
	await full([], true);
	await full([lesson.id, lender.id, noAccess.id, randomUUID()], true);
	await full([lesson.id, lesson.id.toUpperCase()], true);
	assert.deepEqual(
		await tool(request, "read_knowledge_items", {
			item_ids: [lesson.id],
			deal_id: deal,
		}),
		{ status: "unavailable" },
	);
	const { items, unavailable_ids } = await full([
		lender.id,
		stale.id,
		lesson.id.toUpperCase(),
	]);
	assert.deepEqual(unavailable_ids, []);
	assert.deepEqual(
		items.map(({ item_id }: { item_id: string }) => item_id),
		[lender.id, stale.id, lesson.id],
	);
	assert.partialDeepStrictEqual(items[0], {
		item_id: lender.id,
		version: 1,
		notes,
		amount: "250000",
		unit: "usd",
		evidence_label: "dated_lender_snapshot",
		snapshot_date: lender.source.observed_on,
		sources: [{ id: lender.source.id }],
	});
	assert.partialDeepStrictEqual(items[1], {
		evidence_label: "stale_approved_knowledge",
		snapshot_date: items[1].last_checked_on,
	});
	assert.partialDeepStrictEqual(items[2], {
		item_id: lesson.id,
		version: 2,
		evidence_label: "historical_lesson",
		snapshot_date: reference.source.observed_on,
		freshness: null,
	});
	const hiddenIds = [privateItem.id, superseded.id, noAccess.id];
	assert.deepEqual(await full(hiddenIds), {
		items: [],
		unavailable_ids: hiddenIds,
	});
	const unavailableIds = [expired.id, retired.id, randomUUID()];
	assert.deepEqual(await full(unavailableIds), {
		items: [],
		unavailable_ids: unavailableIds,
	});
	const lenderKey = `knowledge:${lender.id}:1`;
	const lessonSource = `knowledge_source:${reference.source.id}`;
	const state = await claimState(id);
	assert.partialDeepStrictEqual(state, {
		reads: 0,
		knowledge_reads: 4,
		sources: {
			[lenderKey]: {
				evidence_label: "dated_lender_snapshot",
				snapshot_date: lender.source.observed_on,
			},
			[lessonSource]: { parent_knowledge_key: `knowledge:${lesson.id}:2` },
		},
		numeric_facts: { [lenderKey]: [{ value: 250000, unit: "usd" }] },
	});
	const answer = await validateAnswer(request, {
		kind: "answer",
		text: `The example lender snapshot from ${lender.source.observed_on} and a historical source. Verify current terms with the lender.`,
		sources: [lenderKey, lessonSource],
	});
	const href = `/api/engine/knowledge/${lender.id}/1`;
	assert.deepEqual(answer.sources[0], {
		ref: { kind: "knowledge", id: lender.id },
		version: 1,
		label: "Example Allowance",
		href,
	});
	assert.ok(answer.sources[1]);
	assert.equal(Object.hasOwn(answer.sources[1], "parent_knowledge_key"), false);
	const turn = await saveAnswer(credential, id, answer);
	const { rows: pinned } = await db.query(
		"select item_id, version from doc_knowledge_revision where turn_id = $1",
		[turn],
	);
	assert.deepEqual(
		pinned.find(({ item_id }) => item_id === lesson.id),
		{ item_id: lesson.id, version: 2 },
	);
	assert.deepEqual(
		pinned.find(({ item_id }) => item_id === lender.id),
		{ item_id: lender.id, version: 1 },
	);
	const {
		rows: [saved],
	} = await db.query("select * from doc_turn where id = $1", [turn]);
	const shared = prepareDocShareTurn(saved);
	assert.ok(
		shared.evidence?.some(
			(evidence) =>
				evidence.kind === "knowledge" &&
				evidence.id === lender.id &&
				"version" in evidence &&
				evidence.version === 1,
		),
	);
	const {
		rows: [visible],
	} = await db.query("select doc_share_visible_turns($1, $2) as turns", [
		JSON.stringify([shared]),
		other,
	]);
	assert.equal(visible?.turns[0]?.view.answer.sources[0].href, href);
	const legacy = send(credential, await claim(owner));
	const { playbooks } = await tool(legacy, "read_playbook", { topic });
	assert.equal(playbooks[0].playbook.item_id, livePlaybook.id);
});

async function financingOf(request: ReturnType<typeof send>) {
	const result = await tool(request, "read_guidance", {
		topic: "financing",
		deal_id: deal,
	});
	return { result, text: JSON.stringify(result) };
}

test("Doc never quotes a dated or expired lender program and asks for a reconfirmation", async () => {
	await seedLender();
	const dated = await revision({
		kind: "lender_term",
		age: 100,
		topicSlug: "financing",
	});
	const expired = await revision({
		kind: "lender_term",
		age: 10,
		expiresIn: -1,
		topicSlug: "financing",
	});
	const { credential } = await issue(owner);
	const request = send(
		credential,
		await claim(owner, { kind: "deal", id: deal }),
	);
	const { items, unavailable_ids } = await tool(
		request,
		"read_knowledge_items",
		{ item_ids: [dated.id, expired.id] },
	);
	assert.deepEqual(unavailable_ids, [expired.id]);
	assert.partialDeepStrictEqual(items[0], {
		item_id: dated.id,
		amount: null,
		notes: null,
		reconfirm:
			"Dated lender terms. Do not quote any figure as current. Ask the lender to reconfirm them.",
	});
	const { result, text } = await financingOf(request);
	assert.equal(result.financing.lenders[0].programs[0].terms.length, 0);
	assert.match(
		result.financing.lenders[0].programs[0].reconfirm,
		/Ask Example Lender to reconfirm Example Program/,
	);
	assert.equal(text.includes("250000"), false);
});

test("Doc asks to verify financing when no lender matches and never assumes cash", async () => {
	const { credential } = await issue(owner);
	const request = send(
		credential,
		await claim(owner, { kind: "deal", id: deal }),
	);
	const { result } = await financingOf(request);
	assert.partialDeepStrictEqual(result.financing, {
		status: "verify_financing",
		prompts: [
			"No lender is matched to this deal. Verify how the client will finance the purchase. Do not assume an all-cash purchase.",
		],
		lenders: [],
		pfs_request: {
			template_key: "financials",
			channel: "secure_exchange",
			review: "partner",
		},
	});
});

async function financingFor(name: string) {
	const { credential } = await issue(owner);
	const request = send(
		credential,
		await claim(owner, { kind: "deal", id: deal }),
	);
	const { result } = await financingOf(request);
	assert.ok(result.financing, name);
	return result.financing;
}

async function attachLender() {
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${vendor}', 'vendor');
		commit;
	`);
}

test("Doc still asks to verify financing while no lender is on the deal", async () => {
	await seedLender();
	const listed = await financingFor("listed");
	assert.equal(listed.status, "verify_financing");
	assert.deepEqual(
		listed.lenders.map(({ name }: { name: string }) => name),
		["Example Lender"],
	);
	assert.match(listed.prompts[0], /Do not assume an all-cash purchase/);
	await attachLender();
	const attached = await financingFor("attached");
	assert.equal(attached.status, "lenders_matched");
	assert.equal(JSON.stringify(attached.prompts).includes("all-cash"), false);
});

test("Doc leaves out a lender the partners ruled avoid or parked unless it is on the deal", async () => {
	await seedLender();
	for (const disposition of ["avoid", "parked"]) {
		await db.query(`
			begin;
			set local engine.job = 'old_system';
			update party_role set disposition = '${disposition}', disposition_reason = 'Example ruling'
			where party_id = '${vendor}' and role = 'vendor';
			commit;
		`);
		assert.deepEqual(
			(await financingFor(disposition)).lenders,
			[],
			disposition,
		);
	}
	await attachLender();
	assert.deepEqual(
		(await financingFor("on the deal")).lenders.map(
			({ name }: { name: string }) => name,
		),
		["Example Lender"],
	);
});

test("Doc keeps another client's lender terms and name out of financing", async () => {
	await seedLender();
	const rival = randomUUID();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name, how_found) values ('${rival}', 'company', 'Example Rival Clinic', 'referral');
		insert into party_role (party_id, role) values ('${rival}', 'client');
		commit;
	`);
	const private_term = await revision({
		kind: "lender_term",
		topicSlug: "financing",
		clientScope: rival,
	});
	const { credential } = await issue(owner);
	const request = send(
		credential,
		await claim(owner, { kind: "deal", id: deal }),
	);
	const { result, text } = await financingOf(request);
	assert.deepEqual(result.financing.lenders[0].programs[0].terms, []);
	for (const leaked of [
		private_term.id,
		"250000",
		"Example Rival Clinic",
		rival,
	])
		assert.equal(text.includes(leaked), false, leaked);
});

test("Doc matches lenders to the client's vertical and lists only confirmed introductions", async () => {
	await seedLender();
	const {
		rows: [first, second],
	} = await db.query<{ label: string }>(
		"select label from practice_type order by slug limit 2",
	);
	assert.ok(first && second);
	const mismatch = randomUUID();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into client_vertical (party_id, vertical) values ('${client}', '${first.label}');
		insert into vendor_vertical (party_id, vertical) values ('${vendor}', '${first.label}');
		insert into party (id, kind, name, how_found) values ('${mismatch}', 'company', 'Example Mismatch Bank', 'referral');
		insert into party_role (party_id, role) values ('${mismatch}', 'vendor');
		insert into vendor_loan_program (party_id, loan_program) values ('${mismatch}', 'Other Program');
		insert into vendor_vertical (party_id, vertical) values ('${mismatch}', '${second.label}');
		insert into introduction (vendor_id, made_by, introduced_party_id, introduced_on, deal_id)
		values ('${vendor}', 'vendor', '${client}', current_date, '${deal}');
		commit;
		begin;
		set local session_replication_role = replica;
		insert into introduction (vendor_id, made_by, introduced_party_id, introduced_on, deal_id, confirmed, source_job_id, changed_at, changed_by_job)
		values ('${mismatch}', 'vendor', '${client}', current_date, '${deal}', false, '${randomUUID()}', now(), 'mail_capture');
		commit;
	`);
	const current = await revision({
		kind: "lender_term",
		topicSlug: "financing",
	});
	const { credential } = await issue(owner);
	const request = send(
		credential,
		await claim(owner, { kind: "deal", id: deal }),
	);
	const { result } = await financingOf(request);
	assert.deepEqual(
		result.financing.lenders.map(({ name }: { name: string }) => name),
		["Example Lender"],
	);
	assert.partialDeepStrictEqual(result.financing.lenders[0].programs, [
		{
			loan_program: "Example Program",
			reconfirm: null,
			terms: [
				{
					item_id: current.id,
					amount: "250000",
					evidence: { source: `knowledge:${current.id}:1` },
				},
			],
		},
	]);
	assert.deepEqual(result.financing.lenders[0].fit, {
		vertical: "match",
		geography: "unknown",
		size: "unknown",
	});
	assert.deepEqual(result.financing.introductions, [
		{ vendor_id: vendor, name: "Example Lender" },
	]);
});

test("readDocStandingGuidance loads up to 25 doc_behavior rules without evicting older ones", async () => {
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into knowledge_topic (slug, label) values ('doc_behavior', 'Doc behavior') on conflict (slug) do nothing;
		commit;
	`);
	for (let index = 1; index <= 26; index++) {
		await revision({
			kind: "procedure",
			title: `Synthetic rule ${String(index).padStart(2, "0")}`,
			text: `Synthetic standing guidance body ${index}.`,
			topicSlug: "doc_behavior",
		});
	}
	const loaded = await docLinkOwnerTransaction(
		connectionString,
		owner,
		readDocStandingGuidance,
	);
	assert.equal(loaded.length, 25);
});

test("seed-doc-house-writing-rules.sql idempotently seeds all 20 owner-approved house writing rules", async () => {
	const seedSql = await readSchema("seed-doc-house-writing-rules.sql");
	await db.query(seedSql);
	await db.query(seedSql);

	const {
		rows: [counts],
	} = await db.query<{
		items: number;
		approved: number;
		scoped: number;
		sourced: number;
	}>(`
		select
			count(distinct i.id)::integer as items,
			count(*) filter (where r.status = 'approved' and r.last_checked_on is not null and r.approved_at is not null)::integer as approved,
			count(*) filter (where exists (select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version)))::integer as scoped,
			count(*) filter (where exists (select from knowledge_source src where (src.item_id, src.version) = (r.item_id, r.version)))::integer as sourced
		from knowledge_item i
		join knowledge_revision r on r.item_id = i.id
		join knowledge_revision_topic t on (t.item_id, t.version) = (r.item_id, r.version) and t.topic = 'doc_behavior'
		where i.kind = 'procedure' and i.private_to_user_id is null
			and r.import_key like 'doc_house_writing_rule:%'
	`);
	assert.deepEqual(counts, {
		items: 20,
		approved: 20,
		scoped: 0,
		sourced: 20,
	});

	for (const partner of [owner, other]) {
		const loaded = await docLinkOwnerTransaction(
			connectionString,
			partner,
			readDocStandingGuidance,
		);
		assert.equal(loaded.length, 20);
		assert.equal(loaded[0]?.title, "Greeting");
		assert.equal(loaded[19]?.title, "Use ETL");
		assert.equal(
			loaded.some((row) => row.title.startsWith("House writing rule ")),
			false,
		);
		assert.equal(
			loaded[3]?.notes,
			'Never type a signature block or "Best regards" with a full name, because Outlook adds it. Just end with "Thanks,".',
		);
		assert.equal(
			loaded[6]?.notes,
			"We are agents at CARR who specialize in representing healthcare practices (and occasionally non-healthcare clients), always as tenants and buyers, never landlords. Never call us a brokerage of our own, and never mention Doc, A.I. or software in an email.",
		);
		assert.equal(
			loaded[15]?.notes,
			"Write each cold outreach follow-up fresh for that practice. Send the first no sooner than 14 days after the first email, then follow up roughly every 30 days for at least 4 months. Stop at once if they ask for no more emails.",
		);
	}

	for (let index = 1; index <= 5; index++) {
		await revision({
			kind: "procedure",
			title: `Extra standing rule ${index}`,
			text: `Extra guidance ${index}.`,
			topicSlug: "doc_behavior",
		});
	}
	const withHeadroom = await docLinkOwnerTransaction(
		connectionString,
		owner,
		readDocStandingGuidance,
	);
	assert.equal(withHeadroom.length, 25);
	assert.equal(
		withHeadroom.filter((row) => !row.title.startsWith("Extra standing rule "))
			.length,
		20,
	);
});
