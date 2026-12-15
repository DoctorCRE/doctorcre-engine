import { sql, type Transaction } from "kysely";
import { Refusal } from "../answer.ts";
import { sqlState } from "../failure.ts";
import type { DB } from "../next-database.d.ts";
import { SaveRefusal } from "../save.ts";

// A later edit or a delete-and-reinsert changes the identity of the original effect.
function savedRowState(
	original: string,
	present: string,
	sameRow: ReturnType<typeof sql>,
) {
	const c = sql.ref(original);
	return sql`select case when ${c}.id is null then 'changed'
		when later.count = 0 and ${sql.ref(present)} is not null then 'applied'
		when later.count = 1 and later.deleted and ${sql.ref(present)} is null then 'undone'
		else 'changed' end from lateral (
			select count(*) as count, bool_and(h.action = 'delete' and h.old_value = ${c}.new_value
				and exists (select from app_user u where u.id = h.changed_by_user_id and u.is_account_partner)) as deleted
			from change h where h.table_name = ${c}.table_name and h.id > ${c}.id and ${sameRow}
		) later`;
}

export const noteLinkInsert = sql`
	l.table_name = 'activity_about' and l.action = 'insert'
	and l.changed_at = n.changed_at and l.saved_in = n.saved_in
	and l.changed_by_job = n.changed_by_job and l.changed_for_user_id = n.changed_for_user_id
	and l.record->>'activity_id' = n.record->>'id'`;

export function linkState(original: string) {
	const c = sql.ref(original);
	return sql`${savedRowState(
		original,
		"a.activity_id",
		sql`
		h.record - 'created_at' = ${c}.record - 'created_at'`,
	)}
		left join activity_about a on a.activity_id = (${c}.record->>'activity_id')::uuid
			and a.deal_id is not distinct from (${c}.record->>'deal_id')::uuid
			and a.party_id is not distinct from (${c}.record->>'party_id')::uuid
			and a.property_id is not distinct from (${c}.record->>'property_id')::uuid
			and a.created_at = (${c}.record->>'created_at')::timestamptz`;
}

// n is the exact activity insert. l is its expected link from that same save.
export const generatedNoteState = sql`select case
	when note.state is distinct from link.state then 'changed'
	when note.state = 'applied' and (
		exists (select from activity_about a where a.activity_id = live.id and
			jsonb_build_object('activity_id', a.activity_id, 'deal_id', a.deal_id, 'party_id', a.party_id,
				'property_id', a.property_id, 'created_at', a.created_at) <> l.record)
		or exists (select from partner_ask a where a.note_id = live.id or a.reply_id = live.id)
		or exists (select from activity_document_citation a where a.activity_id = live.id)
	) then 'changed'
	else note.state end as state
	from lateral (${savedRowState("n", "live.id", sql`h.record = n.record`)}) note(state)
	cross join lateral (${linkState("l")}) link(state)
	limit 1`;

export async function lockGeneratedNotes(tx: Transaction<DB>, notes: string[]) {
	await sql`select id from activity where id = any(${notes}::uuid[]) order by id for update`.execute(
		tx,
	);
}

export async function deleteGeneratedNotes(
	tx: Transaction<DB>,
	notes: string[],
) {
	try {
		const links =
			await sql`delete from activity_about where activity_id = any(${notes}::uuid[])`.execute(
				tx,
			);
		if (links.numAffectedRows !== BigInt(notes.length))
			throw new SaveRefusal(new Refusal(409, "version_conflict"));
		await sql`delete from activity where id = any(${notes}::uuid[])`.execute(
			tx,
		);
	} catch (error) {
		if (sqlState(error) === "23503")
			throw new SaveRefusal(new Refusal(409, "version_conflict"));
		throw error;
	}
}

export async function decisionNote(
	tx: Transaction<DB>,
	change: string,
	deal: string,
) {
	const {
		rows: [note],
	} = await sql<{
		activity_id: string;
		state: "applied" | "changed" | "undone";
	}>`
 select n.record->>'id' activity_id, case when doc_note_has_other_ask((n.record->>'id')::uuid,null)
 then 'changed' else effect.state end state
 from change n join change l on ${noteLinkInsert}
 left join activity live on live.id=(n.record->>'id')::uuid
 cross join lateral (${generatedNoteState}) effect
 where n.id=${change} and n.table_name='activity' and n.action='insert'
 and n.changed_by_job='mail_capture' and n.changed_for_user_id=knowledge_partner()
 and n.new_value->>'kind'='note' and l.record->>'deal_id'=${deal}`.execute(tx);
	return note;
}
