import { sql, type Transaction } from "kysely";
import type { DB } from "../next-database.d.ts";
import { ACTING_USER } from "../next-save.ts";

export async function emailConfirmsRecordedEvent(
	db: Transaction<DB>,
	{
		activity_id,
		deal_id,
		what,
	}: { activity_id: string; deal_id: string; what: string },
) {
	const event = /^confirm the (tour|meeting|lease commencement date)[.]?$/i
		.exec(what.trim())?.[1]
		?.toLowerCase();
	if (!event) return false;
	const { rows } = await sql<{
		body: string;
		iso_day: string;
		month_day: string;
		same_year: boolean;
	}>`
		with client_mail as (
			select coalesce(e.authored, e.body) as body,
				(a.happened_at at time zone 'America/Chicago')::date as sent_on
			from email e join activity a on a.id = e.activity_id
			join email_mailbox m on m.activity_id = e.activity_id and m.user_id = ${ACTING_USER}
			join party_email sender on sender.address = e.sender
			where e.activity_id = ${activity_id}
				and not exists (select from party_email other where other.address = e.sender
					and other.party_id <> sender.party_id)
				and not exists (select from app_user where id = sender.party_id)
				and exists (select from deal_party dp where dp.deal_id = ${deal_id}
					and dp.party_id = sender.party_id and dp.role in ('client', 'client_contact'))
				and (select array_agg(ab.deal_id) from activity_about ab
					where ab.activity_id = e.activity_id and ab.deal_id is not null) = array[${deal_id}::uuid]
		), event_days as (
			select planned_on as day from tour_plan
			where ${event} = 'tour' and deal_id = ${deal_id} and cancelled_at is null
			union all
			select (a.happened_at at time zone 'America/Chicago')::date
			from activity_about ab join activity a on a.id = ab.activity_id
			where ${event} = 'meeting' and ab.deal_id = ${deal_id} and a.kind = 'meeting'
			union all
			select due_on from critical_date
			where ${event} = 'lease commencement date' and deal_id = ${deal_id}
				and kind = 'lease_commencement' and status in ('open', 'done')
		)
		select body, day::text as iso_day, to_char(day, 'FMMonth FMDD') as month_day,
			extract(year from sent_on) = extract(year from day) as same_year
		from client_mail join event_days on day >= sent_on
	`.execute(db);

	// Match the authored message as a whole. A quoted or conditional fragment cannot settle a decision.
	return (
		rows.filter(({ body, iso_day, month_day, same_year }) => {
			const text = body.trim().toLowerCase().replace(/[.!]$/, "");
			const dates = [iso_day, `${month_day}, ${iso_day.slice(0, 4)}`].map(
				(day) => day.toLowerCase(),
			);
			if (same_year) dates.push(month_day.toLowerCase());
			return dates.some((date) =>
				[
					`i confirm the ${event} on ${date}`,
					`the ${event} is confirmed for ${date}`,
					`the ${event} on ${date} is confirmed`,
					`${date} works for the ${event}`,
				].includes(text),
			);
		}).length === 1
	);
}
