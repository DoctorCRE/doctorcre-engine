import { type Context, Hono } from "hono";
import {
	type RawBuilder,
	type Selectable,
	sql,
	type Transaction,
} from "kysely";
import { z } from "zod";
import {
	answerNextRead,
	Refusal,
	refuse,
	unregisteredFields,
} from "./answer.ts";
import type { JsonObject } from "./database.d.ts";
import {
	decideDocApproval,
	pendingDocApprovals,
	readDocGrants,
	revokeDocGrant,
} from "./doc-approval.ts";
import {
	confirmDocSave,
	draftContext,
	draftReference,
	requirePendingDocDraft,
	undoDocSave,
} from "./doc-confirmation.ts";
import {
	type DocLinkBackend,
	type DocReadinessCode,
	docLinkState,
} from "./doc-link.ts";
import type { DocProvider } from "./doc-models.ts";
import { proposeDocPreference } from "./doc-preferences.ts";
import { expireDocTurns } from "./doc-queue.ts";
import {
	comparisonContext,
	findDocRecords,
	readDocRecordPick,
} from "./doc-reads.ts";
import { failureKind } from "./failure.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { userStamp } from "./next-door.ts";
import { ACTING_USER, stampNextSave } from "./next-save.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";
import type { DatabaseEnv } from "./reader.ts";
import {
	idempotencyKey,
	SaveRefusal,
	sortedHash,
	type WriterEnv,
} from "./save.ts";
import { isArguments } from "./save-door.ts";
import { isUuid } from "./uuid.ts";

type DocEnv = WriterEnv & PartnerSessionEnv & DatabaseEnv;
type DocTransaction = Transaction<DB>;

function reject(
	status: Refusal["status"],
	error: Refusal["error"],
	fields?: string[],
): never {
	throw new SaveRefusal(new Refusal(status, error, fields && { fields }));
}

const contextId = z
	.string()
	.refine(isUuid)
	.transform((id) => id.toLowerCase());
const recordContext = z.strictObject({
	kind: z.enum(["deal", "lead", "client", "email"]),
	id: contextId,
});
const askContext = z.union([
	recordContext.extend({
		kind: z.literal("deal"),
		workflow: z.literal("deal_follow_up"),
	}),
	recordContext.extend({
		kind: z.literal("email"),
		workflow: z.literal("email_reply"),
	}),
	recordContext.extend({
		kind: z.literal("email"),
		workflow: z.literal("email_filing"),
		proposal_id: contextId,
	}),
	draftReference.extend({ id: contextId }),
	comparisonContext,
	recordContext,
]);

const docSkillContext = z.union([
	z.strictObject({
		kind: z.literal("deal"),
		id: contextId,
		skill: z.enum(["client_website", "requirement_email", "compare_lois"]),
	}),
	z.strictObject({
		kind: z.literal("lead"),
		id: contextId,
		skill: z.literal("lead_outreach"),
	}),
]);
type DocSkillContext = z.infer<typeof docSkillContext>;
const skillTitles = {
	client_website: "Build client website",
	requirement_email: "Draft requirement email",
	compare_lois: "Compare LOIs",
	lead_outreach: "Reach out",
} satisfies Record<DocSkillContext["skill"], string>;

type Ask = {
	key: string;
	args: {
		question: string;
		conversation_id?: string;
		context?: z.infer<typeof askContext> | DocSkillContext;
	};
};

async function parseAsk(c: Context<DocEnv>): Promise<Ask> {
	const body: unknown = await c.req.json().catch(() => null);
	if (!isArguments(body)) return reject(400, "invalid_json");
	const extra = unregisteredFields(Object.keys(body), [
		"idempotency_key",
		"question",
		"conversation_id",
		"context",
	]);
	if (extra) throw new SaveRefusal(extra);
	const key = idempotencyKey(body).toLowerCase();
	if (body.question === undefined)
		return reject(400, "missing_required", ["question"]);
	const question =
		typeof body.question === "string" ? body.question.trim() : "";
	if (
		!question ||
		[...question].length > 4000 ||
		question.includes("\0") ||
		!question.isWellFormed()
	)
		return reject(400, "invalid_field_value", ["question"]);
	const { conversation_id, context } = body;
	if (conversation_id !== undefined && !isUuid(conversation_id))
		return reject(400, "invalid_field_value", ["conversation_id"]);
	const args = {
		question,
		...(conversation_id !== undefined && {
			conversation_id: conversation_id.toLowerCase(),
		}),
	};
	if (context === undefined) return { key, args };
	const parsed = askContext.safeParse(context);
	if (!parsed.success) return reject(400, "invalid_field_value", ["context"]);
	return { key, args: { ...args, context: parsed.data } };
}

type Conversation = {
	id: string;
	created_at: string;
	title: string;
	last_message_at: string;
	state: "working" | "waiting_ok" | null;
};
type Turn = Pick<
	Selectable<DB["doc_turn"]>,
	| "id"
	| "created_at"
	| "position"
	| "question"
	| "context"
	| "answer"
	| "idempotency_key"
> & {
	state: "queued" | "working" | "failed" | "answered";
	answered_by: DocProvider | "mac" | "backup" | null;
	confirmation: JsonObject | null;
	waiting_reason: string | null;
	waiting_reason_code: DocReadinessCode | null;
	waiting_provider: DocProvider | null;
	waiting_resets_at: string | null;
	failure_reason: string | null;
	backend: DocLinkBackend | null;
	draft_review: {
		draft_id: string;
		version: number;
		current: "pending_same" | "changed" | "gone";
	} | null;
};

const latestTurn = (
	conversation: string | RawBuilder<unknown>,
) => sql`select created_at, state, answer from doc_turn
	where conversation_id = ${conversation} and owner_user_id = ${ACTING_USER}
	order by position desc limit 1`;

// Only a chat's latest turn can be queued or working.
const conversations = sql`
	select c.id, to_jsonb(c.created_at) #>> '{}' as created_at, left(t.question, 80) as title,
		to_jsonb(latest.created_at) #>> '{}' as last_message_at,
		case when latest.state in ('queued', 'working') then 'working'
			when latest.answer ->> 'kind' = 'clarification' or exists (select from doc_turn p
				where p.conversation_id = c.id and p.owner_user_id = c.owner_user_id
					and p.confirmation_key is null and jsonb_typeof(p.answer -> 'proposal') = 'object')
			then 'waiting_ok'
		end as state
	from doc_conversation c join doc_turn t
	  on t.conversation_id = c.id and t.owner_user_id = c.owner_user_id and t.position = 1
	cross join lateral (${latestTurn(sql`c.id`)}) latest
	where c.owner_user_id = ${ACTING_USER}`;

const queued = sql`t.state = 'queued'`;

const turnLink = docLinkState(sql<string>`t.owner_user_id`);
const turnFields = sql`t.id, to_jsonb(t.created_at) #>> '{}' as created_at, t.position, t.question, t.context, t.answer, t.idempotency_key,
	case when t.state = 'answered' then case when to_jsonb(t) ? 'answered_by'
		then to_jsonb(t) ->> 'answered_by' else 'mac' end end as answered_by,
	t.state,
	case when t.state = 'failed' then 'Doc lost this turn; ask again' end as failure_reason,
	case when ${queued} then (
		select coalesce(reason, case status
			when 'not_set_up' then 'Doc isn''t set up on your Mac yet.'
			when 'mac_off' then 'Doc answers when your Mac is on.'
			when 'signed_out' then 'Sign in to Claude Code on your Mac.'
			when 'unavailable' then 'Doc cannot start chat on your Mac right now.'
			when 'plan_limited' then 'Doc is paused until your Claude plan resets.'
			when 'ready' then 'Doc is waiting for a free slot on your Mac.'
		end) from ${turnLink} link
	) end as waiting_reason,
	case when ${queued} then (select readiness_code from ${turnLink} link) end as waiting_reason_code,
	case when ${queued} then (select provider from ${turnLink} link) end as waiting_provider,
	case when ${queued} then (select resets_at from ${turnLink} link where status = 'plan_limited') end as waiting_resets_at,
	(select backend from ${turnLink} link) as backend,
	(select case when result ->> 'kind' = 'save_plan'
		then jsonb_set(result, '{lines}', (
			select jsonb_agg(
				case when exists (
					select from save_receipt undo
					where undo.idempotency_key = (line #>> '{undo,idempotency_key}')::uuid
						and undo.verb = 'doc-save-plan-undo'
						and undo.knowledge_user_id = t.owner_user_id
				)
					then line || '{"undone":true}'::jsonb else line end order by position)
			from jsonb_array_elements(result -> 'lines') with ordinality lines(line, position)
		)) else result end
	from (select answer -> 'result' as result from save_receipt where idempotency_key = t.confirmation_key) confirmed)
	as confirmation,
	case when t.context ->> 'kind' = 'reply_draft'
		and pg_input_is_valid(t.context ->> 'id', 'uuid')
		and jsonb_typeof(t.context -> 'version') = 'number'
	then jsonb_build_object(
		'draft_id', t.context -> 'id',
		'version', t.context -> 'version',
		'current', coalesce((
			select case when to_jsonb(d.revision) = t.context -> 'version' then 'pending_same' else 'changed' end
			from reply_draft d join email_mailbox m on (m.activity_id, m.user_id) = (d.email_activity_id, d.owner_user_id)
			where d.id = (t.context ->> 'id')::uuid and d.status = 'pending'
				and d.owner_user_id = t.owner_user_id
				and t.context @> jsonb_build_object('activity_id', m.activity_id, 'mailbox_user_id', m.user_id)
		), 'gone')
	) end as draft_review`;

const chatPageSize = 30;

async function listChats(
	tx: DocTransaction,
	before?: string,
	requestedIds?: string,
) {
	const ids = requestedIds?.split(",");
	if (
		ids &&
		(ids.length > chatPageSize ||
			ids.some((id) => !isUuid(id)) ||
			before !== undefined)
	)
		return reject(400, "invalid_field_value", ["ids"]);
	if (
		before !== undefined &&
		(!isUuid(before) ||
			!(
				await sql<Conversation>`${conversations} and c.id = ${before}`.execute(
					tx,
				)
			).rows.length)
	)
		reject(404, "not_found");
	const cursor = before
		? sql`and (latest.created_at, c.id) < ((select created_at from (${latestTurn(before)}) b), ${before}::uuid)`
		: sql``;
	const selected = ids ? sql`and c.id = any(${ids}::uuid[])` : sql``;
	const { rows } =
		await sql<Conversation>`${conversations} ${cursor} ${selected}
		order by latest.created_at desc, c.id desc limit ${chatPageSize + 1}`.execute(
			tx,
		);
	return {
		conversations: rows.slice(0, chatPageSize),
		next_before: rows[chatPageSize] ? rows[chatPageSize - 1]?.id : null,
	};
}

async function lockChat(tx: DocTransaction, id: string) {
	const { rows } = await sql`select id from doc_conversation
		where id = ${id} and owner_user_id = ${ACTING_USER} for update`.execute(tx);
	if (!rows.length) reject(404, "not_found");
}

const turnInChat = (id: string) => sql`from doc_turn t
	where t.conversation_id = ${id} and t.owner_user_id = ${ACTING_USER}`;

type PriorTurn = { question: string; answer: JsonObject };

export async function recentDocTurns(
	tx: DocTransaction,
	conversation: string,
	position: number,
) {
	const { rows } =
		await sql<PriorTurn>`select question, answer ${turnInChat(conversation)}
		and position < ${position} and state = 'answered' order by position desc limit 12`.execute(
			tx,
		);
	return rows.reverse();
}

async function reserve(
	tx: DocTransaction,
	{ key, args }: Ask,
	{ skillLaunch = false } = {},
) {
	const request_hash = sortedHash(
		skillLaunch
			? { context: args.context, conversation_id: args.conversation_id }
			: args,
	);
	await sql`select pg_advisory_xact_lock(hashtextextended(
		'doc:' || ${ACTING_USER}::text || ':' || ${key}, 0))`.execute(tx);
	const prior = await tx
		.selectFrom("doc_turn")
		.select(["id", "conversation_id", "request_hash"])
		.where("owner_user_id", "=", ACTING_USER)
		.where("idempotency_key", "=", key)
		.executeTakeFirst();
	if (prior && prior.request_hash !== request_hash) reject(409, "key_reuse");

	const existing = prior?.conversation_id ?? args.conversation_id;
	if (existing) await lockChat(tx, existing);
	const conversation_id =
		existing ??
		(
			await tx
				.insertInto("doc_conversation")
				.values({ owner_user_id: ACTING_USER })
				.returning("id")
				.executeTakeFirstOrThrow()
		).id;
	const {
		rows: [latest],
	} = await sql<Turn>`select ${turnFields} ${turnInChat(conversation_id)}
		order by t.position desc limit 1`.execute(tx);
	if (prior) {
		const {
			rows: [turn],
		} = await sql<Turn>`select ${turnFields} ${turnInChat(conversation_id)}
			and t.id = ${prior.id}`.execute(tx);
		if (!turn) return reject(404, "not_found");
		if (turn.state !== "failed" || skillLaunch)
			return { conversation_id, turn };
		if (latest?.id !== turn.id) reject(409, "turn_superseded");
		const bound = draftContext.safeParse(turn.context).data;
		if (bound) await requirePendingDocDraft(tx, bound);
		const queued = await sql<Turn>`update doc_turn as t set state = 'queued'
			where id = ${turn.id} and owner_user_id = ${ACTING_USER}
			returning ${turnFields}`.execute(tx);
		if (!queued.rows[0]) throw new Error("Doc retry returned no turn");
		return { conversation_id, turn: queued.rows[0] };
	}

	if (latest?.state === "working" || latest?.state === "queued")
		reject(409, "turn_in_progress");
	if (args.context?.kind === "comparison") {
		for (const pick of args.context.records) {
			if (!(await readDocRecordPick(tx, pick))) reject(404, "not_found");
		}
	}
	const requested = draftReference.safeParse(args.context).data;
	const previous = draftContext.safeParse(latest?.context).data;
	const ref = requested ?? previous;
	const skill = docSkillContext.safeParse(latest?.context).data;
	if (skill && args.context && !docSkillContext.safeParse(args.context).success)
		reject(400, "invalid_field_value", ["context"]);
	let context = args.context ?? skill ?? null;
	if (ref) {
		if (
			latest &&
			(!previous || (args.context && requested?.id !== previous.id))
		)
			reject(400, "invalid_field_value", ["context"]);
		const { id, activity_id, mailbox_user_id, revision } =
			await requirePendingDocDraft(tx, {
				id: ref.id,
				version: requested?.version,
			});
		const bound = {
			kind: ref.kind,
			id,
			activity_id,
			mailbox_user_id,
			version: revision,
		};
		context = bound;
	}
	const answer = await proposeDocPreference(tx, args.question);
	const {
		rows: [turn],
	} = await sql<Turn>`insert into doc_turn as t
		(conversation_id, owner_user_id, position, idempotency_key, request_hash, question, context, state, answer
			${answer ? sql`, answered_by` : sql``})
		values (${conversation_id}, ${ACTING_USER}, ${(latest?.position ?? 0) + 1}, ${key},
			${request_hash}, ${args.question}, ${context}, ${answer ? "answered" : "queued"}, ${answer}
			${answer ? sql`, null` : sql``})
		returning ${turnFields}`.execute(tx);
	if (!turn) throw new Error("Doc reservation returned no turn");
	return { conversation_id, turn };
}

type SkillStatus = {
	conversation_id: string | null;
	state: "not_started" | "working" | "waiting_on_you" | "done";
	completed_at: string | null;
};

async function skillSessionStatus(
	tx: DocTransaction,
	context: DocSkillContext,
) {
	const {
		rows: [row],
	} = await sql<SkillStatus>`
		select s.conversation_id,
			case when t.state in ('queued', 'working') then 'working'
				when t.answer ->> 'kind' = 'clarification'
					or (t.confirmation_key is null and jsonb_typeof(t.answer -> 'proposal') = 'object')
				then 'waiting_on_you'
				when t.state = 'answered' and t.position = s.completed_position then 'done'
				else 'not_started'
			end as state,
			case when t.state = 'answered' and t.position = s.completed_position
				then to_jsonb(s.completed_at) #>> '{}' end as completed_at
		from doc_skill_session s
		join lateral (
			select t.state, t.position, t.answer, t.confirmation_key
			from doc_turn t where t.conversation_id = s.conversation_id
				and t.owner_user_id = s.owner_user_id
			order by t.position desc limit 1
		) t on true
		where s.owner_user_id = ${ACTING_USER} and s.skill = ${context.skill}
			and ${sql.ref(context.kind === "deal" ? "s.deal_id" : "s.lead_id")} = ${context.id}
	`.execute(tx);
	return (
		row ?? { conversation_id: null, state: "not_started", completed_at: null }
	);
}

async function launchSkill(
	tx: DocTransaction,
	context: DocSkillContext,
	launch: { key: string; rerun: boolean },
) {
	const { kind, id, skill } = context;
	await sql`select pg_advisory_xact_lock(hashtextextended(
		'doc-skill:' || ${ACTING_USER}::text || ':' || ${skill} || ':' || ${id}, 0))`.execute(
		tx,
	);
	const current = await skillSessionStatus(tx, context);
	if (current.conversation_id && !launch.rerun) return current;

	const conversation_id =
		current.conversation_id ??
		(
			await tx
				.insertInto("doc_conversation")
				.values({ owner_user_id: ACTING_USER })
				.returning("id")
				.executeTakeFirstOrThrow()
		).id;
	if (!current.conversation_id) {
		await sql`insert into doc_skill_session (conversation_id, owner_user_id, skill, deal_id, lead_id)
			values (${conversation_id}, ${ACTING_USER}, ${skill},
				${kind === "deal" ? id : null}, ${kind === "lead" ? id : null})`.execute(
			tx,
		);
	}
	const question = `${skillTitles[skill]} for this ${kind}`;
	await reserve(
		tx,
		{ key: launch.key, args: { question, conversation_id, context } },
		{ skillLaunch: true },
	);
	return skillSessionStatus(tx, context);
}

async function skillSession(c: Context<DocEnv>, start: boolean) {
	const parsed = docSkillContext.safeParse(c.req.param());
	if (!parsed.success)
		return reject(400, "invalid_field_value", ["skill", "kind", "id"]);
	const context = parsed.data;
	let launch: { key: string; rerun: boolean } | undefined;
	if (start) {
		const body: unknown = await c.req.json().catch(() => null);
		if (!isArguments(body)) return reject(400, "invalid_json");
		const extra = unregisteredFields(Object.keys(body), [
			"idempotency_key",
			"rerun",
		]);
		if (extra) throw new SaveRefusal(extra);
		if (body.rerun !== undefined && typeof body.rerun !== "boolean")
			return reject(400, "invalid_field_value", ["rerun"]);
		launch = {
			key: idempotencyKey(body).toLowerCase(),
			rerun: body.rerun === true,
		};
	}
	return c.json(
		await transact(c, async (tx) => {
			const record = await readDocRecordPick(tx, context);
			if (!record) return reject(404, "not_found");
			const status = launch
				? await launchSkill(tx, context, launch)
				: await skillSessionStatus(tx, context);
			return {
				skill: context.skill,
				title: `${skillTitles[context.skill]} for ${record.label}`,
				record,
				...status,
			};
		}),
	);
}

function transact<T>(
	c: Context<DocEnv>,
	action: (tx: DocTransaction) => Promise<T>,
) {
	const writer = c.env.DATABASE_WRITER;
	if (!writer) return reject(503, "database_unavailable");
	return nextTransaction(writer.connectionString, "save", async (tx) => {
		await stampNextSave(tx, { user: c.get("partner").slug });
		await expireDocTurns(tx, ACTING_USER);
		return action(tx);
	});
}

export function docRoutes() {
	return new Hono<DocEnv>()
		.onError((error, c) => {
			if (error instanceof SaveRefusal) return refuse(c, error.refusal);
			console.warn("Doc database operation failed:", failureKind(error));
			return refuse(c, new Refusal(503, "database_unavailable"));
		})
		.get("/records", (c) => {
			const query = c.req.query("query")?.trim();
			if (!query) return reject(400, "missing_required", ["query"]);
			if ([...query].length > 200 || query.includes("\0"))
				return reject(400, "invalid_field_value", ["query"]);
			return answerNextRead(c, "find", async (tx) => ({
				records: await findDocRecords(tx, query, "all"),
			}));
		})
		.get("/conversations", async (c) =>
			c.json(
				await transact(c, (tx) =>
					listChats(tx, c.req.query("before"), c.req.query("ids")),
				),
			),
		)
		.get("/conversations/:id", async (c) => {
			const id = c.req.param("id");
			if (!isUuid(id)) return reject(404, "not_found");
			return c.json(
				await transact(c, async (tx) => {
					const {
						rows: [conversation],
					} =
						await sql<Conversation>`${conversations} and c.id = ${id}`.execute(
							tx,
						);
					if (!conversation) return reject(404, "not_found");
					const { rows: turns } =
						await sql<Turn>`select ${turnFields} ${turnInChat(id)}
					order by t.position`.execute(tx);
					const approvals = await pendingDocApprovals(tx, id);
					return {
						conversation,
						turns: turns.map((turn) => {
							const approval = approvals.get(turn.id);
							return approval ? { ...turn, approval } : turn;
						}),
					};
				}),
			);
		})
		.get("/skill-sessions/:kind/:id/:skill", (c) => skillSession(c, false))
		.post("/skill-sessions/:kind/:id/:skill", (c) => skillSession(c, true))
		.post("/turns", async (c) => {
			const request = await parseAsk(c);
			const result = await transact(c, (tx) => reserve(tx, request));
			return c.json(result, result.turn.state === "answered" ? 200 : 202);
		})
		.post("/turns/:id/confirmation", userStamp, confirmDocSave)
		.post("/turns/:id/confirmation/:line/undo", userStamp, undoDocSave)
		.post("/approvals/:id/decision", userStamp, decideDocApproval)
		.get("/grants", async (c) =>
			c.json({ grants: await transact(c, readDocGrants) }),
		)
		.post("/grants/:id/revoke", userStamp, revokeDocGrant);
}
