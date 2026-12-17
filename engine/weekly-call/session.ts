import { type Context, Hono } from "hono";
import { type Expression, sql, type Transaction } from "kysely";
import { z } from "zod";
import { isoMillis, Refusal, refuse } from "../answer.ts";
import { isMonday } from "../monday-review/read.ts";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { stampNextSave } from "../next-save.ts";
import { centralWeek } from "../opportunities/timing.ts";
import { SaveRefusal } from "../save.ts";
import { readCallNotes, weeklyCallNotes } from "./notes.ts";
import { type RosterDeal, readRoster, refreshRoster } from "./roster.ts";

const startRequest = z.strictObject({
	idempotency_key: z.uuid(),
	week_of: z.iso.date().refine(isMonday),
	// A retrospective call records when the call actually ended.
	ended_at: z.iso.datetime({ offset: true }).optional(),
});
type StartRequest = z.infer<typeof startRequest>;

const endRequest = z.strictObject({
	idempotency_key: z.uuid(),
	revision: z.int().positive(),
});
type EndRequest = z.infer<typeof endRequest> & { call_id: string };

const instant = (at: string) => sql<string>`${at}::timestamptz`;

// Joe's default: the previous wrap, else seven Central calendar days before this wrap.
const windowStart = (week: Expression<string>, end: Expression<string>) =>
	sql<string>`coalesce(
		(select max(prior.ended_at) from weekly_call prior
			where prior.week_of < ${week} and prior.ended_at is not null),
		((${end} at time zone 'America/Chicago') - interval '7 days') at time zone 'America/Chicago')`;

const callFields = [
	"c.id",
	sql<string>`c.week_of::text`.as("week_of"),
	"opener.slug as opened_by",
	isoMillis(sql`c.started_at`).as("started_at"),
	sql<string | null>`${isoMillis(sql`c.ended_at`)}`.as("ended_at"),
	sql<string | null>`${isoMillis(sql`c.window_start`)}`.as("window_start"),
	"c.revision",
	sql<
		"together" | "review" | "prepared"
	>`case when c.ended_at is null then 'together'
		when c.prepared_revision = c.revision then 'prepared' else 'review' end`.as(
		"state",
	),
] as const;

const selectCall = (tx: Transaction<DB>) =>
	tx
		.selectFrom("weekly_call as c")
		.innerJoin("app_user as opener", "opener.id", "c.opened_by_user_id")
		.select(callFields);

const conflict = (rule: string, extra: Record<string, unknown> = {}) =>
	new SaveRefusal(new Refusal(409, "version_conflict", { rule, ...extra }));

async function actingPartner(tx: Transaction<DB>) {
	const {
		rows: [actor],
	} = await sql<{
		id: string | null;
	}>`select knowledge_partner() as id`.execute(tx);
	if (!actor?.id)
		throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
	return actor.id;
}

// Both partners starting the same week get the one call; joining adds the deals that now count.
export async function startCall(
	tx: Transaction<DB>,
	{ week_of, ended_at }: StartRequest,
	at: string,
) {
	const id = await actingPartner(tx);
	const end = ended_at === undefined ? null : instant(ended_at);
	await tx
		.insertInto("weekly_call")
		.values({
			week_of,
			opened_by_user_id: id,
			started_at: at,
			ended_at: end,
			window_start: end && windowStart(sql`${week_of}::date`, end),
		})
		.onConflict((c) => c.column("week_of").doNothing())
		.execute();
	const call = await selectCall(tx)
		.where("c.week_of", "=", week_of)
		.executeTakeFirstOrThrow();
	await refreshRoster(tx, call.id);
	return call;
}

// Ending fixes the cutoff once; a live recorder then reads stop_requested, and imports stay open.
export async function endCall(
	tx: Transaction<DB>,
	{ call_id, revision }: EndRequest,
	at: string,
) {
	const ended = await tx
		.updateTable("weekly_call as c")
		.set({
			ended_at: instant(at),
			window_start: windowStart(sql`c.week_of`, instant(at)),
			revision: revision + 1,
		})
		.where("c.id", "=", call_id)
		.where("c.revision", "=", revision)
		.where("c.ended_at", "is", null)
		.returning("c.id")
		.executeTakeFirst();
	const call = await selectCall(tx)
		.where("c.id", "=", call_id)
		.executeTakeFirst();
	if (!call) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (!ended)
		throw conflict(
			call.ended_at === null ? "weekly_call_revision" : "weekly_call_ended",
			{ call },
		);
	await refreshRoster(tx, call_id);
	return call;
}

// A deal that left the board stays listed but cannot take attribution or new mail.
async function readCallDeals(
	tx: Transaction<DB>,
	callId: string | null,
	roster: RosterDeal[],
) {
	const covered = callId
		? await tx
				.selectFrom("weekly_call_deal as w")
				.innerJoin("deal as d", "d.id", "w.deal_id")
				.innerJoin("app_user as owner", "owner.id", "d.owner_user_id")
				.select([
					"w.deal_id",
					"d.name",
					"owner.slug as owner",
					"w.evidence_revision as revision",
					"w.sources",
				])
				.where("w.call_id", "=", callId)
				.execute()
		: [];
	const notes = callId ? await readCallNotes(tx, callId) : new Map();
	const counted = new Map(roster.map((deal) => [deal.deal_id, deal]));
	const kept = new Set(covered.map(({ deal_id }) => deal_id));
	return [
		...covered.map((deal) => ({
			...deal,
			workspace: counted.get(deal.deal_id)?.workspace ?? null,
			available: counted.has(deal.deal_id),
			notes: notes.get(deal.deal_id) ?? [],
		})),
		...roster
			.filter(({ deal_id }) => !kept.has(deal_id))
			.map((deal) => ({
				...deal,
				revision: 1,
				sources: [],
				available: true,
				notes: [],
			})),
	].sort(
		(a, b) =>
			a.name.localeCompare(b.name) || a.deal_id.localeCompare(b.deal_id),
	);
}

// A recorder's expired reservation reads as interrupted; an ended call asks it to stop.
function readInputs(tx: Transaction<DB>, callId: string, at: string) {
	return tx
		.selectFrom("weekly_call_input as i")
		.innerJoin("weekly_call as c", "c.id", "i.call_id")
		.innerJoin("app_user as by", "by.id", "i.consented_by_user_id")
		.select([
			"i.id",
			"i.source_kind",
			"by.slug as by",
			isoMillis(sql`i.expires_at`).as("expires_at"),
			sql<string>`case
				when i.status <> 'open' or i.recorder_until is null then
					case i.status when 'open' then 'uploading' else i.status end
				when i.recorder_until <= ${instant(at)} then 'incomplete'
				when c.ended_at is not null then 'stop_requested'
				else 'recording' end`.as("status"),
		])
		.where("i.call_id", "=", callId)
		.orderBy("i.consented_at")
		.orderBy("i.id")
		.execute();
}

function readExcerpts(tx: Transaction<DB>, callId: string) {
	return tx
		.selectFrom("weekly_call_excerpt")
		.select([
			"id",
			"input_id",
			"start_offset",
			"end_offset",
			"start_ms",
			"end_ms",
			"status",
			"proposed_deal_id",
			"deal_id",
			"revision",
		])
		.where("call_id", "=", callId)
		.orderBy("input_id")
		.orderBy("start_offset")
		.execute();
}

// Row security returns only the viewer's own copies, so the other partner's turns never leave the database.
function readOwnUpdates(tx: Transaction<DB>, callId: string) {
	return tx
		.selectFrom("weekly_update")
		.select(["id", "deal_id", "audience", "role", "turn_id"])
		.where("call_id", "=", callId)
		.where("retired_at", "is", null)
		.orderBy("deal_id")
		.orderBy("id")
		.execute();
}

export async function readCall(
	tx: Transaction<DB>,
	week_of: string,
	at: string,
) {
	await actingPartner(tx);
	const roster = await readRoster(tx);
	const call =
		(await selectCall(tx)
			.where("c.week_of", "=", week_of)
			.executeTakeFirst()) ?? null;
	const deals = await readCallDeals(tx, call?.id ?? null, roster);
	if (!call)
		return { week_of, call, deals, inputs: [], excerpts: [], updates: [] };
	return {
		week_of,
		call,
		deals,
		inputs: await readInputs(tx, call.id, at),
		excerpts: await readExcerpts(tx, call.id),
		updates: await readOwnUpdates(tx, call.id),
	};
}

export type CallAccess = { partner: string; deal_ids: string[] };

// The live hub's check on join and renewal: an open call and the deals either partner may point at.
export async function readCallAccess(
	tx: Transaction<DB>,
	callId: string,
): Promise<CallAccess | null> {
	const {
		rows: [open],
	} = await sql<{ partner: string }>`
		select u.slug as partner from weekly_call c join app_user u on u.id = knowledge_partner()
		where c.id = ${callId} and c.ended_at is null
	`.execute(tx);
	if (!open) return null;
	const roster = await readRoster(tx);
	return { ...open, deal_ids: roster.map(({ deal_id }) => deal_id) };
}

export function weeklyCallAccess(
	connectionString: string,
	partner: string,
	callId: string,
) {
	return nextTransaction(connectionString, "job", async (tx) => {
		try {
			await stampNextSave(tx, { user: partner });
		} catch (error) {
			if (error instanceof SaveRefusal) return null;
			throw error;
		}
		return readCallAccess(tx, callId);
	});
}

async function answerCallRead(c: Context<NextSaveEnv>, week: string) {
	const connection = c.env.DATABASE_WRITER?.connectionString;
	if (!connection) return refuse(c, new Refusal(503, "database_unavailable"));
	const at = new Date().toISOString();
	try {
		return c.json(
			await nextTransaction(connection, "job", async (tx) => {
				await stampNextSave(tx, c.get("stamp"));
				return readCall(tx, week, at);
			}),
		);
	} catch (error) {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		throw error;
	}
}

const invalid = (field: string) =>
	new Refusal(400, "invalid_field_value", { fields: [field] });

function parseStart(body: unknown, at: string) {
	const request = startRequest.safeParse(body);
	if (!request.success) return new Refusal(400, "invalid_field_value");
	const { week_of, ended_at } = request.data;
	if (ended_at === undefined)
		return week_of === centralWeek(at) ? request.data : invalid("week_of");
	return Date.parse(ended_at) <= Date.parse(at) &&
		centralWeek(ended_at) === week_of
		? request.data
		: invalid("ended_at");
}

export const weeklyCalls = new Hono<NextSaveEnv>()
	.use("/weekly-calls/*", async (c, next) => {
		c.header("Cache-Control", "private, no-store");
		await next();
	})
	.get("/weekly-calls", async (c) => {
		const weeks = c.req.queries("week_of") ?? [];
		const [week] = weeks;
		if (weeks.length !== 1 || !isMonday(week))
			return refuse(c, invalid("week_of"));
		return answerCallRead(c, week);
	})
	.post("/weekly-calls", (c) => {
		const at = new Date().toISOString();
		return answerNextSave(
			c,
			"start-weekly-call",
			(body) => parseStart(body, at),
			(tx, request) => startCall(tx, request, at),
			201,
		);
	})
	.post("/weekly-calls/:id/end", (c) => {
		const at = new Date().toISOString();
		return answerNextSave(
			c,
			"end-weekly-call",
			(body) => {
				const call_id = z.uuid().toLowerCase().safeParse(c.req.param("id"));
				const request = endRequest.safeParse(body);
				if (!call_id.success) return new Refusal(404, "not_found");
				return request.success
					? { ...request.data, call_id: call_id.data }
					: new Refusal(400, "invalid_field_value");
			},
			(tx, request) => endCall(tx, request, at),
		);
	})
	.route("/", weeklyCallNotes);
