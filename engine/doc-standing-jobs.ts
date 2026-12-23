import type { Context, Env } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type {
	DocStandingJob,
	DocStandingJobOccurrence,
} from "../shared/doc.ts";
import type { Refusal } from "./answer.ts";
import {
	processInboundDecision,
	reconcileInbound,
} from "./deals/inbound-decision.ts";
import { reconcileNudges } from "./deals/nudge.ts";
import { withDecisionMail } from "./doc-deal-decisions.ts";
import { prepareDealEmail } from "./doc-deal-mail.ts";
import { cleanRewrites } from "./doc-draft-rewrites.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { expireDocTurns, lockDocQueue } from "./doc-queue.ts";
import { shareRequest } from "./doc-shares.ts";
import { docText } from "./doc-text.ts";
import { readWatches } from "./doc-watches.ts";
import { failureKind } from "./failure.ts";
import { DocNotices } from "./live/doc-notices.ts";
import type { LiveChannelBinding } from "./live/session.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER } from "./next-save.ts";
import { isArguments } from "./save-door.ts";
import { isUuid } from "./uuid.ts";

const time = z.iso.time({ precision: -1 });
const standingJobInput = z.strictObject({
	instruction: docText,
	schedule: z.discriminatedUnion("kind", [
		z.strictObject({
			kind: z.literal("once"),
			start_on: z.iso.date().refine((date) => !date.startsWith("0000")),
			start_time: time,
		}),
		z.strictObject({
			kind: z.literal("weekly"),
			weekdays: z
				.array(z.number().int().min(1).max(7))
				.min(1)
				.max(7)
				.refine((days) => new Set(days).size === days.length),
			time,
		}),
	]),
	destination: z.discriminatedUnion("kind", [
		z.strictObject({ kind: z.literal("new_chat") }),
		z.strictObject({
			kind: z.literal("existing_chat"),
			conversation_id: z.string().refine(isUuid),
		}),
	]),
	paused: z.boolean(),
});

type Input = z.infer<typeof standingJobInput>;
type Occurrence = {
	id: string;
	job_version: number;
	instruction: string;
	destination: Input["destination"];
	scheduled_for: string | null;
	skipped: number;
	queued_at: string;
	finished_at: string | null;
	result_conversation_id: string | null;
	state: "queued" | "completed" | "failed";
};
type StandingJob = Input & {
	id: string;
	version: number;
	last_run: Occurrence | null;
};

const chatDestination = sql`case when conversation_id is null
	then jsonb_build_object('kind', 'new_chat')
	else jsonb_build_object('kind', 'existing_chat', 'conversation_id', conversation_id) end`;
const occurrenceFields = sql`id, job_version, instruction, ${chatDestination} as destination,
	to_jsonb(scheduled_for) #>> '{}' as scheduled_for, skipped,
	to_jsonb(queued_at) #>> '{}' as queued_at, to_jsonb(finished_at) #>> '{}' as finished_at, result_conversation_id,
	case when finished_at is null then 'queued'
		when result_conversation_id is null then 'failed' else 'completed' end as state`;

async function listStandingJobs(tx: Transaction<DB>, id?: string) {
	const { rows } = await sql<StandingJob>`
		select id, instruction, paused, version, ${chatDestination} as destination,
			case when schedule_kind = 'once' then jsonb_build_object(
				'kind', 'once', 'start_on', start_on, 'start_time', to_char(local_time, 'HH24:MI'))
			else jsonb_build_object('kind', 'weekly', 'time', to_char(local_time, 'HH24:MI'),
				'weekdays', array(select day from generate_series(1, 7) day
					where weekday_mask & (1 << (day - 1)) <> 0 order by day)) end as schedule,
			(select to_jsonb(last_run) from (
				select ${occurrenceFields} from doc_standing_occurrence
				where job_id = j.id and owner_user_id = j.owner_user_id
				order by run_order desc limit 1
			) last_run) as last_run
		from doc_standing_job j where owner_user_id = ${ACTING_USER}
			${id ? sql`and id = ${id}` : sql``} order by id
	`.execute(tx);
	return rows;
}

export async function readStandingJob(tx: Transaction<DB>, id: string) {
	const [job] = await listStandingJobs(tx, id);
	return job ?? null;
}

type SaveResult =
	| { kind: "saved"; job: StandingJob }
	| { kind: "invalid" | "not_found" | "version_conflict" };

export async function saveStandingJob(
	tx: Transaction<DB>,
	input: unknown,
	now: string,
	edit?: { id: string; version: number },
): Promise<SaveResult> {
	const parsed = standingJobInput.safeParse(input);
	if (!parsed.success) return { kind: "invalid" };
	const { instruction, paused, destination, schedule } = parsed.data;
	const conversation =
		destination.kind === "existing_chat" ? destination.conversation_id : null;
	if (
		conversation &&
		!(await tx
			.selectFrom("doc_conversation")
			.select("id")
			.where("id", "=", conversation)
			.where("owner_user_id", "=", ACTING_USER)
			.executeTakeFirst())
	)
		return { kind: "not_found" };

	const start = schedule.kind === "once" ? schedule.start_on : null;
	const mask =
		schedule.kind === "weekly"
			? schedule.weekdays.reduce((mask, day) => mask | (1 << (day - 1)), 0)
			: null;
	const localTime =
		schedule.kind === "once" ? schedule.start_time : schedule.time;
	const query = edit
		? sql<{
				id: string;
			}>`update doc_standing_job set instruction = ${instruction},
			schedule_kind = ${schedule.kind}, start_on = ${start}, weekday_mask = ${mask},
			local_time = ${localTime}, schedule_from = ${now}, conversation_id = ${conversation},
			paused = ${paused}, version = version + 1
			where id = ${edit.id} and owner_user_id = ${ACTING_USER} and version = ${edit.version}
			returning id`
		: sql<{ id: string }>`insert into doc_standing_job
			(owner_user_id, instruction, schedule_kind, start_on, weekday_mask, local_time, schedule_from, conversation_id, paused)
			values (${ACTING_USER}, ${instruction}, ${schedule.kind}, ${start}, ${mask}, ${localTime}, ${now}, ${conversation}, ${paused})
			returning id`;
	const {
		rows: [saved],
	} = await query.execute(tx);
	if (!saved) {
		return edit && (await readStandingJob(tx, edit.id))
			? { kind: "version_conflict" }
			: { kind: "not_found" };
	}
	const job = await readStandingJob(tx, saved.id);
	if (!job) throw new Error("Standing job save returned no job");
	return { kind: "saved", job };
}

// Count weeks between two Central dates for each selected weekday, even after a long outage.
async function dueStandingJob(tx: Transaction<DB>, id: string, now: string) {
	const {
		rows: [due],
	} = await sql<{ scheduled_for: string; skipped: number }>`
		with job as (
			select j.*, ${now}::timestamptz as tick, greatest(schedule_from,
				(select max(scheduled_for) + interval '1 microsecond' from doc_standing_occurrence
					where job_id = j.id and owner_user_id = j.owner_user_id)
			) as since
			from doc_standing_job j where id = ${id} and owner_user_id = ${ACTING_USER}
		), local_dates as (
			select *, (since at time zone 'America/Chicago')::date as start_day,
				(tick at time zone 'America/Chicago')::date as end_day from job
		), local_weekdays as (
			select *, start_day + ((day - extract(isodow from start_day)::integer + 7) % 7) as first_day,
				end_day - ((extract(isodow from end_day)::integer - day + 7) % 7) as last_day
			from local_dates, generate_series(1, 7) day
			where weekday_mask & (1 << (day - 1)) <> 0
		), weekly as (
			select local_time,
				case when (first_day + local_time) at time zone 'America/Chicago' < since
					then first_day + 7 else first_day end as first_due,
				case when (last_day + local_time) at time zone 'America/Chicago' > tick
					then last_day - 7 else last_day end as last_due
			from local_weekdays
		), candidates as (
			select (last_due + local_time) at time zone 'America/Chicago' as scheduled_for,
				(last_due - first_due) / 7 + 1 as occurrences
			from weekly where last_due >= first_due
			union all
			select (start_on + local_time) at time zone 'America/Chicago', 1
			from job where schedule_kind = 'once'
				and (start_on + local_time) at time zone 'America/Chicago' between since and tick
		)
		select to_jsonb(max(scheduled_for)) #>> '{}' as scheduled_for,
			(sum(occurrences) - 1)::integer as skipped from candidates having count(*) > 0
	`.execute(tx);
	return due ?? null;
}

type Reservation =
	| { kind: "reserved" | "replayed"; occurrence: Occurrence }
	| { kind: "not_found" | "active" | "not_due" };

export async function reserveStandingJob(
	tx: Transaction<DB>,
	id: string,
	now: string,
	manualKey?: string,
): Promise<Reservation> {
	const {
		rows: [job],
	} = await sql<{ paused: boolean }>`
		select paused from doc_standing_job where id = ${id} and owner_user_id = ${ACTING_USER} for update
	`.execute(tx);
	if (!job) return { kind: "not_found" };
	if (manualKey) {
		const {
			rows: [prior],
		} = await sql<Occurrence>`
			select ${occurrenceFields} from doc_standing_occurrence
			where job_id = ${id} and owner_user_id = ${ACTING_USER} and manual_key = ${manualKey}
		`.execute(tx);
		if (prior) return { kind: "replayed", occurrence: prior };
	} else if (job.paused) return { kind: "not_due" };
	const active = await sql`select 1 from doc_standing_occurrence
		where job_id = ${id} and owner_user_id = ${ACTING_USER} and finished_at is null`.execute(
		tx,
	);
	if (active.rows.length) return { kind: "active" };

	const due = manualKey ? null : await dueStandingJob(tx, id, now);
	if (!manualKey && !due) return { kind: "not_due" };
	const {
		rows: [occurrence],
	} = await sql<Occurrence>`
		insert into doc_standing_occurrence (job_id, owner_user_id, job_version, instruction, conversation_id,
			scheduled_for, manual_key, skipped, queued_at)
		select id, owner_user_id, version, instruction, conversation_id,
			${due?.scheduled_for ?? null}, ${manualKey ?? null}, ${due?.skipped ?? 0}, ${now}
		from doc_standing_job where id = ${id} and owner_user_id = ${ACTING_USER}
		returning ${occurrenceFields}
	`.execute(tx);
	if (!occurrence)
		throw new Error("Standing job reservation returned no occurrence");
	return { kind: "reserved", occurrence };
}

export async function settleStandingJob(
	tx: Transaction<DB>,
	id: string,
	conversation: string | null,
	now: string,
) {
	const {
		rows: [result],
	} = await sql<Occurrence>`
		update doc_standing_occurrence set
			finished_at = coalesce(finished_at, ${now}), result_conversation_id = ${conversation}
		where id = ${id} and owner_user_id = ${ACTING_USER}
			and (finished_at is null or result_conversation_id is not distinct from ${conversation}::uuid)
			and (${conversation}::uuid is null or
				((conversation_id is null or conversation_id = ${conversation}) and exists (
					select 1 from doc_conversation where id = ${conversation} and owner_user_id = ${ACTING_USER})))
		returning ${occurrenceFields}
	`.execute(tx);
	return result ?? null;
}

type DocTransaction = Transaction<DB>;
type ReserveStandingTurn = (
	tx: DocTransaction,
	request: {
		key: string;
		args: { question: string; conversation_id?: string };
	},
	options: { standing: true },
) => Promise<{ turn: { id: string } }>;

type StandingJobDispatchPorts = {
	reserve: ReserveStandingTurn;
	isTurnConflict: (error: unknown) => boolean;
	readUnpausedJobs: (tx: DocTransaction) => Promise<{ id: string }[]>;
};

type StandingJobTransaction<E extends Env> = <T>(
	c: Context<E>,
	action: (tx: DocTransaction) => Promise<T>,
) => Promise<T>;

export type DocStandingJobPorts<E extends Env> = {
	reject: (
		status: Refusal["status"],
		error: Refusal["error"],
		fields?: string[],
	) => never;
	transact: StandingJobTransaction<E>;
	transactWithExpiry: StandingJobTransaction<E>;
	contextId: z.ZodType<string>;
	reserve: ReserveStandingTurn;
};

export async function queueStandingJob(
	reserve: ReserveStandingTurn,
	tx: DocTransaction,
	id: string,
	now: string,
	manualKey?: string,
) {
	await lockDocQueue(tx, ACTING_USER);
	const reserved = await reserveStandingJob(tx, id, now, manualKey);
	if (reserved.kind !== "reserved") return reserved;
	const { occurrence } = reserved;
	const { turn } = await reserve(
		tx,
		{
			key: occurrence.id,
			args: {
				question: occurrence.instruction,
				...(occurrence.destination.kind === "existing_chat" && {
					conversation_id: occurrence.destination.conversation_id,
				}),
			},
		},
		{ standing: true },
	);
	await tx
		.updateTable("doc_standing_occurrence")
		.set({ turn_id: turn.id })
		.where("id", "=", occurrence.id)
		.execute();
	return reserved;
}

export function dispatchStandingJobs(
	ports: StandingJobDispatchPorts,
	connection: string,
	scheduledTime: number,
	binding?: LiveChannelBinding,
) {
	return withDecisionMail(async () => {
		const now = new Date(scheduledTime).toISOString();
		const {
			rows: [partners],
		} = await nextTransaction(connection, "job", (tx) =>
			sql<{ ids: string[] | null }>`
				select array_agg(id order by id) as ids from app_user where is_account_partner
			`.execute(tx),
		);
		for (const owner of partners?.ids ?? [])
			await refreshOwnerJobs(ports, connection, owner, now, binding).catch(
				(error: unknown) => {
					console.warn("Doc partner sweep failed:", failureKind(error));
				},
			);
	});
}
async function refreshOwnerJobs(
	{ reserve, isTurnConflict, readUnpausedJobs }: StandingJobDispatchPorts,
	connection: string,
	owner: string,
	now: string,
	binding?: LiveChannelBinding,
) {
	await docLinkOwnerTransaction(connection, owner, (tx) =>
		readWatches(tx, now, true),
	).catch((error: unknown) => {
		console.warn("Doc watch refresh failed:", failureKind(error));
	});
	const keys = await docLinkOwnerTransaction(connection, owner, (tx) =>
		reconcileInbound(tx, owner),
	);
	for (const key of keys)
		await docLinkOwnerTransaction(connection, owner, (tx) =>
			processInboundDecision(tx, owner, key, prepareDealEmail),
		);
	await reconcileNudges(connection, owner, now, prepareDealEmail);
	const jobs = await docLinkOwnerTransaction(connection, owner, async (tx) => {
		await cleanRewrites(tx, owner);
		return readUnpausedJobs(tx);
	});
	for (const { id } of jobs) {
		try {
			const live = new DocNotices(binding);
			await live.afterCommit(
				docLinkOwnerTransaction(
					connection,
					owner,
					live.watch(async (tx) => {
						await expireDocTurns(tx, owner);
						await queueStandingJob(reserve, tx, id, now);
					}),
				),
			);
		} catch (error) {
			if (!isTurnConflict(error))
				console.warn("Doc standing job failed:", failureKind(error));
		}
	}
}

const jobVersion = z.number().int().min(1).max(2_147_483_647);
const deleteStandingInput = z.strictObject({ version: jobVersion });

export function createDocStandingJobHandlers<E extends Env>({
	reject,
	transact,
	transactWithExpiry,
	contextId,
	reserve,
}: DocStandingJobPorts<E>) {
	const runStandingInput = z.strictObject({ idempotency_key: contextId });

	async function changeStandingJob(c: Context<E>, rawId?: string) {
		const id =
			rawId === undefined ? undefined : contextId.safeParse(rawId).data;
		if (rawId !== undefined && id === undefined)
			return reject(404, "not_found");
		const body: unknown = await c.req.json().catch(() => null);
		if (!isArguments(body)) return reject(400, "invalid_json");
		const { version, ...rest } = body;
		const revision = jobVersion.safeParse(version).data;
		if (id && revision === undefined)
			return reject(422, "invalid_field_value", ["version"]);
		const result = await transactWithExpiry(c, (tx) =>
			saveStandingJob(
				tx,
				id ? rest : body,
				new Date().toISOString(),
				id && revision !== undefined ? { id, version: revision } : undefined,
			),
		);
		switch (result.kind) {
			case "saved":
				return c.json(
					{ job: result.job satisfies DocStandingJob },
					id ? 200 : 201,
				);
			case "invalid":
				return reject(422, "invalid_field_value");
			case "not_found":
				return reject(404, "not_found");
			case "version_conflict":
				return reject(409, "version_conflict");
		}
	}

	async function standingJobList(c: Context<E>) {
		return c.json({
			jobs: (await transact(c, (tx) =>
				listStandingJobs(tx),
			)) satisfies DocStandingJob[],
		});
	}

	async function deleteStandingJob(c: Context<E>) {
		const id = c.req.param("id");
		if (!isUuid(id)) return reject(404, "not_found");
		const { version } = await shareRequest(c, deleteStandingInput, reject);
		return transact(c, async (tx) => {
			const deleted = await tx
				.deleteFrom("doc_standing_job")
				.where("id", "=", id)
				.where("version", "=", version)
				.executeTakeFirst();
			if (deleted.numDeletedRows) return c.body(null, 204);
			if (await readStandingJob(tx, id)) return reject(409, "version_conflict");
			return reject(404, "not_found");
		});
	}

	async function runStandingJobNow(c: Context<E>) {
		const id = c.req.param("id");
		if (!isUuid(id)) return reject(404, "not_found");
		const { idempotency_key } = await shareRequest(c, runStandingInput, reject);
		const result = await transactWithExpiry(c, (tx) =>
			queueStandingJob(
				reserve,
				tx,
				id,
				new Date().toISOString(),
				idempotency_key,
			),
		);
		if (result.kind === "reserved" || result.kind === "replayed")
			return c.json(
				{ occurrence: result.occurrence satisfies DocStandingJobOccurrence },
				result.kind === "reserved" ? 202 : 200,
			);
		if (result.kind === "not_found") return reject(404, "not_found");
		return reject(409, "turn_in_progress");
	}

	return {
		standingJobList,
		changeStandingJob,
		deleteStandingJob,
		runStandingJobNow,
	};
}
