import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import type {
	DocHandled,
	HandledMail,
	HandledMailReceipt,
	UndoHandledMail,
} from "../shared/doc-handled.ts";
import { lockEmail } from "./activity/next-record.ts";
import { isoMillis, Refusal, refuse } from "./answer.ts";
import { isCalendarDate } from "./calendar-date.ts";
import { failureKind } from "./failure.ts";
import { homeDayAt } from "./home-steps.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import { stampNextSave } from "./next-save.ts";
import { fit, fitting, isUuid } from "./request-shape.ts";
import { SaveRefusal } from "./save.ts";

const visibleMail = sql`
	from doc_handled_mail h
	join email_mailbox m on m.activity_id = h.activity_id and m.user_id = h.owner_user_id
	join email e on e.activity_id = m.activity_id
	join change c on c.id = h.change_id
	join deal d on d.id = (c.new_value->>'deal_id')::uuid`;

const filing = sql`${visibleMail}
	left join activity_about a on a.activity_id = h.activity_id and a.deal_id = d.id
	cross join lateral (
		select count(*) as changes, bool_and(l.action = 'delete' and l.changed_by_user_id = h.owner_user_id
			and l.old_value = c.new_value) as removed
		from change l
		where l.table_name = 'activity_about' and l.id > c.id
			and l.record->>'deal_id' = d.id::text and l.record->>'activity_id' = h.activity_id::text
	) later`;

const state = sql<HandledMail["state"]>`case
	when exists (
		select from proposal p where p.activity_id = h.activity_id and (
			p.held_deal_id = d.id
			or (p.deal_id = d.id and p.status = 'pending' and p.mail_event is not null)
			or (p.kind in ('file_to_deal', 'possible_new_deal')
				and p.status in ('accepted', 'dismissed')))
	) or exists (
		select from deal_todo_mail_proof p where p.activity_id = h.activity_id and p.deal_id = d.id
	) or exists (
		select from deal_mail_change r where r.activity_id = h.activity_id and r.deal_id = d.id
	) then 'changed'
	when a.activity_id is null and later.changes = 1 and later.removed then 'undone'
	when a.created_at = (c.new_value->>'created_at')::timestamptz
		and a.changed_by_job = 'mail_capture' and a.changed_for_user_id = h.owner_user_id
		and later.changes = 0 then 'applied'
	else 'changed' end`;

async function handled(
	tx: Transaction<DB>,
	requested?: string,
): Promise<DocHandled> {
	const day =
		requested ??
		(
			await tx
				.selectNoFrom(sql<string>`${homeDayAt()}::text`.as("day"))
				.executeTakeFirstOrThrow()
		).day;
	const { rows: items } = await sql<HandledMail>`
		select jsonb_build_object('kind', 'mail_link', 'change_id', c.id::text) as effect,
			${isoMillis(sql.ref("c.changed_at"))} as time, coalesce(nullif(btrim(e.subject), ''), 'Email') as subject,
			jsonb_build_object('deal_id', d.id, 'name', d.name) as destination, h.reason,
			jsonb_build_object('activity_id', h.activity_id, 'href', '/doc-chats?email=' || h.activity_id) as source,
			${state} as state
		${filing}
		where h.owner_user_id = knowledge_partner()
			and c.changed_at >= ${day}::date::timestamp at time zone 'America/Chicago'
			and c.changed_at < (${day}::date + 1)::timestamp at time zone 'America/Chicago'
		order by c.changed_at desc, c.id desc
	`.execute(tx);
	return {
		day,
		count: items.filter((item) => item.state === "applied").length,
		items,
	};
}

const undoShape = {
	idempotency_key: isUuid,
	effect: fitting({
		kind: (value): value is "mail_link" => value === "mail_link",
		change_id: (value): value is string =>
			typeof value === "string" &&
			/^[1-9]\d{0,18}$/.test(value) &&
			BigInt(value) <= 9223372036854775807n,
	}),
};

async function undo(
	tx: Transaction<DB>,
	{ effect }: UndoHandledMail,
): Promise<HandledMailReceipt> {
	const target = sql`where h.change_id = ${effect.change_id} and h.owner_user_id = knowledge_partner()`;
	const {
		rows: [source],
	} = await sql<{ message: string }>`
		select coalesce(e.message_id, e.activity_id::text) as message ${visibleMail} ${target}
	`.execute(tx);
	if (!source) throw new SaveRefusal(new Refusal(404, "not_found"));
	await lockEmail(tx, source.message);
	// Workflow proofs and offer/tour reports lock the deal before checking the source link.
	await sql`select d.id ${visibleMail} ${target} for update of d`.execute(tx);
	const {
		rows: [current],
	} = await sql<{ state: HandledMail["state"]; removed: boolean }>`
		with original as (
			select a.activity_id, a.deal_id, a.created_at, ${state} as state
			${filing} ${target}
		), removed as (
			delete from activity_about a using original o
			where o.state = 'applied' and a.activity_id = o.activity_id
				and a.deal_id = o.deal_id and a.created_at = o.created_at
			returning a.activity_id
		)
		select state, exists (select from removed) as removed from original
	`.execute(tx);
	if (!current) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (!current.removed && current.state !== "undone")
		throw new SaveRefusal(new Refusal(409, "version_conflict"));
	return { effect, state: "undone" };
}

export const docHandledRoutes = new Hono<NextSaveEnv>()
	.get("/handled", async (c) => {
		const day = c.req.query("day");
		if (day !== undefined && (!isCalendarDate(day) || day.startsWith("0000")))
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", { fields: ["day"] }),
			);
		const writer = c.env.DATABASE_WRITER;
		if (!writer) return refuse(c, new Refusal(503, "database_unavailable"));
		try {
			const result = await nextTransaction(
				writer.connectionString,
				"job",
				async (tx) => {
					await stampNextSave(tx, c.get("stamp"));
					return handled(tx, day);
				},
			);
			return c.json(result);
		} catch (error) {
			if (error instanceof SaveRefusal) return refuse(c, error.refusal);
			console.warn("Handled mail read failed:", failureKind(error));
			return refuse(c, new Refusal(503, "database_unavailable"));
		}
	})
	.post("/handled/undo", (c) =>
		answerNextSave(
			c,
			"undo-handled-mail",
			(body) => fit(body, undoShape, ["idempotency_key", "effect"]),
			undo,
			200,
			undefined,
			{ partnerReceipt: true },
		),
	);
