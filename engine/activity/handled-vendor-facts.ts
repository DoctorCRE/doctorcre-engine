import { type Expression, sql, type Transaction } from "kysely";
import type { HandledVendorFacts } from "../../shared/doc-handled.ts";
import { isoMillis, Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { SaveRefusal } from "../save.ts";
import { filingReceiptKey } from "./filing-evidence.ts";
import {
	deleteGeneratedNotes,
	generatedNoteState,
	linkState,
	lockGeneratedNotes,
	noteLinkInsert,
} from "./handled-notes.ts";
import { lockEmail } from "./next-record.ts";

const filings = sql`
	select e.activity_id, e.message_id, e.subject, r.answer->'facts' as facts,
		first.saved_in, first.changed_at, m.user_id as owner_user_id
	from email_mailbox m
	join save_receipt r on r.idempotency_key = ${filingReceiptKey(sql.ref("m.activity_id"))}
		and r.answer->>'source_activity_id' = m.activity_id::text
	join email e on e.activity_id = m.activity_id
	join change first on first.table_name = 'activity' and first.action = 'insert'
		and first.record = jsonb_build_object('id', r.answer->'facts'->0->'activity_id')
		and first.new_value->>'kind' = 'note' and first.changed_by_job = 'mail_capture'
		and first.changed_for_user_id = m.user_id and first.changed_at = r.created_at
	where r.verb = 'file-email-facts' and m.user_id = knowledge_partner()`;

const vendorNotes = sql`
	select p.id as vendor_id,
		coalesce(p.name, 'Vendor') as name, f->'destination'->>'id' as filed_vendor,
		note.state
	from jsonb_array_elements(v.facts) f
	left join party p on p.id = (f->'destination'->>'id')::uuid
	left join change n on n.table_name = 'activity' and n.action = 'insert'
		and n.record = jsonb_build_object('id', f->'activity_id')
		and n.new_value->>'kind' = 'note' and n.saved_in = v.saved_in
		and n.changed_at = v.changed_at and n.changed_by_job = 'mail_capture'
		and n.changed_for_user_id = v.owner_user_id and f->'destination'->>'kind' = 'vendor'
	left join change l on ${noteLinkInsert}
		and l.record->>'party_id' = f->'destination'->>'id'
	left join activity live on live.id = (n.record->>'id')::uuid
	cross join lateral (${generatedNoteState}) note
	limit jsonb_array_length(v.facts)`;

const vendorLinks = sql`
	select (inserted.record->>'party_id')::uuid as vendor_id,
		link.state
	from change inserted
	cross join lateral (${linkState("inserted")}) link(state)
	where inserted.table_name = 'activity_about' and inserted.action = 'insert'
		and inserted.saved_in = v.saved_in and inserted.changed_at = v.changed_at
		and inserted.changed_by_job = 'mail_capture' and inserted.changed_for_user_id = v.owner_user_id
		and inserted.record->>'activity_id' = v.activity_id::text
		and inserted.record->>'party_id' in (select filed_vendor from notes)`;

function vendorEffects(filter: ReturnType<typeof sql>) {
	return sql`
		with v as (${filings} and ${filter})
		select v.*, effects.* from v cross join lateral (
			with notes as (${vendorNotes}), links as (${vendorLinks})
			select
				case when bool_and(state = 'applied') then 'applied'
					when bool_and(state = 'undone') then 'undone'
					else 'changed' end as state,
				(select coalesce(jsonb_agg(to_jsonb(d) order by d.name, d.vendor_id), '[]'::jsonb)
					from (select distinct vendor_id, name from notes where vendor_id is not null) d) as destinations,
				(select array_agg(vendor_id) from links) as link_ids
			from (select state from notes union all select state from links) changes
		) effects`;
}

export const handledVendorFacts = (
	start: Expression<unknown>,
	end: Expression<unknown>,
) => sql<HandledVendorFacts[]>`(
	select coalesce(json_agg(item order by changed_at desc, activity_id), '[]')
	from (${vendorEffects(sql`r.created_at >= ${start} and r.created_at < ${end}`)}) filings
	cross join lateral (
		select jsonb_build_object('kind', 'vendor_facts', 'source_activity_id', activity_id) as effect,
			${isoMillis(sql.ref("changed_at"))} as time, coalesce(nullif(btrim(subject), ''), 'Email') as subject,
			destinations, 'vendor_facts' as reason,
			jsonb_build_object('activity_id', activity_id, 'href', '/doc-chats?email=' || activity_id) as source,
			state
	) item
	where owner_user_id = knowledge_partner()
)`;

export async function undoVendorFacts(tx: Transaction<DB>, activityId: string) {
	const target = sql`m.activity_id = ${activityId}`;
	const {
		rows: [source],
	} = await sql<{ message_id: string | null; note_ids: string[] }>`
		select message_id, array(select f->>'activity_id' from jsonb_array_elements(facts) f) as note_ids
		from (${filings} and ${target}) v limit 1`.execute(tx);
	if (!source) throw new SaveRefusal(new Refusal(404, "not_found"));
	await lockEmail(tx, source.message_id ?? activityId);
	await lockGeneratedNotes(tx, [activityId, ...source.note_ids]);
	const {
		rows: [current],
	} = await sql<
		Pick<HandledVendorFacts, "state"> & { link_ids: string[] | null }
	>`
		${vendorEffects(target)}`.execute(tx);
	if (!current) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (current.state === "undone") return;
	if (current.state !== "applied")
		throw new SaveRefusal(new Refusal(409, "version_conflict"));
	if (current.link_ids) {
		const links =
			await sql`delete from activity_about where activity_id = ${activityId}
			and party_id = any(${current.link_ids}::uuid[])`.execute(tx);
		if (links.numAffectedRows !== BigInt(current.link_ids.length))
			throw new SaveRefusal(new Refusal(409, "version_conflict"));
	}
	await deleteGeneratedNotes(tx, source.note_ids);
}
