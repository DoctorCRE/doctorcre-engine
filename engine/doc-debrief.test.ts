import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, type TestContext, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Hono } from "hono";
import { sql } from "kysely";
import pg from "pg";
import {
	A1,
	type ConfirmDebrief,
	type DebriefResult,
} from "../shared/doc-debrief.ts";
import { dealTours } from "./deals/tours.ts";
import { confirmDocSave } from "./doc-confirmation.ts";
import type { PrepareDealEmail } from "./doc-deal-contract.ts";
import {
	debriefDraft,
	debriefUndo,
	groundDebrief,
	readDebriefReview,
	reviewDebriefLines,
	validateDebriefSource,
} from "./doc-debrief.ts";
import { saveDocEmailResult } from "./doc-email.ts";
import { claimGuidance } from "./doc-task-guidance.ts";
import { registerDocTools, validateDocAnswer } from "./doc-tools.ts";
import { livePublishContext } from "./live/publish.ts";
import type { LiveChannelBinding } from "./live/session.ts";
import { nextTransaction } from "./next-connection.ts";
import type { NextSaveEnv } from "./next-door.ts";
import { stampNextSave } from "./next-save.ts";
import { sortedHash } from "./save.ts";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, writerUrl, readerUrl, save, request } = doorTest();
const [owner, other, deal, propertyA, propertyB, brokerA, brokerB] = [
	randomUUID(),
	randomUUID(),
	randomUUID(),
	randomUUID(),
	randomUUID(),
	randomUUID(),
	randomUUID(),
];
const context = { kind: "deal", id: deal, debrief: true };
const actor = { user: "joe" };

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party(id,kind,name) values
			('${owner}','person','Alex Example'), ('${other}','person','Blair Example'),
			('${brokerA}','person','Broker A'), ('${brokerB}','person','Broker B');
		insert into app_user(id,slug,is_account_partner) values ('${owner}','joe',true), ('${other}','dell',true);
		insert into role(slug,label) values ('listing_agent','Listing agent') on conflict do nothing;
		insert into deal(id,name,owner_user_id) values ('${deal}','Example Deal','${owner}');
		insert into property(id,address) values ('${propertyA}','1 Example Way'), ('${propertyB}','2 Example Way');
		insert into deal_property(deal_id,property_id) values ('${deal}','${propertyA}'), ('${deal}','${propertyB}');
		insert into deal_party(deal_id,party_id,role) values ('${deal}','${brokerA}','listing_agent'), ('${deal}','${brokerB}','listing_agent');
		insert into party_email(party_id,address,label) values
			('${brokerA}','first@example.test','work'), ('${brokerB}','second@example.test','work');
		insert into building_ownership(property_id,party_id,kind,source) values
			('${propertyA}','${brokerA}','listing_agent','Example'), ('${propertyB}','${brokerB}','listing_agent','Example');
		insert into document_kind(slug,label) values ('signed_representation_agreement','Signed representation agreement') on conflict do nothing;
		insert into document(deal_id,name,r2_bucket,r2_key,content_type,sha256,bytes,kind)
			values ('${deal}','Signed example.pdf','deal_documents','example/signed','application/pdf',repeat('a',64),10,'signed_representation_agreement');
		commit;`);
});
after(cleanup);

test("removing and restoring a stop removes and restores its broker line", () => {
	assert.ok(A1.lines.tour);
	const reduced = reviewDebriefLines(A1.lines, {
		...A1.lines,
		tour: { ...A1.lines.tour, stops: A1.lines.tour.stops.slice(0, 1) },
	});
	assert.deepEqual(
		reduced.brokers.map(({ line_id }) => line_id),
		["early"],
	);
	assert.deepEqual(reviewDebriefLines(A1.lines, A1.lines), A1.lines);
});

const app = new Hono<NextSaveEnv>();
app.use("*", async (c, next) => {
	c.set("stamp", { user: c.req.header("test-actor") ?? actor.user });
	await next();
});
app.post("/turns/:id/confirmation", confirmDocSave);
app.post("/turns/:id/debrief/undo", debriefUndo);
app.route("/", dealTours);

const preparedLines: string[] = [];
const prepare: PrepareDealEmail = async (tx, source, audience, fields) => {
	assert.equal(source.kind, "debrief");
	assert.equal(audience, "broker");
	const { recipient, subject, body } = fields;
	const id = randomUUID();
	const draft = { kind: "doc_email", turn_id: id, version: 1 } as const;
	assert.deepEqual(await validateDebriefSource(tx, source, draft, "edit"), {
		kind: "current",
		recipient,
		audience: "broker",
	});
	preparedLines.push(source.line_id);
	const proposal = {
		kind: "new_email",
		target: {
			ref: { kind: "deal", id: source.deal_id },
			label: "Example Deal",
			href: `/deals?deal=${source.deal_id}`,
		},
		recipients: [recipient],
		subject,
		body,
	};
	const answer = {
		kind: "answer",
		text: "Review the visit message.",
		proposal,
	};
	await sql`insert into doc_conversation(id,owner_user_id) values (${id},${source.owner_user_id})`.execute(
		tx,
	);
	await sql`insert into doc_turn(id,owner_user_id,conversation_id,position,idempotency_key,request_hash,question,state,answer,answered_by)
		values (${id},${source.owner_user_id},${id},1,${randomUUID()},'example','Review the visit message','answered',${JSON.stringify(answer)}::jsonb,null)`.execute(
		tx,
	);
	await saveDocEmailResult(tx, { id, conversation_id: id }, proposal);
	return { kind: "prepared", conversation_id: id, draft };
};
app.post("/turns/:id/debrief/:line/draft", debriefDraft(prepare));

async function post(
	path: string,
	body: object,
	user = actor.user,
	url = writerUrl,
) {
	return app.request(
		path,
		{
			method: "POST",
			headers: { "content-type": "application/json", "test-actor": user },
			body: JSON.stringify(body),
		},
		{ DATABASE_WRITER: { connectionString: url } },
	);
}

let day = 18;
const nextDay = () =>
	new Date(Date.UTC(2026, 11, day++)).toISOString().slice(0, 10);
async function fixture(
	plan: { id: string; revision: number } | null = null,
	date = nextDay(),
) {
	assert.ok(A1.lines.tour && A1.lines.ask);
	const lines = {
		...A1.lines,
		ask: { ...A1.lines.ask, recipient_id: other },
		tour: {
			...A1.lines.tour,
			day: date,
			plan: plan && { id: plan.id, revision: plan.revision },
			stops: A1.lines.tour.stops.map((stop, i) => ({
				...stop,
				property_id: i === 0 ? propertyA : propertyB,
			})),
		},
		brokers: A1.lines.brokers.map((line, i) => ({
			...line,
			recipient_party_id: i === 0 ? brokerA : brokerB,
		})),
	};
	const target = {
		ref: { kind: "deal" as const, id: deal },
		label: "Example Deal",
	};
	const id = randomUUID();
	const proposal = await nextTransaction(writerUrl, "save", async (tx) => {
		await stampNextSave(tx, actor);
		const guidance = await claimGuidance(tx, context);
		const proposal = await groundDebrief(
			tx,
			owner,
			target,
			lines,
			guidance.digest,
		);
		await sql`insert into doc_conversation(id,owner_user_id) values (${id},${owner})`.execute(
			tx,
		);
		const answer = {
			kind: "answer",
			text: "Please review the debrief.",
			sources: [target],
			proposal,
			guidance_digest: guidance.digest,
		};
		await sql`insert into doc_turn(id,owner_user_id,conversation_id,position,idempotency_key,request_hash,question,state,context,answer)
			values (${id},${owner},${id},1,${randomUUID()},'example','Review these visits','answered',${JSON.stringify(context)}::jsonb,${JSON.stringify(answer)}::jsonb)`.execute(
			tx,
		);
		return proposal;
	});
	const request: ConfirmDebrief = {
		idempotency_key: randomUUID(),
		edits: {
			kind: "debrief",
			proposal_hash: sortedHash(proposal),
			sources: proposal.sources,
			lines: proposal.lines,
		},
	};
	return { id, path: `/turns/${id}/confirmation`, request, proposal };
}
async function confirmed(turn: Awaited<ReturnType<typeof fixture>>) {
	const response = await post(turn.path, turn.request);
	const body = await response.json<{ result: DebriefResult }>();
	assert.equal(response.status, 200, JSON.stringify(body));
	assert.equal(body.result.kind, "debrief");
	return body.result;
}

test("one receipt replays the reviewed effects and stays available after Undo", async () => {
	const turn = await fixture();
	const result = await confirmed(turn);
	assert.deepEqual(await (await post(turn.path, turn.request)).json(), {
		replayed: true,
		result,
	});
	assert.equal((await post(turn.path, turn.request, "dell")).status, 404);
	assert.equal(
		(
			await post(turn.path, {
				...turn.request,
				edits: {
					...turn.request.edits,
					lines: { ...turn.request.edits.lines, ask: null },
				},
			})
		).status,
		409,
	);
	assert.equal(
		(
			await post(`/turns/${turn.id}/debrief/undo`, {
				idempotency_key: randomUUID(),
				confirmation_id: result.confirmation_id,
				result,
			})
		).status,
		200,
	);
	assert.deepEqual(await (await post(turn.path, turn.request)).json(), {
		replayed: true,
		result: { ...result, undone: true, draft_line_ids: [] },
	});
	assert.deepEqual(
		(await db.query("select id from activity where id=$1", [result.note_id]))
			.rows,
		[],
	);
	assert.equal(
		(
			await db.query(
				"select cancelled_at is not null as cancelled from tour_plan where id=$1",
				[result.tour_id],
			)
		).rows[0]?.cancelled,
		true,
	);
});

test("the capable selected-deal tool resolves and cites the whole debrief", async () => {
	const fixtureTurn = await fixture();
	const { proposal } = fixtureTurn;
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	const client = new Client({ name: "test", version: "1" });
	const server = new McpServer({ name: "Doc", version: "1" });
	const source = `deal:${deal}`;
	await nextTransaction(writerUrl, "save", async (tx) => {
		await stampNextSave(tx, actor);
		const state = {
			reads: 0,
			sources: {},
			guidance_digest: proposal.sources.guidance_digest,
		};
		registerDocTools(server, {
			readConnection: readerUrl,
			ownerDb: tx,
			partner: "joe",
			partnerId: owner,
			context,
			deal,
			draft: undefined,
			state,
			timeout: null,
		});
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		async function call(name: string, args: Record<string, unknown>) {
			const result = await client.callTool({ name, arguments: args });
			assert.ok(!result.isError, JSON.stringify(result.content));
			assert.ok(Array.isArray(result.content));
			const [content] = result.content;
			assert.equal(content?.type, "text");
			return JSON.parse(content.text) as unknown;
		}
		try {
			assert.ok(
				(await client.listTools()).tools.some(
					({ name }) => name === "read_debrief",
				),
			);
			await call("find", { kind: "deal", query: deal });
			await call("read", { source });
			assert.ok(proposal.lines.tour);
			await call("read_debrief", { day: proposal.lines.tour.day });
			const grounded = await call("propose_save", {
				kind: "debrief",
				source,
				...proposal.lines,
				tour: { ...proposal.lines.tour, plan: null },
				brokers: proposal.lines.brokers.map(
					({ recipient: _, ...line }) => line,
				),
			});
			assert.deepEqual(grounded, proposal);
			assert.partialDeepStrictEqual(
				validateDocAnswer(
					{
						kind: "answer",
						text: "Review the visits.",
						sources: [source],
						proposal: grounded,
					},
					state,
					undefined,
					false,
					context,
				),
				{ proposal },
			);
		} finally {
			await client.close();
			await server.close();
		}
	});
});

type Turn = Awaited<ReturnType<typeof fixture>>;
const toursPath = `/deals/${deal}/tours`;
const toUndo = (result: DebriefResult) => ({
	idempotency_key: randomUUID(),
	confirmation_id: result.confirmation_id,
	result,
});
const undoPath = (turn: Turn) => `/turns/${turn.id}/debrief/undo`;

async function createPlan(date: string) {
	const response = await post(toursPath, {
		idempotency_key: randomUUID(),
		planned_on: date,
		planned_start_time: "08:00",
		notes: "Original plan",
		stops: [{ property_id: propertyA, planned_start_time: "08:00" }],
	});
	const plan = await response.json<{ id: string; revision: number }>();
	assert.equal(response.status, 201, JSON.stringify(plan));
	return plan;
}

const tourState = async (id: string) =>
	(
		await db.query(
			`select revision, notes, cancelled_at is not null as cancelled, completed_activity_id,
		array(select property_id from tour_stop where tour_plan_id = t.id order by position) as properties
		from tour_plan t where id = $1`,
			[id],
		)
	).rows[0];

async function review(turn: Turn) {
	return nextTransaction(writerUrl, "save", async (tx) => {
		await stampNextSave(tx, actor);
		return readDebriefReview(tx, turn.id);
	});
}

test("a refusal on the last insert rolls back note, stops, ask, receipt and staged ping", async () => {
	const day = nextDay();
	const plan = await createPlan(day);
	const turn = await fixture(plan, day);
	const before = await tourState(plan.id);
	const effects = async () =>
		(
			await db.query(
				`select
		(select count(*) from doc_debrief_draft where debrief_id = $1)::int as lines,
		(select count(*) from save_receipt where idempotency_key = $2)::int as receipts,
		(select confirmation_key from doc_turn where id = $1) as confirmed,
		(select count(*) from partner_ask where deal_id = $3)::int as asks,
		(select count(*) from activity a join activity_about b on b.activity_id = a.id
			where b.deal_id = $3 and a.kind = 'note')::int as notes`,
				[turn.id, turn.request.idempotency_key, deal],
			)
		).rows[0];
	const priorEffects = await effects();
	const published: { notices: { topic: string; id: string }[] }[] = [];
	const LIVE_CHANNEL: LiveChannelBinding = {
		getByName: () => ({
			async fetch(request) {
				published.push(await request.json());
				return new Response(null, { status: 204 });
			},
		}),
	};
	await db.query(`create function refuse_late_debrief() returns trigger language plpgsql security definer set search_path = next, pg_temp as $$
		begin
			if new.line_id = 'late' then
				if not exists (select from doc_debrief_draft where debrief_id = new.debrief_id and line_id = 'early')
					or not exists (select from partner_ask where author_id = new.owner_user_id and target_kind = 'deal')
					or coalesce(current_setting('engine.partner_pings', true), '') = '' then
					raise exception 'test reached the last line before earlier effects';
				end if;
				raise check_violation using constraint = 'refused_last_line';
			end if;
			return new;
		end $$;
		create trigger refuse_late before insert on doc_debrief_draft
		for each row execute function refuse_late_debrief();`);
	try {
		const failed = await livePublishContext.run({ LIVE_CHANNEL }, () =>
			post(turn.path, turn.request),
		);
		assert.equal(failed.status, 422);
		assert.partialDeepStrictEqual(await failed.json(), {
			rule: "refused_last_line",
		});
		assert.deepEqual(await tourState(plan.id), before);
		assert.deepEqual(await effects(), priorEffects);
		assert.deepEqual(published, []);
	} finally {
		await db.query(
			"drop trigger refuse_late on doc_debrief_draft; drop function refuse_late_debrief()",
		);
	}
	const result = await livePublishContext.run({ LIVE_CHANNEL }, () =>
		confirmed(turn),
	);
	await livePublishContext.run({ LIVE_CHANNEL }, () => confirmed(turn));
	assert.deepEqual(
		published
			.flatMap(({ notices }) => notices)
			.filter(({ topic }) => topic === "partner_ping")
			.map(({ id }) => id),
		[result.ask_id],
	);
	assert.deepEqual(await tourState(plan.id), {
		revision: result.tour_revision,
		notes: null,
		cancelled: false,
		completed_activity_id: null,
		properties: [propertyA, propertyB],
	});
});

test("the recipient sees the reviewed heads-up and only the owner can open each broker draft", async () => {
	const turn = await fixture();
	const result = await confirmed(turn);
	assert.ok(result.ask_id && result.note_id);
	const response = await request(
		{ user: "dell" },
		`home/cards/partner_ask:${result.ask_id}`,
		{ method: "GET" },
		{ HOME_INBOX_READ_SCHEMA: "next" },
	);
	assert.equal(response.status, 200);
	const card = await response.json();
	assert.match(JSON.stringify(card), /Two visits planned for Friday/);
	assert.doesNotMatch(JSON.stringify(card), /can we visit|example\.test/i);
	const hidden = await nextTransaction(writerUrl, "job", async (tx) => {
		await stampNextSave(tx, { user: "dell" });
		return tx
			.selectFrom("doc_debrief_draft")
			.select("line_id")
			.where("debrief_id", "=", turn.id)
			.execute();
	});
	assert.deepEqual(hidden, []);
	assert.equal((await db.query("select from doc_email_draft")).rowCount, 0);
	const { lines } = await review(turn);
	assert.deepEqual(
		lines.map(({ stop_ids, recipient }) => [stop_ids, recipient]),
		[
			[["first"], "first@example.test"],
			[["second"], "second@example.test"],
		],
	);
	const drafts = [];
	for (const line of lines) {
		const url = `/turns/${turn.id}/debrief/${line.line_id}/draft`;
		const args = {
			idempotency_key: randomUUID(),
			confirmation_id: result.confirmation_id,
			line_hash: line.line_hash,
		};
		assert.equal((await post(url, args, "dell")).status, 404);
		assert.equal(
			(await post(url, { ...args, line_hash: "a".repeat(64) })).status,
			409,
		);
		const response = await post(url, args);
		const first = await response.json<{
			result: { draft: { turn_id: string }; conversation_id: string };
		}>();
		assert.equal(response.status, 200, JSON.stringify(first));
		assert.deepEqual(await (await post(url, args)).json(), {
			replayed: true,
			...first,
		});
		assert.deepEqual(
			await (
				await post(url, { ...args, idempotency_key: randomUUID() })
			).json(),
			first,
		);
		drafts.push(first.result);
	}
	assert.deepEqual(preparedLines, ["early", "late"]);
	assert.equal(
		new Set(drafts.map(({ conversation_id }) => conversation_id)).size,
		2,
	);
	assert.equal(new Set(drafts.map(({ draft }) => draft.turn_id)).size, 2);
	assert.deepEqual(
		(
			await db.query(
				"select recipients::text[] as recipients, subject from doc_email_draft order by recipients",
			)
		).rows,
		[
			{ recipients: ["first@example.test"], subject: "Friday visit" },
			{ recipients: ["second@example.test"], subject: "Friday visit" },
		],
	);
	assert.equal((await post(undoPath(turn), toUndo(result))).status, 409);
	assert.equal(
		(await db.query("select id from activity where id=$1", [result.note_id]))
			.rowCount,
		1,
	);
	assert.equal((await db.query("select from reply_draft_release")).rowCount, 0);
	assert.equal(
		(await db.query("select from portal_tour_revision")).rowCount,
		0,
	);
});

test("reordering and recipient substitution refuse the old reviewed lines", async () => {
	const turn = await fixture();
	const { edits } = turn.request;
	assert.ok(edits.lines.tour);
	const reversed = {
		...edits.lines.tour,
		stops: [...edits.lines.tour.stops].reverse(),
	};
	for (const lines of [
		{ ...edits.lines, tour: reversed },
		{
			...edits.lines,
			brokers: edits.lines.brokers.map((line) => ({
				...line,
				recipient: "new@example.test",
			})),
		},
	]) {
		const response = await post(turn.path, {
			...turn.request,
			edits: { ...edits, lines },
		});
		assert.ok([400, 409].includes(response.status));
	}
	assert.equal(
		(
			await db.query("select confirmation_key from doc_turn where id=$1", [
				turn.id,
			])
		).rows[0]?.confirmation_key,
		null,
	);
});

test("a changed broker address blocks Confirm and a previously confirmed draft", async () => {
	const pending = await fixture();
	const saved = await fixture();
	const result = await confirmed(saved);
	const line = (await review(saved)).lines.find(
		({ line_id }) => line_id === "early",
	);
	assert.ok(line);
	const email = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party_email(id,party_id,address,label,is_primary)
		values ('${email}','${brokerA}','moved@example.test','work',true); commit;`);
	try {
		assert.equal((await post(pending.path, pending.request)).status, 409);
		assert.equal(
			(
				await post(`/turns/${saved.id}/debrief/${line.line_id}/draft`, {
					idempotency_key: randomUUID(),
					confirmation_id: result.confirmation_id,
					line_hash: line.line_hash,
				})
			).status,
			409,
		);
	} finally {
		await db.query(
			`begin; set local engine.job = 'old_system'; delete from party_email where id = '${email}'; commit;`,
		);
	}
});

for (const action of ["reply", "make-step"] as const) {
	test(`Undo refuses after the recipient chooses ${action}`, async () => {
		const turn = await fixture();
		const result = await confirmed(turn);
		const [status, resolution] = await save(
			{ user: "dell" },
			`home/partner-asks/${result.ask_id}/${action}`,
			{
				idempotency_key: randomUUID(),
				target: { kind: "deal", id: deal },
				...(action === "reply"
					? { summary: "Reviewed." }
					: { what: "Verify the access time", due_on: "2030-01-01" }),
			},
		);
		assert.equal(status, 200, JSON.stringify(resolution));
		assert.equal((await post(undoPath(turn), toUndo(result))).status, 409);
		const retained = await db.query(
			"select reply_id, result_step_id from partner_ask where id=$1",
			[result.ask_id],
		);
		assert.ok(
			retained.rows[0]?.[action === "reply" ? "reply_id" : "result_step_id"],
		);
		assert.equal(
			(await db.query("select id from activity where id=$1", [result.note_id]))
				.rowCount,
			1,
		);
	});
}

test("Undo refuses dependencies added to the saved plan or note", async () => {
	for (const dependency of ["published itinerary", "an extra note link"]) {
		const turn = await fixture();
		const result = await confirmed(turn);
		if (dependency === "published itinerary")
			await db.query(
				"insert into portal_tour_revision(tour_plan_id,plan_revision,itinerary) values ($1,$2,'{\"stops\":[]}')",
				[result.tour_id, result.tour_revision],
			);
		else {
			await db.query("begin; set local engine.job = 'old_system'");
			try {
				await db.query(
					"insert into activity_about(activity_id,property_id) values ($1,$2)",
					[result.note_id, propertyA],
				);
			} finally {
				await db.query("commit");
			}
		}
		assert.equal(
			(await post(undoPath(turn), toUndo(result))).status,
			409,
			dependency,
		);
		assert.equal((await review(turn)).lines.length, 2);
	}
});

async function race(
	t: TestContext,
	planId: string,
	first: (url: string) => Promise<Response>,
	second: (url: string) => Promise<Response>,
) {
	const firstLocked = Promise.withResolvers<number>();
	const resume = Promise.withResolvers<void>();
	const secondStarted = Promise.withResolvers<number>();
	const firstUrl = new URL(writerUrl);
	const secondUrl = new URL(writerUrl);
	firstUrl.searchParams.set("application_name", "debrief-first");
	secondUrl.searchParams.set("application_name", "debrief-second");
	const actualQuery = pg.Client.prototype.query;
	const errors: string[] = [];
	let held = false;
	const instrument = t.mock.method(
		pg.Client.prototype,
		"query",
		function (
			this: pg.Client & {
				connectionParameters: { application_name: string };
				processID: number;
			},
			...args: unknown[]
		) {
			const statement = args[0];
			const first =
				this.connectionParameters.application_name === "debrief-first";
			const second =
				this.connectionParameters.application_name === "debrief-second";
			if (!first && !second) return Reflect.apply(actualQuery, this, args);
			const pid = this.processID;
			if (second) secondStarted.resolve(pid);
			const result = Reflect.apply(actualQuery, this, args);
			if (!(result instanceof Promise)) return result;
			return result.then(
				async (value) => {
					if (
						first &&
						!held &&
						typeof statement === "string" &&
						statement.includes('from "deal"') &&
						statement.endsWith("for update")
					) {
						held = true;
						firstLocked.resolve(pid);
						await resume.promise;
					}
					return value;
				},
				(error: unknown) => {
					if (error instanceof pg.DatabaseError && error.code)
						errors.push(error.code);
					throw error;
				},
			);
		},
	);
	const firstResponse = first(firstUrl.href);
	let secondResponse: Promise<Response> | undefined;
	try {
		const firstPid = await Promise.race([
			firstLocked.promise,
			firstResponse.then(() =>
				assert.fail("first request did not lock the deal"),
			),
		]);
		secondResponse = second(secondUrl.href);
		const secondPid = await secondStarted.promise;
		const deadline = Date.now() + 2500;
		let blocked = false;
		while (!blocked && Date.now() < deadline) {
			const { rows } = await db.query<{ blocked: boolean }>(
				"select $1 = any(pg_blocking_pids($2)) as blocked",
				[firstPid, secondPid],
			);
			blocked = rows[0]?.blocked === true;
		}
		assert.ok(blocked, "second request waits on the first transaction");
		await db.query("begin");
		try {
			assert.equal(
				(
					await db.query(
						"select id from tour_plan where id=$1 for update nowait",
						[planId],
					)
				).rowCount,
				1,
			);
		} finally {
			await db.query("rollback");
		}
	} finally {
		resume.resolve();
		await Promise.allSettled([firstResponse, secondResponse]);
		instrument.mock.restore();
	}
	assert.deepEqual(errors, []);
	assert.ok(secondResponse);
	return Promise.all([firstResponse, secondResponse]);
}

for (const action of ["Confirm", "Undo"] as const) {
	for (const first of [action, "Complete"] as const) {
		test(`${first} locking the deal first serializes ${action} against Complete`, {
			timeout: 8000,
		}, async (t) => {
			const day = nextDay();
			const plan = await createPlan(day);
			const turn = await fixture(plan, day);
			const confirmedResult = action === "Undo" ? await confirmed(turn) : null;
			const completeBody = {
				idempotency_key: randomUUID(),
				revision: confirmedResult?.tour_revision ?? plan.revision,
				happened_at: `${day}T17:00:00Z`,
				visited_stops: [{ property_id: propertyA }],
				party_ids: [brokerA],
			};
			const path = `${toursPath}/${plan.id}/complete`;
			const complete = (url: string) => post(path, completeBody, "dell", url);
			const command = confirmedResult
				? { path: undoPath(turn), body: toUndo(confirmedResult) }
				: { path: turn.path, body: turn.request };
			const debrief = (url: string) =>
				post(command.path, command.body, "joe", url);
			const [won, stale] =
				first === "Complete"
					? await race(t, plan.id, complete, debrief)
					: await race(t, plan.id, debrief, complete);
			assert.equal(won.status, 200, await won.clone().text());
			assert.equal(stale.status, 409, await stale.clone().text());
			const current = await tourState(plan.id);
			if (first === "Complete") {
				const meeting = await won.json<{ activity_id: string }>();
				assert.ok(meeting.activity_id);
				assert.equal(current.completed_activity_id, meeting.activity_id);
				assert.deepEqual(
					await (await post(path, completeBody, "dell")).json(),
					{ ...meeting, replayed: true },
				);
				assert.deepEqual(
					await (
						await post(
							path,
							{ ...completeBody, idempotency_key: randomUUID() },
							"dell",
						)
					).json(),
					meeting,
				);
				assert.equal(
					(
						await db.query(
							"select from activity_about where activity_id=$1 and party_id=$2",
							[meeting.activity_id, brokerA],
						)
					).rowCount,
					1,
				);
				assert.equal(
					(
						await db.query(
							"select from doc_debrief_draft where debrief_id=$1",
							[turn.id],
						)
					).rowCount,
					confirmedResult ? 2 : 0,
				);
				if (confirmedResult)
					assert.equal(
						(
							await db.query("select from activity where id=$1", [
								confirmedResult.note_id,
							])
						).rowCount,
						1,
					);
			} else {
				assert.equal(current.completed_activity_id, null);
				assert.deepEqual(
					current.properties,
					action === "Undo" ? [propertyA] : [propertyA, propertyB],
				);
				assert.equal(current.notes, action === "Undo" ? "Original plan" : null);
				assert.equal(
					(
						await db.query(
							"select from save_receipt where idempotency_key=$1",
							[completeBody.idempotency_key],
						)
					).rowCount,
					0,
				);
			}
		});
	}
}
