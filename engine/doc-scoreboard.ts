import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	DOC_SCOREBOARD_DAYS,
	DOC_SCOREBOARD_PARTNERS,
	DOC_SCOREBOARD_SCHEMA,
	type DocScoreboard,
	type DocScoreboardPartner,
	parseDocScoreboard,
} from "../shared/doc-scoreboard.ts";
import { nextTransaction, setNextReadViewer } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";

type Metrics = Omit<DocScoreboardPartner, "partner">;

const docScoreboard = z.custom<DocScoreboard>(
	(value) => parseDocScoreboard(value) !== null,
);

async function readPartnerMetrics(
	db: Transaction<DB>,
	id: string,
	asOf: string,
) {
	const {
		rows: [metrics],
	} = await sql<Metrics>`
		with clock as (
			select ${asOf}::timestamptz as ends,
				((${asOf}::timestamptz at time zone 'America/Chicago') - make_interval(days => ${DOC_SCOREBOARD_DAYS}))
					at time zone 'America/Chicago' as starts
		), drafts as (
			select d.id, d.status, d.created_at, d.decided_at,
				d.sent_at between starts and ends as sent,
				coalesce(
					case when d.status = 'dismissed' then d.decided_at end,
					m.changed_at
				) between starts and ends as dropped
			from reply_draft d cross join clock
			left join home_mark m on m.reply_draft_id = d.id and m.user_id = d.owner_user_id
				and m.disposition = 'dropped'
			where d.owner_user_id = ${id}::uuid and (
				d.status = 'pending' or d.created_at between starts and ends
				or d.sent_at between starts and ends or d.decided_at between starts and ends
				or m.changed_at between starts and ends
			)
		), sent_drafts as (
			select exists (
				select from change c
				where c.table_name = 'reply_draft' and c.record = jsonb_build_object('id', d.id)
					and c.changed_by_user_id = ${id}::uuid and c.action = 'update'
					and c.new_value ?| array['subject', 'body']
			) as edited
			from drafts d where d.sent
		), suggestions as (
			select p.status, p.kind, p.created_at, p.decided_at
			from proposal p cross join clock
			where (p.decided_by_user_id = ${id}::uuid or p.status = 'pending' and p.ball_user_id = ${id}::uuid)
				and p.status in ('pending', 'accepted', 'dismissed')
				and (p.created_at between starts and ends or p.decided_at between starts and ends)
		), decision_counts as (
			select kind, count(*) filter (where status = 'accepted') as accepted, count(*) as decided
			from suggestions cross join clock where decided_at between starts and ends group by kind
		), shown as (
			select created_at, decided_at from drafts
			union all
			select created_at, decided_at from suggestions
		), weekly_work as (
			select w.id, w.state, w.why_now from doc_work w cross join clock
			where w.owner_user_id = ${id}::uuid and w.finished_at between starts and ends
		), auto_actions as (
			select exists (
				select from doc_preference_signal s
				where s.user_id = h.owner_user_id and s.source_action_id = 'undo_mail_link/' || h.change_id
					and s.signal = 'undo_mail_link' and s.observed_at <= ends
			) as undone
			from doc_handled_mail h join change c on c.id = h.change_id cross join clock
			where h.owner_user_id = ${id}::uuid and c.changed_at between starts and ends
			union all
			select h.undone_at <= ends from doc_handled_playbook_step h cross join clock
			where h.owner_user_id = ${id}::uuid and h.handled_at between starts and ends
			union all
			select h.undone_at <= ends from doc_handled_deal_fact h cross join clock
			where h.owner_user_id = ${id}::uuid and h.handled_at between starts and ends
			union all
			select h.undone_at <= ends from doc_handled_deal_contact h cross join clock
			where h.owner_user_id = ${id}::uuid and h.handled_at between starts and ends
		), rejections as (
			select case when exists (
				select from doc_preference_signal s
				where s.user_id = ${id}::uuid and s.signal = 'drop_reply_too_short'
					and starts_with(s.source_action_id, 'drop_reply/' || d.id || '/')
					and s.observed_at between starts and ends
			) then 'draft_too_short' else 'draft_dropped' end as reason
			from drafts d cross join clock where d.dropped
			union all
			select 'suggestion_dismissed' from suggestions cross join clock
			where status = 'dismissed' and decided_at between starts and ends
			union all
			select w.reject_reason from doc_work w cross join clock
			where w.owner_user_id = ${id}::uuid and w.state = 'rejected' and w.decided_at between starts and ends
		), top_rejections as (
			select reason, count(*) as count from rejections group by reason order by count desc, reason limit 3
		)
		select
			(select jsonb_build_object(
				'sent_unchanged', count(*) filter (where not edited),
				'sent_edited', count(*) filter (where edited),
				'dropped', (select count(*) from drafts where dropped),
				'waiting', (select count(*) from drafts where status = 'pending')
			) from sent_drafts) as drafts,
			(select jsonb_build_object(
				'accepted', coalesce(sum(accepted), 0), 'decided', coalesce(sum(decided), 0),
				'by_kind', coalesce(jsonb_agg(to_jsonb(d) order by kind), '[]')
			) from decision_counts d) as suggestions,
			(select jsonb_build_object(
				'decided_within_two_workdays', count(*) filter (
					where decided_at between created_at and ends and (
						select count(*) from generate_series(1,
							(decided_at at time zone 'America/Chicago')::date - (created_at at time zone 'America/Chicago')::date
						) as days(n)
						where extract(isodow from (created_at at time zone 'America/Chicago')::date + n) <= 5
					) <= 2
				),
				'total_shown', count(*)
			) from shown cross join clock where created_at between starts and ends) as timeliness,
			(select jsonb_build_object(
				'approved', count(*) filter (where state = 'approved'),
				'total', count(*),
				'produced_item', count(*) filter (where why_now = 'outreach_followup_drafted'
					or exists (select from reply_draft d where d.doc_work_id = w.id)
					or exists (select from proposal p where p.doc_work_id = w.id)),
				'failed', count(*) filter (where state = 'failed')
			) from weekly_work w) as background_runs,
			(select jsonb_build_object('total', count(*), 'undone', count(*) filter (where undone))
				from auto_actions) as handled_automatically,
			(select coalesce(jsonb_agg(to_jsonb(r) order by count desc, reason), '[]')
				from top_rejections r) as rejection_reasons
	`.execute(db);
	if (!metrics) throw new Error("Doc scoreboard aggregates missing");
	return metrics;
}

export function readDocScoreboard(connectionString: string, callerId: string) {
	const generated_at = new Date().toISOString();
	return nextTransaction(
		connectionString,
		"job",
		async (db): Promise<DocScoreboard | null> => {
			const users = await db
				.selectFrom("app_user")
				.select(["id", "slug"])
				.where("is_account_partner", "=", true)
				.where((where) =>
					where.or([
						where("id", "=", callerId),
						where("slug", "in", DOC_SCOREBOARD_PARTNERS),
					]),
				)
				.limit(DOC_SCOREBOARD_PARTNERS.length + 1)
				.execute();
			if (!users.some(({ id }) => id === callerId)) return null;

			const partners: DocScoreboardPartner[] = [];
			// Private work and signals are visible to one owner per statement under Engine RLS.
			for (const partner of DOC_SCOREBOARD_PARTNERS) {
				const user = users.find(({ slug }) => slug === partner);
				if (!user) continue;
				await setNextReadViewer(db, user.id);
				partners.push({
					partner,
					...(await readPartnerMetrics(db, user.id, generated_at)),
				});
			}
			return docScoreboard.parse({
				schema: DOC_SCOREBOARD_SCHEMA,
				window_days: DOC_SCOREBOARD_DAYS,
				generated_at,
				partners,
			});
		},
	);
}
