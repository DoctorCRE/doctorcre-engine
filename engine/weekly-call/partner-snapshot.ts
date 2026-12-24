import { sql, type Transaction } from "kysely";
import { criticalDateDisplayLabel } from "../../shared/calendar.ts";
import { PARTNERS } from "../../shared/directory.ts";
import type { PartnerSnapshot } from "../../shared/partner-snapshot.ts";
import { Refusal } from "../answer.ts";
import { warningKindLabel } from "../deals/date-warnings.ts";
import { normalizeBoardPhase } from "../deals/next-board.ts";
import { checkInWording } from "../home-steps.ts";
import type { DB } from "../next-database.d.ts";
import { readOldRecordNames } from "../old-record-names.ts";
import { centralDay, centralWeek, shiftDay } from "../opportunities/timing.ts";
import {
	isOpenOrdinaryUnlinkedCallStep,
	isOrdinaryStep,
} from "../ordinary-step.ts";
import { readRoster } from "./roster.ts";

type Deal = PartnerSnapshot["deals"][number];
type Event = NonNullable<Deal["latest_event"]>;

const centralMidnight = (day: string) =>
	sql`(${day}::date::timestamp at time zone 'America/Chicago')`;

// A deal's arrival counts as its first event, so a new deal is never quiet.
// Adding a deal saves its first stage in the same transaction, so that stage shares the deal's timestamp.
async function readLatestEvents(
	tx: Transaction<DB>,
	dealIds: string[],
	since: string,
	at: string,
) {
	const { rows } = await sql<{ deal_id: string; event: Event }>`
		with events as (
			select d.id as deal_id, 'opened' as kind, null as phase, d.created_at as at, d.id::text as source
			from deal d where d.id = any(${dealIds}::uuid[])
			union all
			select deal_id, 'phase', phase, happened_at, phase
			from (
				select c.deal_id, c.phase, c.happened_at,
					lag(c.phase) over (partition by c.deal_id order by c.happened_at) as prior,
					c.changed_at > d.created_at and c.changed_by_job is distinct from 'old_system' as set_after_arrival
				from deal_phase_change c join deal d on d.id = c.deal_id
				where c.deal_id = any(${dealIds}::uuid[])
			) move
			where phase <> prior or prior is null and set_after_arrival
			union all
			select s.deal_id, 'step', null, s.done_at, s.id::text
			from next_step s
			where s.deal_id = any(${dealIds}::uuid[]) and s.status = 'done' and ${isOrdinaryStep("s")}
			union all
			select f.deal_id, 'document', null, f.created_at, f.id::text
			from document f where f.deal_id = any(${dealIds}::uuid[])
			union all
			select ab.deal_id, a.kind, null, a.happened_at, a.id::text
			from activity_about ab join activity a on a.id = ab.activity_id
			where ab.deal_id = any(${dealIds}::uuid[])
				and (a.kind in ('email', 'meeting') or a.kind = 'call' and a.reached)
		)
		select distinct on (deal_id) deal_id, jsonb_strip_nulls(jsonb_build_object(
			'kind', kind, 'phase', phase, 'on', (at at time zone 'America/Chicago')::date)) as event
		from events
		where at >= ${centralMidnight(since)} and at <= ${at}::timestamptz
		order by deal_id, at desc, kind, source
	`.execute(tx);
	return new Map(rows.map(({ deal_id, event }) => [deal_id, event]));
}

async function readNextSteps(tx: Transaction<DB>, dealIds: string[]) {
	const { rows } = await sql<{
		deal_id: string;
		what: string;
		due_on: string | null;
	}>`
		select distinct on (s.deal_id) s.deal_id, s.what, s.due_on::text as due_on
		from next_step s
		where s.deal_id = any(${dealIds}::uuid[]) and ${isOpenOrdinaryUnlinkedCallStep("s")}
		order by s.deal_id, s.created_at desc, s.id desc
	`.execute(tx);
	const names = await readOldRecordNames(
		tx,
		rows.map(({ what }) => what),
	);
	return new Map(
		rows.map(({ deal_id, what, due_on }) => [
			deal_id,
			{ what: checkInWording(what, names), due_on },
		]),
	);
}

async function readCriticalDates(
	tx: Transaction<DB>,
	dealIds: string[],
	today: string,
	through: string,
): Promise<PartnerSnapshot["critical_dates"]> {
	const { rows } = await sql<{
		id: string;
		deal_id: string;
		deal_name: string;
		kind: string;
		due_on: string;
	}>`
		select cd.id, cd.deal_id, d.name as deal_name, cd.kind, cd.due_on::text as due_on
		from critical_date cd join deal d on d.id = cd.deal_id
		where cd.deal_id = any(${dealIds}::uuid[]) and cd.status = 'open'
			and cd.due_on between ${today}::date and ${through}::date
		order by cd.due_on, d.name, d.id, cd.id
	`.execute(tx);
	return rows.map(({ kind, ...date }) => ({
		...date,
		label: criticalDateDisplayLabel(warningKindLabel(kind)),
	}));
}

// An invoice moves its deal to closed-won, off the active roster, so invoiced fees are read there too.
async function readFees(
	tx: Transaction<DB>,
	dealIds: string[],
	today: string,
	through: string,
) {
	const { rows } = await sql<PartnerSnapshot["fees"][number]>`
		select p.id, p.deal_id, d.name as deal_name,
			case when i.invoiced_on is null then 'expected'
				when p.due_on < ${today}::date then 'overdue' else 'payment_due' end as status,
			p.amount::text as amount, p.due_on::text as due_on
		from commission_payment p
		join deal d on d.id = p.deal_id
		left join deal_invoice i on i.payment_id = p.id
		where p.deal_id = any(${dealIds}::uuid[]
				|| array(select deal_id from deal_state where cohort = 'closed_won'))
			and p.received_on is null and p.due_on <= ${through}::date
			and not (i.invoiced_on is null and p.due_on < ${today}::date)
		order by p.due_on, d.name, d.id, p.id
	`.execute(tx);
	return rows;
}

async function readUndatedInvoices(tx: Transaction<DB>, today: string) {
	const { rows } = await sql<
		NonNullable<PartnerSnapshot["unpaid_invoices"]>[number]
	>`
		select invoice.id, invoice.deal_id, d.name as deal_name, invoice.amount,
			greatest(0, ${today}::date - invoice.invoiced_on) as days_open
		from (
			select p.id, p.deal_id, p.amount::text as amount, i.invoiced_on
			from deal_invoice i join commission_payment p on p.id = i.payment_id
			where p.due_on is null and p.received_on is null
			union all
			select i.deal_id, i.deal_id, null, i.invoiced_on
			from deal_invoiced i
			where not exists (select from commission_payment p where p.deal_id = i.deal_id)
		) invoice join deal d on d.id = invoice.deal_id
		order by days_open desc, d.name, d.id, invoice.id
	`.execute(tx);
	return rows;
}

// The partners' live weekly brief, read from the shared deal records without a weekly call.
export async function readPartnerSnapshot(
	tx: Transaction<DB>,
	at: string,
	includeUnpaid: boolean,
): Promise<PartnerSnapshot | Refusal> {
	const {
		rows: [viewer],
	} = await sql<{
		id: string | null;
	}>`select knowledge_partner() as id`.execute(tx);
	if (!viewer?.id) return new Refusal(403, "AUTHORIZATION_REFUSED");
	const today = centralDay(at);
	const weekStart = shiftDay(today, -6);
	const through = shiftDay(today, 6);
	const roster = await readRoster(tx);
	const dealIds = roster.map(({ deal_id }) => deal_id);
	const [events, steps, critical_dates, fees, unpaidInvoices] =
		await Promise.all([
			readLatestEvents(tx, dealIds, shiftDay(today, -13), at),
			readNextSteps(tx, dealIds),
			readCriticalDates(tx, dealIds, today, through),
			readFees(tx, dealIds, today, through),
			includeUnpaid ? readUndatedInvoices(tx, today) : undefined,
		]);
	return {
		week_of: centralWeek(at),
		observed_at: at,
		deals: roster.map(({ deal_id, name, owner, phase }) => {
			const event = events.get(deal_id);
			return {
				deal_id,
				name,
				owner: PARTNERS.find((partner) => partner === owner) ?? null,
				phase: normalizeBoardPhase(phase),
				latest_event: event && event.on >= weekStart ? event : null,
				quiet: !event,
				next_step: steps.get(deal_id) ?? null,
			};
		}),
		critical_dates,
		fees,
		...(unpaidInvoices && { unpaid_invoices: unpaidInvoices }),
	};
}
