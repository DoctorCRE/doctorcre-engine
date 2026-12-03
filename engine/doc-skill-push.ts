import { sql, type Transaction } from "kysely";
import {
	currentDocPushSource,
	lockAttentionPreferences,
	stageDocPushEvents,
} from "./attention-sweeps.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import {
	type DocSkillEvent,
	docSkillDestination,
	docSkillTarget,
} from "./doc-skill-updates.ts";
import { failureKind } from "./failure.ts";
import type { MorningDigestBindings } from "./morning-digest.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";

type Delivery = ReturnType<typeof docSkillDestination> & {
	user_id: string;
	event_key: string;
	kind: DocSkillEvent["kind"];
	title: string;
};

export type DocSkillPushBindings = Pick<
	MorningDigestBindings,
	"ATTENTION_SWEEP_PUSH"
> & {
	DATABASE_WRITER?: { connectionString: string };
	DOC_SKILL_PUSH?: {
		deliver(event: Delivery): Promise<void>;
	};
};

async function reservePush(
	tx: Transaction<DB>,
	owner: string,
	now: Date,
	groupQuiet: boolean,
) {
	await lockAttentionPreferences(tx, owner);
	const { rows } = await sql<DocSkillEvent & { push: boolean; title: string }>`
		with preference as (
			select coalesce(p.push_to_device, false) as push, p.quiet_from, p.quiet_until,
				(${now.toISOString()}::timestamptz at time zone coalesce(p.time_zone::text, 'America/Chicago'))::time as local_time
			from app_user a left join user_preference p on p.user_id = a.id
			where a.id = ${owner}
		), pending as (
			select e.user_id, e.event_key, p.push and u.read_at is null and ${currentDocPushSource(tx, now.toISOString())} as push
			from doc_skill_push_event e
			join home_update u using (user_id, event_key)
			cross join preference p
			where e.user_id = ${owner} and e.reserved_at is null
				and (case when ${groupQuiet} then e.sweep_exempt and e.sweep_window_at is null
					else e.sweep_deliver_after is null or e.sweep_deliver_after <= ${now.toISOString()}::timestamptz end)
				and u.created_at <= ${now.toISOString()}::timestamptz
				and (not p.push or p.quiet_from is null or not case
					when p.quiet_from < p.quiet_until then p.local_time >= p.quiet_from and p.local_time < p.quiet_until
					else p.local_time >= p.quiet_from or p.local_time < p.quiet_until
				end)
			order by u.created_at, e.event_key
			limit 1 for update of e skip locked
		), reserved as (
			update doc_skill_push_event e set reserved_at = greatest(clock_timestamp(), ${now.toISOString()}::timestamptz)
			from pending p where (e.user_id, e.event_key) = (p.user_id, p.event_key)
			returning e.user_id, e.event_key, p.push
		)
		select u.kind, u.what as title, r.event_key, r.push, u.doc_conversation_id,
			u.doc_turn_id, u.doc_child_job_id, ${docSkillTarget}
		from reserved r join home_update u using (user_id, event_key)
	`.execute(tx);
	return rows[0];
}

export async function dispatchDocSkillPush(
	{
		DATABASE_WRITER,
		DOC_SKILL_PUSH,
		ATTENTION_SWEEP_PUSH,
	}: DocSkillPushBindings,
	now = new Date(),
) {
	if (!DATABASE_WRITER || !DOC_SKILL_PUSH) return;
	const writer = DATABASE_WRITER.connectionString;
	const owners = await nextTransaction(writer, "save", (tx) =>
		tx
			.selectFrom("app_user")
			.select("id")
			.where("is_account_partner", "=", true)
			.execute(),
	);
	for (const { id: owner } of owners) {
		if (ATTENTION_SWEEP_PUSH)
			await docLinkOwnerTransaction(writer, owner, (tx) =>
				stageDocPushEvents(tx, owner, now),
			);
		for (let sent = 0; sent < 25; sent++) {
			const event = await docLinkOwnerTransaction(writer, owner, (tx) =>
				reservePush(tx, owner, now, !!ATTENTION_SWEEP_PUSH),
			);
			if (!event) break;
			if (!event.push) continue;
			// Commit the reservation before calling the sink so uncertain delivery never sends twice.
			try {
				await DOC_SKILL_PUSH.deliver({
					user_id: owner,
					event_key: event.event_key,
					kind: event.kind,
					title: event.title,
					...docSkillDestination(event),
				});
			} catch (error) {
				console.warn("Doc skill push delivery failed:", failureKind(error));
			}
		}
	}
}
