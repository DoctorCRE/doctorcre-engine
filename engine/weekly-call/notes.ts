import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	queueDealNoteTriage,
	recordActivity,
} from "../activity/next-record.ts";
import { isoMillis, Refusal } from "../answer.ts";
import { DocNotices } from "../live/doc-notices.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import type { Stamp } from "../next-save.ts";
import { SaveRefusal } from "../save.ts";
import { announceCall, type WeeklyLiveEnv } from "./live.ts";
import { readRoster } from "./roster.ts";

export type CallNote = {
	activity_id: string;
	text: string;
	by: string | null;
	at: string;
};

const callNoteRequest = z.strictObject({
	idempotency_key: z.uuid(),
	deal_id: z.uuid().toLowerCase(),
	revision: z.int().positive(),
	text: z
		.string()
		.trim()
		.min(1)
		.refine((text) => !text.includes("\0")),
});
type CallNoteRequest = z.infer<typeof callNoteRequest> & { call_id: string };

const conflict = (rule: string, extra: Record<string, unknown> = {}) =>
	new SaveRefusal(new Refusal(409, "version_conflict", { rule, ...extra }));

// The call's shared notes per deal, oldest first, with the partner who saved each.
export async function readCallNotes(tx: Transaction<DB>, callId: string) {
	const { rows } = await sql<CallNote & { deal_id: string }>`
		select covered.deal_id, a.id as activity_id, a.summary as text, author.slug as by,
			${isoMillis(sql`a.happened_at`)} as at
		from weekly_call_deal covered
		join weekly_call call on call.id = covered.call_id
		cross join jsonb_array_elements(covered.sources) source
		join activity a on a.id = (source ->> 'id')::uuid and a.kind = 'note'
			-- Prepare pins the week's shared sources; the call's own notes start with the call.
			-- An ended call takes no notes, so no upper bound against the Worker's wrap clock.
			and a.happened_at >= call.started_at
		left join lateral (
			select u.slug from change c join app_user u on u.id = c.changed_by_user_id
			where c.table_name = 'activity' and c.record = jsonb_build_object('id', a.id)
				and c.action = 'insert'
			limit 1
		) author on true
		where covered.call_id = ${callId} and source ->> 'kind' = 'activity'
		order by a.happened_at, a.id
	`.execute(tx);
	const notes = new Map<string, CallNote[]>();
	for (const { deal_id, ...note } of rows)
		notes.set(deal_id, [...(notes.get(deal_id) ?? []), note]);
	return notes;
}

// One shared note on one deal of a live call, against the deal's current revision.
export async function saveCallNote(
	tx: Transaction<DB>,
	{ idempotency_key, call_id, deal_id, revision, text }: CallNoteRequest,
	stamp: Stamp,
) {
	const call = await tx
		.selectFrom("weekly_call")
		.select("ended_at")
		.where("id", "=", call_id)
		.forShare()
		.executeTakeFirst();
	if (!call) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (call.ended_at !== null) throw conflict("weekly_call_ended");
	if ((await readRoster(tx, deal_id)).length === 0)
		throw conflict("weekly_call_deal_unavailable");
	await tx
		.insertInto("weekly_call_deal")
		.values({ call_id, deal_id })
		.onConflict((c) => c.doNothing())
		.execute();
	const covered = await tx
		.selectFrom("weekly_call_deal")
		.select("evidence_revision")
		.where("call_id", "=", call_id)
		.where("deal_id", "=", deal_id)
		.forUpdate()
		.executeTakeFirstOrThrow();
	if (covered.evidence_revision !== revision)
		throw conflict("weekly_call_deal_revision", {
			revision: covered.evidence_revision,
			notes: (await readCallNotes(tx, call_id)).get(deal_id) ?? [],
		});
	const { activity_id } = await recordActivity(tx, {
		idempotency_key,
		kind: "note",
		about: [{ deal_id }],
		summary: text,
		from_party_id: null,
		reached: null,
		email: null,
	});
	await queueDealNoteTriage(tx, activity_id, stamp);
	const saved = await tx
		.updateTable("weekly_call_deal")
		.set({
			evidence_revision: revision + 1,
			sources: sql`sources || jsonb_build_array(jsonb_build_object(
				'kind', 'activity', 'id', ${activity_id}::text, 'revision', '1'))`,
		})
		.where("call_id", "=", call_id)
		.where("deal_id", "=", deal_id)
		.returning("evidence_revision")
		.executeTakeFirstOrThrow();
	return { activity_id, deal_id, revision: saved.evidence_revision };
}

export const weeklyCallNotes = new Hono<NextSaveEnv & WeeklyLiveEnv>().post(
	"/weekly-calls/:id/notes",
	async (c) => {
		const live = new DocNotices(c.env.LIVE_CHANNEL);
		const response = await answerNextSave(
			c,
			"save-weekly-call-note",
			(body) => {
				const call_id = z.uuid().toLowerCase().safeParse(c.req.param("id"));
				const request = callNoteRequest.safeParse(body);
				if (!call_id.success) return new Refusal(404, "not_found");
				return request.success
					? { ...request.data, call_id: call_id.data }
					: new Refusal(400, "invalid_field_value");
			},
			live.watch((tx, request) => saveCallNote(tx, request, c.get("stamp"))),
			201,
		);
		if (response.ok) await live.publish();
		return announceCall(c.env, response, c.req.param("id").toLowerCase());
	},
);
