import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtempDisposable } from "node:fs/promises";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { URL } from "node:url";
import { Hono } from "hono";
import { type CompiledQuery, PostgresDriver, sql } from "kysely";
import pg from "pg";
import { z } from "zod";
import { prepareDocFileWrite } from "../scripts/doc-file-write.ts";
import { activityDoor } from "./activity/next-record.ts";
import { sweepDealAttentionAlerts } from "./deals/attention-alerts.ts";
import { openClientWebsite } from "./deals/client-website-access.ts";
import { readNextDealDetail } from "./deals/next-detail.ts";
import { dealParticipants } from "./deals/participants.ts";
import { docRoutes, recentDocTurns } from "./doc.ts";
import { dispatchDocBackup } from "./doc-backup.ts";
import {
	docLinkOwnerTransaction,
	issueDocLink,
	recordDocPoll,
} from "./doc-link.ts";
import {
	approveDocLinkFileWrite,
	claimDocLink,
	completeDocLink,
	progressDocLink,
} from "./doc-link-routes.ts";
import { docMcp } from "./doc-mcp.ts";
import { claimDocWork, finishDocJudgment, finishDocTurn } from "./doc-queue.ts";
import { findDocRecords } from "./doc-reads.ts";
import { homeInbox } from "./home-inbox.ts";
import { readNextLeadDetail } from "./leads/detail.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB as NextDB } from "./next-database.d.ts";
import { jobStamp, type NextSaveEnv, userStamp } from "./next-door.ts";
import { connect } from "./reader.ts";
import { replyDrafts, replyJobs } from "./reply-drafts.ts";
import { copyTest, readSchema } from "./test-copy.ts";
import {
	followUpBindings,
	openAiReply,
	quietDeal,
	quietEmail,
} from "./test-follow-up.ts";
import worker from "./worker.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const owner = randomUUID();
const other = randomUUID();
const nonPartner = randomUUID();
const question = {
	idempotency_key: randomUUID(),
	question: "What should I review?",
};
const refusal = {
	kind: "refusal" as const,
	text: "Doc cannot help with that.",
	sources: [],
	proposal: null,
};

before(async () => {
	await setup();
	await db.query(await readSchema("add-doc-preferences.sql"));
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example One'), ('${other}', 'person', 'Example Two'),
			('${nonPartner}', 'person', 'Example Three');
		insert into app_user (id, slug) values
			('${owner}', 'joe'), ('${other}', 'dell'), ('${nonPartner}', 'former_partner');
		insert into role (slug, label) values ('lead', 'Lead'), ('client', 'Client');
		insert into stage (role, slug, label) values ('lead', 'qualified', 'Qualified');
		insert into how_found (slug, label) values ('referral', 'Referral');
		commit;`);
});
afterEach(() =>
	db.query(`begin; set local engine.job = 'old_system';
		delete from reply_draft_release where doc_email_draft_id is not null; delete from doc_email_draft;
		delete from reply_draft where confirmed_doc_turn_id is not null or proposed_by_job in ('mail_capture', 'follow_up_draft');
		set constraints doc_conversation_forked_from_turn deferred;
		delete from doc_standing_job; delete from doc_skill_session; delete from doc_turn; delete from doc_conversation; truncate doc_link, doc_link_provider;
		delete from doc_judgment_job;
		commit;`),
);
after(cleanup);

type Chat = {
	id: string;
	title: string;
	last_message_at: string;
	state: "working" | "waiting_ok" | null;
};
type Turn = {
	id: string;
	question: string;
	has_question_files: boolean;
	idempotency_key: string;
	state: string;
	position: number;
	answer: unknown;
	answered_by: "claude" | "codex" | "mac" | "backup" | null;
	answered_model: {
		provider: string;
		model: string | null;
		effort: string | null;
	} | null;
	second_opinion_of: string | null;
	context: unknown;
	draft_review: unknown;
	waiting_reason: string | null;
	waiting_reason_code: string | null;
	waiting_provider: "claude" | "codex" | null;
	waiting_resets_at: string | null;
	failure_reason: string | null;
	backend: "claude" | "codex" | null;
	confirmation: unknown;
	progress: { text: string; step: string | null } | null;
	approval?: unknown;
	email_draft?: unknown;
};
type TourStop = {
	kind: string;
	text: string;
	sources: object[];
	ask_about_this: {
		kind: "deal";
		id: string;
		tour_turn_id: string;
		tour_stop: string;
	};
};
type SkillSession = {
	skill: string;
	title: string;
	record: { ref: { kind: string; id: string }; label: string; href: string };
	conversation_id: string | null;
	state: string;
	completed_at: string | null;
	tour?: {
		turn_id: string;
		saved_at: string;
		rewrite_suggested: boolean;
		stops: TourStop[];
	} | null;
};

type SharedChatView = {
	review_token: string;
	read_only: true;
	withheld_turn_count: number;
	turns: {
		id: string;
		question: string;
		answer: { kind: string; text: string; sources: object[]; proposal: null };
	}[];
};

type ShareBody<Path> = Path extends "/shares"
	? { shares: { share_id: string; created_at: string }[] }
	: Path extends `/conversations/${string}/shares`
		? {
				recipients: { id: string; name: string }[];
				shares: {
					share_id: string;
					recipient_user_id: string;
					created_at: string;
				}[];
				share_id: string;
			}
		: Path extends `/shares/${string}/continue`
			? { conversation_id: string }
			: Path extends `/shares/${string}/revoke`
				? { share_id: string; revoked_at: string }
				: Path extends
							| `/conversations/${string}/shares/preview`
							| `/shares/${string}`
					? SharedChatView
					: object;

type Body<Path> = {
	error?: string;
} & (Path extends `/conversations/${string}/turns/${string}/edit`
	? {
			conversation_id: string;
			turn: Turn;
			review_token?: string;
			pending_turns?: { id: string; question: string; state: string }[];
		}
	: Path extends "/turns" | `/turns/${string}/second-opinion`
		? { conversation_id: string; turn: Turn }
		: Path extends `/skill-sessions/${string}`
			? SkillSession
			: Path extends `/records?${string}`
				? { records: { ref: { kind: string; id: string }; label: string }[] }
				: Path extends `/conversations/${string}`
					? {
							conversation: Chat;
							turns: Turn[];
							forked_from: {
								conversation_id: string;
								turn_id: string;
								revised_turn_id: string;
							} | null;
						}
					: Path extends `/turns/${string}/confirmation`
						? {
								result: unknown;
								replayed?: true;
								next_step_id?: string;
								href?: string;
							}
						: Path extends "/grants"
							? { grants: unknown[] }
							: Path extends
										| `/approvals/${string}/decision`
										| `/grants/${string}/revoke`
										| `/turns/${string}/confirmation/${string}/undo`
								? { result: unknown; replayed?: true }
								: Path extends
											| `/turns/${string}/cancel`
											| `/turns/${string}/question`
									? { turn: Turn }
									: { conversations: Chat[]; next_before: string | null });

const docApi = docRoutes();
type DocApiEnv = typeof docApi extends Hono<infer Env> ? Env : never;
const docApp = new Hono<DocApiEnv & { Bindings: { partnerSlug: string } }>();
docApp.use("*", async (c, next) => {
	c.set("partner", { slug: c.env.partnerSlug, display: "Example Partner" });
	await next();
});
docApp.route("/", docApi);
docApp.route("/", homeInbox);
docApp.use("/reply-drafts/*", userStamp).route("/", replyDrafts);
docApp
	.use("/deals/*", userStamp)
	.route("/", dealParticipants)
	.route("/", openClientWebsite);

function docClientRequest(
	user = "joe",
	writer = connectionString,
	bindings: object = {},
) {
	return (path: string, body?: object, method = "POST") =>
		docApp.request(path, body && { method, body: JSON.stringify(body) }, {
			DATABASE_WRITER: { connectionString: writer },
			DATABASE: { connectionString },
			HOME_INBOX_READ_SCHEMA: "next",
			...bindings,
			partnerSlug: user,
		});
}
function client(
	user = "joe",
	writer = connectionString,
	bindings: object = {},
) {
	const request = docClientRequest(user, writer, bindings);
	return async <Path extends string>(
		path: Path,
		status: number | number[],
		body?: object,
	) => {
		const response = await request(path, body);
		const raw = await response.text();
		if (typeof status === "number") assert.equal(response.status, status, raw);
		else assert.ok(status.includes(response.status), raw);
		return JSON.parse(raw) as Body<Path> & ShareBody<Path>;
	};
}

const expire = (id: string) =>
	db.query("update doc_turn set claim_until = '-infinity' where id = $1", [id]);

const mac = new Hono<{
	Bindings: {
		DATABASE_WRITER: { connectionString: string };
		DATABASE?: { connectionString: string };
	};
}>()
	.post("/claim", claimDocLink)
	.post("/result", completeDocLink)
	.post("/progress", progressDocLink)
	.post("/file-write", approveDocLinkFileWrite)
	.post("/mcp", docMcp);

const issue = async (user: string) =>
	(
		await docLinkOwnerTransaction(connectionString, user, (tx) =>
			issueDocLink(tx, user),
		)
	).credential;
const poll = async (
	credential: string,
	readiness: string | null = "ready",
	work?: "judgment" | "lead_children",
	backend?: "claude" | "codex",
	promptBoundary: boolean | "1" = true,
	questionFiles = true,
) =>
	mac.request(
		"/claim",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				...(promptBoundary && {
					"Doc-Link-Prompt-Boundary": promptBoundary === "1" ? "1" : "3",
				}),
				...(readiness === null ? {} : { "Doc-Link-Readiness": readiness }),
				"Doc-Link-Work": [work, questionFiles ? "question_files" : null]
					.filter(Boolean)
					.join(", "),
				...(backend && { "Doc-Link-Backend": backend }),
			},
		},
		{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
	);

type Claim = {
	kind: "turn";
	claim_id: string;
	conversation_id: string;
	turn: { id: string; question: string; context: unknown };
	history: { question: string; answer: typeof refusal }[];
};

async function claim(credential: string) {
	const response = await poll(credential);
	assert.equal(response.status, 200);
	return response.json<Claim>();
}

const backupEnv = {
	DOC_BACKUP: "true",
	DOC_BACKUP_API_KEY: "fixture-key",
	DOC_BACKUP_MODEL: "claude-sonnet-5-5",
	DATABASE: { connectionString },
	DATABASE_WRITER: { connectionString },
};
const tick = (env = backupEnv) => dispatchDocBackup(env);
const modelReply = (content: object[], stop_reason = "end_turn") =>
	Response.json({
		type: "message",
		role: "assistant",
		stop_reason,
		content,
		usage: { output_tokens: 10 },
	});
const reply = (answer: object = refusal) =>
	modelReply([{ type: "text", text: JSON.stringify(answer) }]);
const creditsExhausted = () =>
	Response.json(
		{
			error: {
				type: "invalid_request_error",
				message: "Your credit balance is too low to access the Anthropic API.",
			},
		},
		{ status: 400 },
	);
const askDoc = (user = "joe") =>
	client(user)("/turns", 202, { ...question, idempotency_key: randomUUID() });
const chatTurn = async (chat: string, user = "joe") =>
	(await client(user)(`/conversations/${chat}`, 200)).turns[0];

const mailQuote = "When can you meet?";
const summaryAnswer = {
	summary: "The sender wants to meet.",
	action_title: "Suggest a meeting time",
	quote: mailQuote,
};

async function queueMailJudgment(partner = owner, deal?: string) {
	const activity = await replyEmail(null, partner);
	const id = randomUUID();
	await db.query(
		`with job as (
			insert into doc_judgment_job (id, owner_user_id, activity_id, idempotency_key, kind)
			values ($1, $2, $3, $1, case when $4::uuid is null then 'email_summary' else 'email_filing' end)
			returning id
		)
		insert into doc_judgment_destination (job_id, position, deal_id)
		select id, 1, $4 from job where $4 is not null`,
		[id, partner, activity, deal ?? null],
	);
	return { id, activity };
}

test("backup saves the validated summary with its mail capture stamp", async (t) => {
	const rejected = await queueMailJudgment();
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		reply(summaryAnswer),
	);
	fetch.mock.mockImplementationOnce(async () =>
		reply({ ...summaryAnswer, quote: "A quote absent from the email." }),
	);
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	assert.deepEqual(
		(
			await db.query(
				`select j.state, s.text from doc_judgment_job j
			left join email_summary s on s.activity_id = j.activity_id where j.id = $1`,
				[rejected.id],
			)
		).rows,
		[{ state: "failed", text: null }],
	);
	const { id, activity } = await queueMailJudgment();
	await tick();
	assert.deepEqual(
		(
			await db.query(
				`select text, provenance->>'quote' as quote, provenance->>'job' as job,
			provenance->>'job_id' as job_id from email_summary where activity_id = $1`,
				[activity],
			)
		).rows,
		[
			{
				text: summaryAnswer.summary,
				quote: mailQuote,
				job: "mail_capture",
				job_id: id,
			},
		],
	);
});

test("backup saves a grounded filing fact on the claimed deal with its receipt", async (t) => {
	const id = randomUUID();
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into deal (id, name, owner_user_id) select $1, 'Example backup deal', $2 from stamp`,
		[id, owner],
	);
	const job = await queueMailJudgment(owner, id);
	const destination = { kind: "deal", id };
	const text = "The sender asked to meet.";
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		reply({ facts: [{ destination, text, quote: mailQuote }] }),
	);
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	assert.deepEqual(
		(
			await db.query(
				`select n.summary, n.changed_by_job, a.deal_id, fact->>'quote' as quote
		from save_receipt r cross join lateral jsonb_array_elements(r.answer->'facts') as fact
		join activity n on n.id = (fact->>'activity_id')::uuid
		join activity_about a on a.activity_id = n.id
		where r.verb = 'file-email-facts' and r.answer->>'job_id' = $1
			and r.answer->>'source_activity_id' = $2`,
				[job.id, job.activity],
			)
		).rows,
		[
			{
				summary: text,
				changed_by_job: "mail_capture",
				deal_id: id,
				quote: mailQuote,
			},
		],
	);
});

test("backup answers chat before a mail job even when the mail owner sorts first", async (t) => {
	const [mailOwner, chatUser] =
		owner < other ? [owner, "dell"] : [other, "joe"];
	await queueMailJudgment(mailOwner);
	const { conversation_id } = await askDoc(chatUser);
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		reply(summaryAnswer),
	);
	fetch.mock.mockImplementationOnce(async () => reply());
	await tick();
	assert.equal(
		(await chatTurn(conversation_id, chatUser))?.answered_by,
		"backup",
	);
	assert.equal(fetch.mock.callCount(), 2);
});

test("backup requeues depleted mail work and leaves the next job for another tick", async (t) => {
	const first = await queueMailJudgment(owner);
	const second = await queueMailJudgment(other);
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		reply(summaryAnswer),
	);
	fetch.mock.mockImplementationOnce(async () => creditsExhausted());
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	const states = async () =>
		(
			await db.query<{ state: string }>(
				"select state from doc_judgment_job where id = any($1::uuid[])",
				[[first.id, second.id]],
			)
		).rows.map(({ state }) => state);
	assert.deepEqual(await states(), ["queued", "queued"]);
	await tick();
	assert.equal(fetch.mock.callCount(), 3);
	assert.deepEqual(await states(), ["answered", "answered"]);
});

test("backup gives a ready Mac first chance and skips its active judgment claim", async (t) => {
	const job = await queueMailJudgment();
	const credential = await issue(owner);
	assert.equal((await poll(credential)).status, 204);
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		reply(summaryAnswer),
	);
	await tick();
	assert.equal(fetch.mock.callCount(), 0);
	await db.query(
		"update doc_judgment_job set created_at = now() - interval '2 minutes' where id = $1",
		[job.id],
	);
	const claimed = await poll(credential, "ready", "judgment");
	assert.equal(claimed.status, 200);
	const { activity_id, claim_id } = await claimed.json<{
		activity_id: string;
		claim_id: string;
	}>();
	assert.equal(activity_id, job.activity);
	await tick();
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal(
		(
			await complete(credential, {
				claim_id,
				kind: "judgment",
				outcome: { kind: "answered", result: summaryAnswer },
			})
		).status,
		204,
	);
	const next = await queueMailJudgment();
	await db.query(
		"update doc_judgment_job set created_at = now() - interval '2 minutes' where id = $1",
		[next.id],
	);
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
});

test("a Mac's judgment answer lands on its own claim and leaves the partner's other claimed job working", async () => {
	const answered = await queueMailJudgment();
	const other = await queueMailJudgment();
	const credential = await issue(owner);
	await db.query(
		"update doc_judgment_job set created_at = now() - interval '2 minutes' where id = $1",
		[answered.id],
	);
	const claimed = await poll(credential, "ready", "judgment");
	assert.equal(claimed.status, 200);
	const { claim_id } = await claimed.json<{ claim_id: string }>();
	await db.query(
		`update doc_judgment_job j set state = 'working', claim_id = gen_random_uuid(),
			claim_until = now() + interval '1 minute',
			claim_source_hash = sha256(convert_to(jsonb_build_array(e.subject, e.body)::text, 'UTF8'))
		from email e where e.activity_id = j.activity_id and j.id = $1`,
		[other.id],
	);
	const done = await complete(credential, {
		claim_id,
		kind: "judgment",
		outcome: { kind: "answered", result: summaryAnswer },
	});
	assert.equal(done.status, 204);
	const { rows } = await db.query(
		"select id, state from doc_judgment_job where id in ($1, $2) order by id = $1 desc",
		[answered.id, other.id],
	);
	assert.deepEqual(rows, [
		{ id: answered.id, state: "answered" },
		{ id: other.id, state: "working" },
	]);
});

test("backup skips a filing job that the Mac is committing as failed", async (t) => {
	const deal = await sharedDeal();
	const job = await queueMailJudgment(owner, deal.ref.id);
	const credential = await issue(owner);
	const claimed = await poll(credential, "ready", "judgment");
	assert.equal(claimed.status, 200);
	const { claim_id } = await claimed.json<{ claim_id: string }>();
	await db.query(
		`update doc_judgment_job set created_at = now() - interval '3 minutes',
			claim_until = '-infinity' where id = $1`,
		[job.id],
	);
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		reply({ facts: [] }),
	);

	const completeOnMac = () =>
		docLinkOwnerTransaction(connectionString, owner, async (tx) => {
			// Keep the lease valid only inside the Mac's transaction to model expiry without a timer.
			await tx
				.updateTable("doc_judgment_job")
				.set({ claim_until: "infinity" })
				.where("id", "=", job.id)
				.execute();
			assert.equal(
				await finishDocJudgment(tx, owner, claim_id, { kind: "failed" }),
				204,
			);
		});
	let macCompleted = false;
	const acquireConnection = PostgresDriver.prototype.acquireConnection;
	t.mock.method(
		PostgresDriver.prototype,
		"acquireConnection",
		async function (this: PostgresDriver) {
			const connection = await acquireConnection.call(this);
			const executeQuery = connection.executeQuery.bind(connection);
			t.mock.method(
				connection,
				"executeQuery",
				async <Row>(query: CompiledQuery) => {
					if (
						query.sql.endsWith(" for no key update") &&
						query.parameters.includes(job.id)
					) {
						// Commit after candidate selection so backup must recheck the stale claim.
						await completeOnMac();
						macCompleted = true;
					}
					return executeQuery<Row>(query);
				},
			);
			return connection;
		},
	);
	await tick();
	assert.ok(
		macCompleted,
		"Backup selected the expired claim before Mac completion",
	);
	const { rows } = await db.query<{ state: string }>(
		"select state from doc_judgment_job where id = $1",
		[job.id],
	);
	assert.deepEqual(
		{ state: rows[0]?.state, calls: fetch.mock.callCount() },
		{ state: "failed", calls: 0 },
	);
});

test("backup skips a chat turn that the Mac is committing as failed", async (t) => {
	const { conversation_id, turn } = await askDoc();
	const credential = await issue(owner);
	const { claim_id } = await claim(credential);
	await db.query(
		`update doc_turn set created_at = now() - interval '3 minutes',
			claim_until = '-infinity' where id = $1`,
		[turn.id],
	);
	const fetch = t.mock.method(globalThis, "fetch", async () => reply());
	const failed = Promise.withResolvers<number>();
	const commit = Promise.withResolvers<void>();
	const completion = docLinkOwnerTransaction(
		connectionString,
		owner,
		async (tx) => {
			await tx
				.updateTable("doc_turn")
				.set({ claim_until: "infinity" })
				.where("id", "=", turn.id)
				.execute();
			assert.equal(
				await finishDocTurn(tx, owner, { claim_id, kind: "failed" }),
				204,
			);
			const {
				rows: [backend],
			} = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(
				tx,
			);
			assert.ok(backend);
			failed.resolve(backend.pid);
			await commit.promise;
		},
	);
	void completion.catch(failed.reject);
	let dispatch: Promise<void> | undefined;
	try {
		const macPid = await failed.promise;
		dispatch = tick();
		void dispatch.catch(() => {});
		await waitForBlockedTransaction(db, macPid, "advisory");
	} finally {
		commit.resolve();
		await Promise.all([completion, dispatch]);
	}
	assert.deepEqual(
		{
			state: (await chatTurn(conversation_id))?.state,
			calls: fetch.mock.callCount(),
		},
		{ state: "failed", calls: 0 },
	);
});

for (const queue of ["chat", "mail"] as const) {
	test(`backup leaves ${queue} work for the Mac if it comes online after the row is locked`, async (t) => {
		const table = queue === "chat" ? "doc_turn" : "doc_judgment_job";
		const credential = await issue(owner);
		assert.equal((await poll(credential)).status, 204);
		const { id } =
			queue === "chat" ? (await askDoc()).turn : await queueMailJudgment();
		let claim_id: string | null = null;
		if (queue === "mail") {
			const response = await poll(credential, "ready", "judgment");
			assert.equal(response.status, 200);
			({ claim_id } = await response.json<{ claim_id: string }>());
			await db.query(
				"update doc_judgment_job set claim_until = '-infinity' where id = $1",
				[id],
			);
		}
		await db.query(
			"update doc_link set last_seen_at = now() - interval '1 minute' where owner_user_id = $1",
			[owner],
		);
		const fetch = t.mock.method(globalThis, "fetch", async () =>
			reply(queue === "chat" ? refusal : summaryAnswer),
		);

		let heartbeatStatus: number | undefined;
		const acquireConnection = PostgresDriver.prototype.acquireConnection;
		t.mock.method(
			PostgresDriver.prototype,
			"acquireConnection",
			async function (
				this: PostgresDriver,
				...args: Parameters<typeof acquireConnection>
			) {
				const connection = await acquireConnection.apply(this, args);
				const executeQuery = connection.executeQuery.bind(connection);
				t.mock.method(
					connection,
					"executeQuery",
					async <Row>(query: CompiledQuery) => {
						const result = await executeQuery<Row>(query);
						if (
							query.sql.endsWith(" for no key update") &&
							query.parameters.includes(id)
						) {
							// Commit the heartbeat before backup can recheck eligibility.
							heartbeatStatus = (await poll(credential, null)).status;
						}
						return result;
					},
				);
				return connection;
			},
		);

		await tick();
		assert.equal(heartbeatStatus, 204);
		const { rows: presence } = await db.query<{
			readiness: string;
			online: boolean;
		}>(
			`select readiness, last_seen_at >= statement_timestamp() - interval '30 seconds' as online
				from doc_link where owner_user_id = $1`,
			[owner],
		);
		assert.deepEqual(presence, [{ readiness: "ready", online: true }]);
		const { rows } = await db.query<{
			state: string;
			claim_id: string | null;
			claim_until: string | null;
		}>(
			`select state, claim_id, claim_until::text from ${table} where id = $1`,
			[id],
		);
		assert.deepEqual(
			{ rows, calls: fetch.mock.callCount() },
			{
				rows: [
					claim_id
						? { state: "working", claim_id, claim_until: "-infinity" }
						: { state: "queued", claim_id: null, claim_until: null },
				],
				calls: 0,
			},
		);
	});
}

test("backup answers an unready partner's turn using Doc's read tools", async (t) => {
	const { conversation_id } = await askDoc();
	const query = "Example Backup Lead";
	const lead = await exampleLead(query);
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		reply({ kind: "answer", text: query, sources: [`lead:${lead.ref.id}`] }),
	);
	const find = {
		type: "tool_use",
		id: "find_lead",
		name: "find",
		input: { kind: "lead", query },
	};
	fetch.mock.mockImplementationOnce(async () => modelReply([find], "tool_use"));
	await tick();
	assert.equal((await chatTurn(conversation_id))?.answered_by, "backup");
});

test("a backend-only Codex poll clears stale presence so backup can take fresh work", async (t) => {
	const credential = await issue(owner);
	assert.equal((await poll(credential)).status, 204);
	const { conversation_id } = await askDoc();
	assert.equal(
		(await chatTurn(conversation_id))?.waiting_reason_code,
		"doc_ready",
	);

	assert.equal((await poll(credential, null, undefined, "codex")).status, 204);
	const waiting = await chatTurn(conversation_id);
	assert.equal(waiting?.waiting_reason_code, "doc_mac_off");
	assert.equal(waiting?.backend, "codex");

	const fetch = t.mock.method(globalThis, "fetch", async () => reply());
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	assert.equal((await chatTurn(conversation_id))?.answered_by, "backup");
});

test("backup waits for an active Mac and an expired backup claim cannot be taken over", async (t) => {
	const { conversation_id, turn } = await askDoc();
	const credential = await issue(owner);
	const active = await claim(credential);
	assert.equal(active.turn.id, turn.id);
	assert.equal(
		(await complete(credential, { claim_id: active.claim_id, kind: "started" }))
			.status,
		204,
	);
	await db.query(
		"update doc_turn set created_at = clock_timestamp() - interval '2 minutes' where id = $1",
		[turn.id],
	);
	const fetch = t.mock.method(globalThis, "fetch", async () => reply());
	await tick();
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal((await chatTurn(conversation_id))?.state, "working");
	await expire(turn.id);
	await tick();
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal((await chatTurn(conversation_id))?.state, "failed");
	assert.equal((await poll(credential, "signed_out")).status, 204);
	await client()("/turns", 202, {
		...question,
		idempotency_key: turn.idempotency_key,
	});
	fetch.mock.mockImplementationOnce(async () => {
		assert.equal((await poll(credential)).status, 204);
		await expire(turn.id);
		assert.equal((await poll(credential)).status, 204);
		return reply();
	});
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	const saved = await chatTurn(conversation_id);
	assert.equal(saved?.state, "failed");
	assert.equal(saved.answer, null);
});

test("first-request backup credit refusal requeues the same turn and stops the tick", async (t) => {
	const [first, second] = owner < other ? ["joe", "dell"] : ["dell", "joe"];
	const refused = await askDoc(first);
	const queued = await askDoc(second);
	const credential = await issue(first === "joe" ? owner : other);
	await db.query(
		"update doc_turn set requeued_at = '2000-01-01' where id = $1",
		[refused.turn.id],
	);
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		creditsExhausted(),
	);
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	assert.deepEqual(await chatTurn(refused.conversation_id, first), {
		...refused.turn,
		waiting_reason: "Doc answers when your Mac is on.",
		waiting_reason_code: "doc_mac_off",
	});
	assert.equal(
		(
			await db.query(
				"select from doc_turn where id = $1 and requeued_at > '2000-01-01' and claim_id is null",
				[refused.turn.id],
			)
		).rowCount,
		1,
	);
	assert.deepEqual(await chatTurn(queued.conversation_id, second), queued.turn);
	assert.equal((await claim(credential)).turn.id, refused.turn.id);
	fetch.mock.mockImplementation(async () => reply());
	await tick();
	assert.equal(fetch.mock.callCount(), 2);
	assert.equal(
		(await chatTurn(queued.conversation_id, second))?.answered_by,
		"backup",
	);
});

test("backup never resends a prompt after credits fail on a tool continuation", async (t) => {
	const { conversation_id } = await askDoc();
	let requests = 0;
	t.mock.method(globalThis, "fetch", async () => {
		requests++;
		return requests === 1
			? modelReply(
					[
						{
							type: "tool_use",
							id: "read-1",
							name: "find",
							input: { kind: "lead", query: "Example" },
						},
					],
					"tool_use",
				)
			: creditsExhausted();
	});
	await tick();
	assert.equal(requests, 2);
	assert.equal((await chatTurn(conversation_id))?.state, "failed");
	await tick();
	assert.equal(requests, 2);
});

test("a failed backup answer leaves the other partner's turn free to finish", async (t) => {
	const [first, second] = owner < other ? ["joe", "dell"] : ["dell", "joe"];
	const failed = await askDoc(first);
	const eligible = await askDoc(second);
	let calls = 0;
	t.mock.method(globalThis, "fetch", async () =>
		++calls === 1 ? modelReply([], "max_tokens") : reply(),
	);
	await tick();
	assert.equal(
		(await chatTurn(eligible.conversation_id, second))?.answered_by,
		"backup",
	);
	assert.equal(
		(await chatTurn(failed.conversation_id, first))?.state,
		"failed",
	);
	await tick();
	assert.equal(calls, 2);
});

for (const { name, response, otherState } of [
	{
		name: "a backup completion lock timeout lets the other partner finish without replay",
		response: reply,
		otherState: "answered",
	},
	{
		name: "exhausted credits stop the tick even if saving the failure hits a lock timeout",
		response: creditsExhausted,
		otherState: "queued",
	},
]) {
	test(name, async (t) => {
		const [first, second] = owner < other ? ["joe", "dell"] : ["dell", "joe"];
		const blocked = await askDoc(first);
		const eligible = await askDoc(second);
		const fetch = t.mock.method(globalThis, "fetch", async () => reply());
		fetch.mock.mockImplementationOnce(async () => {
			await db.query("select id from doc_turn where id = $1 for update", [
				blocked.turn.id,
			]);
			return response();
		});
		const warnings = t.mock.method(console, "warn", () => {});
		const writer = new URL(connectionString);
		// A missing lock timeout trips the statement guard with a different SQLSTATE.
		writer.searchParams.set("options", "-c statement_timeout=30s");
		await db.query("begin");
		try {
			await tick({
				...backupEnv,
				DATABASE_WRITER: { connectionString: writer.href },
			});
		} finally {
			await db.query("rollback");
		}
		assert.deepEqual(
			warnings.mock.calls.map(({ arguments: args }) => args),
			[["Doc backup completion failed:", "55P03"]],
		);
		assert.equal(
			(await chatTurn(blocked.conversation_id, first))?.state,
			"working",
		);
		assert.equal(
			(await chatTurn(eligible.conversation_id, second))?.state,
			otherState,
		);

		await expire(blocked.turn.id);
		await tick();
		const recovered = await chatTurn(blocked.conversation_id, first);
		assert.equal(recovered?.id, blocked.turn.id);
		assert.equal(recovered.state, "failed");
		assert.equal(recovered.answer, null);
		assert.equal(
			(await chatTurn(eligible.conversation_id, second))?.answered_by,
			"backup",
		);
		assert.equal(fetch.mock.callCount(), 2);
	});
}

test("retrying an old failed turn gives the ready Mac two minutes again", async (t) => {
	const send = client();
	const ask = { ...question, idempotency_key: randomUUID() };
	const { turn, conversation_id } = await send("/turns", 202, ask);
	const credential = await issue(owner);
	const { claim_id } = await claim(credential);
	assert.equal(
		(await complete(credential, { claim_id, kind: "failed" })).status,
		204,
	);
	await db.query(
		"update doc_turn set created_at = clock_timestamp() - interval '5 minutes' where id = $1",
		[turn.id],
	);
	assert.equal((await send("/turns", 202, ask)).turn.id, turn.id);
	const fetch = t.mock.method(globalThis, "fetch", async () => reply());
	await tick();
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal((await chatTurn(conversation_id))?.state, "queued");
});

test("backup switched off leaves turns available to the Mac before the migration", async (t) => {
	const migration = await readSchema("add-doc-answered-by.sql");
	await db.query(`drop trigger stamp_doc_turn_requeue on doc_turn;
		drop function stamp_doc_turn_requeue();
		alter table doc_turn drop column answered_by, drop column requeued_at`);
	t.after(async () => {
		await db.query(migration);
		await db.query(await readSchema("add-doc-model-choice.sql"));
	});
	const { conversation_id } = await askDoc();
	const fetch = t.mock.method(globalThis, "fetch", async () => reply());
	await tick({ ...backupEnv, DOC_BACKUP: "false" });
	assert.equal(fetch.mock.callCount(), 0);
	const credential = await issue(owner);
	const { claim_id } = await claim(credential);
	const result = await complete(credential, {
		kind: "answered",
		claim_id,
		answer: refusal,
	});
	assert.equal(result.status, 204);
	assert.equal((await chatTurn(conversation_id))?.answered_by, "mac");
});

test("keeps a question and its key while a Mac has never connected", async () => {
	const send = client();
	const ask = { ...question, idempotency_key: randomUUID() };
	const created = await send("/turns", 202, ask);
	assert.equal(created.turn.state, "queued");
	assert.equal(
		created.turn.waiting_reason,
		"Doc isn't set up on your Mac yet.",
	);
	assert.deepEqual(await send("/turns", 202, ask), created);
	const chat = `/conversations/${created.conversation_id}` as const;
	assert.equal(created.turn.draft_review, null);
	assert.deepEqual((await send(chat, 200)).turns, [created.turn]);
	assert.equal(
		(
			await send("/turns", 409, {
				...ask,
				conversation_id: created.conversation_id,
			})
		).error,
		"key_reuse",
	);
	assert.equal((await client("dell")(chat, 404)).error, "not_found");
});

test("picks a canonical lead for a follow-up question", async () => {
	const lead = await exampleLead("Example Picker Lead");
	const send = client();
	const { records } = await send("/records?query=Example+Picker+Lead", 200);
	assert.deepEqual(records[0], {
		...lead,
		label: "Example Picker Lead",
		city: null,
	});
	const credential = await issue(owner);
	const { conversation_id } = await askDoc();
	const first = await claim(credential);
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id: first.claim_id,
				answer: refusal,
			})
		).status,
		204,
	);
	const followUp = await send("/turns", 202, {
		conversation_id,
		idempotency_key: randomUUID(),
		question: "What should I check next?",
		context: records[0]?.ref,
	});
	assert.deepEqual(followUp.turn.context, lead.ref);
	assert.deepEqual((await claim(credential)).turn.context, lead.ref);
});

test("simultaneous first asks with the same key share a queued turn", async () => {
	const send = client();
	const ask = { ...question, idempotency_key: randomUUID() };
	const [first, second] = await Promise.all([
		send("/turns", 202, ask),
		send("/turns", 202, ask),
	]);
	assert.deepEqual(first, second);
	assert.equal(first.turn.state, "queued");
});

test("ready polling reclaims the same turn after an abandoned pre-start lease", async () => {
	const send = client();
	const credential = await issue(owner);
	const ask = { ...question, idempotency_key: randomUUID() };
	const { conversation_id, turn } = await send("/turns", 202, ask);
	const chat = `/conversations/${conversation_id}` as const;
	const next = await send("/turns", 202, {
		...ask,
		idempotency_key: randomUUID(),
	});
	const polls = await Promise.all([poll(credential), poll(credential)]);
	assert.deepEqual(polls.map(({ status }) => status).sort(), [200, 204]);
	const picked = polls.find(({ status }) => status === 200);
	assert.ok(picked);
	const first = await picked.json<Claim>();
	assert.equal(first.kind, "turn");
	assert.equal(first.turn.id, turn.id);
	assert.equal(first.turn.question, ask.question);
	assert.equal(first.conversation_id, conversation_id);
	assert.deepEqual(first.history, []);
	assert.equal((await poll(credential)).status, 204);
	assert.equal(
		(await send(`/conversations/${next.conversation_id}`, 200)).turns[0]
			?.waiting_reason,
		"Doc is waiting for a free slot on your Mac.",
	);
	assert.equal((await send(chat, 200)).turns[0]?.state, "working");
	await expire(turn.id);
	const second = await claim(credential);
	assert.equal(second.turn.id, turn.id);
	assert.notEqual(second.claim_id, first.claim_id);
	assert.equal(
		(await complete(credential, { claim_id: first.claim_id, kind: "started" }))
			.status,
		404,
	);
	assert.equal((await send(chat, 200)).turns[0]?.state, "working");
});

test("moves to the next turn when the active claim expires during a poll", async () => {
	const send = client();
	const credential = await issue(owner);
	const oldest = await send("/turns", 202, {
		...question,
		idempotency_key: randomUUID(),
	});
	const started = await claim(credential);
	assert.equal(started.turn.id, oldest.turn.id);
	assert.equal(
		(
			await complete(credential, {
				claim_id: started.claim_id,
				kind: "started",
			})
		).status,
		204,
	);
	const next = await send("/turns", 202, {
		...question,
		idempotency_key: randomUUID(),
	});
	await db.query(
		"update doc_turn set created_at = '2000-01-01', claim_until = 'infinity' where id = $1",
		[oldest.turn.id],
	);

	await db.query(`
		create function next.hold_doc_turn_update() returns trigger language plpgsql as $$
		begin
			perform pg_advisory_xact_lock(992);
			return null;
		end;
		$$;
		grant execute on function next.hold_doc_turn_update() to engine;
		create trigger hold_doc_turn_update before update on doc_turn
		for each statement execute function next.hold_doc_turn_update();
	`);
	await db.query("begin; select pg_advisory_xact_lock(992)");
	let finished = false;
	const pending = poll(credential).finally(() => {
		finished = true;
	});
	try {
		const deadline = AbortSignal.timeout(5_000);
		while (!finished && !deadline.aborted) {
			const blocked = await db.query(`select 1 from pg_locks
				where locktype = 'advisory' and not granted
				and pg_backend_pid() = any(pg_blocking_pids(pid))`);
			if (blocked.rowCount) break;
		}
		assert.ok(
			!deadline.aborted,
			"Mac poll neither reached the lock nor returned",
		);
		// Pause expiry cleanup after it takes its snapshot, if the poll runs it.
		await db.query(
			"update doc_turn set claim_until = clock_timestamp() where id = $1",
			[oldest.turn.id],
		);
	} catch (error) {
		await db.query("rollback");
		await pending;
		throw error;
	}
	await db.query("commit");
	const response = await pending;
	await db.query(`drop trigger hold_doc_turn_update on doc_turn;
		drop function next.hold_doc_turn_update()`);
	assert.ok([200, 204].includes(response.status));
	const work =
		response.status === 204
			? await claim(credential)
			: await response.json<Claim>();
	assert.equal(work.turn.id, next.turn.id);
	assert.equal((await chatTurn(oldest.conversation_id))?.state, "failed");
});

test("presence-only polls keep the last readiness report visible", async () => {
	const send = client();
	const credential = await issue(owner);
	const { conversation_id } = await send("/turns", 202, {
		...question,
		idempotency_key: randomUUID(),
	});
	const chat = `/conversations/${conversation_id}` as const;
	const waitingReason = async () =>
		(await send(chat, 200)).turns[0]?.waiting_reason;
	for (const [readiness, reason] of [
		["signed_out", "Sign in to Claude Code on your Mac."],
		["plan_limited", "Doc is paused until your Claude plan resets."],
	]) {
		assert.equal((await poll(credential, readiness)).status, 204);
		await db.query(
			"update doc_link set last_seen_at = '-infinity' where owner_user_id = $1",
			[owner],
		);
		assert.equal(await waitingReason(), "Doc answers when your Mac is on.");
		assert.equal((await poll(credential, null)).status, 204);
		assert.equal(await waitingReason(), reason);
	}
});

test("a Mac poll records only its own partner's link even without the row policy", async () => {
	await issue(owner);
	await issue(other);
	await db.query(
		"update doc_link set readiness = 'signed_out', last_seen_at = '-infinity' where owner_user_id = $1",
		[other],
	);
	const admin = connect<NextDB>(connectionString);
	try {
		await admin.transaction().execute(async (tx) => {
			await sql`set local search_path = next`.execute(tx);
			await recordDocPoll(tx, owner, { chat: "ready", mail: "ready" });
		});
	} finally {
		await admin.destroy();
	}
	const { rows } = await db.query(
		"select readiness, last_seen_at = '-infinity' as unseen from doc_link where owner_user_id = $1",
		[other],
	);
	assert.deepEqual(rows, [{ readiness: "signed_out", unseen: true }]);
});

test("reports why a question waits and claims it when ready", async () => {
	const send = client("dell");
	const credential = await issue(other);
	const { conversation_id, turn } = await send("/turns", 202, {
		...question,
		idempotency_key: randomUUID(),
	});
	const chat = `/conversations/${conversation_id}` as const;
	const current = async () => (await send(chat, 200)).turns[0];
	assert.equal(
		(await current())?.waiting_reason,
		"Doc answers when your Mac is on.",
	);
	assert.equal((await current())?.backend, null);
	assert.equal((await current())?.waiting_reason_code, "doc_mac_off");
	assert.equal(
		(await poll(credential, "signed_out", undefined, "codex")).status,
		204,
	);
	assert.equal((await current())?.backend, "codex");
	assert.equal((await current())?.waiting_reason_code, "doc_signed_out");
	assert.equal(
		(await current())?.waiting_reason,
		"Sign in to Claude Code on your Mac.",
	);
	assert.equal((await poll(credential, "plan_limited")).status, 204);
	assert.equal((await current())?.backend, "codex");
	assert.equal((await current())?.waiting_reason_code, "doc_plan_limit");
	assert.equal(
		(await current())?.waiting_reason,
		"Doc is paused until your Claude plan resets.",
	);
	await db.query(
		"update doc_link set last_seen_at = '-infinity' where owner_user_id = $1",
		[other],
	);
	assert.equal(
		(await current())?.waiting_reason,
		"Doc answers when your Mac is on.",
	);
	const picked = await claim(credential);
	assert.equal(picked.turn.id, turn.id);
	assert.equal((await current())?.waiting_reason, null);
	assert.equal((await current())?.waiting_reason_code, null);
	assert.equal((await current())?.backend, "codex");
});

const complete = (credential: string, body: object, promptBoundary = true) =>
	mac.request(
		"/result",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				...(promptBoundary && { "Doc-Link-Prompt-Boundary": "3" }),
				"Content-Type": "application/json",
			},
			body: JSON.stringify(body),
		},
		{ DATABASE_WRITER: { connectionString } },
	);

test("a Mac without the prompt boundary gets mail work only and an update message", async () => {
	const credential = await issue(owner);
	const { conversation_id, turn } = await askDoc();
	await queueMailJudgment();
	const response = await poll(credential, "ready", "judgment", "codex", false);
	assert.equal(response.status, 200);
	const job = await response.json<{ kind: string; claim_id: string }>();
	assert.equal(job.kind, "email_summary");
	assert.equal(
		(
			await complete(credential, {
				kind: "judgment",
				claim_id: job.claim_id,
				outcome: { kind: "failed" },
			})
		).status,
		204,
	);
	assert.equal(
		(await poll(credential, "ready", "judgment", "codex", false)).status,
		204,
	);
	const queued = await chatTurn(conversation_id);
	assert.equal(queued?.state, "queued");
	assert.equal(queued?.waiting_reason_code, "doc_unavailable");
	assert.equal(queued?.waiting_reason, "Update Doc on this Mac");
	const updated = await claim(credential);
	assert.equal(updated.turn.id, turn.id);
	assert.equal(
		(
			await complete(
				credential,
				{ claim_id: updated.claim_id, kind: "startup_failed" },
				false,
			)
		).status,
		204,
	);
	assert.equal((await chatTurn(conversation_id))?.state, "failed");
});

test("a lost legacy Worker result ends the expired chat without a new claim", async () => {
	const credential = await issue(owner);
	const { conversation_id, turn } = await askDoc();
	const legacyClaim = randomUUID();
	await db.query(
		`update doc_turn set state = 'working', claim_id = $2,
			claim_until = clock_timestamp() + interval '60 seconds',
			claim_state = '{"reads":0,"sources":{}}' where id = $1`,
		[turn.id, legacyClaim],
	);
	await expire(turn.id);
	assert.equal(
		(await poll(credential, "ready", undefined, undefined, false)).status,
		204,
	);
	const expired = await chatTurn(conversation_id);
	const updatedPoll = await poll(credential);
	assert.deepEqual(
		{
			state: expired?.state,
			reason: expired?.failure_reason,
			nextClaim: updatedPoll.status,
		},
		{
			state: "failed",
			reason: "Doc lost this turn; ask again",
			nextClaim: 204,
		},
	);
});

for (const door of ["poll", "list", "read"]) {
	test(`an expired started turn fails through ${door} with neither kind ready and backup off`, async () => {
		const send = client();
		const credential = await issue(owner);
		const ask = { ...question, idempotency_key: randomUUID() };
		const { conversation_id, turn } = await send("/turns", 202, ask);
		const claimed = await claim(credential);
		assert.equal(
			(
				await complete(credential, {
					claim_id: claimed.claim_id,
					kind: "started",
				})
			).status,
			204,
		);
		assert.equal((await poll(credential, "signed_out")).status, 204);
		await expire(turn.id);
		await tick({ ...backupEnv, DOC_BACKUP: "false" });
		if (door === "poll")
			assert.equal((await poll(credential, "signed_out")).status, 204);
		if (door === "list") {
			const { conversations } = await send(
				`/conversations?ids=${conversation_id}`,
				200,
			);
			assert.equal(conversations[0]?.state, null);
		}
		if (door === "read")
			assert.equal((await chatTurn(conversation_id))?.state, "failed");
		assert.equal(
			(await db.query("select state from doc_turn where id = $1", [turn.id]))
				.rows[0]?.state,
			"failed",
		);
		const failed = await chatTurn(conversation_id);
		assert.equal(failed?.state, "failed");
		assert.equal(failed?.failure_reason, "Doc lost this turn; ask again");
		assert.equal((await poll(credential, "ready")).status, 204);
		assert.equal((await send("/turns", 202, ask)).turn.state, "queued");
		assert.notEqual((await claim(credential)).claim_id, claimed.claim_id);
	});
}

test("a foreign, expired or replaced claim cannot finish a turn", async () => {
	const send = client();
	const credential = await issue(owner);
	const foreign = await issue(other);
	const { turn, conversation_id } = await send("/turns", 202, {
		...question,
		idempotency_key: randomUUID(),
	});
	assert.equal((await poll(foreign)).status, 204);
	const first = await claim(credential);
	const response = {
		kind: "answered",
		claim_id: first.claim_id,
		answer: refusal,
	};
	assert.equal((await complete(foreign, response)).status, 404);
	await expire(turn.id);
	assert.equal((await complete(credential, response)).status, 404);
	await send("/turns", 202, {
		...question,
		idempotency_key: turn.idempotency_key,
	});
	const second = await claim(credential);
	assert.equal((await complete(credential, response)).status, 404);
	const completion = { ...response, claim_id: second.claim_id };
	assert.equal(
		(
			await complete(credential, {
				...completion,
				answer: {
					kind: "answer",
					text: "Unverified",
					sources: ["deal:missing"],
				},
			})
		).status,
		422,
	);
	assert.equal((await complete(credential, completion)).status, 204);
	assert.equal((await complete(credential, completion)).status, 404);
	const chat = `/conversations/${conversation_id}` as const;
	const { turns } = await send(chat, 200);
	assert.equal(turns[0]?.state, "answered");
	assert.deepEqual(turns[0]?.answer, refusal);
	assert.equal(turns[0]?.waiting_reason, null);
	const next = await send("/turns", 202, {
		...question,
		idempotency_key: randomUUID(),
		conversation_id,
	});
	assert.equal(next.turn.position, 2);
	const followUp = await claim(credential);
	assert.equal(followUp.turn.id, next.turn.id);
	assert.deepEqual(followUp.history, [
		{ question: question.question, answer: refusal },
	]);
});

test("a blocker releases the active claim and an explicit failure stays retryable", async () => {
	const send = client();
	const credential = await issue(owner);
	const ask = { ...question, idempotency_key: randomUUID() };
	const { turn, conversation_id } = await send("/turns", 202, ask);
	const chat = `/conversations/${conversation_id}` as const;
	const current = async () => (await send(chat, 200)).turns[0];
	const first = await claim(credential);
	assert.equal(
		(
			await complete(credential, {
				kind: "plan_limited",
				claim_id: first.claim_id,
			})
		).status,
		204,
	);
	assert.equal(
		(await current())?.waiting_reason,
		"Doc is paused until your Claude plan resets.",
	);
	assert.equal((await poll(credential, "plan_limited")).status, 204);

	const second = await claim(credential);
	assert.equal(
		(await complete(credential, { kind: "failed", claim_id: second.claim_id }))
			.status,
		204,
	);
	assert.equal((await current())?.state, "failed");
	const retry = await send("/turns", 202, ask);
	assert.equal(retry.turn.id, turn.id);
	assert.equal(
		retry.turn.waiting_reason,
		"Doc is waiting for a free slot on your Mac.",
	);

	const third = await claim(credential);
	assert.equal(
		(await complete(credential, { kind: "failed", claim_id: third.claim_id }))
			.status,
		204,
	);
	await send("/turns", 202, {
		...ask,
		idempotency_key: randomUUID(),
		conversation_id,
	});
	assert.equal((await send("/turns", 409, ask)).error, "turn_superseded");
});

for (const launch of [
	{ kind: "deal", workflow: "deal_follow_up" },
	{ kind: "email", workflow: "email_reply" },
	{ kind: "email", workflow: "email_filing", proposal_id: randomUUID() },
]) {
	test(`a named ${launch.workflow} workflow survives replay, reload, claim and Retry`, async () => {
		const send = client();
		const context = { ...launch, id: randomUUID() };
		const ask = { ...question, context };
		const first = await send("/turns", 202, ask);
		assert.deepEqual(first.turn.context, context);
		const replay = await send("/turns", 202, ask);
		assert.equal(replay.turn.id, first.turn.id);
		const chat = await send(`/conversations/${first.conversation_id}`, 200);
		assert.deepEqual(
			chat.turns.map(({ context }) => context),
			[context],
		);

		const { credential } = await docLinkOwnerTransaction(
			connectionString,
			owner,
			(tx) => issueDocLink(tx, owner),
		);
		const work = await claim(credential);
		assert.deepEqual(work.turn.context, context);
		assert.equal(
			(await complete(credential, { kind: "failed", claim_id: work.claim_id }))
				.status,
			204,
		);
		const retry = await send("/turns", 202, ask);
		assert.equal(retry.turn.id, first.turn.id);
		assert.equal(retry.turn.state, "queued");
		assert.deepEqual((await claim(credential)).turn.context, context);
	});
}

test("bounds questions and pages stable ties by conversation ID", async () => {
	const send = client();
	const prefix = "📋".repeat(4000);
	const ask = {
		...question,
		idempotency_key: randomUUID(),
		context: { kind: "deal", id: randomUUID() },
	};
	assert.equal(
		(await send("/turns", 400, { ...ask, question: `${prefix}a` })).error,
		"invalid_field_value",
	);
	assert.equal(
		(await send("/turns", 400, { ...ask, question: "   " })).error,
		"invalid_field_value",
	);
	const saved = await send("/turns", 202, { ...ask, question: prefix });
	assert.deepEqual(saved.turn.context, ask.context);
	const { rows } = await db.query<{ id: string }>(
		`with chats as (
		insert into doc_conversation (id, owner_user_id, created_at)
		select gen_random_uuid(), $1, '2099-01-01' from generate_series(1, 31) returning id
	), turns as (
		insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state)
		select id, $1, 1, gen_random_uuid(), 'example', 'Sample', 'failed' from chats
	) select id from chats order by id desc`,
		[owner],
	);
	const page = await send("/conversations", 200);
	assert.deepEqual(
		page.conversations.map((chat: { id: string }) => chat.id),
		rows.slice(0, 30).map(({ id }) => id),
	);
	assert.equal(page.next_before, rows[29]?.id);
	const older = await send(`/conversations?before=${page.next_before}`, 200);
	assert.equal(older.conversations[0]?.id, rows[30]?.id);
	assert.equal(older.next_before, null);
	const { conversation } = await send(
		`/conversations/${saved.conversation_id}`,
		200,
	);
	assert.equal(conversation.title, "📋".repeat(80));
});

test("Doc comparison queues two exact same-kind picks and preserves old single picks", async () => {
	const send = client();
	const credential = await issue(owner);
	const first = await sharedDeal("Example Birch Clinic");
	await db.query(`begin; set local engine.job = 'old_system';
		insert into phase (slug, label) values ('closed', 'Closed') on conflict do nothing;
		insert into deal_phase_change (deal_id, happened_at, phase)
			values ('${first.ref.id}', '2026-01-01', 'closed');
		commit;`);
	const second = await sharedDeal("Example Birch Clinic");
	const legacy = await send("/turns", 202, {
		...question,
		idempotency_key: randomUUID(),
		context: first.ref,
	});
	const oldClaim = await claim(credential);
	assert.deepEqual(oldClaim.turn.context, first.ref);
	assert.equal(
		(
			await complete(credential, {
				kind: "failed",
				claim_id: oldClaim.claim_id,
			})
		).status,
		204,
	);
	const ask = {
		idempotency_key: randomUUID(),
		conversation_id: legacy.conversation_id,
		question: "Compare these in one section per deal just this time.",
	};
	for (const records of [
		[first.ref, { ...first.ref, id: first.ref.id.toUpperCase() }],
		[first.ref, { ...second.ref, kind: "lead" }],
	]) {
		await send("/turns", 400, {
			...ask,
			context: { kind: "comparison", records },
		});
	}
	await send("/turns", 404, {
		...ask,
		context: {
			kind: "comparison",
			records: [first.ref, { kind: "deal", id: randomUUID() }],
		},
	});
	const context = { kind: "comparison", records: [first.ref, second.ref] };
	const reserved = await send("/turns", 202, { ...ask, context });
	assert.deepEqual(reserved.turn.context, context);
	const current = await claim(credential);
	assert.deepEqual(current.turn.context, context);
	assert.equal(current.turn.question, ask.question);
	const chat = await send(`/conversations/${legacy.conversation_id}`, 200);
	assert.deepEqual(
		chat.turns.map((turn) => turn.context),
		[first.ref, context],
	);
});

test("the Doc record picker distinguishes same-name deals without cities", async () => {
	const name = "Example Oak Clinic";
	const first = await sharedDeal(name);
	const second = await sharedDeal();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into phase (slug, label) values ('closed', 'Closed'), ('research', 'Research') on conflict do nothing;
		insert into deal_phase_change (deal_id, happened_at, phase)
			values ('${first.ref.id}', '2026-01-01', 'closed'), ('${second.ref.id}', '2026-01-01', 'research');
		update deal set name = '${name}', owner_user_id = '${owner}' where id = '${second.ref.id}';
		commit;`);
	const { records } = await client()(
		"/records?query=Example%20Oak%20Clinic",
		200,
	);
	assert.equal(records.length, 2);
	assert.deepEqual(
		records.find(({ ref }) => ref.id === first.ref.id),
		{
			...first,
			label: name,
			city: null,
			phase: "Closed",
			owner: "Example Two",
		},
	);
	assert.deepEqual(
		records.find(({ ref }) => ref.id === second.ref.id),
		{
			...second,
			label: name,
			city: null,
			phase: "Research",
			owner: "Example One",
		},
	);
});

test("Doc rejects a comparison answer with no sources before any tool call", async () => {
	const send = client();
	const credential = await issue(owner);
	const first = await sharedDeal("Example Maple Clinic");
	const second = await sharedDeal("Example Willow Clinic");
	const queued = await send("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "Compare these two deals.",
		context: { kind: "comparison", records: [first.ref, second.ref] },
	});
	const current = await claim(credential);
	assert.equal(current.turn.id, queued.turn.id);
	const response = await complete(credential, {
		kind: "answered",
		claim_id: current.claim_id,
		answer: {
			kind: "answer",
			text: "Synthetic comparison with no sources.",
			sources: [],
		},
	});
	const { turns } = await send(`/conversations/${queued.conversation_id}`, 200);
	const [saved] = turns;
	assert.ok(saved);
	assert.deepEqual(
		{ status: response.status, state: saved.state, answer: saved.answer },
		{ status: 422, state: "working", answer: null },
	);
});

test("lists chats by their newest message and marks busy or waiting chats", async () => {
	const [working, waiting, idle] = [randomUUID(), randomUUID(), randomUUID()];
	const proposal = {
		kind: "answer",
		text: "Proposed save",
		sources: [],
		proposal: { kind: "note", text: "Sample" },
	};
	await db.query(
		`insert into doc_conversation (id, owner_user_id, created_at) values
			($1, $4, '2001-01-01'), ($2, $4, '2002-01-01'), ($3, $4, '2003-01-01')`,
		[working, waiting, idle, owner],
	);
	await db.query(
		`insert into doc_turn (conversation_id, owner_user_id, position, created_at, idempotency_key,
			request_hash, question, state, answer)
		select chat, $4, position, at, gen_random_uuid(), 'example', 'Sample', state, answer
		from (values
			($1::uuid, 1, '2001-01-01'::timestamptz, 'answered', $5::jsonb),
			($1, 2, '2005-01-01', 'queued', null),
			($2, 1, '2002-01-01', 'answered', $5),
			($2, 2, '2004-01-01', 'answered', $6),
			($3, 1, '2003-01-01', 'failed', null)
		) turn (chat, position, at, state, answer)`,
		[working, waiting, idle, owner, refusal, proposal],
	);
	const send = client();
	const marks = async (
		path: "/conversations" | `/conversations?before=${string}`,
	) =>
		(await send(path, 200)).conversations.map(
			({ id, last_message_at, state }) => ({
				id,
				last: new Date(last_message_at).toISOString(),
				state,
			}),
		);
	assert.deepEqual(await marks("/conversations"), [
		{ id: working, last: "2005-01-01T00:00:00.000Z", state: "working" },
		{ id: waiting, last: "2004-01-01T00:00:00.000Z", state: "waiting_ok" },
		{ id: idle, last: "2003-01-01T00:00:00.000Z", state: null },
	]);
	assert.deepEqual(
		(await marks(`/conversations?before=${waiting}`)).map(({ id }) => id),
		[idle],
	);
	const selected = `/conversations?ids=${waiting},${idle}` as const;
	const summaries = await send(selected, 200);
	assert.deepEqual(
		summaries.conversations.map(({ id, state }) => ({ id, state })),
		[
			{ id: waiting, state: "waiting_ok" },
			{ id: idle, state: null },
		],
	);
	assert.equal(summaries.next_before, null);
	assert.deepEqual((await client("dell")(selected, 200)).conversations, []);
	assert.equal(
		(await send(`/conversations?ids=${Array(31).fill(working).join(",")}`, 400))
			.error,
		"invalid_field_value",
	);
	const { conversation } = await send(`/conversations/${working}`, 200);
	assert.equal(conversation.state, "working");

	await db.query(
		"update doc_turn set state = 'answered', answer = $2 where conversation_id = $1",
		[
			idle,
			{
				kind: "clarification",
				text: "Which record did you mean?",
				sources: [],
				proposal: null,
			},
		],
	);
	assert.equal(
		(await send(`/conversations/${idle}`, 200)).conversation.state,
		"waiting_ok",
	);
});

test("the database enforces private ownership and valid turn rows", async () => {
	const conversation = randomUUID();
	const working = randomUUID();
	const key = randomUUID();
	await db.query(
		"insert into doc_conversation (id, owner_user_id) values ($1, $2)",
		[conversation, owner],
	);
	const invalid = [
		[{ state: "working", claim: randomUUID() }, "23505"],
		[{ position: 1 }, "23505"],
		[{ idempotency_key: key }, "23505"],
		[{ partner: other }, "23503"],
		[{ state: "answered" }, "23514"],
		[{ position: 0 }, "23514"],
		[{ question: "a".repeat(4001) }, "23514"],
	] as const;
	const insert = ({
		id = randomUUID(),
		partner = owner,
		position = 2,
		idempotency_key = randomUUID(),
		question = "Sample",
		state = "failed",
		claim = null,
	}: {
		id?: string;
		partner?: string;
		position?: number;
		idempotency_key?: string;
		question?: string;
		state?: string;
		claim?: string | null;
	}) =>
		db.query(
			`insert into doc_turn
			(id, conversation_id, owner_user_id, position, idempotency_key, question, request_hash, state, claim_id, claim_until, claim_state)
			values ($1, $2, $3, $4, $5, $6, 'example', $7, $8::uuid, case when $8 is not null then 'infinity'::timestamptz end, case when $8 is not null then '{"reads":0,"sources":{}}'::jsonb end)`,
			[
				id,
				conversation,
				partner,
				position,
				idempotency_key,
				question,
				state,
				claim,
			],
		);
	await insert({
		id: working,
		position: 1,
		idempotency_key: key,
		state: "working",
		claim: randomUUID(),
	});
	for (const [fields, code] of invalid)
		await assert.rejects(insert(fields), { code });
	await assert.rejects(
		db.query(
			"update doc_turn set confirmation_key = gen_random_uuid() where id = $1",
			[working],
		),
		{ code: "23514" },
	);
	for (const table of ["doc_conversation", "doc_turn"]) {
		await db.query("begin; set local role engine_reader");
		try {
			await assert.rejects(db.query(`select * from ${table}`), {
				code: "42501",
			});
		} finally {
			await db.query("rollback");
		}
		await db.query("begin; set local role engine");
		try {
			const visible = () =>
				db.query(`select id from ${table} where owner_user_id = $1`, [owner]);
			await db.query("select set_config('engine.user_id', $1, true)", [other]);
			assert.deepEqual((await visible()).rows, []);
			await db.query("select set_config('engine.user_id', $1, true)", [owner]);
			assert.ok((await visible()).rows.length);
			await db.query("set local engine.job = 'agent'");
			assert.deepEqual((await db.query(`select * from ${table}`)).rows, []);
		} finally {
			await db.query("rollback");
		}
	}
});

test("the engine role cannot insert another partner's Doc rows", async () => {
	const { rows } = await db.query<{ id: string }>(
		"insert into doc_conversation (owner_user_id) values ($1) returning id",
		[owner],
	);
	const conversation = rows[0]?.id;
	assert.ok(conversation);
	for (const [statement, values] of [
		["insert into doc_conversation (owner_user_id) values ($1)", [owner]],
		[
			`insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state)
		values ($1, $2, 1, gen_random_uuid(), 'example', 'Sample', 'failed')`,
			[conversation, owner],
		],
	] satisfies [string, string[]][]) {
		await db.query("begin; set local role engine");
		try {
			await db.query("select set_config('engine.user_id', $1, true)", [other]);
			await assert.rejects(db.query(statement, values), { code: "42501" });
		} finally {
			await db.query("rollback");
		}
	}
});

test("the database refuses a Doc conversation owned by a non-partner", async () => {
	await assert.rejects(
		db.query("insert into doc_conversation (owner_user_id) values ($1)", [
			nonPartner,
		]),
		{ code: "23503" },
	);
});

test("an answered proposal needs a matching save receipt at commit", async () => {
	await db.query("begin");
	try {
		await db.query(
			`with conversation as (
				insert into doc_conversation (owner_user_id) values ($1) returning id
			)
			insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key,
				request_hash, question, state, answer, confirmation_key)
			select id, $1, 1, gen_random_uuid(), 'example', 'Sample', 'answered', $2, gen_random_uuid()
			from conversation`,
			[
				owner,
				{
					kind: "answer",
					text: "A proposed note",
					sources: [],
					proposal: { kind: "note", text: "Sample" },
				},
			],
		);
		await assert.rejects(db.query("commit"), { code: "23503" });
	} finally {
		await db.query("rollback");
	}
});

test("only the latest 12 private answered turns provide follow-up context", async () => {
	const conversation = randomUUID();
	await db.query(
		"insert into doc_conversation (id, owner_user_id) values ($1, $2)",
		[conversation, owner],
	);
	await db.query(
		`insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash,
			question, state, answer)
		select $1, $2, position, gen_random_uuid(), 'example', 'Question ' || position,
			case when position = 15 then 'failed' else 'answered' end,
			case when position <> 15 then '{"kind":"refusal","text":"Sample","sources":[],"proposal":null}'::jsonb end
		from generate_series(1, 16) position`,
		[conversation, owner],
	);
	const history = (user: string) =>
		docLinkOwnerTransaction(connectionString, user, (tx) =>
			recentDocTurns(tx, conversation, 16),
		);
	assert.deepEqual(await history(other), []);
	const own = await history(owner);
	assert.deepEqual(
		own.map(({ question }) => question),
		Array.from({ length: 12 }, (_, i) => `Question ${i + 3}`),
	);
});

test("the claim-state migration preserves old turns and enforces one queued or working turn", async (t) => {
	const old = copyTest();
	await old.setup();
	t.after(old.cleanup);
	await old.db.query(`alter table reply_draft drop constraint reply_draft_confirmed_doc_turn_owner_fkey;
		drop function vendor_outreach_session(uuid);
		drop table doc_email_draft cascade;
		drop table doc_knowledge_revision, doc_skill_session, doc_chat_share;
		alter table home_update drop constraint home_update_doc_child, drop constraint home_update_doc_turn;
		drop table doc_standing_occurrence, doc_standing_job, doc_turn_attachment;
		drop table doc_child_job, doc_turn, doc_conversation`);
	await old.db.query(await readSchema("add-doc-conversations.sql"));
	const partner = randomUUID();
	const chat = randomUUID();
	const claim = randomUUID();
	await old.db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${partner}', 'person', 'Example Partner');
		insert into app_user (id, slug) values ('${partner}', 'joe');
		insert into doc_conversation (id, owner_user_id) values ('${chat}', '${partner}');
		insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash,
			question, state, claim_id, claim_until)
		values ('${chat}', '${partner}', 1, gen_random_uuid(), 'example', 'Existing question', 'working', '${claim}', 'infinity');
		commit;`);
	await old.db.query(await readSchema("add-doc-turn-claim.sql"));
	assert.deepEqual(
		(await old.db.query("select claim_id, claim_state, question from doc_turn"))
			.rows,
		[
			{
				claim_id: claim,
				claim_state: { reads: 0, sources: {} },
				question: "Existing question",
			},
		],
	);
	const queue = (position: number) =>
		old.db.query(
			`insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state)
			values ($1, $2, $3, gen_random_uuid(), 'example', 'Queued question', 'queued')`,
			[chat, partner, position],
		);
	await assert.rejects(queue(2), { code: "23505" });
	await assert.rejects(old.db.query("update doc_turn set claim_state = null"), {
		code: "23514",
	});
	await old.db.query(
		"update doc_turn set state = 'failed', claim_id = null, claim_until = null, claim_state = null",
	);
	await queue(2);
	await assert.rejects(queue(3), { code: "23505" });
	await assert.rejects(
		old.db.query(
			"update doc_turn set claim_state = '{}' where state = 'queued'",
		),
		{ code: "23514" },
	);
});

async function sharedDeal(name?: string) {
	const id = randomUUID();
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into deal (id, name, owner_user_id) select $1::uuid, $3, $2 from stamp`,
		[id, other, name ?? id],
	);
	return { ref: { kind: "deal", id }, href: `/deals?deal=${id}` };
}

async function exampleLead(
	name: string,
	kind: "person" | "company" = "company",
) {
	const id = randomUUID();
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true)), lead as (
			insert into party (id, kind, name, how_found)
			select $1, $2, $3, 'referral' from stamp returning id
		)
		insert into party_role (party_id, role, stage) select id, 'lead', 'qualified' from lead`,
		[id, kind, name],
	);
	return { ref: { kind: "lead", id }, href: `/leads?lead=${id}` };
}

async function exampleClient(name: string, kind = "company") {
	const id = randomUUID();
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true)), company as (
			insert into party (id, kind, name, how_found)
			select $1, $4, $2, 'referral' from stamp returning id
		), client_role as (
			insert into party_role (party_id, role) select id, 'client' from company returning party_id
		)
		insert into client (party_id, owner_user_id) select party_id, $3 from client_role`,
		[id, name, owner, kind],
	);
	return id;
}

test("Doc skill launches distinguish exact records and skills and keep sessions private", async () => {
	const name = "Example Hazel";
	const first = await sharedDeal(name);
	const second = await sharedDeal();
	await db.query(`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into phase (slug, label) select 'closed', 'Closed' from stamp on conflict do nothing`);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into deal_phase_change (deal_id, happened_at, phase)
		select $1, '2026-11-28', 'closed' from stamp`,
		[second.ref.id],
	);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		update deal set name = $2 from stamp where id = $1`,
		[second.ref.id, name],
	);
	const lead = await exampleLead(name);
	const send = client();
	const partner = client("dell");
	const path = `/skill-sessions/deal/${first.ref.id}/client_website` as const;
	const idle = {
		skill: "client_website",
		title: "Build client website for Example Hazel",
		record: { ...first, label: name },
		conversation_id: null,
		state: "not_started",
		completed_at: null,
	};
	assert.deepEqual(await send(path, 200), idle);
	const key = { idempotency_key: randomUUID() };
	const [launched, duplicate] = await Promise.all([
		send(path, 200, key),
		send(path, 200, key),
	]);
	assert.ok(launched.conversation_id);
	assert.deepEqual(launched, {
		...idle,
		conversation_id: launched.conversation_id,
		state: "working",
	});
	assert.deepEqual(duplicate, launched);
	assert.deepEqual(
		await send(path, 200, { idempotency_key: randomUUID() }),
		launched,
	);

	const otherSkill = await send(
		`/skill-sessions/deal/${first.ref.id}/compare_lois`,
		200,
		{ idempotency_key: randomUUID() },
	);
	const otherDeal = await send(
		`/skill-sessions/deal/${second.ref.id}/client_website`,
		200,
		{ idempotency_key: randomUUID() },
	);
	const otherKind = await send(
		`/skill-sessions/lead/${lead.ref.id}/lead_outreach`,
		200,
		{ idempotency_key: randomUUID() },
	);
	assert.equal(
		new Set([
			launched.conversation_id,
			otherSkill.conversation_id,
			otherDeal.conversation_id,
			otherKind.conversation_id,
		]).size,
		4,
	);
	assert.deepEqual(otherDeal.record, { ...second, label: name });
	assert.deepEqual(otherKind.record, { ...lead, label: name });
	await send(`/skill-sessions/lead/${lead.ref.id}/client_website`, 400, key);
	await send(`/skill-sessions/deal/${lead.ref.id}/client_website`, 404, key);
	assert.deepEqual(await partner(path, 200), idle);
	await partner(`/conversations/${launched.conversation_id}`, 404);
	assert.notEqual(
		(await partner(path, 200, key)).conversation_id,
		launched.conversation_id,
	);
});

test("Doc skill status follows the exact claim and reruns in the same chat", async () => {
	const send = client();
	const deal = await sharedDeal("Example Linden");
	const path = `/skill-sessions/deal/${deal.ref.id}/requirement_email` as const;
	const key = { idempotency_key: randomUUID() };
	const { conversation_id } = await send(path, 200, key);
	const chat = `/conversations/${conversation_id}` as const;
	const mac = await issue(owner);
	const first = await claim(mac);
	const context = { ...deal.ref, skill: "requirement_email" };
	const source = `deal:${deal.ref.id}`;
	assert.deepEqual(first.turn.context, context);
	assert.equal((await send(path, 200)).state, "working");
	await skillTool(mac, first.claim_id, "read", { source });
	assert.equal(
		(
			await complete(mac, {
				claim_id: first.claim_id,
				kind: "answered",
				answer: {
					kind: "clarification",
					text: "Who should receive it?",
					sources: [],
					proposal: null,
				},
			})
		).status,
		204,
	);
	assert.equal((await send(path, 200)).state, "waiting_on_you");
	await send("/turns", 400, {
		...question,
		conversation_id,
		context: { kind: "deal", id: randomUUID() },
	});
	await send("/turns", 202, { ...question, conversation_id });
	const second = await claim(mac);
	assert.deepEqual(second.turn.context, context);
	await skillTool(mac, second.claim_id, "read", { source });
	assert.equal(
		(
			await complete(mac, {
				claim_id: second.claim_id,
				kind: "answered",
				answer: {
					kind: "answer",
					text: "The result is ready.",
					sources: [source],
					proposal: null,
				},
			})
		).status,
		204,
	);
	assert.notEqual((await send(path, 200)).state, "done");
	await db.query(
		"update doc_skill_session set completed_position = 2, completed_at = '2026-11-29T18:00:00Z' where conversation_id = $1",
		[conversation_id],
	);
	const done = await send(path, 200);
	assert.equal(done.state, "done");
	assert.equal(
		new Date(done.completed_at ?? "").toISOString(),
		"2026-11-29T18:00:00.000Z",
	);
	assert.deepEqual(await send(path, 200, key), done);

	const rerun = { idempotency_key: randomUUID(), rerun: true };
	const again = await send(path, 200, rerun);
	assert.equal(again.conversation_id, conversation_id);
	assert.equal(again.state, "working");
	assert.equal(again.completed_at, null);
	assert.deepEqual(await send(path, 200, rerun), again);
	const turns = (await send(chat, 200)).turns;
	assert.deepEqual(
		turns.map((turn) => turn.context),
		[context, context, context],
	);
});

test("Doc skill turns preserve document chips on retry and keep later turns chip-free", async () => {
	const send = client();
	const deal = await sharedDeal("Example Document Deal");
	const skill = { ...deal.ref, skill: "compare_lois" };
	const { conversation_id } = await send(
		`/skill-sessions/deal/${deal.ref.id}/compare_lois`,
		200,
		{ idempotency_key: randomUUID() },
	);
	const mac = await issue(owner);
	const fail = async (claim_id: string) =>
		assert.equal(
			(await complete(mac, { claim_id, kind: "failed" })).status,
			204,
		);
	await fail((await claim(mac)).claim_id);

	const documents = [
		{
			document_id: randomUUID(),
			extraction_id: randomUUID(),
			name: "Example LOI.pdf",
		},
		{
			document_id: randomUUID(),
			extraction_id: null,
			name: "Example Scan.png",
		},
	];
	const context = { ...skill, documents };
	const ask = {
		...question,
		idempotency_key: randomUUID(),
		conversation_id,
		context,
	};
	const { turn } = await send("/turns", 202, ask);
	assert.deepEqual(turn.context, context);
	const first = await claim(mac);
	assert.deepEqual(first.turn.context, context);
	await fail(first.claim_id);
	await send("/turns", 409, {
		...ask,
		context: { ...context, documents: documents.slice(1) },
	});
	const retry = await send("/turns", 202, ask);
	assert.equal(retry.turn.id, turn.id);
	assert.deepEqual(retry.turn.context, context);
	const retried = await claim(mac);
	assert.deepEqual(retried.turn.context, context);
	await fail(retried.claim_id);

	for (const invalidContext of [
		{ ...context, id: randomUUID() },
		{ ...context, kind: "lead", skill: "lead_outreach" },
		{ ...context, skill: "requirement_email" },
		{ ...context, documents: [] },
		{ ...context, documents: Array(41).fill(documents[0]) },
		{ ...context, documents: [{ ...documents[0], document_id: "not-a-uuid" }] },
		{
			...context,
			documents: [{ ...documents[0], extraction_id: "not-a-uuid" }],
		},
		{ ...context, documents: [{ ...documents[0], name: " " }] },
	]) {
		await send("/turns", 400, {
			...ask,
			idempotency_key: randomUUID(),
			context: invalidContext,
		});
	}
	await send("/turns", 400, {
		...question,
		idempotency_key: randomUUID(),
		context,
	});

	const followUp = await send("/turns", 202, {
		...question,
		idempotency_key: randomUUID(),
		conversation_id,
	});
	assert.deepEqual(followUp.turn.context, skill);
	assert.deepEqual((await claim(mac)).turn.context, skill);
});

test("Catch me up saves a private sourced tour, binds each ask, and offers Rewrite on new deal activity", async (t) => {
	const deal = await sharedDeal("Example Call Prep Clinic");
	const differentDeal = await sharedDeal();
	const clientId = await exampleClient("Example Maple Group");
	const property = randomUUID();
	const offer = randomUUID();
	const lateStep = randomUUID();
	const recentCall = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into property (id, address) values ('${property}', '22 Example Way');
		insert into deal_property (deal_id, property_id) values ('${deal.ref.id}', '${property}');
		insert into deal_party (deal_id, party_id, role) values ('${deal.ref.id}', '${clientId}', 'client');
		insert into offer (id, deal_id, property_id, round, from_party_id, from_role, offered_at, rent_per_sf_yr)
			values ('${offer}', '${deal.ref.id}', '${property}', 1, '${clientId}', 'client', '2026-01-01', 24);
		insert into next_step (id, deal_id, what, owner_party_id, due_on)
			values ('${lateStep}', '${deal.ref.id}', 'Review the offer', '${owner}', '2026-01-02');
		insert into activity (id, kind, happened_at, summary)
			values ('${recentCall}', 'call', '2026-01-03T18:00Z', 'Discussed the offer by phone.');
		insert into activity_about (activity_id, deal_id) values ('${recentCall}', '${deal.ref.id}');
		with messages as (
			insert into activity (kind, happened_at, summary)
			select 'email', '2026-01-04T18:00Z'::timestamptz + n * interval '1 day', 'Offer update'
			from generate_series(0, 3) as n returning id
		), emails as (
			insert into email (activity_id, message_id, sender, subject, body)
			select id, id || '@example.test', 'broker@example.test', 'Offer update', 'An update.'
			from messages returning activity_id
		)
		insert into activity_about (activity_id, deal_id)
			select activity_id, '${deal.ref.id}' from emails;
		commit;`);
	const path = `/skill-sessions/deal/${deal.ref.id}/catch_me_up` as const;
	const otherPath =
		`/skill-sessions/deal/${differentDeal.ref.id}/catch_me_up` as const;
	const source = `deal:${deal.ref.id}`;
	const joe = client();
	const dell = client("dell");
	const joeLink = await issue(owner);
	const dellLink = await issue(other);
	const kinds = ["status", "last_offer", "late_work", "look_closely"];
	await db.query(`insert into doc_preference (key, scope, owner_user_id, value, changed_by_user_id) values
		('draft_length', 'personal', '${owner}', 'short', '${owner}'),
		('draft_length', 'personal', '${other}', 'detailed', '${other}'),
		('deal_comparison_format', 'team', null, 'one_section_per_deal', '${owner}')`);
	t.after(() => db.query("delete from doc_preference"));
	const addNote = (id: string, summary: string) =>
		db.query(
			`with stamp as (select set_config('engine.job', 'old_system', true)), note as (
			insert into activity (kind, happened_at, summary)
			select 'note', '2026-01-01', $2 from stamp returning id
		)
		insert into activity_about (activity_id, deal_id, created_at)
		select id, $1, clock_timestamp() from note`,
			[id, summary],
		);
	const useTool = async (
		credential: string,
		claimId: string,
		name: string,
		args: object,
	) => {
		const response = await mac.request(
			"/mcp",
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
			{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
		);
		assert.equal(response.status, 200);
		const { result } = await response.json<{
			result: { isError?: boolean; content: { text: string }[] };
		}>();
		assert.ok(!result.isError, JSON.stringify(result));
		return JSON.parse(result.content[0]?.text ?? "null");
	};
	const save = async (
		send: typeof joe,
		credential: string,
		wording: string,
		rerun = false,
	) => {
		const launching = await send(path, 200, {
			idempotency_key: randomUUID(),
			rerun,
		});
		const work = await claim(credential);
		assert.deepEqual(work.turn.context, { ...deal.ref, skill: "catch_me_up" });
		assert.partialDeepStrictEqual(work, {
			preference_details: [
				{
					key: "deal_comparison_format",
					scope: "team",
					value: "one_section_per_deal",
				},
				{
					key: "draft_length",
					scope: "personal",
					value: credential === joeLink ? "short" : "detailed",
				},
			],
		});
		if (rerun) assert.equal(launching.tour?.rewrite_suggested, true);
		const read = (source: string) =>
			useTool(credential, work.claim_id, "read", { source });
		assert.equal(await read(`deal:${differentDeal.ref.id}`), null);
		const facts = await read(source);
		assert.partialDeepStrictEqual(facts, {
			ref: deal.ref,
			last_offer: { id: offer, round: 1 },
			late_work: [{ id: lateStep, description: "Review the offer" }],
		});
		assert.deepEqual(
			facts.activity.map(({ summary }: { summary: string }) => summary),
			[
				"Offer update",
				"Offer update",
				"Offer update",
				"Offer update",
				"Discussed the offer by phone.",
			],
		);
		const stops = kinds.map((kind) => ({
			kind,
			text: `${wording} ${kind}`,
			sources: [source],
		}));
		const answer = { kind: "answer", text: wording, sources: [source], stops };
		const finish = (answer: object) =>
			complete(credential, {
				kind: "answered",
				claim_id: work.claim_id,
				answer,
			});
		assert.equal(
			(await finish({ ...answer, stops: stops.slice(1) })).status,
			422,
		);
		assert.equal(
			(
				await finish({
					...answer,
					stops: stops.map((stop) => ({ ...stop, sources: ["unread"] })),
				})
			).status,
			422,
		);
		const validated = await useTool(
			credential,
			work.claim_id,
			"validate_answer",
			answer,
		);
		assert.equal((await finish(validated)).status, 204);
		const saved = await send(path, 200);
		assert.equal(saved.conversation_id, launching.conversation_id);
		assert.equal(saved.state, "done");
		const tour = saved.tour;
		assert.ok(tour);
		assert.equal(tour.turn_id, work.turn.id);
		assert.equal(saved.completed_at, tour.saved_at);
		assert.equal(tour.rewrite_suggested, false);
		assert.deepEqual(
			tour.stops,
			stops.map(({ kind, text }) => ({
				kind,
				text,
				sources: [{ ...deal, label: "Example Call Prep Clinic" }],
				ask_about_this: {
					...deal.ref,
					tour_turn_id: work.turn.id,
					tour_stop: kind,
				},
			})),
		);
		return tour;
	};

	const first = await save(joe, joeLink, "First partner's tour");
	assert.equal((await dell(path, 200)).tour, null);
	await db.query(`alter table doc_skill_session disable row level security;
		alter table doc_turn disable row level security`);
	try {
		assert.equal((await dell(path, 200)).tour, null);
	} finally {
		await db.query(`alter table doc_skill_session enable row level security;
			alter table doc_turn enable row level security`);
	}
	await dell("/turns", 404, {
		...question,
		idempotency_key: randomUUID(),
		context: first.stops[0]?.ask_about_this,
	});
	const second = await save(dell, dellLink, "Second partner's tour");
	assert.deepEqual((await joe(path, 200)).tour, first);
	assert.deepEqual((await dell(path, 200)).tour, second);
	for (const send of [joe, dell])
		assert.equal((await send(otherPath, 200)).tour, null);
	for (const stop of first.stops) {
		assert.ok(stop);
		const ask = await joe("/turns", 202, {
			...question,
			idempotency_key: randomUUID(),
			context: stop.ask_about_this,
		});
		const work = await claim(joeLink);
		const { ask_about_this, kind, ...evidence } = stop;
		assert.deepEqual(work.turn.context, {
			...ask_about_this,
			tour_evidence: { kind, ...evidence },
		});
		assert.equal(work.turn.id, ask.turn.id);
		assert.equal(
			(await complete(joeLink, { kind: "failed", claim_id: work.claim_id }))
				.status,
			204,
		);
	}
	await joe("/turns", 404, {
		...question,
		idempotency_key: randomUUID(),
		context: { ...first.stops[0]?.ask_about_this, id: differentDeal.ref.id },
	});
	await addNote(differentDeal.ref.id, "Activity on a different deal");
	assert.equal((await joe(path, 200)).tour?.rewrite_suggested, false);
	await addNote(deal.ref.id, "Newly filed activity on this deal");
	assert.equal((await joe(path, 200)).tour?.rewrite_suggested, true);
	assert.equal((await dell(path, 200)).tour?.rewrite_suggested, true);
	const refresh = await save(joe, joeLink, "Rewritten tour", true);
	assert.notEqual(refresh.turn_id, first.turn_id);
	assert.deepEqual((await joe(path, 200)).tour, refresh);
	assert.deepEqual((await dell(path, 200)).tour, {
		...second,
		rewrite_suggested: true,
	});
});

async function exampleOutreachVendor(address = "second@example.test") {
	const [vendor, held, free, outsider] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	await db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing;
		insert into party (id, kind, name) values
			('${vendor}', 'company', 'Example Firm'), ('${held}', 'person', 'Example First'),
			('${free}', 'person', 'Example Second'), ('${outsider}', 'person', 'Example Outsider');
		insert into party_role (party_id, role) values ('${vendor}', 'vendor');
		insert into party_company (person_id, company_id) values
			('${held}', '${vendor}'), ('${free}', '${vendor}');
		insert into party_email (party_id, address, label) values
			('${held}', 'first@example.test', 'work'), ('${free}', '${address}', 'work'),
			('${outsider}', 'outsider@example.test', 'work');
		commit;`);
	return { vendor, held, free, outsider };
}

test("vendor outreach rechecks the selected contact and firm after launch", async () => {
	const { vendor, held, free, outsider } = await exampleOutreachVendor();
	const send = client();
	const path = `/skill-sessions/vendor/${vendor}/vendor_outreach` as const;
	const key = { idempotency_key: randomUUID() };
	const post = await send(path, 200, key);
	assert.deepEqual(post.record, {
		ref: { kind: "vendor", id: vendor },
		label: "Example Firm",
		href: `/vendors?record=${vendor}`,
	});
	assert.equal(post.title, "Email to Example Firm");
	assert.ok(post.conversation_id);
	const reopened = await send(chatPath(post.conversation_id), 200);
	assert.equal(reopened.conversation.title, post.title);
	assert.equal(
		(await send(path, 200, { idempotency_key: randomUUID() })).conversation_id,
		post.conversation_id,
	);
	const recheck = `${path}/recipient`;
	const first = { contact_id: held, email: "first@example.test" };
	const second = { contact_id: free, email: "second@example.test" };
	const ready = { readiness: "ready", hold_reason: null };
	assert.deepEqual(await send(recheck, 200, first), ready);
	assert.equal(
		(
			await send(recheck, 400, {
				contact_id: outsider,
				email: "outsider@example.test",
			})
		).error,
		"invalid_field_value",
	);
	assert.equal(
		(await send(recheck, 400, { ...first, email: second.email })).error,
		"invalid_field_value",
	);

	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into do_not_contact (party_id, reason) select $1, 'Example new contact hold' from stamp`,
		[held],
	);
	assert.partialDeepStrictEqual(await send(recheck, 409, first), {
		readiness: "blocked",
		hold_reason: "Example new contact hold",
	});
	assert.deepEqual(await send(recheck, 200, second), ready);

	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into do_not_contact (party_id, reason) select $1, 'Example new firm hold' from stamp`,
		[vendor],
	);
	const blocked = {
		readiness: "blocked",
		hold_reason: "Example new firm hold",
	};
	assert.partialDeepStrictEqual(await send(recheck, 409, second), blocked);
	assert.partialDeepStrictEqual(await send(path, 409, key), blocked);
	const otherPartner = client("dell");
	assert.partialDeepStrictEqual(
		await otherPartner(path, 409, { idempotency_key: randomUUID() }),
		blocked,
	);
	assert.equal((await otherPartner(path, 200)).conversation_id, null);
});

test("vendor outreach refuses to launch when every address is held or missing", async () => {
	const { vendor, held, free } = await exampleOutreachVendor();
	const send = client();
	const path = `/skill-sessions/vendor/${vendor}/vendor_outreach` as const;
	await db.query(
		`begin; set local engine.job = 'old_system';
		delete from party_email where party_id = '${free}';
		insert into do_not_contact (party_id, reason) values ('${held}', 'Example only contact hold');
		commit;`,
	);
	const key = { idempotency_key: randomUUID() };
	assert.partialDeepStrictEqual(await send(path, 409, key), {
		readiness: "blocked",
		hold_reason: "Example only contact hold",
	});
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		delete from party_email using stamp where party_id = $1`,
		[held],
	);
	assert.partialDeepStrictEqual(await send(path, 409, key), {
		readiness: "no_email",
		hold_reason: null,
	});
	assert.equal((await send(path, 200)).conversation_id, null);
});

test("the outreach claim reads only its exact vendor and current eligible addresses", async () => {
	const { vendor, held, free } = await exampleOutreachVendor();
	const { vendor: unrelated } = await exampleOutreachVendor();
	const send = client();
	const { conversation_id } = await send(
		`/skill-sessions/vendor/${vendor}/vendor_outreach`,
		200,
		{ idempotency_key: randomUUID() },
	);
	assert.ok(conversation_id);
	const credential = await issue(owner);
	const { claim_id, turn } = await claim(credential);
	assert.deepEqual(turn.context, {
		kind: "vendor",
		id: vendor,
		skill: "vendor_outreach",
	});
	const read = async (id: string) => {
		const response = await mac.request(
			"/mcp",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Doc-Claim-Id": claim_id,
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: { name: "read", arguments: { source: `vendor:${id}` } },
				}),
			},
			{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
		);
		assert.equal(response.status, 200);
		const { result } = await response.json<{
			result: { isError?: boolean; content: { text: string }[] };
		}>();
		assert.ok(!result.isError, JSON.stringify(result));
		return JSON.parse(result.content[0]?.text ?? "null");
	};
	assert.equal(await read(unrelated), null);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true)),
		hold as (
			insert into do_not_contact (party_id, reason) select $1, 'Example hold' from stamp
		), note as (
			insert into activity (kind, happened_at, summary)
			select 'note', now(), 'Example relationship note' from stamp returning id
		)
		insert into activity_about (activity_id, party_id) select id, $2 from note`,
		[held, vendor],
	);
	assert.partialDeepStrictEqual(await read(vendor), {
		ref: { kind: "vendor", id: vendor },
		eligible_contacts: [
			{
				contact_id: free,
				name: "Example Second",
				email: "second@example.test",
			},
		],
		activity: [{ summary: "Example relationship note" }],
	});
	assert.equal(
		(await send(chatPath(conversation_id), 200)).turns[0]?.id,
		turn.id,
	);
});

test("Doc vendor and deal tour migrations preserve saved sessions and match fresh storage on rerun", async () => {
	const prior = copyTest();
	await prior.setup();
	try {
		await prior.db.query(
			"drop function vendor_outreach_session(uuid); drop table doc_skill_session",
		);
		await prior.db.query(await readSchema("add-doc-skill-sessions.sql"));
		const [partner, deal, chat] = [randomUUID(), randomUUID(), randomUUID()];
		await prior.db.query(`begin; set local engine.job = 'old_system';
			insert into party (id, kind, name) values ('${partner}', 'person', 'Example Partner');
			insert into app_user (id, slug) values ('${partner}', 'joe');
			insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${partner}');
			insert into doc_conversation (id, owner_user_id) values ('${chat}', '${partner}');
			insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state, answer)
				values ('${chat}', '${partner}', 1, gen_random_uuid(), 'example', 'Example request', 'answered', '{"kind":"answer"}');
			insert into doc_skill_session (conversation_id, owner_user_id, skill, deal_id, completed_position, completed_at)
				values ('${chat}', '${partner}', 'compare_lois', '${deal}', 1, '2026-11-29T18:00:00Z');
			commit;`);
		const migration = await readSchema("add-doc-vendor-outreach.sql");
		await prior.db.query(migration);
		await prior.db.query(migration);
		const catalog = (database: typeof db) =>
			database.query<{ name: string; definition: string }>(`
			select a.attname as name,
				concat_ws(':', format_type(a.atttypid, a.atttypmod), a.attnotnull,
					pg_get_expr(d.adbin, d.adrelid), a.attacl) as definition
			from pg_attribute a left join pg_attrdef d on (d.adrelid, d.adnum) = (a.attrelid, a.attnum)
			where a.attrelid = 'next.doc_skill_session'::regclass and a.attnum > 0 and not a.attisdropped
			union all
			select conname, pg_get_constraintdef(oid) from pg_constraint
			where conrelid = 'next.doc_skill_session'::regclass
			union all
			select policyname, concat_ws(':', roles, qual, with_check) from pg_policies
			where schemaname = 'next' and tablename = 'doc_skill_session'
			union all
			select relname, concat_ws(':', relacl, relrowsecurity) from pg_class
			where oid = 'next.doc_skill_session'::regclass
			union all
			select proname, concat_ws(':', pg_get_functiondef(oid), proacl) from pg_proc
			where oid = 'next.vendor_outreach_session(uuid)'::regprocedure
			order by name, definition
		`);
		const fresh = (await catalog(db)).rows;
		assert.deepEqual(
			(await catalog(prior.db)).rows,
			fresh.map((entry) =>
				entry.name === "doc_skill_session_record"
					? {
							...entry,
							definition: entry.definition.replace(", 'catch_me_up'::text", ""),
						}
					: entry,
			),
		);
		const { rows } = await prior.db.query(`
			select conversation_id, deal_id, vendor_id, completed_position, completed_at::text
			from doc_skill_session
		`);
		assert.deepEqual(rows, [
			{
				conversation_id: chat,
				deal_id: deal,
				vendor_id: null,
				completed_position: 1,
				completed_at: "2026-11-29 18:00:00+00",
			},
		]);
		const tourMigration = await readSchema("add-doc-deal-tours.sql");
		await prior.db.query(tourMigration);
		assert.deepEqual((await catalog(prior.db)).rows, fresh);
		await prior.db.query(`with chat as (
			insert into doc_conversation (owner_user_id) values ('${partner}') returning id
		)
		insert into doc_skill_session (conversation_id, owner_user_id, skill, deal_id)
			select id, '${partner}', 'catch_me_up', '${deal}' from chat`);
		const sessions = () =>
			prior.db.query(
				"select * from doc_skill_session order by conversation_id",
			);
		const populated = (await sessions()).rows;
		await prior.db.query(tourMigration);
		assert.deepEqual((await catalog(prior.db)).rows, fresh);
		assert.deepEqual((await sessions()).rows, populated);
		for (const database of [db, prior.db]) {
			const {
				rows: [access],
			} = await database.query(`
				select has_function_privilege('engine_reader', 'next.vendor_outreach_session(uuid)', 'execute') as read_status,
					has_table_privilege('engine_reader', 'next.doc_skill_session', 'select') as read_sessions,
					has_table_privilege('engine_reader', 'next.doc_turn', 'select') as read_turns,
					has_table_privilege('engine_reader', 'next.doc_conversation', 'select') as read_chats
			`);
			assert.deepEqual(access, {
				read_status: true,
				read_sessions: false,
				read_turns: false,
				read_chats: false,
			});
		}
	} finally {
		await prior.cleanup();
	}
});

test("a first question and follow-ups cite the exact records and ask which lead when names match", async () => {
	const send = client();
	const credential = await issue(owner);
	const shared = await sharedDeal();
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		update deal set name = 'Example Cedar Lease' from stamp where id = $1`,
		[shared.ref.id],
	);
	const north = await exampleLead("Example Juniper", "person");
	const south = await exampleLead("Example Juniper", "person");
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into deal_party (deal_id, party_id, role) select $1, $2, 'lead' from stamp`,
		[shared.ref.id, south.ref.id],
	);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		update party set city = case id when $1 then 'Sample North' else 'Sample South' end
		from stamp where id in ($1, $2)`,
		[north.ref.id, south.ref.id],
	);
	const mcp = (claim_id: string) => async (name: string, args: object) => {
		const response = await mac.request(
			"/mcp",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Doc-Claim-Id": claim_id,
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
			{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
		);
		const { result } = await response.json<{
			result: { isError?: boolean; content: { text: string }[] };
		}>();
		assert.ok(!result.isError, JSON.stringify(result));
		return JSON.parse(result.content[0]?.text ?? "null");
	};
	let chat: string | undefined;
	async function ask(
		question: string,
		model: (
			tool: ReturnType<typeof mcp>,
			cited: { ref: { id: string }; label: string }[],
		) => Promise<object>,
	) {
		const queued = await send("/turns", 202, {
			idempotency_key: randomUUID(),
			question,
			...(chat && { conversation_id: chat }),
		});
		chat = queued.conversation_id;
		const work = await claim(credential);
		assert.equal(work.turn.question, question);
		const cited = work.history.at(-1)?.answer.sources ?? [];
		const answer = await model(mcp(work.claim_id), cited);
		const finished = await complete(credential, {
			kind: "answered",
			claim_id: work.claim_id,
			answer,
		});
		assert.equal(finished.status, 204);
		const { turns } = await send(`/conversations/${chat}`, 200);
		return turns.at(-1)?.answer;
	}
	const cite = (tool: ReturnType<typeof mcp>, source: string) =>
		tool("validate_answer", {
			kind: "answer",
			text: "Sample",
			sources: [source],
		});
	const dealSource = { ...shared, label: "Example Cedar Lease" };

	const first = await ask("Who owns Example Cedar Lease?", async (tool) => {
		const [match] = await tool("find", {
			query: "Example Cedar Lease",
			kind: "deal",
		});
		assert.equal(
			(await tool("read", { source: match.source })).owner,
			"Example Two",
		);
		return cite(tool, match.source);
	});
	assert.deepEqual(first, {
		kind: "answer",
		text: "Sample",
		sources: [dealSource],
		proposal: null,
	});

	const followUp = await ask(
		"What else should I know about it?",
		async (tool, cited) => {
			const [previous] = cited;
			const [match] = await tool("find", {
				query: previous?.ref.id,
				kind: "deal",
			});
			await tool("read", { source: match.source });
			return cite(tool, match.source);
		},
	);
	assert.deepEqual(followUp, first);

	const choice = await ask("How is Example Juniper doing?", async (tool) => {
		const clarification = await tool("find", {
			query: "Example Juniper",
			kind: "lead",
		});
		assert.equal(clarification.kind, "clarification");
		return tool("validate_answer", {
			kind: "answer",
			text: "Guessed.",
			sources: [],
		});
	});
	assert.deepEqual(choice, {
		kind: "clarification",
		text: "Which of these records did you mean?",
		sources: [
			{
				...north,
				label: "Example Juniper",
				city: "Sample North",
				deal_count: 0,
			},
			{
				...south,
				label: "Example Juniper",
				city: "Sample South",
				deal_count: 1,
			},
		].sort((a, b) => (a.ref.id < b.ref.id ? -1 : 1)),
		proposal: null,
	});

	const picked = await ask("The one in Sample South.", async (tool, cited) => {
		const chosen = cited.find(
			(record) => "city" in record && record.city === "Sample South",
		);
		const [match] = await tool("find", {
			query: chosen?.ref.id,
			kind: "lead",
		});
		assert.equal(
			(await tool("read", { source: match.source })).stage,
			"Qualified",
		);
		return cite(tool, match.source);
	});
	assert.deepEqual(picked, {
		kind: "answer",
		text: "Sample",
		sources: [{ ...south, label: "Example Juniper" }],
		proposal: null,
	});

	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		update party set name = case id when $1 then 'Juniper Medical' else 'Juniper Clinic' end
		from stamp where id in ($1, $2)`,
		[north.ref.id, south.ref.id],
	);
	const differentNames = await ask(
		"Which Juniper is this about?",
		async (tool) => {
			const matches = await tool("find", { query: "Juniper", kind: "lead" });
			assert.ok(Array.isArray(matches));
			return tool("validate_answer", {
				kind: "clarification",
				text: "Which Juniper did you mean?",
				sources: matches.map((match) => match.source),
			});
		},
	);
	assert.deepEqual(differentNames, {
		kind: "clarification",
		text: "Which Juniper did you mean?",
		sources: [
			{
				...south,
				label: "Juniper Clinic",
				city: "Sample South",
				deal_count: 1,
			},
			{
				...north,
				label: "Juniper Medical",
				city: "Sample North",
				deal_count: 0,
			},
		],
		proposal: null,
	});
});

async function answeredProposal(proposal: object, partner = owner) {
	const id = randomUUID();
	const conversation_id = randomUUID();
	const answer = {
		kind: "answer",
		text: "Proposed save",
		sources: [],
		proposal,
	};
	await db.query(
		`with conversation as (
			insert into doc_conversation (id, owner_user_id) values ($1, $2) returning id
		)
		insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key,
			request_hash, question, state, answer)
		select $3, id, $2, 1, gen_random_uuid(), 'example', 'Sample', 'answered', $4
		from conversation`,
		[conversation_id, partner, id, answer],
	);
	return { id, conversation_id, path: `/turns/${id}/confirmation` as const };
}

const nextStepProposal = {
	kind: "next_step",
	what: "Call next week",
	due_on: null,
};

async function exampleSavePlan() {
	const client_id = await exampleClient("Example Plan Client");
	const contact = await exampleLead("Example Plan Contact", "person");
	await db.query(`begin; set local engine.job = 'old_system';
		insert into phase (slug, label) values ('research', 'Research')
		on conflict do nothing;
		insert into role (slug, label) values ('client_contact', 'Client contact')
		on conflict do nothing; commit`);
	const client = {
		ref: { kind: "client", id: client_id },
		label: "Example Plan Client",
		href: `/clients?record=${client_id}`,
	};
	const person = { ...contact, label: "Example Plan Contact" };
	const target = { line_id: "deal" };
	const proposal = {
		kind: "save_plan",
		lines: [
			{
				line_id: "deal",
				kind: "new_deal",
				client,
				fields: {
					name: `Example Plan ${client_id}`,
					phase: "research",
					owner: "joe",
				},
			},
			{ line_id: "contact", kind: "client_contact", target, contact: person },
			...["expiry", "review", "signing"].map((line_id, index) => ({
				line_id,
				kind: "critical_date",
				target,
				fields: {
					kind: "loi_expiry",
					due_on: `2027-02-1${index}`,
					source: "Example LOI",
					note: line_id,
				},
			})),
		],
	};
	return { proposal, client, person };
}

test("Doc opens and revises an approved plan's requirement draft in a reply-linked chat", async () => {
	const { proposal: setup, client: company, person } = await exampleSavePlan();
	const draftLine = {
		line_id: "requirement",
		kind: "requirement_email",
		target: { line_id: "deal" },
		fields: {
			recipients: ["initial@example.test"],
			subject: "Initial subject",
			body: "Initial body",
		},
	};
	const proposal = { ...setup, lines: [...setup.lines, draftLine] };
	const send = client();
	const replyId = await storeJobDraft(await replyEmail());
	const ask = await send("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "Set up the example deal and its LOI dates.",
		context: { kind: "reply_draft", id: replyId, version: 1 },
	});
	const credential = await issue(owner);
	const { claim_id } = await claim(credential);
	await db.query(
		`update doc_turn set claim_state = claim_state || jsonb_build_object('sources', $2::jsonb)
		where claim_id = $1`,
		[
			claim_id,
			{
				[`client:${company.ref.id}`]: company,
				[`lead:${person.ref.id}`]: person,
			},
		],
	);
	const finish = (proposal: object) =>
		complete(credential, {
			kind: "answered",
			claim_id,
			answer: {
				kind: "answer",
				text: "Example plan",
				sources: [company, person],
				proposal,
			},
		});
	const [deal, contact, ...dates] = proposal.lines;
	assert.equal(
		(await finish({ ...proposal, lines: [contact, deal, ...dates] })).status,
		422,
	);
	const unverified = { ...company, ref: { ...company.ref, id: randomUUID() } };
	assert.equal(
		(
			await finish({
				...proposal,
				lines: [{ ...deal, client: unverified }, contact, ...dates],
			})
		).status,
		422,
	);
	assert.equal(
		(
			await finish({
				...proposal,
				lines: [...proposal.lines, { kind: "reply_draft", line_id: "mail" }],
			})
		).status,
		422,
	);
	assert.equal(
		(
			await finish({
				...proposal,
				lines: [...proposal.lines, { ...draftLine, line_id: "second-mail" }],
			})
		).status,
		422,
	);
	const tool = await mac.request(
		"/mcp",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Doc-Claim-Id": claim_id,
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: {
					name: "propose_save",
					arguments: {
						...proposal,
						lines: [
							{ ...deal, client: `client:${company.ref.id}` },
							{ ...contact, contact: `lead:${person.ref.id}` },
							...dates,
						],
					},
				},
			}),
		},
		{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
	);
	assert.equal(tool.status, 200);
	const { result: toolResult } = await tool.json<{
		result: { isError?: boolean; content: { text: string }[] };
	}>();
	assert.ok(
		!toolResult.isError,
		toolResult.content[0]?.text ?? "Expected a save plan",
	);
	const offered = JSON.parse(toolResult.content[0]?.text ?? "null");
	assert.deepEqual(offered, proposal);
	assert.equal((await finish(offered)).status, 204);
	const preview = await send(sharePreview(ask.conversation_id), 200, {
		recipient_user_id: other,
	});
	assert.deepEqual(preview.turns, []);
	assert.equal(preview.withheld_turn_count, 1);
	const draftPath = `/email-drafts/${ask.turn.id}` as const;
	await send(draftPath, 404);
	const approvalPath = `/turns/${ask.turn.id}/confirmation` as const;
	const approval = {
		idempotency_key: randomUUID(),
		edits: {
			lines: [
				{ line_id: draftLine.line_id, edits: docEmailValues },
				{ line_id: "expiry" },
				{ line_id: "contact" },
				{ line_id: "deal" },
			],
		},
	};
	await send(approvalPath, 400, {
		...approval,
		edits: {
			lines: [
				{ line_id: draftLine.line_id, edits: { target: draftLine.target } },
			],
		},
	});
	const { result } = await send(approvalPath, 200, approval);
	const lines = (result as PlanReceipt).lines;
	assert.deepEqual(
		lines.map(({ status }) => status),
		["applied", "applied", "applied", "skipped", "skipped", "applied"],
	);
	const dealId = lines[0]?.result?.id;
	assert.ok(dealId);
	assert.equal(lines[1]?.result?.deal_id, dealId);
	assert.equal(lines[2]?.result?.deal_id, dealId);
	assert.deepEqual(lines.at(-1)?.result, {
		kind: "requirement_email",
		id: ask.turn.id,
		deal_id: dealId,
		href: `/api/engine/doc${draftPath}`,
	});
	assert.equal(lines.at(-1)?.undo, undefined);
	const card = await send(draftPath, 200);
	assert.partialDeepStrictEqual(card, {
		id: ask.turn.id,
		conversation_id: ask.conversation_id,
		target_kind: "deal",
		target_id: dealId,
		mailbox_user_id: owner,
		approved: false,
		version: 1,
		...docEmailValues,
		copies: [],
	});
	assert.deepEqual(
		(await docEmailJob("/doc-email-releases", 200)).releases,
		[],
	);
	assert.deepEqual(await send(approvalPath, 200, approval), {
		result,
		replayed: true,
	});
	assert.deepEqual(
		(await docEmailJob("/doc-email-releases", 200)).releases,
		[],
	);
	const chat = await send(`/conversations/${ask.conversation_id}`, 200);
	assert.deepEqual(chat.turns[0]?.email_draft, card);
	assert.deepEqual(chat.turns[0]?.confirmation, result);
	const saved = docEmailCard.parse(
		await send(`${draftPath}/edit`, 200, {
			idempotency_key: randomUUID(),
			version: 1,
			subject: "Final subject",
		}),
	);
	assert.equal(saved.version, 2);
	assert.equal(saved.subject, "Final subject");
	assert.deepEqual(
		(await docEmailJob("/doc-email-releases", 200)).releases,
		[],
	);
	const revise = {
		idempotency_key: randomUUID(),
		conversation_id: ask.conversation_id,
		question: "Change only the draft subject.",
		context: {
			kind: "deal",
			skill: "requirement_email",
			id: dealId,
			email_revision: {
				draft_id: ask.turn.id,
				version: saved.version,
				fields: ["subject"],
			},
		},
	};
	const decoy = await sharedDeal();
	await send("/turns", 404, {
		...revise,
		context: { ...revise.context, id: decoy.ref.id },
	});
	await client("dell")("/turns", 404, revise);
	const stale = await send("/turns", 409, {
		...revise,
		context: {
			...revise.context,
			email_revision: { ...revise.context.email_revision, version: 1 },
		},
	});
	assert.equal(stale.error, "version_conflict");
	const queued = await send("/turns", 202, revise);
	assert.equal(queued.conversation_id, ask.conversation_id);
	assert.deepEqual(queued.turn.context, revise.context);
	await send("/turns", 400, {
		...revise,
		idempotency_key: randomUUID(),
		context: { ...revise.context, version: 1 },
	});
	const revision = await claim(credential);
	assert.partialDeepStrictEqual(revision.turn.context, {
		email_revision: { ...docEmailValues, subject: saved.subject },
	});
	const revisedSubject = "Revised requirements";
	const revised = await complete(credential, {
		claim_id: revision.claim_id,
		kind: "answered",
		answer: {
			kind: "answer",
			text: "I revised the subject.",
			sources: [],
			proposal: { kind: "new_email_revision", subject: revisedSubject },
		},
	});
	assert.equal(revised.status, 204, await revised.text());
	assert.partialDeepStrictEqual(await send(draftPath, 200), {
		...docEmailValues,
		subject: revisedSubject,
		version: 3,
		copies: [],
	});
	assert.deepEqual(
		(await docEmailJob("/doc-email-releases", 200)).releases,
		[],
	);
	const sendApproval = {
		...docEmailValues,
		subject: revisedSubject,
		idempotency_key: randomUUID(),
		version: 3,
	};
	await client("dell")(`${draftPath}/approval`, 404, sendApproval);
	const approved = docEmailCard.parse(
		await send(`${draftPath}/approval`, 200, sendApproval),
	);
	const [copy] = approved.copies;
	assert.ok(copy);
	const releasePath = `/reply-drafts/${copy.draft_id}`;
	const lease = await docEmailJob(`${releasePath}/claim`, 200, {
		version: copy.version,
	});
	assert.partialDeepStrictEqual(lease.manifest, {
		kind: "doc_new_email",
		doc_email_draft_id: ask.turn.id,
		target_kind: "deal",
		target_id: dealId,
		to: copy.recipient,
		subject: revisedSubject,
		body: docEmailValues.body,
	});
	assert.equal(
		(
			await docEmailJob(`${releasePath}/dispatch`, 200, {
				version: copy.version,
				attempt_id: randomUUID(),
				claim_token: lease.claim_token,
				manifest_sha256: lease.manifest_sha256,
			})
		).granted,
		true,
	);
	assert.deepEqual(
		(await client()(`/conversations/${ask.conversation_id}`, 200)).turns[0]
			?.answer,
		{
			kind: "answer",
			text: "Example plan",
			sources: [company, person],
			proposal,
		},
	);
});

type PlanReceipt = {
	kind: "save_plan";
	lines: {
		line_id: string;
		status: string;
		error?: string;
		idempotency_key?: string;
		result?: { id: string; deal_id: string };
		undo?: { idempotency_key: string };
		undone?: true;
	}[];
};

async function exampleCompanyContact(name: string) {
	const companyId = await exampleClient("Example Contact Practice");
	const personId = randomUUID();
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true)), person as (
			insert into party (id, kind, name) select $1, 'person', $2 from stamp returning id
		)
		insert into party_company (person_id, company_id) select id, $3 from person`,
		[personId, name, companyId],
	);
	await db.query(`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into role (slug, label) select 'client_contact', 'Client contact' from stamp on conflict do nothing`);
	return {
		ref: { kind: "contact", id: personId },
		label: name,
		href: `/relationships?node=party:${personId}`,
	};
}

test("Doc finds a company contact by name and ID, then links and undoes the exact person", async () => {
	const name = "Example Practice Coordinator";
	const contact = await exampleCompanyContact(name);
	const personId = contact.ref.id;
	const target = await sharedDeal("Example Contact Deal");
	const send = client();
	const { turn } = await send("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "Link the practice coordinator to the deal.",
	});
	const credential = await issue(owner);
	const { claim_id } = await claim(credential);
	async function tool<T>(name: string, args: object): Promise<T> {
		const response = await mac.request(
			"/mcp",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Doc-Claim-Id": claim_id,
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
			{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
		);
		assert.equal(response.status, 200);
		const { result } = await response.json<{
			result: { isError?: boolean; content: { text: string }[] };
		}>();
		assert.ok(!result.isError, JSON.stringify(result));
		return JSON.parse(result.content[0]?.text ?? "null");
	}
	const contactKey = `contact:${personId}`;
	const targetKey = `deal:${target.ref.id}`;
	const exact = await tool<object[]>("find", { query: personId, kind: "all" });
	assert.deepEqual(exact, [
		{ ...contact, source: contactKey, city: null, deal_count: 0 },
	]);
	const [named] = await tool<object[]>("find", { query: name, kind: "all" });
	assert.deepEqual(named, exact[0]);
	assert.deepEqual((await send(`/records?query=${personId}`, 200)).records, []);
	await tool("find", { query: target.ref.id, kind: "deal" });
	assert.equal(
		(await tool<{ name: string }>("read", { source: contactKey })).name,
		name,
	);
	const proposal = await tool<object>("propose_save", {
		kind: "save_plan",
		lines: [
			{
				line_id: "contact",
				kind: "client_contact",
				target: targetKey,
				contact: contactKey,
			},
		],
	});
	assert.deepEqual(proposal, {
		kind: "save_plan",
		lines: [
			{
				line_id: "contact",
				kind: "client_contact",
				target: { ...target, label: "Example Contact Deal" },
				contact,
			},
		],
	});
	const finish = (proposal: object) =>
		complete(credential, {
			kind: "answered",
			claim_id,
			answer: {
				kind: "answer",
				text: "Link the example contact.",
				sources: [contactKey, targetKey],
				proposal,
			},
		});
	assert.equal(
		(await finish({ kind: "note", source: contactKey, text: "Example note" }))
			.status,
		422,
	);
	assert.equal((await finish(proposal)).status, 204);
	const path = `/turns/${turn.id}/confirmation` as const;
	const approval = {
		idempotency_key: randomUUID(),
		edits: { lines: [{ line_id: "contact" }] },
	};
	await client("dell")(path, 404, approval);
	const confirmed = await send(path, 200, approval);
	const [saved] = (confirmed.result as PlanReceipt).lines;
	assert.equal(
		saved?.status,
		"applied",
		saved?.error ?? "Expected a contact receipt",
	);
	assert.deepEqual(saved.result, {
		kind: "client_contact",
		id: personId,
		deal_id: target.ref.id,
		href: target.href,
		contact_label: name,
	});
	const linked = () =>
		db.query(
			"select party_id from deal_party where deal_id = $1 and role = 'client_contact'",
			[target.ref.id],
		);
	assert.deepEqual((await linked()).rows, [{ party_id: personId }]);
	assert.ok(saved.undo);
	const undo = `${path}/contact/undo` as const;
	await client("dell")(undo, 404, saved.undo);
	await send(undo, 200, saved.undo);
	assert.deepEqual((await linked()).rows, []);
});

test("Doc refuses a company contact whose current client link or person is gone", async () => {
	const contact = await exampleCompanyContact("Example Former Contact");
	const target = { ...(await sharedDeal()), label: "Example Deal" };
	const proposal = {
		kind: "save_plan",
		lines: [{ line_id: "contact", kind: "client_contact", target, contact }],
	};
	const send = client();
	const confirm = async (
		path: Awaited<ReturnType<typeof answeredProposal>>["path"],
	) => {
		const { result } = await send(path, 200, {
			idempotency_key: randomUUID(),
			edits: { lines: [{ line_id: "contact" }] },
		});
		assert.deepEqual((result as PlanReceipt).lines, [
			{ line_id: "contact", status: "failed", error: "target_changed" },
		]);
	};
	const ended = await answeredProposal(proposal);
	await exampleCompanyContact("Example Current Contact");
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		update party_company set ended_on = current_date from stamp where person_id = $1`,
		[contact.ref.id],
	);
	await confirm(ended.path);
	const deleted = await answeredProposal(proposal);
	await db.query(
		`begin; set local engine.job = 'old_system';
		delete from party_company where person_id = '${contact.ref.id}';
		delete from party where id = '${contact.ref.id}'; commit`,
	);
	await confirm(deleted.path);
});

test("Doc approves an edited selection in plan order, receipts each save and replays once", async () => {
	const { proposal, client: company, person } = await exampleSavePlan();
	const { path, conversation_id } = await answeredProposal(proposal);
	const decoy = await sharedDeal();
	const send = client();
	const idempotency_key = randomUUID();
	await client("dell")(path, 404, {
		idempotency_key,
		edits: { lines: [{ line_id: "deal" }] },
	});
	await send(path, 400, {
		idempotency_key,
		edits: { lines: [{ line_id: "expiry", edits: { deal_id: decoy.ref.id } }] },
	});
	const approval = {
		idempotency_key,
		edits: {
			lines: [
				{ line_id: "signing" },
				{ line_id: "expiry", edits: { due_on: "2027-02-23" } },
				{ line_id: "contact" },
				{
					line_id: "deal",
					edits: { name: `Example Edited ${company.ref.id}` },
				},
			],
		},
	};
	const [saved, replay] = await Promise.all([
		send(path, 200, approval),
		send(path, 200, approval),
	]);
	assert.equal(
		Number(saved.replayed === true) + Number(replay.replayed === true),
		1,
	);
	assert.deepEqual(saved.result, replay.result);
	const result = saved.result as PlanReceipt;
	assert.equal(result.kind, "save_plan");
	assert.deepEqual(
		result.lines.map(({ line_id, status }) => [line_id, status]),
		[
			["deal", "applied"],
			["contact", "applied"],
			["expiry", "applied"],
			["review", "skipped"],
			["signing", "applied"],
		],
	);
	const [deal, contact, expiry, , signing] = result.lines;
	const deal_id = deal?.result?.id;
	assert.ok(deal_id);
	const keys = result.lines.flatMap(({ idempotency_key }) =>
		idempotency_key ? [idempotency_key] : [],
	);
	assert.equal(new Set(keys).size, 4);
	assert.ok(!keys.includes(idempotency_key));
	const receipts = await db.query(
		"select idempotency_key from save_receipt where idempotency_key = any($1::uuid[])",
		[keys],
	);
	assert.equal(receipts.rowCount, 4);
	assert.deepEqual(
		(await db.query("select name from deal where id = $1", [deal_id])).rows,
		[{ name: `Example Edited ${company.ref.id}` }],
	);
	assert.deepEqual(
		(
			await db.query(
				"select party_id from deal_party where deal_id = $1 and role = 'client_contact'",
				[deal_id],
			)
		).rows,
		[{ party_id: person.ref.id }],
	);
	const dates = () =>
		db.query(
			"select due_on::text, status, note from critical_date where deal_id = $1 order by note",
			[deal_id],
		);
	assert.deepEqual((await dates()).rows, [
		{ due_on: "2027-02-23", note: "expiry", status: "open" },
		{ due_on: "2027-02-12", note: "signing", status: "open" },
	]);
	const changed = await send(path, 409, {
		...approval,
		edits: { lines: [{ line_id: "deal" }] },
	});
	assert.equal(changed.error, "key_reuse");
	assert.equal(deal.undo, undefined);
	assert.ok(expiry?.undo && signing?.undo && contact?.undo);
	const undo = `${path}/expiry/undo` as const;
	await client("dell")(undo, 404, expiry.undo);
	const undone = await send(undo, 200, expiry.undo);
	assert.deepEqual(await send(undo, 200, expiry.undo), {
		...undone,
		replayed: true,
	});
	assert.equal((await dates()).rows[0]?.status, "dropped");
	const chat = await send(`/conversations/${conversation_id}`, 200);
	assert.equal(
		(chat.turns[0]?.confirmation as PlanReceipt | undefined)?.lines[2]?.undone,
		true,
	);
	await db.query(
		`with actor as (select set_config('engine.user_id', $2, true))
		update critical_date set status = 'done', resolution_reason = 'Example competing save'
		from actor where id = $1`,
		[signing.result?.id, other],
	);
	assert.equal(
		(await send(`${path}/signing/undo`, 409, signing.undo)).error,
		"version_conflict",
	);
	assert.equal((await dates()).rows[1]?.status, "done");
	const contactUndo = `${path}/contact/undo` as const;
	await send(contactUndo, 200, contact.undo);
	assert.equal(
		(
			await db.query(
				"select from deal_party where deal_id = $1 and role = 'client_contact'",
				[deal_id],
			)
		).rowCount,
		0,
	);
});

test("Doc reads back committed display fields after editing a save plan", async () => {
	const { proposal, client: company } = await exampleSavePlan();
	const { path, conversation_id } = await answeredProposal(proposal);
	const send = client();
	const name = `Example Edited ${company.ref.id}`;
	const approval = {
		idempotency_key: randomUUID(),
		edits: {
			lines: [
				{ line_id: "deal", edits: { name } },
				{ line_id: "contact" },
				{
					line_id: "expiry",
					edits: { kind: "due_diligence", due_on: "2027-02-23" },
				},
			],
		},
	};
	const saved = await send(path, 200, approval);
	const chat = await send(`/conversations/${conversation_id}`, 200);
	assert.partialDeepStrictEqual(chat.turns[0]?.confirmation, {
		kind: "save_plan",
		lines: [
			{
				line_id: "deal",
				status: "applied",
				result: {
					kind: "new_deal",
					fields: { name, owner: "joe", phase: "research" },
				},
			},
			{
				line_id: "contact",
				status: "applied",
				result: {
					kind: "client_contact",
					contact_label: "Example Plan Contact",
				},
			},
			{
				line_id: "expiry",
				status: "applied",
				result: {
					kind: "critical_date",
					fields: {
						kind: "due_diligence",
						due_on: "2027-02-23",
						source: "Example LOI",
						note: "expiry",
					},
				},
			},
		],
	});
	assert.deepEqual(chat.turns[0]?.confirmation, saved.result);
	assert.deepEqual(await send(path, 200, approval), {
		...saved,
		replayed: true,
	});
});

test("Doc reloads an older save plan receipt without display fields", async () => {
	const { proposal, person } = await exampleSavePlan();
	const { id, conversation_id } = await answeredProposal(proposal);
	const key = randomUUID();
	const deal_id = randomUUID();
	const result = {
		kind: "save_plan",
		lines: [
			{
				line_id: "contact",
				status: "applied",
				idempotency_key: randomUUID(),
				result: {
					kind: "client_contact",
					id: person.ref.id,
					deal_id,
					href: `/deals?deal=${deal_id}`,
				},
			},
		],
	};
	await db.query(
		`with receipt as (
			insert into save_receipt (idempotency_key, verb, request_hash, answer, knowledge_user_id)
			values ($1, 'doc-confirmation', 'example', $2, $3) returning idempotency_key
		)
		update doc_turn set confirmation_key = receipt.idempotency_key from receipt where id = $4`,
		[key, { result }, owner, id],
	);
	const chat = await client()(`/conversations/${conversation_id}`, 200);
	assert.deepEqual(chat.turns[0]?.confirmation, result);
});

test("Doc keeps earlier receipts and stops after a save fails", async () => {
	const { proposal, client: company } = await exampleSavePlan();
	const personId = await exampleClient("Example Existing Contact", "person");
	const contact = {
		ref: { kind: "client", id: personId },
		href: `/clients?record=${personId}`,
		label: "Example Existing Contact",
	};
	const draft = {
		line_id: "requirement",
		kind: "requirement_email",
		target: { line_id: "deal" },
		fields: docEmailValues,
	};
	const lines = [...proposal.lines, draft];
	const { id, path } = await answeredProposal({
		...proposal,
		lines: lines.map((line) =>
			line.line_id === "contact" || line.line_id === "review"
				? {
						line_id: line.line_id,
						kind: "client_contact",
						target: { line_id: "deal" },
						contact,
					}
				: line,
		),
	});
	const approve = {
		idempotency_key: randomUUID(),
		edits: { lines: lines.map(({ line_id }) => ({ line_id })) },
	};
	const send = client();
	const saved = await send(path, 200, approve);
	const result = saved.result as PlanReceipt;
	await send(`/email-drafts/${id}`, 404);
	assert.deepEqual(
		result.lines.map(({ line_id, status, error }) => [line_id, status, error]),
		[
			["deal", "applied", undefined],
			["contact", "applied", undefined],
			["expiry", "applied", undefined],
			["review", "failed", "database_refused_the_statement"],
			["signing", "blocked", undefined],
			["requirement", "blocked", undefined],
		],
	);
	assert.deepEqual(await send(path, 200, approve), {
		...saved,
		replayed: true,
	});
	assert.deepEqual(
		(
			await db.query(
				"select d.name, c.note from deal d join critical_date c on c.deal_id = d.id where d.id = $1",
				[result.lines[0]?.result?.id],
			)
		).rows,
		[{ name: `Example Plan ${company.ref.id}`, note: "expiry" }],
	);
	const deal_id = result.lines[0]?.result?.id;
	assert.ok(deal_id);
	const contactUndo = result.lines[1]?.undo;
	assert.ok(contactUndo);
	const party = { party_id: personId, role: "client_contact" };
	const parties = `/deals/${deal_id}/parties`;
	await client("dell")(`${parties}/remove`, 200, {
		...party,
		idempotency_key: randomUUID(),
	});
	await client("dell")(parties, 201, {
		...party,
		idempotency_key: randomUUID(),
	});
	assert.equal(
		(await send(`${path}/contact/undo`, 409, contactUndo)).error,
		"version_conflict",
	);
	assert.equal(
		(
			await db.query(
				"select from deal_party where deal_id = $1 and party_id = $2 and role = 'client_contact'",
				[deal_id, personId],
			)
		).rowCount,
		1,
	);
});

test("Doc preserves an exact existing-deal save when opening a duplicate deal fails", async () => {
	const { proposal } = await exampleSavePlan();
	const name = "Example Duplicate Plan Deal";
	const target = { ...(await sharedDeal(name)), label: name };
	const [deal, , expiry, , signing] = proposal.lines;
	assert.ok(deal && expiry && signing);
	const lines = [
		{ ...expiry, target },
		{ ...deal, fields: { ...deal.fields, name } },
		signing,
	];
	const { path } = await answeredProposal({ ...proposal, lines });
	const { result } = await client()(path, 200, {
		idempotency_key: randomUUID(),
		edits: { lines: lines.map(({ line_id }) => ({ line_id })) },
	});
	assert.deepEqual(
		(result as PlanReceipt).lines.map(({ line_id, status, error }) => [
			line_id,
			status,
			error,
		]),
		[
			["expiry", "applied", undefined],
			["deal", "failed", "deal_name_exists"],
			["signing", "blocked", undefined],
		],
	);
	assert.deepEqual(
		(
			await db.query("select note from critical_date where deal_id = $1", [
				target.ref.id,
			])
		).rows,
		[{ note: "expiry" }],
	);
});

test("Doc confirms exactly one edited note as the recorded partner", async () => {
	const target = await sharedDeal();
	const { path, conversation_id } = await answeredProposal({
		kind: "note",
		target,
		text: "Original note",
	});
	const notes = async () =>
		(
			await db.query(
				`select a.id, a.summary, a.changed_by_user_id, a.changed_by_job
			from activity a join activity_about link on link.activity_id = a.id
			where a.kind = 'note' and link.deal_id = $1`,
				[target.ref.id],
			)
		).rows;
	assert.deepEqual(await notes(), []);
	const send = client();
	const mark = async () =>
		(await send("/conversations", 200)).conversations[0]?.state;
	assert.equal(await mark(), "waiting_ok");
	const idempotency_key = randomUUID();
	const edits = { text: "Confirmed note" };
	assert.equal(
		(await send(path, 400, { idempotency_key, edits: { what: "Call" } })).error,
		"invalid_field_value",
	);
	const { result } = await send(path, 200, { idempotency_key, edits });
	assert.equal(await mark(), null);
	const stored = await notes();
	assert.deepEqual(stored, [
		{
			id: stored[0]?.id,
			summary: edits.text,
			changed_by_user_id: owner,
			changed_by_job: null,
		},
	]);
	assert.deepEqual(result, {
		kind: "note",
		id: stored[0]?.id,
		href: target.href,
	});
	const chat = await send(`/conversations/${conversation_id}`, 200);
	assert.deepEqual(chat.turns[0]?.confirmation, result);
});

test("Doc confirms a next step on a client with the confirming partner as owner", async () => {
	const id = await exampleClient("Example Client");
	const href = `/clients?record=${id}`;
	const { path } = await answeredProposal(
		{
			...nextStepProposal,
			target: { ref: { kind: "client", id }, href },
		},
		other,
	);
	const due_on = "2027-01-12";
	const { result } = await client("dell")(path, 200, {
		idempotency_key: randomUUID(),
		edits: { due_on },
	});
	const { rows } = await db.query(
		`select id, what, due_on::text, owner_party_id, changed_by_user_id, changed_by_job
		from next_step where party_id = $1 and status = 'open'`,
		[id],
	);
	assert.deepEqual(rows, [
		{
			id: rows[0]?.id,
			what: nextStepProposal.what,
			due_on,
			owner_party_id: other,
			changed_by_user_id: other,
			changed_by_job: null,
		},
	]);
	assert.deepEqual(result, { kind: "next_step", id: rows[0]?.id, href });
});

test("concurrent Doc confirmations return the existing open step for that partner", async () => {
	const target = await sharedDeal();
	const proposal = { ...nextStepProposal, target };
	const first = await answeredProposal(proposal);
	const second = await answeredProposal(proposal);
	const third = await answeredProposal(proposal, other);
	const args = () => ({ idempotency_key: randomUUID(), edits: {} });
	const send = client();
	const outcomes = await Promise.all([
		send(first.path, [200, 409], args()),
		send(second.path, [200, 409], args()),
	]);
	const winner = outcomes.find((outcome) => outcome.result);
	const conflict = outcomes.find((outcome) => outcome.error);
	const {
		rows: [step],
	} = await db.query(
		"select id from next_step where deal_id = $1 and owner_party_id = $2 and status = 'open'",
		[target.ref.id, owner],
	);
	assert.ok(step);
	assert.deepEqual(winner?.result, {
		kind: "next_step",
		id: step.id,
		href: target.href,
	});
	assert.equal(conflict?.error, "open_step_exists");
	assert.equal(conflict.next_step_id, step.id);
	assert.equal(conflict.href, target.href);
	await client("dell")(third.path, 200, args());
	const { rows } = await db.query(
		"select owner_party_id from next_step where deal_id = $1 and status = 'open'",
		[target.ref.id],
	);
	assert.deepEqual(
		rows.map((row) => row.owner_party_id).sort(),
		[owner, other].sort(),
	);
});

test("Doc replays a lost confirmation and refuses different edits with the same key", async () => {
	const target = await sharedDeal();
	const { path } = await answeredProposal({ ...nextStepProposal, target });
	const send = client();
	const args = { idempotency_key: randomUUID(), edits: { what: "First text" } };
	const saved = await send(path, 200, args);
	assert.deepEqual(await send(path, 200, args), { ...saved, replayed: true });
	assert.equal(
		(await send(path, 409, { ...args, edits: { what: "Other text" } })).error,
		"key_reuse",
	);
	assert.equal(
		(await send(path, 409, { ...args, idempotency_key: randomUUID() })).error,
		"already_confirmed",
	);
});

test("Doc refuses a foreign turn and a proposal for a record that is gone", async () => {
	const target = await sharedDeal();
	const { path } = await answeredProposal({
		kind: "note",
		target,
		text: "Example",
	});
	const args = { idempotency_key: randomUUID(), edits: {} };
	assert.equal((await client("dell")(path, 404, args)).error, "not_found");
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		delete from deal using stamp where deal.id = $1`,
		[target.ref.id],
	);
	assert.equal((await client()(path, 409, args)).error, "target_changed");
});

async function waitForBlockedTransaction(
	observer: pg.Client,
	blocker?: number,
	lockType = "transactionid",
) {
	const deadline = AbortSignal.timeout(5_000);
	while (!deadline.aborted) {
		const {
			rows: [waiter],
		} = await observer.query<{ pid: number }>(
			`select pid from pg_locks where locktype = $2 and not granted
			and coalesce($1, pg_backend_pid()) = any(pg_blocking_pids(pid))`,
			[blocker, lockType],
		);
		if (waiter) return waiter.pid;
	}
	assert.fail("Expected a transaction to wait on the held lock");
}

async function mergeDuringConfirmation({
	target,
	survivor,
	victim,
}: {
	target: Awaited<ReturnType<typeof exampleLead>>;
	survivor: string;
	victim?: "doc" | "merge";
}) {
	const { path, conversation_id } = await answeredProposal(
		{
			...nextStepProposal,
			target,
		},
		victim === "merge" ? other : owner,
	);
	const { id } = target.ref;
	const writer = new URL(connectionString);
	writer.searchParams.set(
		"options",
		`-c statement_timeout=15s -c deadlock_timeout=${victim === "doc" ? "1ms" : "1min"}`,
	);
	const merge = () => db.query("select merge_party($1, $2)", [id, survivor]);
	const gate =
		victim === "doc" ? new pg.Client({ connectionString }) : undefined;
	const idempotency_key = randomUUID();
	const send = client(victim === "merge" ? "dell" : "joe", writer.href);
	const args = {
		idempotency_key,
		edits: {},
	};
	let settled: Promise<unknown> | undefined;
	await gate?.connect();
	await db.query("begin");
	try {
		await db.query(`set local engine.job = 'old_system'; set local statement_timeout = '15s';
			set local deadlock_timeout = '${victim === "merge" ? "1ms" : "1min"}'`);
		await db.query("select id from party where id = $1 for update", [
			victim ? survivor : id,
		]);
		if (gate) {
			await gate.query("begin");
			await gate.query(
				"select from next.party_role where party_id = $1 and role = 'lead' for update",
				[id],
			);
		}
		const confirmed = send(path, victim === "merge" ? 200 : [409, 503], args);
		settled = Promise.allSettled([confirmed]);
		if (gate) {
			const docPid = await waitForBlockedTransaction(gate);
			await Promise.all([
				merge(),
				waitForBlockedTransaction(gate, docPid).then(() =>
					gate.query("commit"),
				),
			]);
		} else {
			await waitForBlockedTransaction(db);
			if (!victim) {
				// Keep the retry from masking a reversed lock order.
				await db.query(
					"select from party_role where party_id = $1 and role = 'lead' for update nowait",
					[id],
				);
			}
			if (victim === "merge") await assert.rejects(merge(), { code: "40P01" });
			else await merge();
		}
		await db.query(victim === "merge" ? "rollback" : "commit");
		return { confirmation: await confirmed, conversation_id, path, args };
	} catch (error) {
		await gate?.query("rollback");
		await db.query("rollback");
		await settled;
		throw error;
	} finally {
		await gate?.end();
	}
}

async function assertMergePreemptedConfirmation(
	{
		confirmation,
		conversation_id,
		args,
	}: Awaited<ReturnType<typeof mergeDuringConfirmation>>,
	parties: [string, string],
) {
	assert.equal(confirmation.error, "target_changed");
	const { turns } = await client()(`/conversations/${conversation_id}`, 200);
	assert.equal(turns[0]?.confirmation, null);
	assert.equal(
		(
			await db.query("select from save_receipt where idempotency_key = $1", [
				args.idempotency_key,
			])
		).rowCount,
		0,
	);
	assert.equal(
		(
			await db.query("select from next_step where party_id in ($1, $2)", [
				...parties,
			])
		).rowCount,
		0,
	);
}

test("a lead merge can finish while Doc confirmation is waiting on the party", async () => {
	const target = await exampleLead("Example Duplicate");
	const survivor = (await exampleLead("Example Survivor")).ref.id;
	const outcome = await mergeDuringConfirmation({ target, survivor });
	await assertMergePreemptedConfirmation(outcome, [target.ref.id, survivor]);
});

test("Doc retries when it closes the deadlock cycle and only its detector can fire", async () => {
	const target = await exampleLead("Example Doc Victim", "person");
	const outcome = await mergeDuringConfirmation({
		target,
		survivor: owner,
		victim: "doc",
	});
	await assertMergePreemptedConfirmation(outcome, [target.ref.id, owner]);
});

test("the merge must be rerun when it closes the deadlock cycle and only its detector can fire", async () => {
	const target = await exampleLead("Example Merge Victim", "person");
	const id = target.ref.id;
	const { confirmation, path, args } = await mergeDuringConfirmation({
		target,
		survivor: other,
		victim: "merge",
	});
	const steps = async () =>
		(
			await db.query<{ id: string }>(
				"select id, party_id, owner_party_id, what, status from next_step where party_id in ($1, $2)",
				[id, other],
			)
		).rows;
	const before = await steps();
	const [step] = before;
	assert.ok(step);
	assert.deepEqual(before, [
		{
			id: step.id,
			party_id: id,
			owner_party_id: other,
			what: nextStepProposal.what,
			status: "open",
		},
	]);
	assert.deepEqual(confirmation.result, {
		kind: "next_step",
		id: step.id,
		href: target.href,
	});
	const send = client("dell");
	assert.deepEqual(await send(path, 200, args), {
		...confirmation,
		replayed: true,
	});
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		select merge_party($1, $2) from stamp`,
		[id, other],
	);
	assert.deepEqual(await steps(), [{ ...step, party_id: other }]);
	const survivor = {
		ref: { kind: "lead", id: other },
		href: `/leads?lead=${other}`,
	};
	const next = await answeredProposal(
		{ ...nextStepProposal, target: survivor },
		other,
	);
	const conflict = await send(next.path, 409, {
		...args,
		idempotency_key: randomUUID(),
	});
	assert.equal(conflict.error, "open_step_exists");
	assert.equal(conflict.next_step_id, step.id);
	assert.equal(conflict.href, survivor.href);
});

test("Doc refuses a step when a lead was linked to a client after the proposal", async () => {
	const name = "Example Linked Lead";
	const {
		ref: { id },
	} = await exampleLead(name);
	const clientId = await exampleClient(name);
	const findLead = () =>
		nextTransaction(connectionString, "read", (tx) =>
			findDocRecords(tx, id, "lead"),
		);
	const [target] = await findLead();
	assert.equal(target?.ref.id, id);
	const { path } = await answeredProposal({ ...nextStepProposal, target });
	await db.query(
		`with stamp as (select set_config('engine.user_id', $1, true))
		update party_role set lead_client_id = $2 from stamp where party_id = $3 and role = 'lead'`,
		[owner, clientId, id],
	);
	assert.deepEqual(await findLead(), []);
	assert.equal(
		(await client()(path, 409, { idempotency_key: randomUUID(), edits: {} }))
			.error,
		"target_changed",
	);
	assert.equal(
		(await db.query("select from next_step where party_id = $1", [id]))
			.rowCount,
		0,
	);
});

test("Doc confirms an exact pending revision with the existing edit and receipt rules", async () => {
	const id = randomUUID();
	const activity_id = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at) values ('${activity_id}', 'email', now());
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${activity_id}', '${activity_id}@example.test', 'sender@example.test', 'Plan', 'When can you meet?');
		insert into email_mailbox values ('${activity_id}', '${owner}');
		insert into activity_about (activity_id, party_id) values ('${activity_id}', '${owner}');
		set local engine.job = 'mail_capture';
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, evidence, subject, body)
			values ('${id}', '${activity_id}', '${owner}', 'mail_capture', 'Asked for a date', 'Re: Plan', 'Monday');
		commit;`);
	const send = client();
	const foreign = client("dell");
	const credential = await issue(owner);
	const context = { kind: "reply_draft", id, version: 1 };
	const ask = { ...question, context, idempotency_key: randomUUID() };
	await foreign("/turns", 404, ask);

	async function propose(args: object, version: number) {
		const { conversation_id } = await send("/turns", 202, args);
		const work = await claim(credential);
		assert.deepEqual(work.turn.context, {
			...context,
			activity_id,
			mailbox_user_id: owner,
			version,
		});
		const source = `reply_draft:${id}`;
		const read = await mac.request(
			"/mcp",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Doc-Claim-Id": work.claim_id,
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: { name: "read", arguments: { source } },
				}),
			},
			{ DATABASE: { connectionString }, DATABASE_WRITER: { connectionString } },
		);
		assert.equal(read.status, 200);
		const { result } = await read.json<{
			result: { content: [{ text: string }] };
		}>();
		const facts = JSON.parse(result.content[0].text);
		assert.equal(facts.email.body, "When can you meet?");
		assert.equal(facts.draft.body, version === 1 ? "Monday" : "Wednesday");
		const outcome = await complete(credential, {
			kind: "answered",
			claim_id: work.claim_id,
			answer: {
				kind: "answer",
				text: "Wednesday works.",
				sources: [source],
				proposal: { kind: "reply_revision", source, body: "Wednesday" },
			},
		});
		assert.equal(outcome.status, 204);
		return {
			conversation_id,
			path: `/turns/${work.turn.id}/confirmation` as const,
		};
	}

	const first = await propose(ask, 1);
	const stale = await propose({ ...ask, idempotency_key: randomUUID() }, 1);
	const failedAsk = {
		...question,
		conversation_id: first.conversation_id,
		idempotency_key: randomUUID(),
	};
	const failed = await send("/turns", 202, failedAsk);
	const work = await claim(credential);
	assert.equal(work.turn.id, failed.turn.id);
	assert.equal(
		(await complete(credential, { kind: "failed", claim_id: work.claim_id }))
			.status,
		204,
	);
	const edits = {
		idempotency_key: randomUUID(),
		edits: { subject: "Re: Updated plan" },
	};
	await foreign(first.path, 404, edits);
	const { result } = await send(first.path, 200, edits);
	assert.deepEqual(result, {
		kind: "reply_revision",
		id,
		version: 2,
		href: `/inbox/card/reply_draft%3A${id}`,
	});
	assert.deepEqual(await send(first.path, 200, edits), {
		result,
		replayed: true,
	});
	assert.partialDeepStrictEqual(await send("/turns", 409, failedAsk), {
		error: "version_conflict",
		version: 2,
	});
	assert.equal((await poll(credential)).status, 204);
	assert.equal((await send("/turns", 200, ask)).turn.state, "answered");
	assert.equal(
		(await send(stale.path, 409, { ...edits, idempotency_key: randomUUID() }))
			.error,
		"version_conflict",
	);

	const draft = await db.query(
		`select subject, body, revision, status, evidence, to_address
		from reply_draft where id = $1`,
		[id],
	);
	assert.deepEqual(draft.rows, [
		{
			subject: "Re: Updated plan",
			body: "Wednesday",
			revision: 2,
			status: "pending",
			evidence: "Asked for a date",
			to_address: null,
		},
	]);
	assert.equal(
		(await db.query("select from reply_draft where status = 'approved'"))
			.rowCount,
		0,
	);

	const current = await propose(
		{
			...question,
			conversation_id: first.conversation_id,
			idempotency_key: randomUUID(),
		},
		2,
	);
	await db.query(`begin; set local engine.job = 'mail_capture';
		update reply_draft set status = 'dismissed', dismiss_reason = 'Replaced' where id = '${id}';
		commit;`);
	assert.equal(
		(await send(current.path, 409, { ...edits, idempotency_key: randomUUID() }))
			.error,
		"draft_changed",
	);
	assert.equal(
		(await send("/turns", 409, { ...ask, idempotency_key: randomUUID() }))
			.error,
		"draft_changed",
	);
});

const proposedReply = { subject: "Re: Plan", body: "Wednesday works." };
const newReplyEdits = () => ({ idempotency_key: randomUUID(), edits: {} });
const newReply = (activity_id: string) =>
	answeredProposal({
		kind: "reply_draft",
		target: { ref: { kind: "email", id: activity_id } },
		...proposedReply,
	});

async function replyEmail(conversation: string | null = null, partner = owner) {
	const id = randomUUID();
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true)),
		a as (insert into activity (id, kind, happened_at) select $1::uuid, 'email', now() from stamp returning id),
		mail as (insert into email (activity_id, message_id, sender, subject, body, conversation_id)
			select id, id || '@example.test', 'sender@example.test', 'Plan', 'When can you meet?', $2
			from a returning activity_id),
		mailbox as (insert into email_mailbox select activity_id, $3::uuid from mail)
		insert into activity_about (activity_id, party_id) select activity_id, $3 from mail`,
		[id, conversation, partner],
	);
	return id;
}

const jobDrafts = new Hono<NextSaveEnv>()
	.use("*", jobStamp)
	.route("/", replyJobs)
	.route("/", activityDoor);
async function storeJobDraft(activity_id: string) {
	const response = await jobDrafts.request(
		"/reply-drafts",
		{
			method: "POST",
			headers: { "Engine-Job": "mail_capture", "Engine-For-User": "joe" },
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				activity_id,
				subject: "Re: Automatic plan",
				body: "The job's reply.",
				evidence: "When can you meet?",
			}),
		},
		{ DATABASE_WRITER: { connectionString } },
	);
	const body = await response.json<{ draft_id: string }>();
	assert.ok(response.ok, JSON.stringify(body));
	return body.draft_id;
}

test("Doc reports the saved draft version as its review changes", async () => {
	const id = await storeJobDraft(await replyEmail());
	const send = client();
	const { conversation_id, turn } = await send("/turns", 202, {
		...question,
		context: { kind: "reply_draft", id, version: 1 },
	});
	const chat = `/conversations/${conversation_id}` as const;
	const readReview = async () => (await send(chat, 200)).turns[0]?.draft_review;
	const pending = await readReview();
	await db.query(
		`with stamp as (select set_config('engine.user_id', $1, true))
		update reply_draft set body = 'A revised reply' from stamp where id = $2`,
		[owner, id],
	);
	const changed = await readReview();
	await db.query(
		`with stamp as (select set_config('engine.user_id', $1, true))
		update reply_draft set status = 'dismissed', dismiss_reason = 'Replaced'
		from stamp where id = $2`,
		[owner, id],
	);
	const dismissed = await readReview();
	assert.deepEqual(
		[turn.draft_review, pending, changed, dismissed],
		[
			{ draft_id: id, version: 1, current: "pending_same" },
			{ draft_id: id, version: 1, current: "pending_same" },
			{ draft_id: id, version: 1, current: "changed" },
			{ draft_id: id, version: 1, current: "gone" },
		],
	);
});

test("Doc treats a foreign draft in saved context as gone", async () => {
	const activity_id = await replyEmail();
	const id = await storeJobDraft(activity_id);
	const send = client("dell");
	const { conversation_id, turn } = await send("/turns", 202, question);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into email_mailbox (activity_id, user_id) select $1, $2 from stamp`,
		[activity_id, other],
	);
	await db.query("update doc_turn set context = $1 where id = $2", [
		{
			kind: "reply_draft",
			id,
			version: 1,
			activity_id,
			mailbox_user_id: other,
		},
		turn.id,
	]);
	const { turns } = await send(`/conversations/${conversation_id}`, 200);
	assert.deepEqual(turns[0]?.draft_review, {
		draft_id: id,
		version: 1,
		current: "gone",
	});
});

const replyReceipt = (id: string, existing: boolean) => ({
	kind: "reply_draft",
	id,
	href: `/inbox/card/reply_draft%3A${id}`,
	existing,
});

test("Doc saves one pending reply, opens its review, and preserves it on repeat", async () => {
	const mail = await replyEmail();
	const { id, path } = await newReply(mail);
	const args = { ...newReplyEdits(), edits: { body: "Thursday works." } };
	const send = client();
	const { result } = await send(path, 200, args);
	const drafts = () =>
		db.query<{ id: string }>(
			`select id, status, revision, owner_user_id, changed_by_user_id, proposed_by_job,
		confirmed_doc_turn_id, subject, body from reply_draft where email_activity_id = $1`,
			[mail],
		);
	const {
		rows: [draft],
	} = await drafts();
	assert.ok(draft);
	assert.deepEqual(draft, {
		id: draft.id,
		status: "pending",
		revision: 1,
		owner_user_id: owner,
		changed_by_user_id: owner,
		proposed_by_job: null,
		confirmed_doc_turn_id: id,
		subject: proposedReply.subject,
		body: args.edits.body,
	});
	const expected = replyReceipt(draft.id, false);
	assert.deepEqual(result, expected);
	const href = expected.href;
	assert.partialDeepStrictEqual(
		await send(href.replace("/inbox/card/", "/home/cards/"), 200),
		{
			item_id: `reply_draft:${draft.id}`,
		},
	);
	assert.deepEqual(await send(path, 200, args), { result, replayed: true });
	assert.equal(
		(await send(path, 409, { ...args, edits: {} })).error,
		"key_reuse",
	);
	const repeat = await newReply(mail);
	assert.deepEqual(await send(repeat.path, 200, newReplyEdits()), {
		result: replyReceipt(draft.id, true),
	});
	assert.deepEqual((await drafts()).rows, [draft]);
});

test("Confirming a Doc reply again opens the same draft with the partner's review edits", async () => {
	const mail = await replyEmail();
	const send = client();
	const first = await newReply(mail);
	const { result } = await send(first.path, 200, newReplyEdits());
	assert.ok(result && typeof result === "object" && "id" in result);
	const id = String(result.id);
	const review = `/reply-drafts/${id}`;
	const edited = { subject: "Re: Plan for Thursday", body: "Thursday at 3." };
	const edit = { idempotency_key: randomUUID(), version: 1, ...edited };
	await send(`${review}/edit`, 200, edit);
	assert.equal(
		(await send(first.path, 409, newReplyEdits())).error,
		"already_confirmed",
	);
	const repeat = await newReply(mail);
	const doc = { subject: "Re: Plan", body: "Friday works." };
	assert.deepEqual(
		await send(repeat.path, 200, { ...newReplyEdits(), edits: doc }),
		{ result: replyReceipt(id, true) },
	);
	assert.partialDeepStrictEqual(await send(review, 200), {
		draft_id: id,
		status: "pending",
		version: 2,
		...edited,
	});
	const drafts = await db.query(
		"select confirmed_doc_turn_id from reply_draft where email_activity_id = $1",
		[mail],
	);
	assert.deepEqual(drafts.rows, [{ confirmed_doc_turn_id: first.id }]);
});

async function openNewReply(mail: string) {
	const { path } = await newReply(mail);
	const send = client();
	const { result } = await send(path, 200, newReplyEdits());
	assert.ok(
		result && typeof result === "object" && "href" in result && "id" in result,
	);
	assert.ok(typeof result.href === "string" && typeof result.id === "string");
	assert.partialDeepStrictEqual(
		await send(result.href.replace("/inbox/card/", "/home/cards/"), 200),
		{
			item_id: `reply_draft:${result.id}`,
			reply_draft_status: "pending",
			source_activity: { id: mail },
		},
	);
	assert.partialDeepStrictEqual(result, { existing: false });
}

test("Doc opens a new pending reply when an approved reply leads the conversation", async () => {
	const conversation = randomUUID();
	const approved = await storeJobDraft(await replyEmail(conversation));
	await db.query(`begin; set local engine.user_id = '${owner}';
		update reply_draft set status = 'approved', to_address = 'sender@example.test',
			cc_address = 'copy@example.test' where id = '${approved}'; commit;`);
	const mail = await replyEmail(conversation);
	const send = client();
	const dashboard = () => send("/home/inbox?view=dashboard", 200);
	const before = await dashboard();
	assert.partialDeepStrictEqual(before, {
		waiting: { items: [{ reply_draft_id: approved }] },
	});
	await openNewReply(mail);
	assert.deepEqual(await dashboard(), before);
});

test("Doc opens a new reply when a job draft's source is in the other partner's mailbox", async () => {
	const conversation = randomUUID();
	await storeJobDraft(await replyEmail(conversation, other));
	await openNewReply(await replyEmail(conversation));
});

test("Doc refuses a reply when the source email is gone or outside the partner's mailbox", async () => {
	const foreign = await replyEmail(null, other);
	const gone = await replyEmail();
	const proposal = await newReply(gone);
	await db.query(`begin; set local engine.job = 'old_system';
		delete from email_mailbox where activity_id = '${gone}';
		delete from email where activity_id = '${gone}';
		commit;`);
	for (const { path } of [await newReply(foreign), proposal]) {
		assert.equal(
			(await client()(path, 404, newReplyEdits())).error,
			"not_found",
		);
	}
	const drafts = await db.query(
		"select from reply_draft where email_activity_id = any($1::uuid[])",
		[[foreign, gone]],
	);
	assert.equal(drafts.rowCount, 0);
});

for (const first of ["job", "doc"] as const) {
	test(`Doc and mail capture share the conversation lock with ${first} first`, async () => {
		const conversation = randomUUID();
		const jobMail = await replyEmail(conversation);
		const docMail = await replyEmail(conversation);
		const { path, id } = await newReply(docMail);
		const start = {
			job: () => storeJobDraft(jobMail),
			doc: () => client()(path, 200, newReplyEdits()),
		};
		const pending: Promise<unknown>[] = [];
		const beginSave = (source: keyof typeof start) => {
			const result = start[source]();
			void result.catch(() => {});
			pending.push(result);
		};
		await db.query("begin");
		try {
			await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
				`reply draft ${owner} ${conversation}`,
			]);
			beginSave(first);
			const waiting = await waitForBlockedTransaction(
				db,
				undefined,
				"advisory",
			);
			beginSave(first === "job" ? "doc" : "job");
			await waitForBlockedTransaction(db, waiting, "advisory");
		} finally {
			await db.query("rollback");
			await Promise.allSettled(pending);
		}
		const [job, doc] =
			first === "job"
				? [await pending[0], await pending[1]]
				: [await pending[1], await pending[0]];
		assert.equal(typeof job, "string");
		assert.deepEqual(doc, {
			result: replyReceipt(String(job), first === "job"),
		});
		const { rows } = await db.query(
			`select id, status, confirmed_doc_turn_id, email_activity_id, body
			from reply_draft where email_activity_id = any($1::uuid[])`,
			[[jobMail, docMail]],
		);
		assert.deepEqual(rows, [
			{
				id: job,
				status: "pending",
				confirmed_doc_turn_id: first === "doc" ? id : null,
				email_activity_id: first === "doc" ? docMail : jobMail,
				body: first === "doc" ? proposedReply.body : "The job's reply.",
			},
		]);
	});
}

const addApprovals = async () =>
	db.query(await readSchema("add-doc-approval.sql"));

const firstOpinion = {
	provider: "claude",
	model: "example-first",
	effort: "high",
};
const secondOpinion = {
	provider: "codex",
	model: "example-second",
	effort: "low",
};

function pollOpinionMac(
	credential: string,
	claudeReadiness: "ready" | "signed_out" = "ready",
	codexReadiness: "ready" | "signed_out" = "ready",
) {
	return mac.request(
		"/claim",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Doc-Link-Prompt-Boundary": "3",
				"Doc-Link-Backend": "claude",
			},
			body: JSON.stringify({
				providers: [firstOpinion, secondOpinion].map(
					({ provider, model, effort }) => ({
						provider,
						readiness: provider === "claude" ? claudeReadiness : codexReadiness,
						resets_at: null,
						models: [{ id: model, label: model, efforts: [effort] }],
					}),
				),
			}),
		},
		{ DATABASE_WRITER: { connectionString } },
	);
}

async function claimOpinion(
	credential: string,
	claudeReadiness?: "ready" | "signed_out",
) {
	const response = await pollOpinionMac(credential, claudeReadiness);
	assert.equal(response.status, 200, await response.clone().text());
	return response.json<
		Claim & {
			choice: { first: typeof firstOpinion; second: null };
			run_with: typeof firstOpinion;
			preference_details: { key: string; scope: string; value: string }[];
		}
	>();
}

async function opinionTool(
	credential: string,
	claim_id: string,
	name: string,
	args: object,
) {
	const response = await mac.request(
		"/mcp",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Doc-Claim-Id": claim_id,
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
		{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
	);
	assert.equal(response.status, 200);
	const { result } = await response.json<{
		result: { isError?: boolean; content: { text: string }[] };
	}>();
	return result;
}

async function opinionMailRead(
	credential: string,
	claim_id: string,
	activity_id: string,
) {
	const result = await opinionTool(credential, claim_id, "read_mail", {
		activity_id,
	});
	assert.ok(!result.isError, JSON.stringify(result));
	return JSON.parse(result.content[0]?.text ?? "null") as {
		ref: { kind: "email"; id: string };
		source: string;
	} | null;
}

test("second opinion reads the same exact pending reply draft", async () => {
	const credential = await issue(owner);
	const id = await storeJobDraft(await replyEmail());
	const send = client();
	const { turn } = await send("/turns", 202, {
		...question,
		context: { kind: "reply_draft", id, version: 1 },
	});
	const source = `reply_draft:${id}`;
	const readDraft = async (claim_id: string) => {
		const result = await opinionTool(credential, claim_id, "read", { source });
		assert.ok(!result.isError, JSON.stringify(result));
		return JSON.parse(result.content[0]?.text ?? "null");
	};
	const first = await claimOpinion(credential);
	const draft = await readDraft(first.claim_id);
	assert.partialDeepStrictEqual(draft, {
		ref: { kind: "reply_draft", id },
		source,
		version: 1,
		draft: { subject: "Re: Automatic plan", body: "The job's reply." },
	});
	assert.equal(
		(
			await complete(credential, {
				claim_id: first.claim_id,
				kind: "answered",
				provider: first.run_with.provider,
				answer: { kind: "answer", text: "Example review", sources: [source] },
			})
		).status,
		204,
	);
	const opinion = await send(`/turns/${turn.id}/second-opinion`, 202, {
		idempotency_key: randomUUID(),
		model: secondOpinion,
	});
	const second = await claimOpinion(credential);
	assert.equal(second.turn.id, opinion.turn.id);
	assert.deepEqual(await readDraft(second.claim_id), draft);
});

test("second opinions read the exact tour deal and leave the saved tour in place", async () => {
	const credential = await issue(owner);
	const { ref } = await sharedDeal();
	const send = client();
	const path = `/skill-sessions/deal/${ref.id}/catch_me_up` as const;
	const source = `deal:${ref.id}`;
	const readDeal = async (claim_id: string) => {
		const result = await opinionTool(credential, claim_id, "read", { source });
		assert.ok(!result.isError, JSON.stringify(result));
		const facts = JSON.parse(result.content[0]?.text ?? "null");
		assert.partialDeepStrictEqual(facts, { ref, source });
		return facts;
	};
	const answer = {
		kind: "answer",
		text: "Example deal review",
		sources: [source],
	};
	const finish = async (
		claim: Awaited<ReturnType<typeof claimOpinion>>,
		payload: object,
	) => {
		assert.equal(
			(
				await complete(credential, {
					claim_id: claim.claim_id,
					kind: "answered",
					provider: claim.run_with.provider,
					answer: payload,
				})
			).status,
			204,
		);
	};
	const checkOpinion = async (turnId: string, facts: unknown) => {
		await send(`/turns/${turnId}/second-opinion`, 202, {
			idempotency_key: randomUUID(),
			model: secondOpinion,
		});
		const opinion = await claimOpinion(credential);
		assert.deepEqual(await readDeal(opinion.claim_id), facts);
		const result = await opinionTool(
			credential,
			opinion.claim_id,
			"validate_answer",
			answer,
		);
		assert.ok(!result.isError, JSON.stringify(result));
		await finish(opinion, answer);
	};

	await send(path, 200, { idempotency_key: randomUUID() });
	const first = await claimOpinion(credential);
	const facts = await readDeal(first.claim_id);
	const stops = ["status", "last_offer", "late_work", "look_closely"].map(
		(kind) => ({
			kind,
			text: `Example ${kind}`,
			sources: [source],
		}),
	);
	await finish(first, { ...answer, stops });
	const { tour } = await send(path, 200);
	const stop = tour?.stops[0];
	assert.ok(stop);
	await checkOpinion(first.turn.id, facts);

	await send("/turns", 202, {
		...question,
		context: stop.ask_about_this,
	});
	const followUp = await claimOpinion(credential);
	assert.deepEqual(await readDeal(followUp.claim_id), facts);
	await finish(followUp, answer);
	await checkOpinion(followUp.turn.id, facts);
	assert.deepEqual((await send(path, 200)).tour, tour);
});

const exampleWrite = { kind: "note", text: "Example note" };
for (const [field, value] of Object.entries({
	action: exampleWrite,
	actions: [exampleWrite],
	proposal: exampleWrite,
})) {
	test(`second opinion refuses ${field} after an ambiguous find`, async () => {
		const credential = await issue(owner);
		const send = client();
		const name = `Example Opinion ${field}`;
		await exampleLead(name, "person");
		await exampleLead(name, "person");
		const { conversation_id, turn } = await askDoc();
		const first = await claimOpinion(credential);
		assert.equal(
			(
				await complete(credential, {
					claim_id: first.claim_id,
					kind: "answered",
					provider: first.run_with.provider,
					answer: refusal,
				})
			).status,
			204,
		);
		await send(`/turns/${turn.id}/second-opinion`, 202, {
			idempotency_key: randomUUID(),
			model: secondOpinion,
		});
		const { claim_id } = await claimOpinion(credential);
		const tool = (name: string, args: object) =>
			opinionTool(credential, claim_id, name, args);
		const found = await tool("find", { query: name, kind: "lead" });
		assert.ok(!found.isError, JSON.stringify(found));
		const clarification = JSON.parse(found.content[0]?.text ?? "null");
		assert.equal(clarification.kind, "clarification");
		const finish = (answer: object) =>
			complete(credential, {
				claim_id,
				kind: "answered",
				provider: secondOpinion.provider,
				answer,
			});
		const write = { ...clarification, [field]: value };
		assert.equal((await finish(write)).status, 422);
		assert.equal((await tool("validate_answer", write)).isError, true);
		assert.equal((await finish(clarification)).status, 204);
		const { turns } = await send(`/conversations/${conversation_id}`, 200);
		assert.partialDeepStrictEqual(turns[1], {
			state: "answered",
			answer: clarification,
		});
	});
}

for (const outcome of [
	"reload with a signed-out default",
	"failure",
	"lost access",
]) {
	test(`second opinion preserves the first answer through ${outcome}`, async (t) => {
		const credential = await issue(owner);
		const send = client();
		const mail = await replyEmail();
		const otherMail = await replyEmail();
		const firstDraft = await storeJobDraft(mail);
		const secondDraft = await storeJobDraft(otherMail);
		await db.query(
			`insert into doc_model_choice (owner_user_id, first_provider, first_model, first_effort)
			values ($1, $2, $3, $4)`,
			[owner, firstOpinion.provider, firstOpinion.model, firstOpinion.effort],
		);
		await db.query(`insert into doc_preference (key, scope, owner_user_id, value, changed_by_user_id) values
			('draft_length', 'personal', '${owner}', 'short', '${owner}'),
			('draft_length', 'personal', '${other}', 'detailed', '${other}'),
			('deal_comparison_format', 'team', null, 'one_section_per_deal', '${owner}')`);
		t.after(async () => {
			await db.query("delete from doc_preference");
			await db.query("delete from doc_model_choice where owner_user_id = $1", [
				owner,
			]);
		});
		const preferences = (value: string) => [
			{
				key: "deal_comparison_format",
				label: "Deal comparison format",
				scope: "team",
				value: "one_section_per_deal",
				value_label: "One section per deal",
			},
			{
				key: "draft_length",
				label: "Draft length",
				scope: "personal",
				value,
				value_label: value === "short" ? "Short" : "Standard",
			},
		];
		await addApprovals();
		const { conversation_id, turn } = await askDoc();
		const first = await claimOpinion(credential);
		assert.deepEqual(first.run_with, firstOpinion);
		assert.deepEqual(first.preference_details, preferences("short"));
		const firstMail = await opinionMailRead(credential, first.claim_id, mail);
		assert.ok(firstMail);
		const submit = async (claim_id: string, result: object, status = 204) =>
			assert.equal(
				(await complete(credential, { claim_id, ...result })).status,
				status,
			);
		const firstText = "Example first answer";
		await submit(first.claim_id, {
			kind: "answered",
			provider: firstOpinion.provider,
			answer: { kind: "answer", text: firstText, sources: [firstMail.source] },
		});

		const chat = `/conversations/${conversation_id}` as const;
		const [original] = (await send(chat, 200)).turns;
		const path = `/turns/${turn.id}/second-opinion` as const;
		const request = { idempotency_key: randomUUID(), model: secondOpinion };
		const claudeReadiness =
			outcome === "reload with a signed-out default" ? "signed_out" : "ready";
		if (claudeReadiness === "signed_out")
			assert.equal(
				(await pollOpinionMac(credential, claudeReadiness)).status,
				204,
			);
		if (outcome === "lost access") {
			await db.query(
				`with stamp as (select set_config('engine.job', 'old_system', true))
				delete from email_mailbox using stamp where activity_id = $1 and user_id = $2`,
				[mail, owner],
			);
			for (const model of [
				firstOpinion,
				{ ...secondOpinion, model: "example-unapproved" },
				{ ...secondOpinion, provider: "grok" },
			])
				await send(path, 422, { ...request, model });
			await client("dell")(path, 404, request);
		}
		if (outcome === "failure") {
			const proposal = { kind: "reply_draft", body: "Example body" };
			for (const payload of [
				{ proposal },
				{ action: proposal },
				{ actions: [proposal] },
			]) {
				const refused = await send(path, 422, { ...request, ...payload });
				assert.equal(refused.error, "invalid_field_value");
			}
		}
		const queued = await send(path, 202, request);
		assert.equal(queued.conversation_id, conversation_id);
		assert.notEqual(queued.turn.id, turn.id);
		assert.equal(queued.turn.second_opinion_of, turn.id);
		assert.deepEqual(await send(path, 202, request), queued);
		await send(path, 409, { ...request, model: firstOpinion });
		if (claudeReadiness === "signed_out")
			assert.equal(
				(await pollOpinionMac(credential, claudeReadiness, "signed_out"))
					.status,
				204,
			);

		if (outcome === "lost access") {
			assert.equal((await poll(credential)).status, 204);
			await db.query(
				"update doc_turn set requeued_at = now() - interval '3 minutes' where id = $1",
				[queued.turn.id],
			);
			const fetch = t.mock.method(globalThis, "fetch", async () => reply());
			await tick();
			assert.equal(fetch.mock.callCount(), 0);
		}
		await db.query(
			"update doc_preference set value = 'standard' where key = 'draft_length' and owner_user_id = $1",
			[owner],
		);
		const second = await claimOpinion(credential, claudeReadiness);
		assert.notEqual(second.claim_id, first.claim_id);
		assert.equal(second.turn.id, queued.turn.id);
		assert.equal(second.turn.question, first.turn.question);
		assert.deepEqual(second.run_with, secondOpinion);
		assert.deepEqual(second.choice, { first: firstOpinion, second: null });
		assert.deepEqual(second.history, []);
		assert.deepEqual(second.preference_details, preferences("standard"));
		await submit(second.claim_id, { kind: "started" });
		if (outcome === "lost access") {
			await using scratch = await mkdtempDisposable(
				join(process.cwd(), ".scratch."),
			);
			const gate = prepareDocFileWrite(
				join(scratch.path, "marker.txt"),
				Buffer.from("Example"),
			);
			const approval = await mac.request(
				"/file-write",
				{
					method: "POST",
					headers: {
						Authorization: `Bearer ${credential}`,
						"Doc-Link-Prompt-Boundary": "3",
					},
					body: JSON.stringify({
						kind: "request",
						claim_id: second.claim_id,
						...gate.action,
					}),
				},
				{ DATABASE_WRITER: { connectionString } },
			);
			assert.equal(approval.status, 404);
		}

		const secondText = "Example second answer";
		if (outcome === "failure") {
			await submit(second.claim_id, {
				kind: "failed",
				provider: secondOpinion.provider,
			});
		} else {
			if (outcome === "lost access")
				assert.equal(
					await opinionMailRead(credential, second.claim_id, mail),
					null,
				);
			const currentMail = await opinionMailRead(
				credential,
				second.claim_id,
				otherMail,
			);
			assert.ok(currentMail);
			const answer = {
				kind: "answer",
				text: secondText,
				sources: [currentMail.source],
			};
			const finish = (answer: object, status?: number) =>
				submit(
					second.claim_id,
					{ kind: "answered", provider: secondOpinion.provider, answer },
					status,
				);
			if (outcome === "lost access")
				await finish({ ...answer, sources: [firstMail.source] }, 422);
			await finish(
				{
					...answer,
					proposal: {
						kind: "reply_draft",
						source: currentMail.source,
						subject: "Example",
						body: "Example body",
					},
				},
				422,
			);
			await finish({ ...answer, actions: [{ kind: "reply_draft" }] }, 422);
			await finish(answer);
			const refusal = await send(`/turns/${queued.turn.id}/confirmation`, 409, {
				idempotency_key: randomUUID(),
				edits: {},
			});
			assert.equal(refusal.error, "no_proposal");
		}

		const reloaded = (await send(chat, 200)).turns;
		assert.equal(reloaded.length, 2);
		assert.deepEqual(reloaded[0], original);
		const saved = (text: string, activity: string, draft: string) => ({
			kind: "answer",
			text,
			proposal: null,
			sources: [
				{
					ref: { kind: "email", id: activity },
					label: "Plan",
					href: `/inbox/card/reply_draft%3A${draft}`,
				},
			],
		});
		assert.partialDeepStrictEqual(reloaded[0], {
			id: turn.id,
			answered_by: "claude",
			answered_model: firstOpinion,
			answer: saved(firstText, mail, firstDraft),
		});
		assert.partialDeepStrictEqual(reloaded[1], {
			id: queued.turn.id,
			second_opinion_of: turn.id,
			confirmation: null,
			...(outcome === "failure"
				? { state: "failed", answer: null }
				: {
						state: "answered",
						answered_by: "codex",
						answered_model: secondOpinion,
						answer: saved(secondText, otherMail, secondDraft),
					}),
		});
	});
}

test("chat waits for the reported startup blocker and excludes an isolated legacy poll", async (t) => {
	await addApprovals();
	const credential = await issue(owner);
	await db.query(
		"insert into doc_model_choice (owner_user_id, first_provider) values ($1, 'codex')",
		[owner],
	);
	t.after(() =>
		db.query("delete from doc_model_choice where owner_user_id = $1", [owner]),
	);
	const { conversation_id } = await askDoc();
	const report = (
		readiness: "ready" | "plan_limited" | null,
		details: object = {},
	) =>
		mac.request(
			"/claim",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Doc-Link-Prompt-Boundary": "3",
					"Doc-Link-Backend": "codex",
				},
				body: JSON.stringify({
					providers: [
						{
							provider: "codex",
							readiness,
							mail_readiness: "ready",
							resets_at: null,
							models: [],
							...details,
						},
					],
				}),
			},
			{ DATABASE_WRITER: { connectionString } },
		);
	const reason = "Doc link needs a Mac without managed Codex settings.";
	assert.equal(
		(await report(null, { unavailable_reason: reason })).status,
		204,
	);
	const paused = await chatTurn(conversation_id);
	assert.equal(paused?.waiting_reason, reason);
	assert.equal(paused?.waiting_reason_code, "doc_unavailable");
	assert.equal(paused?.waiting_provider, "codex");
	const resets_at = "2100-01-01T00:05:00+00:00";
	assert.equal((await report("plan_limited", { resets_at })).status, 204);
	const limited = await chatTurn(conversation_id);
	assert.equal(limited?.waiting_provider, "codex");
	assert.equal(limited?.waiting_resets_at, resets_at);

	await db.query(
		"update doc_link_provider set readiness = 'ready', resets_at = null where owner_user_id = $1",
		[owner],
	);
	assert.equal(
		(await poll(credential, "ready", undefined, "codex", "1")).status,
		204,
	);
	assert.equal(
		(await chatTurn(conversation_id))?.waiting_reason,
		"Update Doc on this Mac",
	);
	const fetch = t.mock.method(globalThis, "fetch", async () => reply());
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	assert.equal((await chatTurn(conversation_id))?.answered_by, "backup");
});

async function approvalFixture(turn: Turn, credential: string) {
	const work = await claim(credential);
	assert.equal(work.turn.id, turn.id);
	assert.equal(
		(await complete(credential, { kind: "started", claim_id: work.claim_id }))
			.status,
		204,
	);
	const scope = {
		id: randomUUID(),
		capability: "file_write",
		target: "/fixture/marker.txt",
		limits: "Write the example marker",
	};
	await db.query(
		`insert into doc_approval_request (id, owner_user_id, turn_id, claim_id, capability, target, limits)
		 values ($1, $2, $3, $4, $5, $6, $7)`,
		[
			scope.id,
			owner,
			turn.id,
			work.claim_id,
			scope.capability,
			scope.target,
			scope.limits,
		],
	);
	return { work, scope, path: `/approvals/${scope.id}/decision` as const };
}

test("the F6 HTTP route accepts a full JSON-escaped preview and rejects larger decoded text", async () => {
	await addApprovals();
	const credential = await issue(owner);
	await askDoc();
	const work = await claim(credential);
	assert.equal(
		(await complete(credential, { claim_id: work.claim_id, kind: "started" }))
			.status,
		204,
	);
	const preview = (text: string) =>
		worker.request(
			"/api/engine/doc/link/file-write",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Doc-Link-Prompt-Boundary": "3",
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					kind: "request",
					claim_id: work.claim_id,
					target: "/fixture/preview.txt",
					binding: {
						file: { kind: "missing", device: "1", inode: "2" },
						byte_count: Buffer.byteLength(text),
						sha256: createHash("sha256").update(text).digest("hex"),
						text,
					},
				}),
			},
			{ DATABASE_WRITER: { connectionString } },
		);
	const text = "\n".repeat(256 * 1024);
	assert.equal((await preview(text)).status, 201);
	assert.equal((await preview(`é${text.slice(1)}`)).status, 400);
});

test("an exact file approval admits only the bound action on the originating live claim", async () => {
	await addApprovals();
	const credential = await issue(owner);
	const foreign = await issue(other);
	const { conversation_id, turn } = await askDoc();
	const work = await claim(credential);
	await using scratch = await mkdtempDisposable(
		join(process.cwd(), ".scratch."),
	);
	const target = join(scratch.path, "doc-marker.txt");
	const gate = prepareDocFileWrite(target, Buffer.from("DOC-TRACE-OK"));
	const request = {
		kind: "request",
		claim_id: work.claim_id,
		...gate.action,
	};
	const file = (body: object, key = credential) =>
		mac.request(
			"/file-write",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${key}`,
					"Doc-Link-Prompt-Boundary": "3",
					"Content-Type": "application/json",
				},
				body: JSON.stringify(body),
			},
			{ DATABASE_WRITER: { connectionString } },
		);
	assert.equal((await file(request)).status, 404);
	assert.equal(
		(await complete(credential, { claim_id: work.claim_id, kind: "started" }))
			.status,
		204,
	);
	assert.equal((await file(request, foreign)).status, 404);
	const { text: _text, ...digestOnly } = request.binding;
	assert.equal((await file({ ...request, binding: digestOnly })).status, 400);
	assert.equal(
		(
			await file({
				...request,
				binding: { ...request.binding, text: "Changed preview" },
			})
		).status,
		400,
	);
	const pending = await file(request);
	assert.equal(pending.status, 201, await pending.clone().text());
	const { id } = await pending.json<{ id: string }>();
	const check = { ...request, kind: "check", id };
	let writes = 0;
	const dispatch = () =>
		gate.dispatch(
			async (action) => (await file({ ...check, ...action })).status === 204,
			(path, contents) => {
				writeFileSync(path, contents, { flag: "wx" });
				writes++;
			},
		);
	assert.equal(await dispatch(), false);
	assert.equal(existsSync(target), false);
	assert.deepEqual((await chatTurn(conversation_id))?.approval, {
		id,
		capability: "file_write",
		target: request.target,
		limits: "Later writes may replace the contents of this exact file.",
		file_write: {
			byte_count: 12,
			sha256: request.binding.sha256,
			text: "DOC-TRACE-OK",
		},
	});
	const grant = `/approvals/${id}/decision` as const;
	const decision = { idempotency_key: randomUUID(), decision: "approve" };
	await client()(grant, 200, decision);
	const changed = prepareDocFileWrite(target, Buffer.from("Changed bytes"));
	assert.equal(
		(
			await file({
				...check,
				...changed.action,
			})
		).status,
		404,
	);
	assert.equal(
		(await file({ ...check, target: "/fixture/other.txt" })).status,
		404,
	);
	assert.equal((await file(check, foreign)).status, 404);
	assert.equal(await dispatch(), true);
	assert.equal(readFileSync(target, "utf8"), "DOC-TRACE-OK");
	assert.equal(await dispatch(), false);
	assert.equal(writes, 1);
	const binary = Buffer.from([0x50, 0x4b, 3, 4, 0, 0xff]);
	const later = prepareDocFileWrite(target, binary);
	assert.equal(later.action.target, gate.action.target);
	assert.equal((await file({ ...check, ...later.action })).status, 404);
	const next = await file({ ...request, ...later.action });
	assert.equal(next.status, 201);
	const { id: nextId } = await next.json<{ id: string }>();
	assert.partialDeepStrictEqual((await chatTurn(conversation_id))?.approval, {
		id: nextId,
		file_write: {
			base64: binary.toString("base64"),
			byte_count: binary.length,
		},
	});
	await client()(`/approvals/${nextId}/decision`, 200, {
		idempotency_key: randomUUID(),
		decision: "deny",
	});
	assert.equal(
		(await file({ ...check, ...later.action, id: nextId })).status,
		404,
	);
	await db.query(
		"update doc_turn set claim_until = clock_timestamp() + interval '10 seconds' where id = $1",
		[turn.id],
	);
	assert.equal((await file(check)).status, 404);
	await db.query(
		"update doc_turn set claim_until = clock_timestamp() + interval '60 seconds' where id = $1",
		[turn.id],
	);
	assert.equal((await file(check)).status, 204);
	await client()(`/turns/${turn.id}/cancel`, 200, {});
	assert.equal((await file(check)).status, 404);
	assert.equal((await file(request)).status, 404);
	await client()(`/grants/${id}/revoke`, 200, {
		idempotency_key: randomUUID(),
	});
	assert.equal((await file(check)).status, 404);
	await expire(turn.id);
	assert.equal((await file(check)).status, 404);
	assert.equal((await client()(grant, 200, decision)).replayed, true);
});

test("Doc grants belong to the deciding partner and can be revoked", async () => {
	await addApprovals();
	const credential = await issue(owner);
	const { turn, conversation_id } = await askDoc();
	const { work, scope, path } = await approvalFixture(turn, credential);
	const send = client();
	const foreign = client("dell");
	const approval = { idempotency_key: randomUUID(), decision: "approve" };
	assert.deepEqual((await chatTurn(conversation_id))?.approval, scope);
	assert.deepEqual((await send("/grants", 200)).grants, []);
	await foreign(path, 404, approval);
	await send(path, 422, { ...approval, target: "/fixture/other.txt" });
	const receipt = await send(path, 200, approval);
	assert.deepEqual(receipt, { result: { id: scope.id, decision: "approve" } });
	assert.deepEqual((await send("/grants", 200)).grants, [scope]);
	assert.deepEqual((await foreign("/grants", 200)).grants, []);
	assert.equal((await chatTurn(conversation_id))?.approval, undefined);
	assert.equal(
		(await send(path, 409, { ...approval, decision: "deny" })).error,
		"key_reuse",
	);
	assert.equal(
		(await send(path, 409, { ...approval, idempotency_key: randomUUID() }))
			.error,
		"doc_approval_decided",
	);

	await expire(turn.id);
	const { turn: retried } = await send("/turns", 202, {
		...question,
		idempotency_key: turn.idempotency_key,
	});
	assert.equal(retried.id, turn.id);
	assert.notEqual((await claim(credential)).claim_id, work.claim_id);
	assert.deepEqual(await send(path, 200, approval), {
		...receipt,
		replayed: true,
	});
	assert.deepEqual((await send("/grants", 200)).grants, [scope]);

	const revokePath = `/grants/${scope.id}/revoke` as const;
	const revoke = { idempotency_key: randomUUID() };
	await foreign(revokePath, 404, revoke);
	assert.deepEqual(await send(revokePath, 200, revoke), {
		result: { id: scope.id },
	});
	assert.deepEqual((await send("/grants", 200)).grants, []);
	assert.deepEqual(await send(path, 200, approval), {
		...receipt,
		replayed: true,
	});
});

test("Denying a Doc action closes its card without a grant", async () => {
	await addApprovals();
	const credential = await issue(owner);
	const { turn, conversation_id } = await askDoc();
	const { path, scope } = await approvalFixture(turn, credential);
	const send = client();
	assert.deepEqual(
		await send(path, 200, { idempotency_key: randomUUID(), decision: "deny" }),
		{
			result: { id: scope.id, decision: "deny" },
		},
	);
	assert.deepEqual((await send("/grants", 200)).grants, []);
	assert.equal((await chatTurn(conversation_id))?.approval, undefined);
});

for (const expiry of [
	"model window",
	"lease",
	"replaced claim",
	"accepted Stop",
] as const) {
	test(`A first approval after ${expiry} saves no decision`, async () => {
		await addApprovals();
		const credential = await issue(owner);
		const { turn, conversation_id } = await askDoc();
		const { path, scope, work } = await approvalFixture(turn, credential);
		const send = client();
		if (expiry === "accepted Stop")
			await send(`/turns/${turn.id}/cancel`, 200, {});
		else if (expiry === "model window")
			await db.query(
				"update doc_turn set claim_until = now() + interval '10 seconds' where id = $1",
				[turn.id],
			);
		else await expire(turn.id);
		if (expiry === "replaced claim") {
			await send("/turns", 202, {
				...question,
				idempotency_key: turn.idempotency_key,
			});
			assert.notEqual((await claim(credential)).claim_id, work.claim_id);
		}
		const key = randomUUID();
		const decision = await send(path, 409, {
			idempotency_key: key,
			decision: "approve",
		});
		assert.equal(decision.error, "doc_approval_expired");
		assert.equal((await chatTurn(conversation_id))?.approval, undefined);
		assert.deepEqual((await send("/grants", 200)).grants, []);
		const { rows } = await db.query(
			`select decision, exists (select from save_receipt where idempotency_key = $2) as receipt
			 from doc_approval_request where id = $1`,
			[scope.id, key],
		);
		assert.deepEqual(rows, [{ decision: null, receipt: false }]);
		if (expiry === "model window")
			assert.equal(
				(
					await complete(credential, {
						kind: "failed",
						claim_id: work.claim_id,
					})
				).status,
				204,
			);
		assert.equal(
			(await chatTurn(conversation_id))?.state,
			expiry === "replaced claim" || expiry === "accepted Stop"
				? "working"
				: "failed",
		);
	});
}

test("A Doc link that cannot isolate chat continues to claim tool-less mail", async () => {
	await addApprovals();
	const credential = await issue(owner);
	const { turn } = await askDoc();
	await queueMailJudgment();
	const response = await poll(credential, "ready", "judgment", "codex", "1");
	assert.equal(response.status, 200);
	assert.equal((await response.json<{ kind: string }>()).kind, "email_summary");
	const { rows } = await db.query("select state from doc_turn where id = $1", [
		turn.id,
	]);
	assert.deepEqual(rows, [{ state: "queued" }]);
});

test("A Doc action grant leaves an exact reply pending and requires separate confirmation", async () => {
	await addApprovals();
	const id = await storeJobDraft(await replyEmail());
	const send = client();
	const { turn } = await send("/turns", 202, {
		...question,
		context: { kind: "reply_draft", id, version: 1 },
	});
	const credential = await issue(owner);
	const { path } = await approvalFixture(turn, credential);
	const draft = `/reply-drafts/${id}` as const;
	const pending = await send(draft, 200);
	await send(path, 200, { idempotency_key: randomUUID(), decision: "approve" });
	assert.deepEqual(await send(draft, 200), pending);
	await send(`/turns/${turn.id}/confirmation`, 409, {
		idempotency_key: randomUUID(),
		edits: {},
	});
	assert.partialDeepStrictEqual(await send(draft, 200), {
		status: "pending",
		version: 1,
	});
});

test("the Doc-stop migration can run twice on saved turns and restores the fresh schema and grants", async (t) => {
	const prior = copyTest();
	await prior.setup();
	t.after(prior.cleanup);
	const catalog = () =>
		prior.db.query<{ name: string; definition: string }>(`
			select attname as name,
				concat_ws(':', format_type(atttypid, atttypmod), attnotnull,
					pg_get_expr(adbin, adrelid), attacl) as definition
			from pg_attribute left join pg_attrdef on adrelid = attrelid and adnum = attnum
			where attrelid = 'doc_turn'::regclass and attnum > 0 and not attisdropped
			union all
			select conname, pg_get_constraintdef(oid) from pg_constraint
			where conrelid = 'doc_turn'::regclass
			union all
			select indexname, indexdef from pg_indexes where schemaname = 'next' and tablename = 'doc_turn'
			union all
			select proname, concat_ws(':', pg_get_functiondef(oid), proacl) from pg_proc
			where oid = 'check_doc_waiting_question()'::regprocedure
			union all
			select tgname, pg_get_triggerdef(oid) from pg_trigger
			where tgrelid = 'doc_turn'::regclass and not tgisinternal
			order by name, definition
		`);
	const fresh = (await catalog()).rows;
	await prior.db.query(`
		revoke update (question, request_hash) on doc_turn from engine;
		drop function vendor_outreach_session(uuid);
		drop trigger check_doc_waiting_question on doc_turn;
		drop function check_doc_waiting_question();
		drop index doc_turn_one_waiting;
		alter table doc_turn
			drop constraint doc_turn_progress,
			drop column cancelled_while_waiting,
			drop constraint doc_turn_claim_state,
			add constraint doc_turn_claim_state check (
				(state = 'working' and claim_id is not null and claim_until is not null
					and answer is null and claim_state is not null and jsonb_typeof(claim_state) = 'object')
				or (state in ('queued', 'failed', 'answered') and claim_id is null and claim_until is null
					and claim_state is null and ((state = 'answered') = (answer is not null)))
			);
	`);
	await prior.db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner');
		insert into app_user (id, slug) values ('${owner}', 'joe');
		with chat as (insert into doc_conversation (owner_user_id) values ('${owner}') returning id)
		insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state, answer)
		select id, '${owner}', 1, gen_random_uuid(), 'example', 'Example answered question', 'answered', '{"kind":"answer"}'
		from chat;
		commit;`);
	const savedTurns = () =>
		prior.db.query<{ turn: unknown }>(
			"select to_jsonb(doc_turn) - 'cancelled_while_waiting' as turn from doc_turn",
		);
	const original = (await savedTurns()).rows;
	const migration = await readSchema("add-doc-stop.sql");
	await prior.db.query(migration);
	await prior.db.query(migration);
	assert.deepEqual((await catalog()).rows, fresh);
	assert.deepEqual((await savedTurns()).rows, original);

	// The first Doc-stop version granted question updates but left request_hash read-only.
	await prior.db.query("revoke update (request_hash) on doc_turn from engine");
	await prior.db.query(migration);
	assert.deepEqual((await catalog()).rows, fresh);
	assert.deepEqual((await savedTurns()).rows, original);
});

test("Doc-stop storage keeps one editable waiting turn and clears cancelled claims", async () => {
	const {
		rows: [storage],
	} = await db.query<{ installed: boolean }>(
		"select to_regclass('next.doc_turn_one_waiting') is not null as installed",
	);
	if (!storage?.installed) await db.query(await readSchema("add-doc-stop.sql"));
	const credential = await issue(owner);
	const { conversation_id, turn } = await askDoc();
	const work = await claim(credential);
	const waiting = randomUUID();
	const reserveWaiting = (id: string, position: number) =>
		db.query(
			`insert into doc_turn
				(id, conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state)
			values ($1, $2, $3, $4, $1, 'fixture', 'Check the next record', 'waiting')`,
			[id, conversation_id, owner, position],
		);
	await reserveWaiting(waiting, 2);
	await assert.rejects(reserveWaiting(randomUUID(), 3), {
		code: "23505",
		constraint: "doc_turn_one_waiting",
	});

	const edit = (id: string) =>
		docLinkOwnerTransaction(connectionString, owner, (tx) =>
			sql`update doc_turn set question = 'Check the earlier record' where id = ${id}`.execute(
				tx,
			),
		);
	await edit(waiting);
	await assert.rejects(edit(turn.id), {
		code: "23514",
		constraint: "doc_turn_waiting_question",
	});
	await db.query(
		"update doc_turn set state = 'cancelled', cancelled_while_waiting = true where id = $1",
		[waiting],
	);
	const successor = randomUUID();
	await reserveWaiting(successor, 3);

	const progress = (text: string) =>
		db.query(
			`update doc_turn set claim_state = claim_state || jsonb_build_object(
				'progress', jsonb_build_object('text', $2::text, 'step', 'Looking up records'),
				'cancel_requested', true
			) where claim_id = $1`,
			[work.claim_id, text],
		);
	await progress("x".repeat(8_000));
	await assert.rejects(progress("x".repeat(8_001)), {
		code: "23514",
		constraint: "doc_turn_progress",
	});
	await assert.rejects(
		db.query("update doc_turn set state = 'cancelled' where id = $1", [
			turn.id,
		]),
		{ code: "23514", constraint: "doc_turn_claim_state" },
	);
	await assert.rejects(
		db.query("update doc_turn set state = 'queued' where id = $1", [successor]),
		{ code: "23505", constraint: "doc_turn_one_pending" },
	);

	await db.query("begin");
	try {
		await db.query(
			`update doc_turn set state = 'cancelled', claim_id = null,
				claim_until = null, claim_state = null where id = $1`,
			[turn.id],
		);
		await db.query("update doc_turn set state = 'queued' where id = $1", [
			successor,
		]);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
	await assert.rejects(edit(successor), {
		code: "23514",
		constraint: "doc_turn_waiting_question",
	});
	const { rows } = await db.query(
		`select state, question, claim_id, claim_until, claim_state, answer,
			cancelled_while_waiting, requeued_at is not null as has_fresh_queue_time
		from doc_turn where conversation_id = $1 order by position`,
		[conversation_id],
	);
	const settled = {
		claim_id: null,
		claim_until: null,
		claim_state: null,
		answer: null,
	};
	assert.deepEqual(rows, [
		{
			...settled,
			state: "cancelled",
			question: question.question,
			cancelled_while_waiting: false,
			has_fresh_queue_time: false,
		},
		{
			...settled,
			state: "cancelled",
			question: "Check the earlier record",
			cancelled_while_waiting: true,
			has_fresh_queue_time: false,
		},
		{
			...settled,
			state: "queued",
			question: "Check the next record",
			cancelled_while_waiting: false,
			has_fresh_queue_time: true,
		},
	]);
	const late = { claim_id: work.claim_id, kind: "answered", answer: refusal };
	assert.equal((await complete(await issue(other), late)).status, 404);
	assert.equal((await complete(credential, late)).status, 404);
	const next = await claim(credential);
	assert.equal(next.turn.id, successor);
	assert.notEqual(next.claim_id, work.claim_id);
});

const chatPath = (chat: string) => `/conversations/${chat}` as const;
const editPath = (chat: string, turn: string) =>
	`${chatPath(chat)}/turns/${turn}/edit` as const;
const revisedQuestion = () => ({
	question: "What should I review first?",
	idempotency_key: randomUUID(),
});

async function appendAnswered(
	conversation_id: string,
	question: string,
	answer: object = refusal,
) {
	const { turn } = await client()("/turns", 202, {
		conversation_id,
		question,
		idempotency_key: randomUUID(),
	});
	await db.query(
		"update doc_turn set state = 'answered', answer = $2 where id = $1",
		[turn.id, answer],
	);
	return turn;
}

test("historical edit keeps both branches and confirmed saves, and sends only the retained prefix", async () => {
	const target = await sharedDeal();
	const { id, path, conversation_id } = await answeredProposal({
		kind: "note",
		target,
		text: "Example note stays saved",
	});
	const send = client();
	const { result } = await send(path, 200, {
		idempotency_key: randomUUID(),
		edits: {},
	});
	assert.ok(result);
	const selected = await appendAnswered(conversation_id, "Original question");
	const later = await appendAnswered(
		conversation_id,
		"Later completed question",
		{
			kind: "answer",
			text: "Proposed later save",
			sources: [],
			proposal: {
				kind: "note",
				text: "Example note on the original branch",
				target,
			},
		},
	);
	const laterReceipt = await send(`/turns/${later.id}/confirmation`, 200, {
		idempotency_key: randomUUID(),
		edits: {},
	});
	const original = await send(chatPath(conversation_id), 200);
	const edit = editPath(conversation_id, selected.id);
	const request = revisedQuestion();
	const branch = await send(edit, 202, request);
	assert.notEqual(branch.conversation_id, conversation_id);
	assert.equal(branch.turn.position, 2);
	assert.equal(branch.turn.question, request.question);
	assert.deepEqual(await send(edit, 202, request), branch);
	assert.equal(
		(await send(edit, 409, { ...request, question: "Different question" }))
			.error,
		"key_reuse",
	);
	assert.deepEqual(await send(chatPath(conversation_id), 200), original);
	const revised = await send(chatPath(branch.conversation_id), 200);
	assert.deepEqual(revised.forked_from, {
		conversation_id,
		turn_id: selected.id,
		revised_turn_id: branch.turn.id,
	});
	assert.deepEqual(
		revised.turns.map((turn) => turn.id),
		[id, branch.turn.id],
	);
	assert.deepEqual(revised.turns[0]?.confirmation, result);
	assert.deepEqual(original.turns.at(-1)?.confirmation, laterReceipt.result);
	for (const [receipt, summary] of [
		[result, "Example note stays saved"],
		[laterReceipt.result, "Example note on the original branch"],
	] as const) {
		assert.ok(receipt && typeof receipt === "object" && "id" in receipt);
		const { rows } = await db.query(
			"select summary from activity where id = $1",
			[receipt.id],
		);
		assert.deepEqual(rows, [{ summary }]);
	}
	const listing = await send("/conversations", 200);
	assert.deepEqual(
		listing.conversations.map(({ id }) => id),
		[branch.conversation_id, conversation_id],
	);

	const credential = await issue(owner);
	const work = await claim(credential);
	assert.equal(work.turn.id, branch.turn.id);
	assert.deepEqual(
		work.history.map(({ question }) => question),
		["Sample"],
	);
	assert.equal(
		(
			await complete(credential, {
				claim_id: work.claim_id,
				kind: "answered",
				answer: refusal,
			})
		).status,
		204,
	);
	const nestedEdit = editPath(branch.conversation_id, id);
	const nestedRequest = revisedQuestion();
	const second = await send(nestedEdit, 202, nestedRequest);
	const nested = await send(chatPath(second.conversation_id), 200);
	assert.deepEqual(
		nested.turns.map((turn) => turn.id),
		[second.turn.id],
	);
	assert.deepEqual(nested.forked_from, {
		conversation_id: branch.conversation_id,
		turn_id: id,
		revised_turn_id: second.turn.id,
	});
	await db.query("update doc_turn set state = 'failed' where id = $1", [
		second.turn.id,
	]);
	const retried = await send(
		editPath(nested.forked_from.conversation_id, nested.forked_from.turn_id),
		202,
		nestedRequest,
	);
	assert.equal(retried.turn.id, second.turn.id);
	assert.equal(retried.turn.state, "queued");

	const dell = client("dell");
	assert.equal(
		(await dell(chatPath(branch.conversation_id), 404)).error,
		"not_found",
	);
	assert.equal(
		(await dell(editPath(branch.conversation_id, id), 404, revisedQuestion()))
			.error,
		"not_found",
	);
	assert.equal((await dell(edit, 404, revisedQuestion())).error, "not_found");
	assert.equal(
		(
			await send(
				editPath(branch.conversation_id, selected.id),
				404,
				revisedQuestion(),
			)
		).error,
		"not_found",
	);
});

test("historical edit reviews working and waiting questions, rejects stale review, and retires both", async () => {
	const target = await sharedDeal();
	const { id, path, conversation_id } = await answeredProposal({
		kind: "note",
		target,
		text: "Example note before retirement",
	});
	const send = client();
	const { result } = await send(path, 200, {
		idempotency_key: randomUUID(),
		edits: {},
	});
	const selected = await appendAnswered(conversation_id, "Original question");
	const past = await appendAnswered(
		conversation_id,
		"Later completed question",
	);
	const { turn } = await send("/turns", 202, {
		conversation_id,
		question: "Still working",
		idempotency_key: randomUUID(),
	});
	const credential = await issue(owner);
	const work = await claim(credential);
	assert.equal(work.turn.id, turn.id);
	const waiting = randomUUID();
	await db.query(
		`insert into doc_turn (id, conversation_id, owner_user_id, position,
			idempotency_key, request_hash, question, state)
		values ($1, $2, $3, $4, $1, 'fixture', 'Waiting for its turn', 'waiting')`,
		[waiting, conversation_id, owner, turn.position + 1],
	);
	const edit = editPath(conversation_id, selected.id);
	const request = revisedQuestion();
	const review = await send(edit, 409, request);
	assert.equal(review.error, "turn_in_progress");
	assert.ok(review.review_token);
	assert.deepEqual(review.pending_turns, [
		{ id: turn.id, state: "working", question: "Still working" },
		{ id: waiting, state: "waiting", question: "Waiting for its turn" },
	]);
	const dell = client("dell");
	assert.equal((await dell(chatPath(conversation_id), 404)).error, "not_found");
	assert.equal(
		(await dell(edit, 404, { ...request, review_token: review.review_token }))
			.error,
		"not_found",
	);

	await db.query(
		"update doc_turn set question = 'Changed waiting question' where id = $1",
		[waiting],
	);
	const stale = await send(edit, 409, {
		...request,
		review_token: review.review_token,
	});
	assert.equal(stale.error, "version_conflict");
	assert.ok(stale.review_token);
	assert.notEqual(stale.review_token, review.review_token);
	assert.deepEqual(stale.pending_turns, [
		{ id: turn.id, state: "working", question: "Still working" },
		{ id: waiting, state: "waiting", question: "Changed waiting question" },
	]);
	assert.equal((await send("/conversations", 200)).conversations.length, 1);
	assert.deepEqual(
		(await send(chatPath(conversation_id), 200)).turns
			.slice(-2)
			.map(({ state }) => state),
		["working", "waiting"],
	);

	const branch = await send(edit, 202, {
		...request,
		review_token: stale.review_token,
	});
	const late = { claim_id: work.claim_id, kind: "answered", answer: refusal };
	assert.equal((await complete(credential, late)).status, 404);
	assert.equal((await claim(credential)).turn.id, branch.turn.id);
	const old = await send(chatPath(conversation_id), 200);
	assert.deepEqual(
		old.turns.map(({ id, state }) => ({ id, state })),
		[
			{ id, state: "answered" },
			{ id: selected.id, state: "answered" },
			{ id: past.id, state: "answered" },
			{ id: turn.id, state: "cancelled" },
		],
	);
	assert.deepEqual(old.turns[0]?.confirmation, result);
	const revised = await send(chatPath(branch.conversation_id), 200);
	assert.deepEqual(
		revised.turns.map((turn) => turn.id),
		[id, branch.turn.id],
	);
	assert.deepEqual(revised.turns[0]?.confirmation, result);
	const { turn: resumed } = await send("/turns", 202, {
		conversation_id,
		question: "Resume this older branch",
		idempotency_key: randomUUID(),
	});
	assert.equal(resumed.position, turn.position + 2);
});

test("historical edit migration is repeatable on populated storage and matches the fresh schema", async () => {
	const send = client();
	const target = await sharedDeal();
	const { id, path, conversation_id } = await answeredProposal({
		kind: "note",
		text: "Example pre-migration note",
		target,
	});
	const { result } = await send(path, 200, {
		idempotency_key: randomUUID(),
		edits: {},
	});
	const original = await send(chatPath(conversation_id), 200);
	const catalog = () =>
		db.query(`
		select attname as name, format_type(atttypid, atttypmod) || ':' || attnotnull as definition
		from pg_attribute
		where attrelid = 'next.doc_conversation'::regclass and attnum > 0 and not attisdropped
		union all
		select conname, pg_get_constraintdef(oid) from pg_constraint
		where conrelid = 'next.doc_conversation'::regclass
		union all
		select indexname, indexdef from pg_indexes where schemaname = 'next' and tablename = 'doc_conversation'
		order by name, definition
	`);
	const fresh = await catalog();
	await db.query(`alter table doc_conversation
		drop column forked_from_turn_id, drop column forked_from_conversation_id`);
	const migration = await readSchema("add-doc-chat-branches.sql");
	await db.query(migration);
	await db.query(migration);
	assert.deepEqual((await catalog()).rows, fresh.rows);
	assert.deepEqual(await send(chatPath(conversation_id), 200), original);
	assert.deepEqual(original.turns[0]?.confirmation, result);
	const { conversation_id: otherChat, turn: otherTurn } = await askDoc("dell");
	const insertFork = (chat: string, turn: string) =>
		db.query(
			`insert into doc_conversation (owner_user_id, forked_from_conversation_id, forked_from_turn_id)
		values ($1, $2, $3)`,
			[owner, chat, turn],
		);
	await assert.rejects(insertFork(otherChat, id), {
		code: "23503",
		constraint: "doc_conversation_forked_from_chat",
	});
	await assert.rejects(insertFork(conversation_id, otherTurn.id), {
		code: "23503",
		constraint: "doc_conversation_forked_from_turn",
	});
	const { conversation_id: branch, turn } = await send(
		editPath(conversation_id, id),
		202,
		revisedQuestion(),
	);
	assert.deepEqual((await send(chatPath(branch), 200)).forked_from, {
		conversation_id,
		turn_id: id,
		revised_turn_id: turn.id,
	});
});

test("Doc share storage binds the chat owner and recipient and closes access on revoke", async () => {
	const {
		rows: [storage],
	} = await db.query<{ installed: boolean }>(
		"select to_regclass('next.doc_chat_share') is not null as installed",
	);
	if (!storage?.installed)
		await db.query(await readSchema("add-doc-shared-chats.sql"));
	const question = "Use the private mail details I mentioned earlier.";
	const origin = await client()("/turns", 202, {
		question,
		idempotency_key: randomUUID(),
	});
	const share = randomUUID();
	const path = `/conversations/${origin.conversation_id}` as const;
	const insertShare = (id: string, actor: string, from: string, to: string) =>
		docLinkOwnerTransaction(connectionString, actor, (tx) =>
			sql`insert into doc_chat_share (id, conversation_id, owner_user_id, recipient_user_id)
				values (${id}, ${origin.conversation_id}, ${from}, ${to})`.execute(tx),
		);
	await assert.rejects(insertShare(randomUUID(), other, owner, other), {
		code: "42501",
	});
	await assert.rejects(insertShare(randomUUID(), other, other, owner), {
		code: "23503",
		constraint: "doc_chat_share_owner_chat",
	});
	await assert.rejects(insertShare(randomUUID(), owner, owner, nonPartner), {
		code: "23503",
		constraint: "doc_chat_share_recipient",
	});
	await assert.rejects(insertShare(randomUUID(), owner, owner, owner), {
		code: "23514",
	});
	await insertShare(share, owner, owner, other);

	const view = (actor: string) =>
		docLinkOwnerTransaction(connectionString, actor, async (tx) => {
			const { rows } = await sql<{ id: string; revoked: boolean }>`
				select id, revoked_at is not null as revoked from doc_chat_share where id = ${share}
			`.execute(tx);
			return rows;
		});
	const revoke = (actor: string) =>
		docLinkOwnerTransaction(connectionString, actor, async (tx) => {
			const { rows } =
				await sql`update doc_chat_share set revoked_at = clock_timestamp()
				where id = ${share} returning id`.execute(tx);
			return rows;
		});
	assert.deepEqual(await view(owner), [{ id: share, revoked: false }]);
	assert.deepEqual(await view(other), [{ id: share, revoked: false }]);
	assert.deepEqual(await view(nonPartner), []);
	await assert.rejects(
		docLinkOwnerTransaction(connectionString, other, (tx) =>
			sql`select approved_history from doc_chat_share where id = ${share}`.execute(
				tx,
			),
		),
		{ code: "42501" },
	);
	await client("dell")(path, 404);
	assert.deepEqual(await revoke(other), []);
	assert.deepEqual(await revoke(owner), [{ id: share }]);
	assert.deepEqual(await revoke(owner), []);
	assert.deepEqual(await view(other), []);
	assert.deepEqual(await view(owner), [{ id: share, revoked: true }]);
	await client("dell")(path, 404);
	const original = await client()(path, 200);
	assert.equal(original.turns[0]?.id, origin.turn.id);
});

const sharePreview = (chat: string) =>
	`${chatPath(chat)}/shares/preview` as const;
const shareCreate = (chat: string) => `${chatPath(chat)}/shares` as const;
const sharePath = (id: string) => `/shares/${id}` as const;

async function shareFixture(name: string) {
	const deal = {
		...(await sharedDeal(name)),
		label: "Example Deal",
	};
	const mail = await replyEmail();
	const email = {
		ref: { kind: "email", id: mail },
		label: "Example mail",
		href: "/inbox/card/example",
	};
	const send = client();
	const recipient = client("dell");
	const first = await send("/turns", 202, {
		question: "Review the deal",
		idempotency_key: randomUUID(),
	});
	const chat = first.conversation_id;
	const finish = (id: string, answer: object, evidence: object[]) =>
		db
			.query(
				`update doc_turn set state = 'working', claim_id = gen_random_uuid(),
			claim_until = now() + interval '1 minute',
			claim_state = jsonb_build_object('reads', $2::int, 'sources', $3::jsonb)
			where id = $1`,
				[
					id,
					evidence.length,
					Object.fromEntries(evidence.map((source, i) => [i, source])),
				],
			)
			.then(() =>
				db.query(
					`update doc_turn set state = 'answered', claim_id = null, claim_until = null,
			claim_state = null, answer = $2 where id = $1`,
					[id, answer],
				),
			);
	const dealAnswer = {
		kind: "answer",
		text: "The example deal is ready.",
		sources: [deal],
		proposal: { kind: "note", target: deal, text: "Example note" },
	};
	await finish(first.turn.id, dealAnswer, [deal]);
	const receiptKey = randomUUID();
	await send(`/turns/${first.turn.id}/confirmation`, 200, {
		idempotency_key: receiptKey,
		edits: {},
	});
	const { turn: second } = await send("/turns", 202, {
		conversation_id: chat,
		question: "What did the email say?",
		idempotency_key: randomUUID(),
		context: { kind: "email", workflow: "email_reply", id: mail },
	});
	const mailText =
		"A private example detail embedded in ordinary answer prose.";
	await finish(
		second.id,
		{
			kind: "answer",
			text: mailText,
			sources: [email],
			proposal: null,
		},
		[email],
	);
	const { turn: third } = await send("/turns", 202, {
		conversation_id: chat,
		question: "Review that deal and today's mail",
		idempotency_key: randomUUID(),
	});
	await finish(
		third.id,
		{
			kind: "answer",
			text: mailText,
			sources: [deal],
			proposal: null,
		},
		[deal, email],
	);

	const preview = () =>
		send(sharePreview(chat), 200, { recipient_user_id: other });
	const create = async () => {
		const { review_token } = await preview();
		return send(shareCreate(chat), 201, {
			recipient_user_id: other,
			review_token,
		});
	};
	const receipts = async () =>
		(
			await db.query("select * from save_receipt where idempotency_key = $1", [
				receiptKey,
			])
		).rows;
	return {
		send,
		recipient,
		chat,
		deal,
		mail,
		first: first.turn,
		second,
		third,
		mailText,
		preview,
		create,
		receipts,
	};
}

test("Doc share preview withholds whole private turns and strips actions from the approved copy", async () => {
	const {
		send,
		recipient,
		chat,
		first,
		second,
		third,
		mailText,
		preview,
		create,
	} = await shareFixture("Example Preview Deal");
	const view = await preview();
	await recipient(sharePreview(chat), 404, { recipient_user_id: owner });
	assert.deepEqual(
		view.turns.map(({ id }) => id),
		[first.id],
	);
	assert.equal(view.withheld_turn_count, 2);
	for (const hidden of [
		second.question,
		third.question,
		mailText,
		"Example note",
	])
		assert.ok(!JSON.stringify(view).includes(hidden));
	assert.deepEqual(view.turns[0]?.answer, {
		kind: "answer",
		text: "The example deal is ready.",
		sources: view.turns[0]?.answer.sources,
		proposal: null,
	});
	const { share_id } = await create();
	const active = await recipient(sharePath(share_id), 200);
	assert.deepEqual(active.turns, view.turns);
	assert.equal(
		Object.hasOwn(active.turns[0] ?? {}, "has_question_files"),
		false,
	);
	const outgoing = await send(shareCreate(chat), 200);
	assert.deepEqual(outgoing.recipients, [{ id: other, name: "Example Two" }]);
	assert.deepEqual(
		outgoing.shares.map((share) => share.share_id),
		[share_id],
	);
	const incoming = await recipient("/shares", 200);
	assert.deepEqual(
		incoming.shares.map((share) => share.share_id),
		[share_id],
	);
	assert.equal(active.read_only, true);
	await recipient(chatPath(chat), 404);
	await client("former_partner")(sharePath(share_id), 404);
	await recipient(`/turns/${first.id}/confirmation`, 404, {
		idempotency_key: randomUUID(),
		edits: {},
	});
	await send(shareCreate(chat), 409, {
		recipient_user_id: other,
		review_token: "0".repeat(64),
	});
});

test("Doc proposes a reply without revealing the existing draft ID", async () => {
	const mail = await replyEmail();
	const draft = await storeJobDraft(mail);
	const credential = await issue(owner);
	await client()("/turns", 202, {
		question: "Write a reply to this email.",
		idempotency_key: randomUUID(),
		context: { kind: "email", workflow: "email_reply", id: mail },
	});
	const { claim_id } = await claim(credential);
	const message = await opinionMailRead(credential, claim_id, mail);
	assert.ok(message);
	const proposed = await opinionTool(credential, claim_id, "propose_save", {
		kind: "reply_draft",
		source: message.source,
		subject: "Re: Example email",
		body: "Thanks for the update.",
	});
	assert.ok(!proposed.isError, JSON.stringify(proposed));
	assert.ok(!JSON.stringify(proposed).includes(draft));
});

for (const review of ["suggestion", "reply draft"] as const) {
	test(`Doc shares the email but withholds the owner's private ${review} priority`, async () => {
		const mail = await replyEmail();
		const suggestion =
			review === "suggestion"
				? "Ask for the example revised floor plan"
				: "Review reply draft";
		await db.query(
			`with stamp as (select set_config('engine.job', 'old_system', true))
			insert into email_mailbox select $1::uuid, $2::uuid from stamp`,
			[mail, other],
		);
		let reviewId: string;
		let reviewKind: "reply_draft" | "suggestion";
		if (review === "reply draft") {
			reviewKind = "reply_draft";
			reviewId = await storeJobDraft(mail);
		} else {
			reviewKind = "suggestion";
			const { ref } = await sharedDeal();
			const {
				rows: [proposal],
			} = await db.query<{ id: string }>(
				`with stamp as (select set_config('engine.job', 'old_system', true))
				insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id, due_on)
				select 'next_step', $1, 'email', 'Example evidence', 'old_system', $2, $3, $4, '2026-01-01' from stamp
				returning id`,
				[mail, ref.id, suggestion, owner],
			);
			assert.ok(proposal);
			reviewId = proposal.id;
		}
		const reviewHref = `/inbox/card/${encodeURIComponent(`${reviewKind}:${reviewId}`)}`;

		const send = client();
		const recipient = client("dell");
		const credential = await issue(owner);
		const first = await send("/turns", 202, {
			question: "What does the example email say?",
			idempotency_key: randomUUID(),
		});
		const chat = first.conversation_id;
		const ordinary = await claim(credential);
		assert.equal(ordinary.turn.id, first.turn.id);
		const exactMail = await opinionMailRead(
			credential,
			ordinary.claim_id,
			mail,
		);
		assert.ok(exactMail);
		assert.ok(
			!JSON.stringify(exactMail).includes(reviewId),
			"The ordinary mail read exposed the private review ID",
		);
		const validated = await opinionTool(
			credential,
			ordinary.claim_id,
			"validate_answer",
			{
				kind: "answer",
				text: mailQuote,
				sources: [exactMail.source],
			},
		);
		assert.ok(!validated.isError, JSON.stringify(validated));
		assert.ok(!JSON.stringify(validated).includes(reviewId));
		const finish = async (claim_id: string, text: string, source: string) =>
			assert.equal(
				(
					await complete(credential, {
						claim_id,
						kind: "answered",
						answer: { kind: "answer", text, sources: [source] },
					})
				).status,
				204,
			);
		await finish(ordinary.claim_id, mailQuote, exactMail.source);
		const original = await send(chatPath(chat), 200);
		assert.partialDeepStrictEqual(original.turns[0]?.answer, {
			sources: [{ ref: { kind: "email", id: mail }, href: reviewHref }],
		});

		const privateQuestion = "What is pending in my review for that message?";
		const { turn } = await send("/turns", 202, {
			conversation_id: chat,
			question: privateQuestion,
			idempotency_key: randomUUID(),
		});
		const priority = await claim(credential);
		assert.equal(priority.turn.id, turn.id);
		assert.ok(!JSON.stringify(priority.history).includes(reviewId));
		const result = await opinionTool(
			credential,
			priority.claim_id,
			"mail_priorities",
			{},
		);
		assert.ok(!result.isError, JSON.stringify(result));
		const facts = JSON.parse(result.content[0]?.text ?? "null") as {
			ref: { id: string };
			suggestion: string;
		}[];
		assert.equal(
			facts.find(({ ref }) => ref.id === mail)?.suggestion,
			suggestion,
		);
		const citedMail = await opinionMailRead(
			credential,
			priority.claim_id,
			mail,
		);
		assert.ok(citedMail);
		await finish(priority.claim_id, suggestion, citedMail.source);

		const preview = await send(sharePreview(chat), 200, {
			recipient_user_id: other,
		});
		const { share_id } = await send(shareCreate(chat), 201, {
			recipient_user_id: other,
			review_token: preview.review_token,
		});
		const shared = await recipient(sharePath(share_id), 200);
		for (const view of [preview, shared]) {
			assert.deepEqual(
				view.turns.map(({ id }) => id),
				[first.turn.id],
			);
			assert.equal(view.withheld_turn_count, 1);
			assert.equal(view.turns[0]?.answer.text, mailQuote);
			assert.partialDeepStrictEqual(view.turns[0]?.answer.sources, [
				{ ref: { kind: "email", id: mail }, href: "" },
			]);
			assert.ok(!JSON.stringify(view).includes(suggestion));
			assert.ok(!JSON.stringify(view).includes(privateQuestion));
		}
	});
}

test("Doc active share drops newly inaccessible turns and rejects stale continuation", async () => {
	const { recipient, mail, first, second, third, mailText, create } =
		await shareFixture("Example Live Share Deal");
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into email_mailbox select $1::uuid, $2::uuid from stamp`,
		[mail, other],
	);
	const { share_id } = await create();
	const path = sharePath(share_id);
	const viewed = await recipient(path, 200);
	assert.deepEqual(
		viewed.turns.map(({ id }) => id),
		[first.id, second.id, third.id],
	);
	assert.ok(JSON.stringify(viewed).includes(mailText));
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		delete from email_mailbox using stamp where activity_id = $1 and user_id = $2`,
		[mail, other],
	);
	await recipient(`${path}/continue`, 409, {
		review_token: viewed.review_token,
	});
	const fresh = await recipient(path, 200);
	assert.deepEqual(
		fresh.turns.map(({ id }) => id),
		[first.id],
	);
	assert.ok(!JSON.stringify(fresh).includes(mailText));
	assert.ok(!JSON.stringify(fresh).includes(mail));
});

test("Doc independent continuation preserves approved history and leaves original and receipts untouched on revoke", async () => {
	const { send, recipient, chat, deal, first, create, receipts } =
		await shareFixture("Example Continuation Deal");
	const original = await send(chatPath(chat), 200);
	const originalReceipts = await receipts();
	assert.equal(originalReceipts.length, 1);
	const { share_id } = await create();
	const path = sharePath(share_id);
	const { review_token } = await recipient(path, 200);
	await recipient(`${path}/continue`, 422, {
		review_token,
		attachments: [randomUUID()],
	});
	const { conversation_id } = await recipient(`${path}/continue`, 201, {
		review_token,
	});
	assert.notEqual(conversation_id, chat);
	const copied = await recipient(chatPath(conversation_id), 200);
	assert.equal(copied.forked_from, null);
	assert.equal(copied.turns.length, 1);
	assert.notEqual(copied.turns[0]?.id, first.id);
	assert.equal(copied.turns[0]?.question, first.question);
	assert.equal(copied.turns[0]?.confirmation, null);
	await send(chatPath(conversation_id), 404);
	const credential = await issue(other);
	const { turn } = await recipient("/turns", 202, {
		conversation_id,
		question: "What changed on the example deal?",
		idempotency_key: randomUUID(),
	});
	const claimed = await claim(credential);
	assert.equal(claimed.turn.id, turn.id);
	assert.deepEqual(claimed.history, [
		{
			question: first.question,
			answer: copied.turns[0]?.answer,
		},
	]);
	const ownAnswer = {
		kind: "answer",
		text: "An independent example note.",
		sources: [deal],
		proposal: { kind: "note", target: deal, text: "Independent note" },
	};
	await db.query(
		`update doc_turn set state = 'answered', claim_id = null, claim_until = null,
		claim_state = null, answer = $2 where id = $1`,
		[turn.id, ownAnswer],
	);
	const ownKey = randomUUID();
	const ownSave = await recipient(`/turns/${turn.id}/confirmation`, 200, {
		idempotency_key: ownKey,
		edits: {},
	});
	const beforeRevoke = await recipient(chatPath(conversation_id), 200);
	assert.deepEqual(beforeRevoke.turns[1]?.confirmation, ownSave.result);
	await recipient(`${path}/revoke`, 404, {});
	const revoked = await send(`${path}/revoke`, 200, {});
	assert.deepEqual(await send(`${path}/revoke`, 200, {}), revoked);
	assert.deepEqual((await recipient("/shares", 200)).shares, []);
	assert.deepEqual((await send(shareCreate(chat), 200)).shares, []);
	await recipient(path, 404);
	await recipient(`${path}/continue`, 404, { review_token });
	assert.deepEqual(
		await recipient(chatPath(conversation_id), 200),
		beforeRevoke,
	);
	assert.deepEqual(await send(chatPath(chat), 200), original);
	assert.deepEqual(await receipts(), originalReceipts);
});

const followUp = (conversation_id: string) => ({
	conversation_id,
	idempotency_key: randomUUID(),
	question: "Check the next record.",
});

test("Doc-stop retries the edited waiting question with the same key and context", async () => {
	const send = client();
	const credential = await issue(owner);
	const first = await askDoc();
	const ask = {
		...followUp(first.conversation_id),
		context: { kind: "deal", id: randomUUID() },
	};
	const { turn } = await send("/turns", 202, ask);
	assert.equal(turn.state, "waiting");
	const changed = { question: "Check the earlier record." };
	await send(`/turns/${turn.id}/question`, 200, changed);
	await send(`/turns/${first.turn.id}/cancel`, 200, {});
	const work = await claim(credential);
	assert.partialDeepStrictEqual(work.turn, { id: turn.id, ...changed });
	assert.equal(
		(await complete(credential, { claim_id: work.claim_id, kind: "failed" }))
			.status,
		204,
	);
	const retry = { ...ask, ...changed };
	const requeued = (await send("/turns", 202, retry)).turn;
	assert.partialDeepStrictEqual(requeued, {
		id: turn.id,
		idempotency_key: ask.idempotency_key,
		question: changed.question,
		context: ask.context,
		state: "queued",
	});
	for (const different of [
		ask,
		{ ...retry, question: "Check another record." },
		{ ...retry, context: { kind: "deal", id: randomUUID() } },
	])
		assert.equal((await send("/turns", 409, different)).error, "key_reuse");
});

for (const mode of ["sent", "edited"] as const) {
	test(`Doc-stop answers a waiting preference without claiming a model slot (${mode})`, async () => {
		const send = client();
		const credential = await issue(owner);
		const preference = "Remember Detailed as my draft length";
		const idle = await send("/turns", 200, {
			idempotency_key: randomUUID(),
			question: preference,
		});
		assert.partialDeepStrictEqual(idle.turn.answer, {
			proposal: { kind: "preference", key: "draft_length", value: "detailed" },
		});
		const first = await askDoc();
		const ask = followUp(first.conversation_id);
		const { turn } = await send("/turns", 202, {
			...ask,
			question: mode === "sent" ? preference : ask.question,
		});
		assert.equal(turn.state, "waiting");
		if (mode === "sent") {
			await send(`/turns/${first.turn.id}/cancel`, 200, {});
		} else {
			await send(`/turns/${turn.id}/question`, 200, { question: preference });
			const work = await claim(credential);
			assert.equal(work.turn.id, first.turn.id);
			const result = {
				claim_id: work.claim_id,
				kind: "answered",
				answer: refusal,
			};
			assert.equal((await complete(credential, result)).status, 204);
		}
		const { turns } = await send(
			`/conversations/${first.conversation_id}`,
			200,
		);
		assert.partialDeepStrictEqual(turns[1], {
			id: turn.id,
			question: preference,
			state: "answered",
			answer: idle.turn.answer,
			answered_by: null,
		});
		assert.equal((await poll(credential)).status, 204);
	});
}

test("Doc-stop queues one editable question and removes it from reloads", async () => {
	const send = client();
	const foreign = client("dell");
	const first = await askDoc();
	const chat = `/conversations/${first.conversation_id}` as const;
	const ask = followUp(first.conversation_id);
	const replies = await Promise.all([
		send("/turns", [202, 409], ask),
		send("/turns", [202, 409], followUp(first.conversation_id)),
	]);
	assert.equal(
		replies.filter(({ error }) => error === "turn_waiting").length,
		1,
	);
	assert.deepEqual(
		replies.find(({ error }) => error),
		{ error: "turn_waiting" },
	);
	const waiting = replies.find(({ turn }) => turn)?.turn;
	assert.ok(waiting);
	assert.equal(waiting.state, "waiting");
	assert.equal(waiting.progress, null);
	const edit = `/turns/${waiting.id}/question` as const;
	const remove = `/turns/${waiting.id}/cancel` as const;
	const changed = { question: "Check the earlier record." };
	await foreign(edit, 404, changed);
	await foreign(remove, 404, {});
	assert.deepEqual((await send(chat, 200)).turns, [first.turn, waiting]);
	assert.equal(
		(await send(edit, 200, changed)).turn.question,
		changed.question,
	);
	const removed = (await send(remove, 200, {})).turn;
	assert.equal(removed.state, "cancelled");
	assert.deepEqual((await send(remove, 200, {})).turn, removed);
	assert.deepEqual((await send(chat, 200)).turns, [first.turn]);
	assert.equal(
		(await send("/turns", 202, followUp(first.conversation_id))).turn.state,
		"waiting",
	);
});

for (const outcome of [
	"answered",
	"failed",
	"queued Stop",
	"working Stop",
	"expired Stop",
] as const) {
	test(`Doc-stop promotes a successor after ${outcome}`, async () => {
		const send = client();
		const foreign = client("dell");
		const credential = await issue(owner);
		const first = await askDoc();
		const chat = `/conversations/${first.conversation_id}` as const;
		const cancel = `/turns/${first.turn.id}/cancel` as const;
		const work =
			outcome === "queued Stop" ? undefined : await claim(credential);
		const waiting = (await send("/turns", 202, followUp(first.conversation_id)))
			.turn;
		assert.equal(waiting.state, "waiting");
		await db.query(
			"update doc_turn set created_at = '2000-01-01' where id = $1",
			[waiting.id],
		);
		await foreign(cancel, 404, {});
		const prior = (await send(chat, 200)).turns[0];
		assert.equal(prior?.state, work ? "working" : "queued");
		const lateAnswer = {
			claim_id: work?.claim_id,
			kind: "answered",
			answer: refusal,
		};
		if (outcome === "answered" || outcome === "failed") {
			const partial = await mac.request(
				"/progress",
				{
					method: "POST",
					headers: { Authorization: `Bearer ${credential}` },
					body: JSON.stringify({
						claim_id: work?.claim_id,
						text: "Still checking.",
					}),
				},
				{ DATABASE_WRITER: { connectionString } },
			);
			assert.equal(partial.status, 200);
			assert.deepEqual((await send(chat, 200)).turns[0]?.progress, {
				text: "Still checking.",
				step: null,
			});
			assert.equal(
				(
					await complete(
						credential,
						outcome === "answered"
							? lateAnswer
							: { claim_id: work?.claim_id, kind: outcome },
					)
				).status,
				204,
			);
			assert.deepEqual(await send(cancel, 409, {}), { error: "turn_finished" });
			const settled = (await send(chat, 200)).turns[0];
			assert.equal(settled?.state, outcome);
			assert.equal(settled.progress, null);
			assert.deepEqual(settled.answer, outcome === "answered" ? refusal : null);
		} else if (outcome === "queued Stop") {
			assert.equal((await send(cancel, 200, {})).turn.state, "cancelled");
		} else {
			const accepted = (await send(cancel, 200, {})).turn;
			assert.equal(accepted.state, "working");
			assert.deepEqual((await send(cancel, 200, {})).turn, accepted);
			assert.equal((await complete(credential, lateAnswer)).status, 404);
			const proposal = await mac.request(
				"/mcp",
				{
					method: "POST",
					headers: {
						Authorization: `Bearer ${credential}`,
						"Doc-Claim-Id": work?.claim_id ?? "",
						"Content-Type": "application/json",
						Accept: "application/json, text/event-stream",
					},
					body: JSON.stringify({
						jsonrpc: "2.0",
						id: 1,
						method: "tools/call",
						params: {
							name: "propose_save",
							arguments: { kind: "note", text: "Late note" },
						},
					}),
				},
				{
					DATABASE_WRITER: { connectionString },
					DATABASE: { connectionString },
				},
			);
			assert.equal(proposal.status, 404);
			assert.equal((await send(chat, 200)).turns[1]?.state, "waiting");
			const ack = { claim_id: work?.claim_id, kind: "cancelled" };
			if (outcome === "expired Stop") {
				await expire(first.turn.id);
				assert.equal((await complete(credential, ack)).status, 404);
				await send(chat, 200);
			} else {
				assert.equal((await complete(credential, ack)).status, 204);
				assert.equal((await complete(credential, ack)).status, 404);
			}
		}

		if (outcome.endsWith("Stop")) {
			const stopped = (await send(chat, 200)).turns[0];
			assert.equal(stopped?.state, "cancelled");
			assert.equal(stopped.answer, null);
			assert.equal(stopped.progress, null);
			assert.deepEqual((await send(cancel, 200, {})).turn, stopped);
		}
		assert.deepEqual(
			(
				await db.query(
					`select old.state, old.claim_id, old.claim_until, old.claim_state,
				next.state as successor, next.requeued_at > (next.created_at + interval '1 day') as fresh
			from doc_turn old cross join doc_turn next where old.id = $1 and next.id = $2`,
					[first.turn.id, waiting.id],
				)
			).rows,
			[
				{
					state: outcome.endsWith("Stop") ? "cancelled" : outcome,
					claim_id: null,
					claim_until: null,
					claim_state: null,
					successor: "queued",
					fresh: true,
				},
			],
		);
		assert.deepEqual(
			await send(`/turns/${waiting.id}/question`, 409, {
				question: "Too late.",
			}),
			{
				error: "turn_started",
			},
		);
		const successor = await claim(credential);
		assert.equal(successor.turn.id, waiting.id);
		assert.equal(successor.turn.question, waiting.question);
		if (work)
			assert.equal((await complete(credential, lateAnswer)).status, 404);
	});
}

const docEmailValues = {
	recipients: ["one@example.test", "two@example.test", "three@example.test"],
	subject: "Edited subject",
	body: "Edited body",
};

const docEmailCard = z.object({
	id: z.uuid(),
	version: z.number(),
	recipients: z.array(z.string()),
	subject: z.string(),
	body: z.string(),
	copies: z.array(
		z.object({
			draft_id: z.uuid(),
			version: z.number(),
			recipient: z.string(),
			outcome: z.string(),
			attempt_id: z.uuid().nullable(),
			email_activity_id: z.uuid().nullable(),
			retry_eligible: z.boolean(),
			failure_reason: z.string().nullable(),
			refusal_reason: z.string().nullable(),
		}),
	),
});

async function newDocEmail(
	send: ReturnType<typeof client>,
	target: { kind: string; id: string; skill: string },
) {
	const { conversation_id } = await send(
		`/skill-sessions/${target.kind}/${target.id}/${target.skill}` as const,
		200,
		{ idempotency_key: randomUUID() },
	);
	assert.ok(conversation_id);
	const credential = await issue(owner);
	const { claim_id, turn } = await claim(credential);
	const call = await mac.request(
		"/mcp",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Doc-Claim-Id": claim_id,
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: {
					name: "read",
					arguments: { source: `${target.kind}:${target.id}` },
				},
			}),
		},
		{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
	);
	assert.equal(call.status, 200);
	const result = await complete(credential, {
		claim_id,
		kind: "answered",
		answer: {
			kind: "answer",
			text: "Review this draft.",
			sources: [`${target.kind}:${target.id}`],
			proposal: {
				kind: "new_email",
				source: `${target.kind}:${target.id}`,
				recipients: ["initial@example.test"],
				subject: "Initial subject",
				body: "Initial body",
			},
		},
	});
	assert.equal(result.status, 204, await result.text());
	const path = `/email-drafts/${turn.id}` as const;
	const read = async () => docEmailCard.parse(await send(path, 200));
	return { conversation_id, credential, path, read, id: turn.id };
}

async function docEmailJob(
	path: string,
	status: number,
	args?: object,
	mailbox = "joe",
) {
	const response = await jobDrafts.request(
		path,
		{
			method: args ? "POST" : "GET",
			headers: { "Engine-Job": "mail_capture", "Engine-For-User": mailbox },
			...(args && {
				body: JSON.stringify({ idempotency_key: randomUUID(), ...args }),
			}),
		},
		{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
	);
	const body = await response.json<Record<string, unknown>>();
	assert.equal(response.status, status, JSON.stringify(body));
	return body;
}

for (const captureFirst of [true, false]) {
	test(`Doc email retains edits and reconciles exact copies ${captureFirst ? "capture first" : "binding first"}`, async () => {
		const send = client();
		const deal = await sharedDeal(`Example Draft Destination ${captureFirst}`);
		const { path, read, conversation_id, credential, id } = await newDocEmail(
			send,
			{
				...deal.ref,
				skill: "requirement_email",
			},
		);
		const first = await read();
		assert.equal(first.version, 1);
		assert.deepEqual(first.copies, []);
		if (captureFirst) {
			await db.query("begin; set local role engine");
			try {
				await db.query("select set_config('engine.user_id', $1, true)", [
					owner,
				]);
				await db.query(
					"update doc_email_draft set version = version + 1, approval_id = $2 where id = $1",
					[id, randomUUID()],
				);
				await assert.rejects(
					db.query("set constraints doc_email_approval_copies immediate"),
					{
						constraint: "doc_email_approval_copies",
					},
				);
			} finally {
				await db.query("rollback");
			}
		}
		const edited = docEmailCard.parse(
			await send(`${path}/edit`, 200, {
				idempotency_key: randomUUID(),
				version: first.version,
				...docEmailValues,
			}),
		);
		await send("/turns", 202, {
			idempotency_key: randomUUID(),
			conversation_id,
			question: "Change only the subject.",
			context: {
				...deal.ref,
				skill: "requirement_email",
				email_revision: {
					draft_id: id,
					version: edited.version,
					fields: ["subject"],
				},
			},
		});
		const revision = await claim(credential);
		assert.partialDeepStrictEqual(revision.turn.context, {
			email_revision: { ...docEmailValues },
		});
		const revisedSubject = "Revised subject";
		const answer = (proposal: object) =>
			complete(credential, {
				claim_id: revision.claim_id,
				kind: "answered",
				answer: {
					kind: "answer",
					text: "I revised the subject.",
					sources: [],
					proposal,
				},
			});
		assert.equal(
			(
				await answer({
					kind: "new_email_revision",
					subject: revisedSubject,
					body: "Overwrite",
				})
			).status,
			422,
		);
		assert.equal(
			(await answer({ kind: "new_email_revision", subject: revisedSubject }))
				.status,
			204,
		);
		let revised = await read();
		assert.partialDeepStrictEqual(revised, {
			...docEmailValues,
			subject: revisedSubject,
		});
		assert.equal(revised.version, edited.version + 1);
		if (captureFirst) {
			await send("/turns", 202, {
				idempotency_key: randomUUID(),
				conversation_id,
				question: "Revise the subject again.",
				context: {
					...deal.ref,
					skill: "requirement_email",
					email_revision: {
						draft_id: id,
						version: revised.version,
						fields: ["subject"],
					},
				},
			});
			const oldRevision = await claim(credential);
			revised = docEmailCard.parse(
				await send(`${path}/edit`, 200, {
					idempotency_key: randomUUID(),
					version: revised.version,
					body: docEmailValues.body,
				}),
			);
			const result = await complete(credential, {
				claim_id: oldRevision.claim_id,
				kind: "answered",
				answer: {
					kind: "answer",
					text: "Old revision",
					sources: [],
					proposal: { kind: "new_email_revision", subject: "Stale subject" },
				},
			});
			assert.equal(result.status, 204);
			assert.deepEqual(await read(), revised);
		}

		assert.deepEqual(
			(await docEmailJob("/doc-email-releases", 200)).releases,
			[],
		);

		const approval = {
			idempotency_key: randomUUID(),
			version: revised.version,
			...docEmailValues,
			subject: revisedSubject,
		};
		await client("dell")(path, 404);
		await client("dell")(`${path}/approval`, 404, approval);
		await send(`${path}/approval`, 409, {
			...approval,
			version: edited.version,
		});
		const approved = docEmailCard.parse(
			await send(`${path}/approval`, 200, approval),
		);
		assert.partialDeepStrictEqual(
			await send(`${path}/approval`, 200, approval),
			approved,
		);
		assert.deepEqual(
			approved.copies.map(({ recipient, outcome }) => [recipient, outcome]),
			docEmailValues.recipients.map((recipient) => [recipient, "pending"]),
		);
		assert.deepEqual(
			(await docEmailJob("/reply-draft-releases", 200)).releases,
			[],
		);
		assert.equal(
			z
				.array(z.unknown())
				.parse((await docEmailJob("/doc-email-releases", 200)).releases).length,
			3,
		);

		const [confirmed, pending, failed] = approved.copies;
		assert.ok(confirmed && pending && failed);
		const prepare = async (copy: typeof confirmed) => {
			const base = `/reply-drafts/${copy.draft_id}`;
			const { version } = copy;
			const lease = await docEmailJob(`${base}/claim`, 200, { version });
			assert.partialDeepStrictEqual(lease.manifest, {
				kind: "doc_new_email",
				to: copy.recipient,
				subject: revisedSubject,
				body: docEmailValues.body,
				mailbox_user_id: owner,
				approval_id: approval.idempotency_key,
			});
			const attempt_id = randomUUID();
			const args = {
				version,
				attempt_id,
				claim_token: lease.claim_token,
				manifest_sha256: lease.manifest_sha256,
			};
			return { base, version, attempt_id, args };
		};
		const one = await prepare(confirmed);
		assert.equal(
			(await docEmailJob(`${one.base}/dispatch`, 200, one.args)).granted,
			true,
		);
		assert.equal(
			(await docEmailJob(`${one.base}/dispatch`, 200, one.args)).granted,
			false,
		);
		const binding_id = randomUUID();
		const bind = () =>
			docEmailJob(`${one.base}/binding`, 200, {
				version: one.version,
				attempt_id: one.attempt_id,
				binding_id,
			});
		const capture = (binding: string | null, mailbox = "joe") =>
			docEmailJob(
				"/activities",
				201,
				{
					kind: "email",
					happened_at: "2026-01-01T12:00:00Z",
					about: binding && mailbox === "joe" ? [] : [{ deal_id: deal.ref.id }],
					email: {
						message_id: `<${randomUUID()}@example.test>`,
						sender: "sender@example.test",
						subject: revisedSubject,
						body: docEmailValues.body,
						recipients: [{ address: confirmed.recipient, kind: "to" }],
						sent_capture: {
							sent_item_id: randomUUID(),
							binding_id: binding,
							sent_at: "2026-01-01T12:00:00Z",
						},
					},
				},
				mailbox,
			);
		await capture(null);
		await capture(binding_id, "dell");
		assert.equal((await read()).copies[0]?.outcome, "pending");
		if (!captureFirst) await bind();
		const captureResult = await capture(binding_id);
		const activity = z.uuid().parse(captureResult.activity_id);
		if (captureFirst) {
			assert.equal((await read()).copies[0]?.outcome, "pending");
			await bind();
		}
		assert.deepEqual(
			(
				await db.query(
					"select deal_id from activity_about where activity_id = $1",
					[activity],
				)
			).rows,
			[{ deal_id: deal.ref.id }],
		);
		const readFiledOnDeal = (mailbox: string) =>
			nextTransaction(connectionString, "read", async (tx) => {
				await sql`select set_config('engine.user_id', ${mailbox}, true)`.execute(
					tx,
				);
				const page = await readNextDealDetail(tx, deal.ref.id, mailbox);
				assert.ok("correspondence" in page);
				return page.correspondence.find(
					({ activity_id }) => activity_id === activity,
				);
			});
		assert.partialDeepStrictEqual(await readFiledOnDeal(owner), {
			send_outcome: {
				outcome: "confirmed_sent",
				draft_id: confirmed.draft_id,
				email_activity_id: activity,
			},
		});
		const shared = await readFiledOnDeal(other);
		assert.ok(shared);
		assert.equal(Object.hasOwn(shared, "send_outcome"), false);
		await client("dell")(`/conversations/${conversation_id}`, 404);

		const two = await prepare(pending);
		await docEmailJob(`${two.base}/dispatch`, 200, two.args);
		await docEmailJob(`${two.base}/failure`, 200, {
			version: two.version,
			attempt_id: two.attempt_id,
			kind: "delivery_report",
		});
		const three = await prepare(failed);
		if (!captureFirst)
			await docEmailJob(`${three.base}/dispatch`, 200, three.args);
		const failure = {
			...three.args,
			kind: "not_submitted",
			reason: "Example transport abort",
			failed_at: "2026-01-01T12:00:00Z",
		};
		const { manifest_sha256: _digest, ...proof } = failure;
		await docEmailJob(`${three.base}/failure`, 200, proof);
		const visible = await send(`/conversations/${conversation_id}`, 200);
		const finished = docEmailCard.parse(visible.turns[0]?.email_draft);
		assert.deepEqual(
			finished.copies.map((copy) => [
				copy.outcome,
				copy.retry_eligible,
				copy.email_activity_id,
			]),
			[
				["confirmed_sent", false, activity],
				["pending", false, null],
				["failed", true, null],
			],
		);
		const retry = {
			idempotency_key: randomUUID(),
			version: three.version,
			previous_attempt_id: three.attempt_id,
			attempt_id: randomUUID(),
		};
		await send(`${three.base}/retry`, 200, retry);
		await send(`${three.base}/retry`, 200, {
			...retry,
			idempotency_key: randomUUID(),
		});
		await docEmailJob(`${three.base}/failure`, 409, proof);
		assert.deepEqual(
			(await read()).copies.map(({ outcome, attempt_id }) => [
				outcome,
				attempt_id,
			]),
			[
				["confirmed_sent", one.attempt_id],
				["pending", two.attempt_id],
				["pending", retry.attempt_id],
			],
		);
		assert.deepEqual(
			(
				await db.query(
					"select kind from home_update where doc_conversation_id = $1",
					[conversation_id],
				)
			).rows,
			[],
		);
		await capture(binding_id);
		assert.partialDeepStrictEqual((await read()).copies[0], {
			outcome: "pending",
			retry_eligible: false,
			email_activity_id: null,
		});
		assert.equal(await readFiledOnDeal(other), undefined);
	});
}

test("vendor outreach gives one result on Sent and keeps dated Done through a second opinion", async () => {
	const send = client();
	const address = "outreach@example.test";
	const { vendor } = await exampleOutreachVendor(address);
	const { conversation_id, read, path, id, credential } = await newDocEmail(
		send,
		{
			kind: "vendor",
			id: vendor,
			skill: "vendor_outreach",
		},
	);
	const session = () =>
		send(`/skill-sessions/vendor/${vendor}/vendor_outreach`, 200);
	const vendorStatus = () =>
		nextTransaction(connectionString, "read", async (tx) => {
			await sql`set local role engine_reader`.execute(tx);
			await sql`select set_config('engine.user_id', ${owner}, true)`.execute(
				tx,
			);
			const { rows } =
				await sql`select * from next.vendor_outreach_session(${vendor})`.execute(
					tx,
				);
			return rows;
		});
	const events = () =>
		db
			.query(
				"select kind from home_update join doc_skill_push_event using (user_id, event_key) where doc_conversation_id = $1",
				[conversation_id],
			)
			.then(({ rows }) => rows);
	assert.deepEqual(await events(), []);
	const draft = await read();
	const approved = docEmailCard.parse(
		await send(`${path}/approval`, 200, {
			idempotency_key: randomUUID(),
			version: draft.version,
			subject: draft.subject,
			body: draft.body,
			recipients: [address],
		}),
	);
	const copy = approved.copies[0];
	assert.ok(copy);
	const base = `/reply-drafts/${copy.draft_id}`;
	const { version } = copy;
	const lease = await docEmailJob(`${base}/claim`, 200, { version });
	const attempt_id = randomUUID();
	const binding_id = randomUUID();
	await docEmailJob(`${base}/dispatch`, 200, {
		version,
		attempt_id,
		claim_token: lease.claim_token,
		manifest_sha256: lease.manifest_sha256,
	});
	await docEmailJob(`${base}/binding`, 200, {
		version,
		attempt_id,
		binding_id,
	});
	assert.partialDeepStrictEqual(await session(), {
		state: "needs_input",
		completed_at: null,
	});
	assert.deepEqual(await events(), []);
	const capture = () =>
		docEmailJob("/activities", 201, {
			kind: "email",
			happened_at: "2026-01-01T12:00:00Z",
			about: [],
			email: {
				message_id: `<${randomUUID()}@example.test>`,
				sender: "sender@example.test",
				subject: draft.subject,
				body: draft.body,
				recipients: [{ address, kind: "to" }],
				sent_capture: {
					sent_item_id: randomUUID(),
					binding_id,
					sent_at: "2026-01-01T12:00:00Z",
				},
			},
		});
	await capture();
	assert.deepEqual(await events(), [{ kind: "doc_skill_result" }]);
	const done = await session();
	assert.equal(done.state, "done");
	assert.ok(
		done.completed_at && Number.isFinite(Date.parse(done.completed_at)),
	);
	assert.deepEqual(await vendorStatus(), [
		{ state: "done", completed_at: done.completed_at, conversation_id },
	]);
	assert.equal((await pollOpinionMac(credential)).status, 204);
	const opinion = await send(`/turns/${id}/second-opinion`, 202, {
		idempotency_key: randomUUID(),
		model: secondOpinion,
	});
	const second = await claimOpinion(credential);
	assert.equal(second.turn.id, opinion.turn.id);
	assert.equal(
		(
			await complete(credential, {
				claim_id: second.claim_id,
				provider: second.run_with.provider,
				kind: "answered",
				answer: {
					kind: "answer",
					text: "Example second opinion.",
					sources: [],
				},
			})
		).status,
		204,
	);
	assert.deepEqual(await vendorStatus(), [
		{ state: "done", completed_at: done.completed_at, conversation_id },
	]);
	await capture();
	assert.deepEqual(await events(), [{ kind: "doc_skill_result" }]);
	assert.partialDeepStrictEqual(await session(), {
		state: "needs_input",
		completed_at: null,
	});
	assert.deepEqual(await vendorStatus(), [
		{ state: "needs_input", completed_at: null, conversation_id },
	]);
});

test("the Doc email fence refuses a changed destination or a new contact hold", async () => {
	const send = client();
	for (const reason of ["destination_unavailable", "recipient_blocked"]) {
		const address = `${randomUUID()}@example.test`;
		const { vendor, free } = await exampleOutreachVendor(address);
		const { read, path } = await newDocEmail(send, {
			kind: "vendor",
			id: vendor,
			skill: "vendor_outreach",
		});
		const draft = await read();
		const approved = docEmailCard.parse(
			await send(`${path}/approval`, 200, {
				idempotency_key: randomUUID(),
				version: draft.version,
				subject: draft.subject,
				body: draft.body,
				recipients: [address],
			}),
		);
		const copy = approved.copies[0];
		assert.ok(copy);
		const base = `/reply-drafts/${copy.draft_id}`;
		const { version } = copy;
		const lease = await docEmailJob(`${base}/claim`, 200, { version });
		if (reason === "recipient_blocked")
			await db.query(
				`with stamp as (select set_config('engine.job', 'old_system', true))
				insert into do_not_contact (party_id, reason) select $1, 'Example new hold' from stamp`,
				[free],
			);
		else
			await db.query("delete from doc_skill_session where vendor_id = $1", [
				vendor,
			]);
		const refusal = await docEmailJob(`${base}/dispatch`, 409, {
			version,
			claim_token: lease.claim_token,
			manifest_sha256: lease.manifest_sha256,
			attempt_id: randomUUID(),
		});
		assert.equal(refusal.reason, reason);
		assert.partialDeepStrictEqual((await read()).copies[0], {
			outcome: "failed",
			retry_eligible: true,
			failure_reason:
				reason === "recipient_blocked" ? "Example new hold" : reason,
			refusal_reason: reason,
		});
		assert.partialDeepStrictEqual(
			await send(`/skill-sessions/vendor/${vendor}/vendor_outreach`, 200),
			{
				state: reason === "recipient_blocked" ? "needs_input" : "idle",
				completed_at: null,
			},
		);
	}
});

async function skillTool(
	credential: string,
	claim_id: string,
	name: string,
	args: object,
	bindings: object = {},
) {
	const response = await mac.request(
		"/mcp",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Doc-Claim-Id": claim_id,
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
		{
			DATABASE_WRITER: { connectionString },
			DATABASE: { connectionString },
			...bindings,
		},
	);
	assert.equal(response.status, 200);
	const { result } = await response.json<{
		result: { isError?: boolean; content: { text: string }[] };
	}>();
	assert.ok(!result.isError, JSON.stringify(result));
	return z.json().parse(JSON.parse(result.content[0]?.text ?? "null"));
}

test("Doc website privately previews or publishes only the verified authorized deployment", async (t) => {
	const deal = (await sharedDeal("Example Portal Deal")).ref.id;
	const clientId = await exampleClient("Example Portal Client");
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${clientId}', 'client');
		commit;`);
	const credential = await issue(owner);
	const objects = new Map<string, Uint8Array>();
	const bucket = {
		async put(key: string, bytes: Uint8Array) {
			objects.set(key, Uint8Array.from(bytes));
			return {};
		},
		async get(key: string) {
			const bytes = objects.get(key);
			return bytes ? { body: new Response(Buffer.from(bytes)).body } : null;
		},
	};
	const slug = "example-portal";
	const canonical_url = `https://share.doctorcre.com/${slug}`;
	type Target = {
		deal_id: string;
		slug: string;
		sha256: string;
		confirmation_key: string;
	};
	type Receipt = Target & { canonical_url: string; version_id: string };
	let failure:
		| "publish"
		| "receipt"
		| "served"
		| "lost"
		| "register"
		| undefined;
	let publishCalls = 0;
	let servedReads = 0;
	const deployments = new Map<string, Receipt>();
	let current: Receipt | undefined;
	const publisher = {
		async allows(target: Target) {
			return target.deal_id === deal && target.slug === slug;
		},
		async publish(target: Target, bytes: Uint8Array) {
			++publishCalls;
			assert.equal(
				createHash("sha256").update(bytes).digest("hex"),
				target.sha256,
			);
			if (failure === "publish") throw new Error("Example publish failure");
			if (failure === "receipt")
				return {
					...target,
					canonical_url: "https://other.example.test",
					version_id: "mismatch",
				};
			if (failure === "served")
				return { ...target, canonical_url, version_id: "unserved" };
			const existing = deployments.get(target.confirmation_key);
			if (existing) return existing;
			const receipt = { ...target, canonical_url, version_id: randomUUID() };
			deployments.set(target.confirmation_key, receipt);
			current = receipt;
			if (failure === "lost")
				throw new Error("Example lost publisher response");
			return receipt;
		},
		async read() {
			++servedReads;
			if (failure === "register" && servedReads % 2 === 0)
				throw new Error("Example registration read failure");
			return current;
		},
	};
	const baseBindings = {
		DEAL_DOCUMENTS: bucket,
		CLIENT_WEBSITE_ORIGIN: "https://share.doctorcre.com",
	};
	const publishing = { ...baseBindings, CLIENT_WEBSITE_PUBLISHER: publisher };
	const session = `/skill-sessions/deal/${deal}/client_website` as const;
	const stage = async (html: string, withPublisher: boolean) => {
		const bindings = withPublisher ? publishing : baseBindings;
		const send = client("joe", connectionString, bindings);
		const { conversation_id } = await send(session, 200, {
			idempotency_key: randomUUID(),
			rerun: true,
		});
		const { claim_id, turn } = await claim(credential);
		const source = `deal:${deal}`;
		await skillTool(credential, claim_id, "read", { source }, bindings);
		const artifact = await skillTool(
			credential,
			claim_id,
			"stage_skill_result",
			{
				kind: "website_preview",
				slug,
				content_base64: Buffer.from(html).toString("base64"),
			},
			bindings,
		);
		const proposal = z
			.object({
				kind: z.string(),
				sha256: z.string(),
				preview_href: z.string(),
			})
			.parse(artifact);
		assert.equal(
			proposal.kind,
			withPublisher ? "website_publish" : "website_preview",
		);
		const reply = await complete(credential, {
			claim_id,
			kind: "answered",
			answer: {
				kind: "answer",
				text: "The preview is ready.",
				sources: [source],
				proposal: artifact,
			},
		});
		assert.equal(reply.status, 204, await reply.text());
		return { send, turn, proposal, conversation_id };
	};
	const portal = () =>
		nextTransaction(connectionString, "read", async (tx) => {
			const record = await readNextDealDetail(tx, deal);
			assert.ok("client_portal_url" in record);
			return record.client_portal_url;
		});
	const privateOnly = await stage("<h1>Private example</h1>", false);
	assert.equal((await privateOnly.send(session, 200)).state, "done");
	const chat = await privateOnly.send(
		`/conversations/${privateOnly.conversation_id}`,
		200,
	);
	assert.partialDeepStrictEqual(chat.turns[0]?.answer, {
		artifact: privateOnly.proposal,
		proposal: null,
	});
	const previewPath = privateOnly.proposal.preview_href.replace(
		"/api/engine/doc",
		"",
	);
	const preview = await docClientRequest(
		"joe",
		connectionString,
		baseBindings,
	)(previewPath);
	assert.equal(preview.status, 200);
	assert.equal(await preview.text(), "<h1>Private example</h1>");
	assert.match(
		preview.headers.get("Content-Security-Policy") ?? "",
		/^sandbox;/,
	);
	assert.equal(
		(
			await docClientRequest(
				"dell",
				connectionString,
				baseBindings,
			)(previewPath)
		).status,
		404,
	);

	const approvalFor = (sha256: string) => ({
		idempotency_key: randomUUID(),
		edits: {
			kind: "website_publish",
			deal_id: deal,
			sha256,
			slug,
			password: "synthetic-password",
		},
	});
	await client("joe", connectionString, publishing)(
		`/turns/${privateOnly.turn.id}/confirmation`,
		409,
		approvalFor(privateOnly.proposal.sha256),
	);
	assert.equal(publishCalls, 0);
	assert.equal(await portal(), null);

	const first = await stage("<h1>First example</h1>", true);
	const events = () =>
		db
			.query(
				"select kind from home_update join doc_skill_push_event using (user_id, event_key) where doc_turn_id = $1",
				[first.turn.id],
			)
			.then(({ rows }) => rows);
	assert.deepEqual(await events(), []);
	const confirm = (body: object, status: number) =>
		first.send(`/turns/${first.turn.id}/confirmation`, status, body);
	const approval = approvalFor(first.proposal.sha256);
	assert.equal(await portal(), null);
	await confirm(
		{ ...approval, edits: { ...approval.edits, deal_id: randomUUID() } },
		409,
	);
	await confirm(
		{ ...approval, edits: { ...approval.edits, sha256: "e".repeat(64) } },
		409,
	);
	await confirm(
		{ ...approval, edits: { ...approval.edits, slug: "foreign-slug" } },
		409,
	);
	assert.equal(publishCalls, 0);
	for (const mode of ["publish", "receipt", "served"] as const) {
		failure = mode;
		const readsBefore = servedReads;
		await confirm(approval, 503);
		if (mode === "receipt") assert.equal(servedReads, readsBefore);
		assert.equal(await portal(), null);
		assert.equal(deployments.size, 0);
	}
	failure = "lost";
	await confirm(approval, 503);
	assert.equal(await portal(), null);
	assert.equal(deployments.size, 1);
	assert.deepEqual(await events(), []);
	const committed = await confirm(approval, 200);
	assert.partialDeepStrictEqual(committed.result, {
		kind: "website_publish",
		deal_id: deal,
		client_portal_url: canonical_url,
		open_href: `/api/engine/deals/${deal}/client-website/open`,
	});
	assert.equal(await portal(), canonical_url);
	const opened = await first.send(
		`/deals/${deal}/client-website/open`,
		200,
		{},
	);
	assert.equal(
		new URL(z.object({ url: z.string() }).parse(opened).url).pathname,
		`/${slug}/`,
	);
	assert.equal(deployments.size, 1);
	const attempts = publishCalls;
	assert.deepEqual(await confirm(approval, 200), {
		...committed,
		replayed: true,
	});
	assert.equal(publishCalls, attempts);
	assert.deepEqual(await events(), [{ kind: "doc_skill_result" }]);
	const registrations = () =>
		db
			.query("select slug from deal_client_website where deal_id = $1", [deal])
			.then(({ rows }) => rows);
	assert.deepEqual(await registrations(), [{ slug }]);

	const update = await stage("<h1>Updated example</h1>", true);
	const updateApproval = approvalFor(update.proposal.sha256);
	const updatePath = `/turns/${update.turn.id}/confirmation` as const;
	failure = "publish";
	const prior = current;
	await update.send(updatePath, 503, updateApproval);
	assert.equal(await portal(), canonical_url);
	assert.deepEqual(current, prior);
	assert.equal(deployments.size, 1);
	await t.test(
		"resume from the verified receipt and replay a lost registration response",
		async () => {
			failure = "register";
			servedReads = 0;
			await update.send(updatePath, 503, updateApproval);
			assert.equal(deployments.size, 2);
			const beforeReplay = publishCalls;
			failure = undefined;
			const transport = async () => {
				const saved = await docClientRequest(
					"joe",
					connectionString,
					publishing,
				)(updatePath, updateApproval);
				assert.equal(saved.status, 200);
				throw new Error("Example lost registration response");
			};
			await assert.rejects(transport(), /lost registration response/);
			const replay = await update.send(updatePath, 200, updateApproval);
			assert.partialDeepStrictEqual(replay, {
				replayed: true,
				result: { deal_id: deal, client_portal_url: canonical_url },
			});
			assert.equal(publishCalls, beforeReplay);
			assert.equal(deployments.size, 2);
			assert.deepEqual(await registrations(), [{ slug }]);
		},
	);
});

test("both record skills file the edited D-D3 email only on the exact named record", async () => {
	const send = client();
	const deal = await sharedDeal("Example Exact Email");
	const dealNeighbor = { ref: { kind: "deal", id: randomUUID() } };
	await db.query(`begin; set local engine.job = 'old_system';
		insert into phase values ('closed', 'Closed') on conflict do nothing;
		insert into deal (id, name, owner_user_id) values ('${dealNeighbor.ref.id}', 'Example Exact Email', '${other}');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${dealNeighbor.ref.id}', '2026-01-01', 'closed');
		commit;`);
	const lead = await exampleLead("Example Exact Outreach", "person");
	const leadNeighbor = await exampleLead("Example Exact Outreach", "person");
	for (const [target, neighbor, skill, field] of [
		[deal.ref, dealNeighbor.ref, "requirement_email", "deal_id"],
		[lead.ref, leadNeighbor.ref, "lead_outreach", "party_id"],
	] as const) {
		const { path, read } = await newDocEmail(send, { ...target, skill });
		const version = (await read()).version;
		const values = {
			recipients: [`${skill}@example.test`],
			subject: `Edited ${skill}`,
			body: "Edited synthetic content.",
		};
		const approval = { idempotency_key: randomUUID(), version, ...values };
		const approved = docEmailCard.parse(
			await send(`${path}/approval`, 200, approval),
		);
		assert.partialDeepStrictEqual(approved, values);
		assert.partialDeepStrictEqual(
			await send(`${path}/approval`, 200, approval),
			{ ...approved, replayed: true },
		);
		const copy = approved.copies[0];
		assert.ok(copy);
		const base = `/reply-drafts/${copy.draft_id}`;
		const lease = await docEmailJob(`${base}/claim`, 200, {
			version: copy.version,
		});
		assert.partialDeepStrictEqual(lease.manifest, {
			to: values.recipients[0],
			subject: values.subject,
			body: values.body,
		});
		const attempt_id = randomUUID();
		const binding_id = randomUUID();
		await docEmailJob(`${base}/dispatch`, 200, {
			version: copy.version,
			attempt_id,
			claim_token: lease.claim_token,
			manifest_sha256: lease.manifest_sha256,
		});
		await docEmailJob(`${base}/binding`, 200, {
			version: copy.version,
			attempt_id,
			binding_id,
		});
		const intake = await docEmailJob("/activities", 201, {
			kind: "email",
			happened_at: "2026-01-01T12:00:00Z",
			about: [],
			email: {
				message_id: `<${randomUUID()}@example.test>`,
				sender: "sender@example.test",
				subject: values.subject,
				body: values.body,
				recipients: [{ kind: "to", address: values.recipients[0] }],
				sent_capture: {
					sent_item_id: randomUUID(),
					binding_id,
					sent_at: "2026-01-01T12:00:00Z",
				},
			},
		});
		const id = z.uuid().parse(intake.activity_id);
		assert.deepEqual(
			(
				await db.query(
					"select deal_id, party_id from activity_about where activity_id = $1",
					[id],
				)
			).rows,
			[{ deal_id: null, party_id: null, [field]: target.id }],
		);
		const getActivity = (record: typeof target) =>
			nextTransaction(connectionString, "read", async (tx) => {
				await sql`select set_config('engine.user_id', ${owner}, true)`.execute(
					tx,
				);
				if (record.kind === "deal") {
					const page = await readNextDealDetail(tx, record.id, owner);
					assert.ok("correspondence" in page);
					return page.correspondence.find(
						({ activity_id }) => activity_id === id,
					);
				}
				const page = await readNextLeadDetail(tx, record.id, {
					correspondence: null,
					stageHistory: null,
				});
				assert.ok("detail" in page && page.detail);
				return page.detail.correspondence.find((entry) => entry.id === id);
			});
		assert.ok(await getActivity(target));
		assert.equal(await getActivity(neighbor), undefined);
		assert.partialDeepStrictEqual((await read()).copies[0], {
			outcome: "confirmed_sent",
			email_activity_id: id,
		});
		await send(
			`/skill-sessions/${target.kind}/${target.id}/${skill}`,
			200,
		).then((result) => assert.equal(result.state, "done"));
	}
});

const childJobView = z.object({
	id: z.uuid(),
	lead_id: z.uuid(),
	parent_turn_id: z.uuid(),
	conversation_id: z.uuid(),
	queue_position: z.number(),
	prompt: z.string(),
	state: z.string(),
	question: z.object({ id: z.uuid(), text: z.string() }).nullable(),
	result: z.object({ text: z.string(), href: z.string() }).nullable(),
	retry_of: z.uuid().nullable(),
});
const childJobClaim = z.object({
	kind: z.literal("lead_child"),
	claim_id: z.uuid(),
	job: z.object({ id: z.uuid(), lead_id: z.uuid(), prompt: z.string() }),
	lead: z.object({ source: z.object({ ref: z.object({ id: z.uuid() }) }) }),
	preference_details: z.array(z.object({ key: z.string(), value: z.string() })),
});

async function childRequest(
	path: string,
	status: number,
	body?: object,
	user = "joe",
) {
	const response = await docClientRequest(user)(path, body);
	const raw = await response.text();
	assert.equal(response.status, status, raw);
	return JSON.parse(raw) as unknown;
}

async function startChildJobs(count: number) {
	const parent = await askDoc();
	const leads = [];
	for (let i = 0; i < count; i++) {
		leads.push(
			(await exampleLead(i < 2 ? "Example Twin" : `Example Lead ${i}`)).ref.id,
		);
	}
	const path = `/conversations/${parent.conversation_id}/turns/${parent.turn.id}/child-jobs`;
	const jobs = leads.map((lead_id, i) => ({
		idempotency_key: randomUUID(),
		lead_id,
		prompt: `Review lead ${i + 1}`,
	}));
	return { parent, path, leads, jobs };
}

async function claimChild(credential: string) {
	const response = await poll(credential, "ready", "lead_children");
	assert.equal(response.status, 200);
	return childJobClaim.parse(await response.json());
}

const childPath = (id: string) => `/child-jobs/${id}`;

test("the stamped engine role cannot start three Doc child jobs in one update", async () => {
	const { path, jobs } = await startChildJobs(3);
	await childRequest(path, 202, { jobs });
	await db.query("begin; set local role engine");
	try {
		await db.query("select set_config('engine.user_id', $1, true)", [owner]);
		const start = (slots = "") =>
			db.query(
				`update doc_child_job set state = 'working',
					claim_id = gen_random_uuid(), claim_until = 'infinity'${slots}
				where owner_user_id = $1 and state = 'queued'`,
				[owner],
			);
		await db.query("savepoint attempt");
		await assert.rejects(start(), {
			code: "23514",
			constraint: "doc_child_job_working_has_slot",
		});
		await db.query("rollback to savepoint attempt");
		await assert.rejects(start(", working_slot = queue_position"), {
			code: "23514",
			constraint: "doc_child_job_working_slot_check",
		});
		await db.query("rollback to savepoint attempt");
		await assert.rejects(start(", working_slot = least(queue_position, 2)"), {
			code: "23505",
			constraint: "doc_child_job_working_slot",
		});
	} finally {
		await db.query("rollback");
	}
});

test("Doc child reads expire working claims and allow retry without another poll", async () => {
	const { parent, path, jobs } = await startChildJobs(2);
	await childRequest(path, 202, { jobs });
	const credential = await issue(owner);
	await claim(credential);
	const first = await claimChild(credential);
	const second = await claimChild(credential);
	const expireChild = (id: string) =>
		db.query(
			"update doc_child_job set claim_until = '-infinity' where id = $1",
			[id],
		);

	await expireChild(first.job.id);
	const chat = z
		.object({ child_jobs: z.array(childJobView) })
		.parse(await childRequest(`/conversations/${parent.conversation_id}`, 200));
	await expireChild(second.job.id);
	const detail = childJobView.parse(
		await childRequest(childPath(second.job.id), 200),
	);
	assert.deepEqual(
		chat.child_jobs.map(({ id, state }) => [id, state]),
		[
			[first.job.id, "failed"],
			[second.job.id, "working"],
		],
	);
	assert.equal(detail.state, "failed");
	assert.deepEqual(
		(
			await db.query(
				"select state, queue_slot, working_slot from doc_child_job where id = any($1::uuid[])",
				[[first.job.id, second.job.id]],
			)
		).rows,
		[
			{ state: "failed", queue_slot: null, working_slot: null },
			{ state: "failed", queue_slot: null, working_slot: null },
		],
	);
	for (const { job } of [first, second]) {
		assert.partialDeepStrictEqual(
			childJobView.parse(
				await childRequest(`${childPath(job.id)}/retry`, 202, {
					idempotency_key: randomUUID(),
				}),
			),
			{ state: "queued", retry_of: job.id, lead_id: job.lead_id },
		);
	}
});

test("a Doc child claim uses the canonical lead when another lead carries that legacy ID", async () => {
	const {
		path,
		leads: [canonical],
		jobs,
	} = await startChildJobs(1);
	const otherLead = await exampleLead("Example Alias Owner");
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into outside_id (source, value, party_id)
		select 'old_system_lead', $1, $2 from stamp`,
		[canonical, otherLead.ref.id],
	);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into party_email (party_id, address, label, is_primary)
		select $1, 'canonical@example.test', 'work', true from stamp`,
		[canonical],
	);
	const {
		child_jobs: [queued],
	} = z
		.object({ child_jobs: z.array(childJobView) })
		.parse(await childRequest(path, 202, { jobs }));
	assert.ok(queued);
	const credential = await issue(owner);
	await claim(credential);
	const response = await poll(credential, "ready", "lead_children");
	assert.equal(response.status, 200);
	const body: unknown = await response.json();
	const child = childJobClaim.parse(body);
	assert.equal(child.job.id, queued.id);
	assert.equal(child.job.lead_id, canonical);
	assert.equal(child.lead.source.ref.id, canonical);
	assert.partialDeepStrictEqual(body, {
		lead: { email: "canonical@example.test" },
	});
});

test("five Doc child jobs keep their queue, question and results bound to the exact leads", async () => {
	const { parent, path, leads, jobs } = await startChildJobs(5);
	const credential = await issue(owner);
	const queued = z.array(childJobView);
	const batch = { jobs };
	const children = await childRequest(path, 202, batch);
	const { child_jobs } = z.object({ child_jobs: queued }).parse(children);
	assert.deepEqual(
		child_jobs.map(({ state, lead_id, queue_position }) => [
			state,
			lead_id,
			queue_position,
		]),
		leads.map((lead, index) => ["queued", lead, index + 1]),
	);
	assert.deepEqual(await childRequest(path, 202, batch), children);
	const turnClaim = await poll(credential, "ready", "lead_children");
	assert.equal(turnClaim.status, 200);
	const ordinary = await turnClaim.json<Claim>();
	assert.equal(ordinary.kind, "turn");
	assert.equal(ordinary.turn.id, parent.turn.id);

	const first = await claimChild(credential);
	const second = await claimChild(credential);
	assert.equal(first.job.lead_id, leads[0]);
	assert.equal(second.job.lead_id, leads[1]);
	assert.equal(first.lead.source.ref.id, leads[0]);
	assert.equal(second.lead.source.ref.id, leads[1]);
	assert.ok(
		first.preference_details.some(
			({ key }) => key === "deal_comparison_format",
		),
	);
	assert.equal((await poll(credential, "ready", "lead_children")).status, 204);
	assert.equal(
		childJobView.parse(await childRequest(childPath(first.job.id), 200)).state,
		"working",
	);
	const question = {
		claim_id: first.claim_id,
		kind: "lead_child",
		outcome: { kind: "needs_answer", text: "What is the timing?" },
	};
	assert.equal((await complete(credential, question)).status, 204);
	const ready = (claim_id: string, i: number) => ({
		claim_id,
		kind: "lead_child",
		outcome: { kind: "ready", text: `Exact result ${i}` },
	});
	for (let i = 0; i < 2; i++)
		assert.equal(
			(await complete(credential, ready(second.claim_id, 2))).status,
			204,
		);

	assert.equal((await complete(credential, question)).status, 204);
	assert.deepEqual(
		(
			await db.query(
				`select kind, user_id, lead_id, doc_turn_id, doc_child_job_id, event_key
			from home_update where doc_conversation_id = $1 order by kind`,
				[parent.conversation_id],
			)
		).rows,
		[
			{
				kind: "doc_skill_question",
				user_id: owner,
				lead_id: leads[0],
				doc_turn_id: parent.turn.id,
				doc_child_job_id: first.job.id,
				event_key: first.claim_id,
			},
			{
				kind: "doc_skill_result",
				user_id: owner,
				lead_id: leads[1],
				doc_turn_id: parent.turn.id,
				doc_child_job_id: second.job.id,
				event_key: second.claim_id,
			},
		],
	);

	const chat = z
		.object({ child_jobs: queued })
		.parse(await childRequest(`/conversations/${parent.conversation_id}`, 200));
	assert.deepEqual(
		chat.child_jobs.map(({ state }) => state),
		["needs_answer", "ready", "queued", "queued", "queued"],
	);
	const pending = chat.child_jobs[0]?.question;
	assert.ok(pending);
	assert.equal(pending.text, "What is the timing?");
	const answer = { question_id: pending.id, answer: "Next week" };
	assert.equal(
		childJobView.parse(
			await childRequest(`${childPath(first.job.id)}/answer`, 202, answer),
		).state,
		"queued",
	);
	const resumed = await claimChild(credential);
	assert.equal(resumed.job.id, first.job.id);
	assert.notEqual(resumed.claim_id, first.claim_id);
	assert.equal(
		(await complete(credential, ready(resumed.claim_id, 1))).status,
		204,
	);
	for (let i = 3; i <= 5; i++) {
		const child = await claimChild(credential);
		assert.equal(child.job.lead_id, leads[i - 1]);
		assert.equal(
			(await complete(credential, ready(child.claim_id, i))).status,
			204,
		);
	}
	for (const [i, id] of leads.entries()) {
		const child = child_jobs[i];
		assert.ok(child);
		const href = `/api/engine/doc${childPath(child.id)}`;
		const result = { text: `Exact result ${i + 1}`, href };
		assert.deepEqual(
			childJobView.parse(await childRequest(childPath(child.id), 200)).result,
			result,
		);
		const lead = await nextTransaction(connectionString, "read", async (tx) => {
			await sql`select set_config('engine.user_id', ${owner}, true)`.execute(
				tx,
			);
			return readNextLeadDetail(tx, id, {
				correspondence: null,
				stageHistory: null,
			});
		});
		assert.deepEqual(
			z
				.object({
					detail: z.object({
						doc_results: z.array(
							z.object({
								job_id: z.uuid(),
								text: z.string(),
								href: z.string(),
							}),
						),
					}),
				})
				.parse(lead).detail.doc_results,
			[{ job_id: child.id, ...result }],
		);
	}
});

test("Doc child capacity is bounded across a partner's chats and private to its owner", async () => {
	const { parent, path, jobs } = await startChildJobs(5);
	const {
		child_jobs: [first],
	} = z
		.object({ child_jobs: z.array(childJobView) })
		.parse(await childRequest(path, 202, { jobs }));
	assert.ok(first);
	const credential = await issue(owner);
	const ordinary = await claim(credential);
	assert.equal(ordinary.turn.id, parent.turn.id);
	const child = await claimChild(credential);
	const next = await askDoc();
	await childRequest(
		`/conversations/${next.conversation_id}/turns/${next.turn.id}/child-jobs`,
		409,
		{ jobs: [{ ...jobs[0], idempotency_key: randomUUID() }] },
	);
	const stranger = await issue(other);
	assert.equal((await poll(stranger, "ready", "lead_children")).status, 204);
	assert.equal(
		(
			await complete(stranger, {
				claim_id: child.claim_id,
				kind: "lead_child",
				outcome: { kind: "ready", text: "Foreign result" },
			})
		).status,
		404,
	);
	await childRequest(path, 404, { jobs }, "dell");
	await childRequest(childPath(first.id), 404, undefined, "dell");
	await childRequest(
		`${childPath(first.id)}/answer`,
		404,
		{ question_id: randomUUID(), answer: "Foreign answer" },
		"dell",
	);
	await childRequest(
		`${childPath(first.id)}/retry`,
		404,
		{ idempotency_key: randomUUID() },
		"dell",
	);
	await childRequest(`${childPath(first.id)}/cancel`, 404, {}, "dell");
	assert.equal(
		(
			await complete(credential, {
				claim_id: ordinary.claim_id,
				kind: "failed",
			})
		).status,
		204,
	);
	assert.equal((await claim(credential)).turn.id, next.turn.id);
});

test("retry and cancellation affect one Doc child attempt while its sibling and ordinary turn work", async () => {
	const { parent, path, jobs } = await startChildJobs(4);
	await childRequest(path, 202, { jobs });
	const credential = await issue(owner);
	const ordinary = await claim(credential);
	const first = await claimChild(credential);
	const sibling = await claimChild(credential);
	assert.equal(
		(
			await complete(credential, {
				claim_id: first.claim_id,
				kind: "lead_child",
				outcome: { kind: "failed" },
			})
		).status,
		204,
	);
	const retry = { idempotency_key: randomUUID() };
	const retried = childJobView.parse(
		await childRequest(`${childPath(first.job.id)}/retry`, 202, retry),
	);
	assert.deepEqual(
		await childRequest(`${childPath(first.job.id)}/retry`, 202, retry),
		retried,
	);
	assert.notEqual(retried.id, first.job.id);
	assert.equal(retried.retry_of, first.job.id);
	assert.equal(retried.lead_id, first.job.lead_id);
	assert.equal(retried.parent_turn_id, parent.turn.id);
	assert.equal(retried.conversation_id, parent.conversation_id);
	assert.equal(
		childJobView.parse(await childRequest(childPath(sibling.job.id), 200))
			.state,
		"working",
	);
	assert.equal((await chatTurn(parent.conversation_id))?.state, "working");
	const cancelled = childJobView.parse(
		await childRequest(`${childPath(sibling.job.id)}/cancel`, 200, {}),
	);
	assert.equal(cancelled.state, "cancelled");
	assert.equal(cancelled.result, null);
	assert.equal(
		(
			await complete(credential, {
				claim_id: sibling.claim_id,
				kind: "lead_child",
				outcome: { kind: "ready", text: "Late result" },
			})
		).status,
		404,
	);
	assert.equal(
		childJobView.parse(await childRequest(childPath(sibling.job.id), 200))
			.result,
		null,
	);
	assert.equal(
		(
			await complete(credential, {
				claim_id: ordinary.claim_id,
				kind: "started",
			})
		).status,
		204,
	);
	assert.equal(
		(
			await complete(credential, {
				claim_id: ordinary.claim_id,
				kind: "answered",
				answer: refusal,
			})
		).status,
		204,
	);
	for (let i = 0; i < 3; i++) {
		const claim = await claimChild(credential);
		assert.equal(
			(
				await complete(credential, {
					claim_id: claim.claim_id,
					kind: "lead_child",
					outcome: { kind: "ready", text: "Finished" },
				})
			).status,
			204,
		);
	}
	assert.equal(
		childJobView.parse(await childRequest(childPath(retried.id), 200)).state,
		"ready",
	);
});

test("the Worker scheduled entry dispatches prepaid follow-ups independently of Claude and Mac", async (t) => {
	const hooks = registerHooks({
		resolve(specifier, context, nextResolve) {
			return specifier === "cloudflare:workers"
				? {
						url: "data:text/javascript,export class WorkerEntrypoint {}",
						shortCircuit: true,
					}
				: nextResolve(specifier, context);
		},
	});
	t.after(() => hooks.deregister());
	const { default: worker } = await import("./worker-entry.ts");
	const mentions = t.mock.method(
		globalThis,
		"fetch",
		async (target: unknown) => {
			assert.equal(
				String(target),
				"https://api.openai.com/v1/chat/completions",
			);
			return openAiReply();
		},
	);
	const noRetry = t.mock.fn();
	const controller = { scheduledTime: 0, cron: "* * * * *", noRetry };
	for (const [slug, mailbox, claude] of [
		["joe", owner, { ...backupEnv, DOC_BACKUP: "false" }],
		[
			"dell",
			other,
			{
				DOC_BACKUP: "true",
				DOC_BACKUP_MODEL: backupEnv.DOC_BACKUP_MODEL,
				DATABASE: backupEnv.DATABASE,
			},
		],
	] as const) {
		const credential = await issue(mailbox);
		const deal = await quietDeal(db, mailbox);
		const activity = await quietEmail(db, deal, mailbox, null);
		await nextTransaction(connectionString, "save", async (tx) => {
			await sql`set local engine.job = 'attention_alerts'`.execute(tx);
			await sweepDealAttentionAlerts(tx);
		});
		assert.equal((await poll(credential, "ready", "judgment")).status, 204);
		await worker.scheduled(controller, {
			...claude,
			...followUpBindings(connectionString),
		});
		const {
			rows: [draft],
		} = await db.query<{
			id: string;
			status: string;
			changed_by_job: string;
			changed_for_user_id: string;
		}>(
			"select id, status, changed_by_job, changed_for_user_id from reply_draft where email_activity_id = $1",
			[activity],
		);
		assert.ok(draft);
		assert.deepEqual(draft, {
			id: draft.id,
			status: "pending",
			changed_by_job: "follow_up_draft",
			changed_for_user_id: mailbox,
		});
		const item = `reply_draft:${draft.id}`;
		const path = `/home/cards/${encodeURIComponent(item)}` as const;
		assert.partialDeepStrictEqual(await client(slug)(path, 200), {
			item_id: item,
		});
		await client(slug === "joe" ? "dell" : "joe")(path, 404);
	}
	assert.equal(mentions.mock.callCount(), 2);
	assert.equal(noRetry.mock.callCount(), 2);
	assert.equal((await db.query("select from reply_draft_release")).rowCount, 0);
});

test("question attachments reach only the live answering Mac through HTTP and MCP", async () => {
	const binding = { connectionString };
	const files = new Map<string, Uint8Array>();
	const reads: string[] = [];
	const env = {
		DATABASE: binding,
		DATABASE_WRITER: binding,
		DEAL_DOCUMENTS: {
			put: async (key: string, bytes: Uint8Array) => {
				files.set(key, bytes);
				return {};
			},
			get: async (key: string) => {
				reads.push(key);
				const bytes = files.get(key);
				return bytes ? { body: new Response(Buffer.from(bytes)).body } : null;
			},
		},
	};
	const api = docRoutes();
	const app = new Hono<typeof api extends Hono<infer Env> ? Env : never>();
	app.use("*", async (c, next) => {
		c.set("partner", { slug: "joe", display: "Example Partner" });
		await next();
	});
	app.route("/", api);
	const pdf = readFileSync(
		new URL("./fixtures/doc-question.pdf", import.meta.url),
	);
	const photo = readFileSync(
		new URL("./fixtures/doc-question.png", import.meta.url),
	);
	const key = randomUUID();
	const form = (type = "application/pdf", bytes = pdf) => {
		const body = new FormData();
		body.set("ask", JSON.stringify({ ...question, idempotency_key: key }));
		body.append("files", new Blob([bytes], { type }), "question.pdf");
		body.append(
			"files",
			new Blob([photo], { type: "image/png" }),
			"question.png",
		);
		return body;
	};
	const upload = (body: FormData) =>
		app.request("/turns", { method: "POST", body }, env);
	const sent = await upload(form());
	assert.equal(sent.status, 202, await sent.clone().text());
	const { turn, conversation_id } = await sent.json<{
		turn: Turn;
		conversation_id: string;
	}>();
	assert.equal(turn.has_question_files, true);
	const chat = chatPath(conversation_id);
	const reloaded = await client()(chat, 200);
	assert.equal(reloaded.turns[0]?.has_question_files, true);
	await client("dell")(chat, 404);
	assert.equal(files.size, 2);
	assert.equal((await upload(form())).status, 202);
	assert.equal(files.size, 2);
	const changed = form(
		"application/pdf",
		Buffer.concat([pdf, Buffer.from(" changed")]),
	);
	assert.equal((await upload(changed)).status, 409);
	assert.equal((await upload(form("application/pdf", photo))).status, 422);
	assert.equal((await upload(form("text/plain"))).status, 422);
	assert.equal(
		(await upload(form("application/pdf", Buffer.alloc(6 * 1024 * 1024))))
			.status,
		413,
	);
	assert.deepEqual((await db.query("select id from document")).rows, []);

	await docLinkOwnerTransaction(connectionString, owner, async (tx) => {
		assert.equal(await claimDocWork(tx, owner, "backup"), null);
	});
	const credential = await issue(owner);
	const foreign = await issue(other);
	assert.equal(
		(await poll(credential, "ready", undefined, undefined, true, false)).status,
		204,
	);
	const claimed = await claim(credential);
	assert.equal(claimed.turn.id, turn.id);
	const attachments = z
		.array(
			z.object({
				id: z.uuid(),
				name: z.string(),
				content_type: z.string(),
				bytes: z.number(),
			}),
		)
		.length(2)
		.parse(Reflect.get(claimed.turn, "attachments"));
	const file = attachments.find(
		(entry) => entry.content_type === "application/pdf",
	);
	const image = attachments.find((entry) => entry.content_type === "image/png");
	assert.ok(file && image);
	assert.equal(file.name, "question.pdf");
	assert.equal(file.bytes, pdf.length);
	const root = "/api/engine/doc";
	const headers = (token = credential, id = claimed.claim_id) => ({
		Authorization: `Bearer ${token}`,
		"Doc-Claim-Id": id,
	});
	const fetchBytes = (id: string, proof: Record<string, string>) =>
		worker.request(`${root}/link/attachments/${id}`, { headers: proof }, env);
	const tool = (id: string, proof = headers()) =>
		worker.request(
			`${root}/mcp`,
			{
				method: "POST",
				headers: {
					...proof,
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: { name: "read_attachment", arguments: { attachment_id: id } },
				}),
			},
			env,
		);

	assert.equal((await fetchBytes(file.id, {})).status, 401);
	assert.equal((await fetchBytes(file.id, headers())).status, 404);
	assert.equal(
		(
			await complete(credential, {
				kind: "started",
				claim_id: claimed.claim_id,
			})
		).status,
		204,
	);
	assert.equal((await fetchBytes(file.id, headers(foreign))).status, 404);
	assert.equal(
		(await fetchBytes(file.id, headers(credential, randomUUID()))).status,
		404,
	);
	assert.equal((await tool(file.id, headers(foreign))).status, 404);
	assert.deepEqual(reads, []);
	const bytes = await fetchBytes(file.id, headers());
	assert.equal(bytes.status, 200);
	assert.equal(bytes.headers.get("Cache-Control"), "no-store");
	assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), pdf);
	const pdfTool = await tool(file.id);
	assert.equal(pdfTool.status, 200);
	assert.partialDeepStrictEqual(await pdfTool.json<object>(), {
		result: {
			content: [
				{
					type: "resource",
					resource: {
						mimeType: "application/pdf",
						blob: pdf.toString("base64"),
					},
				},
			],
		},
	});
	assert.partialDeepStrictEqual(await (await tool(image.id)).json<object>(), {
		result: {
			content: [
				{
					type: "image",
					mimeType: "image/png",
					data: photo.toString("base64"),
				},
			],
		},
	});
	await db.query(
		"update doc_turn_attachment set expires_at = '-infinity' where id = $1",
		[image.id],
	);
	assert.equal((await fetchBytes(image.id, headers())).status, 404);
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id: claimed.claim_id,
				answer: refusal,
			})
		).status,
		204,
	);
	assert.equal((await fetchBytes(file.id, headers())).status, 404);
	assert.equal((await tool(file.id)).status, 404);

	const plain = await client()("/turns", 202, {
		...question,
		idempotency_key: randomUUID(),
		conversation_id,
	});
	assert.equal(plain.turn.has_question_files, false);
	const history = await client()(chat, 200);
	assert.deepEqual(
		history.turns.map((turn) => turn.has_question_files),
		[true, false],
	);
	const later = await claim(credential);
	assert.equal(
		(await complete(credential, { kind: "started", claim_id: later.claim_id }))
			.status,
		204,
	);
	assert.equal(
		(await fetchBytes(file.id, headers(credential, later.claim_id))).status,
		404,
	);
	assert.deepEqual(later.history, []);
	const preview = await client()(
		`/conversations/${conversation_id}/shares/preview`,
		200,
		{ recipient_user_id: other },
	);
	assert.equal(preview.withheld_turn_count, 1);
	assert.deepEqual(preview.turns, []);
	assert.equal(
		(await complete(credential, { kind: "failed", claim_id: later.claim_id }))
			.status,
		204,
	);

	for (const end of ["cancel", "expire", "relink"]) {
		const next = form();
		next.set(
			"ask",
			JSON.stringify({ ...question, idempotency_key: randomUUID() }),
		);
		const sent = await upload(next);
		assert.equal(sent.status, 202);
		const nextTurn = (await sent.json<{ turn: Turn }>()).turn;
		const link = await issue(owner);
		const current = await claim(link);
		const [file] = z
			.array(z.object({ id: z.uuid() }))
			.parse(Reflect.get(current.turn, "attachments"));
		assert.ok(file);
		assert.equal(
			(await complete(link, { kind: "started", claim_id: current.claim_id }))
				.status,
			204,
		);
		assert.equal(
			(await fetchBytes(file.id, headers(link, current.claim_id))).status,
			200,
		);

		let token = link;
		if (end === "cancel") {
			await client()(`/turns/${nextTurn.id}/cancel`, 200, {});
		} else if (end === "relink") {
			token = await issue(owner);
		} else {
			await expire(nextTurn.id);
		}
		const count: number = reads.length;
		assert.equal(
			(await fetchBytes(file.id, headers(token, current.claim_id))).status,
			404,
		);
		assert.equal(reads.length, count);
		if (end === "cancel") {
			assert.equal(
				(await tool(file.id, headers(link, current.claim_id))).status,
				404,
			);
			assert.equal(
				(
					await complete(link, {
						kind: "cancelled",
						claim_id: current.claim_id,
					})
				).status,
				204,
			);
		}
	}
});

test("standing jobs queue once from the Worker schedule and Run now and settle in the chosen chat", async (t) => {
	const hooks = registerHooks({
		resolve(specifier, context, nextResolve) {
			return specifier === "cloudflare:workers"
				? {
						url: "data:text/javascript,export class WorkerEntrypoint {}",
						shortCircuit: true,
					}
				: nextResolve(specifier, context);
		},
	});
	t.after(() => hooks.deregister());
	const { default: entry } = await import("./worker-entry.ts");
	const existing = await client()("/turns", 202, {
		...question,
		idempotency_key: randomUUID(),
	});
	const credential = await issue(owner);
	const first = await claim(credential);
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id: first.claim_id,
				answer: refusal,
			})
		).status,
		204,
	);

	const path = "/standing-jobs";
	const jobs = docClientRequest();
	const otherJobs = docClientRequest("dell");
	const input = {
		instruction: "Review the fictional agenda",
		schedule: { kind: "once", start_on: "2090-03-02", start_time: "08:30" },
		destination: {
			kind: "existing_chat",
			conversation_id: existing.conversation_id,
		},
		paused: false,
	};
	const saved = await jobs(path, input);
	assert.equal(saved.status, 201, await saved.clone().text());
	const { job } = await saved.json<{ job: { id: string; version: number } }>();
	const jobPath = `${path}/${job.id}`;
	assert.deepEqual(await (await otherJobs(path)).json(), { jobs: [] });
	assert.equal(
		(await otherJobs(jobPath, { ...input, version: 1 })).status,
		404,
	);
	assert.equal(
		(await otherJobs(`${jobPath}/run-now`, { idempotency_key: randomUUID() }))
			.status,
		404,
	);
	const tick = () =>
		entry.scheduled(
			{
				scheduledTime: Date.parse("2090-03-02T14:30:00Z"),
				cron: "* * * * *",
				noRetry() {},
			},
			{ DATABASE_WRITER: { connectionString } },
		);
	await Promise.all([tick(), tick()]);
	const scheduled = await claim(credential);
	assert.equal(scheduled.conversation_id, existing.conversation_id);
	assert.equal(scheduled.turn.question, input.instruction);
	assert.equal(
		(await jobs(`${jobPath}/run-now`, { idempotency_key: randomUUID() }))
			.status,
		409,
	);
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id: scheduled.claim_id,
				answer: refusal,
			})
		).status,
		204,
	);
	assert.partialDeepStrictEqual(await (await jobs(path)).json<object>(), {
		jobs: [
			{
				id: job.id,
				last_run: {
					state: "completed",
					result_conversation_id: existing.conversation_id,
					skipped: 0,
				},
			},
		],
	});
	await tick();
	assert.equal((await poll(credential)).status, 204);

	const edited = {
		...input,
		paused: true,
		destination: { kind: "new_chat" },
		version: job.version,
	};
	assert.equal((await jobs(jobPath, edited)).status, 200);
	assert.equal((await jobs(jobPath, edited)).status, 409);
	const runPath = `${jobPath}/run-now`;
	const run = { idempotency_key: randomUUID() };
	const queued = await jobs(runPath, run);
	assert.equal(queued.status, 202);
	const manual = await claim(credential);
	assert.notEqual(manual.conversation_id, existing.conversation_id);
	assert.equal(
		(await complete(credential, { kind: "failed", claim_id: manual.claim_id }))
			.status,
		204,
	);
	const replay = await jobs(runPath, run);
	assert.equal(replay.status, 200);
	const { occurrence } = await queued.json<{ occurrence: { id: string } }>();
	assert.partialDeepStrictEqual(await replay.json<object>(), {
		occurrence: {
			id: occurrence.id,
			state: "failed",
			result_conversation_id: null,
		},
	});
	assert.equal((await poll(credential)).status, 204);
	const remove = (user: string, version: number) =>
		docClientRequest(user)(jobPath, { version }, "DELETE");
	assert.equal((await remove("dell", job.version + 1)).status, 404);
	assert.equal((await remove("joe", job.version)).status, 409);
	assert.equal((await remove("joe", job.version + 1)).status, 204);
	assert.deepEqual(await (await jobs(path)).json(), { jobs: [] });
	await client()(`/conversations/${manual.conversation_id}`, 200);
});
