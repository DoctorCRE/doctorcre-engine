import { sql, type Transaction } from "kysely";
import type { DB } from "./next-database.d.ts";

export type DocSkillUpdateKind = "doc_skill_question" | "doc_skill_result";

export type DocSkillEvent = {
	kind: DocSkillUpdateKind;
	event_key: string;
	doc_conversation_id: string;
	doc_turn_id: string;
	doc_child_job_id: string | null;
	target_kind: "deal" | "lead" | "vendor";
	target_id: string;
};

export const docSkillTarget = sql`
	case when u.deal_id is not null then 'deal' when u.lead_id is not null then 'lead'
		when u.vendor_id is not null then 'vendor' end as target_kind,
	coalesce(u.deal_id, u.lead_id, u.vendor_id) as target_id
`;

export function docSkillDestination(event: DocSkillEvent) {
	const child = event.doc_child_job_id;
	const question = child && event.kind === "doc_skill_question";
	const open_url = `/doc-chats?chat=${event.doc_conversation_id}&turn=${event.doc_turn_id}${
		child ? `&child_job=${child}` : ""
	}${question ? `&question=${event.event_key}` : ""}`;
	return {
		open_url,
		doc_skill: {
			target: { kind: event.target_kind, id: event.target_id },
			conversation_id: event.doc_conversation_id,
			turn_id: event.doc_turn_id,
			...(child && { child_job_id: child }),
			...(question && { question_id: event.event_key }),
		},
	};
}

export async function saveDocSkillUpdate(
	tx: Transaction<DB>,
	kind: DocSkillUpdateKind,
	event:
		| { turn_id: string; owner: string }
		| { child_id: string; owner: string },
) {
	const what =
		kind === "doc_skill_question"
			? "Doc has a question"
			: "Doc's result is ready";
	const destination =
		"child_id" in event
			? sql`select j.owner_user_id, null, j.lead_id, null, j.conversation_id, j.parent_turn_id,
					j.id, j.claim_id, ${kind}, ${what}
					from doc_child_job j where j.id = ${event.child_id} and j.owner_user_id = ${event.owner}`
			: sql`select s.owner_user_id, s.deal_id, s.lead_id, s.vendor_id, s.conversation_id, t.id,
					null, t.id, ${kind}, ${what}
					from doc_turn t join doc_skill_session s using (conversation_id, owner_user_id)
					where t.id = ${event.turn_id} and t.owner_user_id = ${event.owner}
						and not coalesce(t.context @> '{"standing_job":true}'::jsonb, false)`;
	await sql`
		insert into home_update (user_id, deal_id, lead_id, vendor_id, doc_conversation_id,
			doc_turn_id, doc_child_job_id, event_key, kind, what)
		${destination}
		on conflict (user_id, event_key) do nothing
	`.execute(tx);
}
