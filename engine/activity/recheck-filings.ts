import { sql, type Transaction } from "kysely";
import type { DB } from "../next-database.d.ts";
import { ACTING_USER } from "../next-save.ts";
import {
	decideAutomaticFiling,
	filingDeals,
	filingReviewEvidence,
	hasFiledFacts,
} from "./filing-evidence.ts";
import { linkActivity, lockEmail } from "./next-record.ts";

type Request = { idempotency_key: string; after?: string | undefined };
type Candidate = {
	id: string;
	activity_id: string;
	message: string;
	partner: string;
};

async function releasedRequests(
	tx: Transaction<DB>,
	partner: string,
	ids: string[],
) {
	// Partner asks and release assignments are invisible to the capture job.
	await sql`select set_config('engine.user_id', ${partner}, true), set_config('engine.job', '', true)`.execute(
		tx,
	);
	const { rows } = await sql<{
		id: string;
		activity_id: string;
		deal_id: string | null;
		imported: boolean;
	}>`
		select p.id, p.activity_id, p.deal_id, a.changed_by_job = 'agent' as imported
		from proposal p join activity a on a.id = p.activity_id
		join email_mailbox m on m.activity_id = p.activity_id and m.user_id = ${ACTING_USER}
		where p.id = any(${ids}::uuid[]) and p.status = 'pending'
		and p.proposed_by_job = 'mail_capture' and p.changed_by_job = 'mail_capture'
		and p.changed_for_user_id = m.user_id and p.ball_user_id = m.user_id and p.routing_revision = 0
		and a.changed_for_user_id = m.user_id
		and (a.changed_by_job = 'mail_capture' or (a.changed_by_job = 'agent' and m.changed_by_job = 'old_system'
			and p.kind = 'file_to_deal' and m.changed_at <= p.created_at))
		and (p.kind = 'file_to_deal' or (p.kind = 'possible_new_deal' and p.filing_scope = 'deal' and p.evidence = ${filingReviewEvidence}))
		and not exists (select from activity_about aa where aa.activity_id = p.activity_id and aa.deal_id is not null)
		and not ${hasFiledFacts(sql.ref("p.activity_id"))}
		and not exists (select from proposal other where other.activity_id = p.activity_id and other.id <> p.id
			and other.kind in ('file_to_deal', 'possible_new_deal'))
		and not exists (select from partner_ask ask where ask.proposal_id = p.id and ask.resolved_at is null)
		and not exists (select from home_mark h where h.user_id = m.user_id and h.proposal_id = p.id
			and (h.waiting_on_party_id is not null or h.snoozed_until > now()))
		and not exists (select from attention_release_assignment r where r.recipient_id = m.user_id
			and r.source_kind = 'proposal' and r.source_id = p.id and r.release_at > now())
		order by p.id`.execute(tx);
	await sql`select set_config('engine.user_id', ${partner}, true), set_config('engine.job', 'mail_capture', true)`.execute(
		tx,
	);
	return rows;
}

export async function recheckFilings(tx: Transaction<DB>, { after }: Request) {
	const { rows } = await sql<Candidate>`
		select p.id, p.activity_id, coalesce(e.message_id, e.activity_id::text) as message, u.id as partner
		from proposal p join email e on e.activity_id = p.activity_id
		join app_user u on u.id = p.changed_for_user_id and u.is_account_partner
		where u.id = ${ACTING_USER} and p.proposed_by_job = 'mail_capture' and p.status = 'pending'
		and p.kind in ('file_to_deal', 'possible_new_deal')
		and (${after ?? null}::uuid is null or p.id > ${after ?? null}::uuid)
		order by p.id limit 51`.execute(tx);
	const page = rows.slice(0, 50);
	const partner = page[0]?.partner;
	if (!partner) return { examined: 0, filed: 0, next: null };
	for (const key of [...new Set(page.map((p) => p.message))].sort())
		await lockEmail(tx, key);
	const { rows: locked } = await sql<Omit<Candidate, "partner">>`
		select p.id, p.activity_id, coalesce(e.message_id, e.activity_id::text) as message from proposal p
		join email e on e.activity_id = p.activity_id where p.activity_id = any(${page.map((p) => p.activity_id)}::uuid[])
		and p.kind in ('file_to_deal', 'possible_new_deal') order by p.id for update of p`.execute(
		tx,
	);
	const ids = page
		.filter((p) =>
			locked.some(
				(row) =>
					row.id === p.id &&
					row.activity_id === p.activity_id &&
					row.message === p.message,
			),
		)
		.map((p) => p.id);
	const released = await releasedRequests(tx, partner, ids);
	const deals = released.length ? await filingDeals(tx) : [];
	let filed = 0;
	for (const p of released) {
		const decision = await decideAutomaticFiling(tx, p.activity_id, p.deal_id, {
			request: p.id,
			imported: p.imported,
			deals,
		});
		if (decision.outcome !== "file") continue;
		await linkActivity(
			tx,
			p.activity_id,
			[{ deal_id: decision.dealId }],
			decision.reason,
		);
		filed++;
	}
	return {
		examined: page.length,
		filed,
		next: rows.length > 50 ? (page.at(-1)?.id ?? null) : null,
	};
}
