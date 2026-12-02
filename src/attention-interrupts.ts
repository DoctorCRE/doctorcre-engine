import { sql, type Transaction } from "kysely";
import {
	actionableDocFailures,
	attentionQuietAt,
	lockAttentionPreferences,
} from "./attention-sweeps.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { failureKind } from "./failure.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";

type Interrupt = {
	source_kind: "partner_ask" | "doc_child_job";
	source_id: string;
};

export type AttentionInterruptPush = {
	user_id: string;
	kind: Interrupt["source_kind"];
	event_key: string;
	title: string;
	open_url: "/";
};

async function reserveInterrupts(
	tx: Transaction<DB>,
	owner: string,
	at: string,
) {
	await lockAttentionPreferences(tx, owner);
	const { rows } = await sql<Interrupt & { push: boolean }>`
		with preference as (
			select coalesce(p.push_to_device, false) as push,
				coalesce(${attentionQuietAt(sql`(${at}::timestamptz at time zone p.time_zone::text)::time`)}, false) as quiet
			from app_user u left join user_preference p on p.user_id = u.id
			where u.id = ${owner}::uuid and u.is_account_partner
		), eligible as (
			select 'partner_ask' as source_kind, a.id as source_id
			from partner_ask a
			where a.recipient_id = ${owner}::uuid and a.created_at <= ${at}::timestamptz
				and a.first_read_at is null and a.resolved_at is null
				and not exists (select from home_mark m where m.user_id = a.recipient_id
					and ((m.item_id = a.step_id and m.item_kind in ('next_step', 'call_follow_up'))
						or (m.item_id = a.proposal_id and m.item_kind = 'proposal'))
					and (m.disposition = 'dropped' or m.snoozed_until > ${at}::timestamptz))
			union all
			select source_kind, source_id from (${actionableDocFailures(owner, at)}) retryable
		), reserved as (
			insert into attention_interrupt_delivery (user_id, source_kind, source_id, reserved_at)
			select ${owner}::uuid, e.source_kind, e.source_id, ${at}::timestamptz
			from eligible e cross join preference p where not p.push or not p.quiet
			on conflict do nothing
			returning source_kind, source_id
		)
		select r.*, p.push from reserved r cross join preference p
	`.execute(tx);
	return rows.filter(({ push }) => push);
}

export async function dispatchAttentionInterrupts(
	writer: string,
	sink: (payload: AttentionInterruptPush) => Promise<void>,
	now: Date,
) {
	const owners = await nextTransaction(writer, "job", (tx) =>
		tx
			.selectFrom("app_user")
			.select("id")
			.where("is_account_partner", "=", true)
			.execute(),
	);
	for (const { id } of owners) {
		const reserved = await docLinkOwnerTransaction(writer, id, (tx) =>
			reserveInterrupts(tx, id, now.toISOString()),
		);
		for (const item of reserved) {
			try {
				await sink({
					user_id: id,
					kind: item.source_kind,
					event_key: item.source_id,
					title:
						item.source_kind === "partner_ask"
							? "Partner ask"
							: "Doc follow-up needs a retry",
					open_url: "/",
				});
			} catch (error) {
				console.warn("Attention push delivery failed:", failureKind(error));
			}
		}
	}
}
