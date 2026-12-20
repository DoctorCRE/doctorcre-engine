import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before } from "node:test";
import { Hono } from "hono";
import type pg from "pg";
import { z } from "zod";
import { activityDoor } from "./activity/next-record.ts";
import { openClientWebsite } from "./deals/client-website-access.ts";
import { dealParticipants } from "./deals/participants.ts";
import { docRoutes } from "./doc.ts";
import { type DocBackupBindings, dispatchDocBackup } from "./doc-backup.ts";
import { draftRewriteRoutes } from "./doc-draft-rewrites.ts";
import { docLinkOwnerTransaction, issueDocLink } from "./doc-link.ts";
import {
	approveDocLinkFileWrite,
	claimDocLink,
	completeDocLink,
	progressDocLink,
} from "./doc-link-routes.ts";
import { hideMailAnswerReviewLinks } from "./doc-mail.ts";
import { docMcp } from "./doc-mcp.ts";
import { docLinkPromptBoundary } from "./doc-prompt.ts";
import type { DocTurnClaim } from "./doc-queue.ts";
import { catchUpContext } from "./doc-reads.ts";
import {
	DocAnswerRefusal,
	type DocClaimState,
	DocVisualRefusal,
	isDocSecondOpinion,
	validateDocAnswerAsync,
} from "./doc-tools.ts";
import { homeInbox } from "./home-inbox.ts";
import { nextTransaction, setNextReadViewer } from "./next-connection.ts";
import { jobStamp, type NextSaveEnv, userStamp } from "./next-door.ts";
import { replyDrafts, replyJobs } from "./reply-drafts.ts";
import { sortedHash } from "./save.ts";
import { copyTest, readSchema } from "./test-copy.ts";
import { exampleReplySender } from "./test-worker.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const owner = randomUUID();
const other = randomUUID();
const docPartnerCc = "partner-copy@example.test";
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
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', 'joe', true), ('${other}', 'dell', true), ('${nonPartner}', 'former_partner', default);
		insert into party_email (party_id, address, label, is_primary) values
			('${owner}', 'mailbox-owner@example.test', 'work', true), ('${other}', '${docPartnerCc}', 'work', true);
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
		delete from doc_standing_job; delete from doc_skill_session; delete from doc_turn; delete from doc_conversation; delete from doc_link_provider; delete from doc_link;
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
	fields?: string[];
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
docApp.route("/", draftRewriteRoutes);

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
			OUTLOOK_REPLY_SENDER: exampleReplySender,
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
					"Doc-Link-Prompt-Boundary":
						promptBoundary === "1" ? "1" : docLinkPromptBoundary,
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

const tick = (env: DocBackupBindings = backupEnv) => dispatchDocBackup(env);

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

const askDoc = (user = "joe") =>
	client(user)("/turns", 202, { ...question, idempotency_key: randomUUID() });

const chatTurn = async (chat: string, user = "joe") =>
	(await client(user)(`/conversations/${chat}`, 200)).turns[0];

const mailQuote = "When can you meet?";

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

const complete = (credential: string, body: object, promptBoundary = true) =>
	mac.request(
		"/result",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				...(promptBoundary && {
					"Doc-Link-Prompt-Boundary": docLinkPromptBoundary,
				}),
				"Content-Type": "application/json",
			},
			body: JSON.stringify(body),
		},
		{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
	);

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

async function openTransactions() {
	const {
		rows: [row],
	} = await db.query<{ count: number }>(
		`select count(*)::int as count from pg_stat_activity
		where datname = current_database() and pid <> pg_backend_pid()
			and xact_start is not null and backend_type = 'client backend'`,
	);
	return row?.count;
}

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

async function fixtureReplyReview(activity: string) {
	const existing = await db.query(
		"select from proposal where activity_id = $1 limit 1",
		[activity],
	);
	if (existing.rowCount) return;
	const { ref } = await sharedDeal();
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id)
		select 'next_step', $1, 'email', 'Example evidence', 'old_system', $2, 'Confirm the time', m.user_id
		from stamp, email_mailbox m where m.activity_id = $1
		and not exists (select from proposal p where p.activity_id = $1)`,
		[activity, ref.id],
	);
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
		{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
	);
	const body = await response.json<{ draft_id: string }>();
	assert.ok(response.ok, JSON.stringify(body));
	return body.draft_id;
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
				"Doc-Link-Prompt-Boundary": docLinkPromptBoundary,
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

async function opinionMcp(
	credential: string,
	claim_id: string,
	call?: { name: string; arguments: object },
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
				method: call ? "tools/call" : "tools/list",
				params: call,
			}),
		},
		{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
	);
	assert.equal(response.status, 200);
	return response;
}

export async function opinionTools(credential: string, claim: string) {
	const response = await opinionMcp(credential, claim);
	const { result } = await response.json<{
		result: { tools: { name: string }[] };
	}>();
	return result.tools.map(({ name }) => name);
}

async function opinionTool(
	credential: string,
	claim_id: string,
	name: string,
	args: object,
) {
	const response = await opinionMcp(credential, claim_id, {
		name,
		arguments: args,
	});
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

const chatPath = (chat: string) => `/conversations/${chat}` as const;

const sharePreview = (chat: string) =>
	`${chatPath(chat)}/shares/preview` as const;

const followUp = (conversation_id: string) => ({
	conversation_id,
	idempotency_key: randomUUID(),
	question: "Check the next record.",
});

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
	cc: z.string().nullable(),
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
			review_required_at: z.string().nullable(),
		}),
	),
});

function setDocPartnerCc(address: string, isPrimary = true) {
	return db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		update party_email set address = $1, is_primary = $2 from stamp where party_id = $3`,
		[address, isPrimary, other],
	);
}

async function setHistoricalDocCopy(id: string) {
	const {
		rows: [copy],
	} = await db.query<{ manifest: Record<string, string> }>(
		"select manifest from reply_draft_release where draft_id = $1",
		[id],
	);
	assert.ok(copy);
	const manifest = { ...copy.manifest, cc: "" };
	await db.query(
		"begin; alter table reply_draft_release disable trigger reply_draft_release_schedule",
	);
	try {
		await db.query(
			"update reply_draft_release set manifest = $1, manifest_sha256 = $2 where draft_id = $3",
			[manifest, sortedHash(manifest), id],
		);
		await db.query(
			"alter table reply_draft_release enable trigger reply_draft_release_schedule; commit",
		);
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}

function docEmailJobResponse(
	path: string,
	args?: object,
	bindings = {},
	mailbox = "joe",
) {
	return jobDrafts.request(
		path,
		{
			method: args ? "POST" : "GET",
			headers: { "Engine-Job": "mail_capture", "Engine-For-User": mailbox },
			...(args && {
				body: JSON.stringify({ idempotency_key: randomUUID(), ...args }),
			}),
		},
		{
			DATABASE_WRITER: { connectionString },
			DATABASE: { connectionString },
			OUTLOOK_REPLY_SENDER: exampleReplySender,
			...bindings,
		},
	);
}

async function docEmailJob(
	path: string,
	status: number,
	args?: object,
	mailbox = "joe",
) {
	const response = await docEmailJobResponse(path, args, {}, mailbox);
	const body = await response.json<Record<string, unknown>>();
	assert.equal(response.status, status, JSON.stringify(body));
	return body;
}

export {
	addApprovals,
	answeredProposal,
	askDoc,
	backupEnv,
	type Claim,
	chatPath,
	chatTurn,
	claim,
	claimOpinion,
	client,
	complete,
	connectionString,
	db,
	docClientRequest,
	docEmailCard,
	docEmailJob,
	docEmailJobResponse,
	docEmailValues,
	docPartnerCc,
	exampleClient,
	exampleLead,
	expire,
	firstOpinion,
	fixtureReplyReview,
	followUp,
	issue,
	mac,
	mailQuote,
	modelReply,
	nonPartner,
	openTransactions,
	opinionMailRead,
	opinionTool,
	other,
	owner,
	poll,
	pollOpinionMac,
	question,
	queueMailJudgment,
	refusal,
	reply,
	replyEmail,
	secondOpinion,
	setDocPartnerCc,
	setHistoricalDocCopy,
	setup,
	sharedDeal,
	sharePreview,
	storeJobDraft,
	type Turn,
	tick,
	waitForBlockedTransaction,
};

export async function continuityClaim(
	credential: string,
	providers: ("claude" | "codex")[] = ["claude"],
) {
	const response = await mac.request(
		"/claim",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Doc-Link-Prompt-Boundary": docLinkPromptBoundary,
				"Doc-Link-Backend": providers[0] ?? "claude",
				"Doc-Link-Work": "continuity, question_files",
			},
			body: JSON.stringify({
				providers: providers.map((provider) => ({
					provider,
					readiness: "ready",
					mail_readiness: "ready",
					resets_at: null,
					models: [],
				})),
			}),
		},
		{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
	);
	assert.equal(response.status, 200, await response.clone().text());
	return response.json<DocTurnClaim>();
}

export async function nativeRows(conversation_id: string) {
	const { rows } = await db.query(
		`select native_session_id, provider, last_synced_turn_id, observed_sources, expires_at::text, stale_reason
		 from doc_provider_thread where conversation_id = $1 order by provider`,
		[conversation_id],
	);
	return rows;
}

export async function validateClaimAnswer(claimId: string, payload: unknown) {
	const {
		rows: [turn],
	} = await db.query<{
		id: string;
		owner_user_id: string;
		question: string;
		context: unknown;
		claim_state: DocClaimState;
	}>(
		`select id, owner_user_id, question, context, claim_state
		from doc_turn where claim_id = $1`,
		[claimId],
	);
	assert.ok(turn, `Missing claimed turn for ${claimId}`);
	const tour = catchUpContext.safeParse(turn.context).data;
	try {
		const validated = await docLinkOwnerTransaction(
			connectionString,
			turn.owner_user_id,
			(ownerDb) =>
				nextTransaction(connectionString, "read", async (tx) => {
					await setNextReadViewer(tx, turn.owner_user_id);
					return hideMailAnswerReviewLinks(
						await validateDocAnswerAsync(tx, payload, turn.claim_state, {
							question: turn.question,
							context: turn.context,
							tourDeal: tour?.id,
							readOnly: isDocSecondOpinion(turn.context),
							sourceDb: ownerDb,
							turnId: turn.id,
						}),
					);
				}),
		);
		return {
			isError: false,
			content: [{ type: "text" as const, text: JSON.stringify(validated) }],
			value: validated,
		};
	} catch (err) {
		const text =
			err instanceof DocAnswerRefusal || err instanceof DocVisualRefusal
				? JSON.stringify(err.body)
				: err instanceof Error
					? err.message
					: String(err);
		return {
			isError: true,
			content: [{ type: "text" as const, text }],
		};
	}
}

export async function approveContinuityKnowledge(
	itemId: string,
	version: number,
	options: {
		retire?: boolean;
		supersedes?: string;
		activity?: string;
		title?: string;
		expiry?: { vendor: string; date: string };
	} = {},
) {
	const source = randomUUID();
	await db.query("begin");
	try {
		await db.query("select set_config('engine.user_id', $1, true)", [owner]);
		if (version === 1)
			await db.query("insert into knowledge_item (id, kind) values ($1, $2)", [
				itemId,
				options.expiry ? "lender_term" : "doctrine",
			]);
		await db.query(
			`insert into knowledge_revision
				(item_id, version, title, notes, expires_on, vendor_party_id, loan_program, measure, unit, amount)
			 values ($1, $2, $5, 'Synthetic fixture notes.', $3, $4::uuid,
				case when $4 is not null then 'Synthetic Program' end,
				case when $4 is not null then 'loan_amount' end,
				case when $4 is not null then 'usd' end,
				case when $4 is not null then 100000 end)`,
			[
				itemId,
				version,
				options.expiry?.date ?? null,
				options.expiry?.vendor ?? null,
				options.title ?? "Synthetic guidance",
			],
		);
		await db.query(
			"insert into knowledge_source (id, item_id, version, locator, observed_on, activity_id) values ($1, $2, $3, case when $4::uuid is null then 'Synthetic fixture source' end, knowledge_business_day(), $4)",
			[source, itemId, version, options.activity ?? null],
		);
		await db.query(
			"insert into knowledge_revision_topic (item_id, version, topic) values ($1, $2, 'negotiation')",
			[itemId, version],
		);
		if (options.supersedes)
			await db.query(
				"insert into knowledge_supersession (item_id, version, supersedes_item_id) values ($1, $2, $3)",
				[itemId, version, options.supersedes],
			);
		await db.query(
			"select decide_knowledge_revision($1, $2, 'draft', 'proposed')",
			[itemId, version],
		);
		await db.query(
			"select decide_knowledge_revision($1, $2, 'proposed', $3, knowledge_business_day(), knowledge_business_day())",
			[itemId, version, options.retire ? "retired" : "approved"],
		);
		await db.query("commit");
		return source;
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}
