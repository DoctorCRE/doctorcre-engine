import { sql, type Transaction } from "kysely";
import type {
	OpportunityOrigin,
	OpportunityOutcome,
	OpportunityOutcomes,
} from "../../shared/opportunities.ts";
import type { DB } from "../next-database.d.ts";
import { partyMapUrl } from "../relationships/party-link.ts";

import { sharedConversation } from "./reviewed-activity.ts";
import { supportedTrialTiming } from "./week.ts";

type TrialOrigin = OpportunityOrigin & { touch_id: string | null };
type OutcomeRow = Omit<OpportunityOutcome, "origins"> & {
	origins: TrialOrigin[];
};

const chicago = (column: string) =>
	sql`(${sql.ref(column)} at time zone 'America/Chicago')::date`;

export async function readOpportunityOutcomes(
	tx: Transaction<DB>,
	from: string,
	through: string,
): Promise<OpportunityOutcomes> {
	const {
		rows: [report],
	} = await sql<{
		items: OutcomeRow[];
		trial: OpportunityOutcomes["trial"];
	}>`
		with delivered as materialized (
			select s.id, s.enrollment_id, s.sent_at, r.party_id, r.arm, r.timing,
				case when r.arm = 'Consultation' then 'consultation' else 'deliverable' end as group_name
			from lead_opportunity_review r join lead_outreach_send s on s.id = r.delivered_send_id
			where r.review_kind = 'trial' and s.status = 'sent' and s.sent_item_id is not null
				and ${chicago("s.sent_at")} = r.evidence_on
		), replies as materialized (
			select e.id, coalesce(c.promoted_party_id, e.party_id) as party_id, e.stopped_at, last_send.id as send_id
			from lead_sequence_enrollment e left join candidate c on c.id = e.candidate_id
			left join lateral (
				select s.id from lead_outreach_send s where s.enrollment_id = e.id
					and s.status = 'sent' and s.sent_at <= e.stopped_at
				order by s.sent_at desc, s.step_order desc limit 1
			) last_send on true
			where e.status = 'stopped_reply' and ${chicago("e.stopped_at")} between ${from}::date and ${through}::date
		), trial as (
			select group_name, count(*)::int as delivered,
				count(*) filter (where r.id is not null)::int as replies
			from delivered d left join replies r on r.send_id = d.id
			where ${chicago("d.sent_at")} between ${from}::date and ${through}::date
			group by group_name
		), events as (
			select r.id, 'response' as kind, ${chicago("r.stopped_at")} as "on", p.name, '/leads/' || p.id as href,
				0::numeric as cents, null::uuid as deal_id, r.send_id, p.id as party_id
			from replies r join party p on p.id = r.party_id
			union all
			select i.id, 'response', ${chicago("i.received_at")}, p.name, '/leads/' || p.id, 0, null, null, p.id
			from marketing_inquiry i join party p on p.id = i.party_id
			union all
			select r.activity_id, 'qualified', r.evidence_on, p.name, '/leads/' || p.id, 0, null, null, p.id
			from lead_opportunity_review r join party p on p.id = r.party_id
			join activity_about link on link.activity_id = r.qualification_activity_id and link.party_id = r.party_id
			join activity a on a.id = link.activity_id and r.evidence_on = ${chicago("a.happened_at")}
			where r.review_kind = 'qualification' and (${sharedConversation})
			union all
			select d.id, 'signed', min(${chicago("doc.created_at")}), d.name, '/deals?deal=' || d.id, 0, d.id, null, null
			from document doc join deal d on d.id = doc.deal_id
			where doc.kind = 'signed_representation_agreement' group by d.id
			union all
			select d.id, state.outcome, ended."on", d.name, '/deals?deal=' || d.id, 0, d.id, null, null
			from deal_state state join deal d on d.id = state.deal_id
			cross join lateral (
				select ${chicago("change.happened_at")} as "on" from deal_phase_change change
				where change.deal_id = d.id and change.phase = case when state.outcome = 'won' then 'closed' else 'dead' end
				order by change.happened_at desc limit 1
			) ended
			where state.outcome in ('won', 'lost')
			union all
			select p.id, 'collected', p.received_on, d.name, '/deals?deal=' || d.id, p.amount * 100, d.id, null, null
			from commission_payment p join deal d on p.deal_id = d.id
			where p.received_on is not null
		), period as materialized (
			select * from events where "on" between ${from}::date and ${through}::date
		), deal_endpoints as (
			select distinct deal_id from period where deal_id is not null
		), introductions as materialized (
			select i.id, i.deal_id, i.introduced_party_id, i.introduced_on as "on", p.name
			from introduction i join deal_endpoints d on d.deal_id = i.deal_id
			join party p on p.id = i.vendor_id
			where i.confirmed and i.made_by = 'vendor' and i.introduced_on is not null
		), deal_touches as materialized (
			select distinct on (link.deal_id, s.enrollment_id)
				link.deal_id, s.id, s.party_id, s.sent_at, s.arm, s.timing
			from deal_endpoints d join deal_party link on link.deal_id = d.deal_id
			join delivered s on s.party_id = link.party_id
			join deal target on target.id = link.deal_id
			where link.role in ('lead', 'client', 'client_contact') and s.sent_at <= target.created_at
			order by link.deal_id, s.enrollment_id, s.sent_at, s.id
		), introduction_origins as (
			select i.deal_id, i.id::text, i."on", 'Introduction' as label,
				${partyMapUrl(sql.ref("v.vendor_id"))} as href, t.arm as offer, t.timing,
				case when t.id is not null then 'email' end as channel, i.name as introducer, t.id as touch_id
			from introductions i join introduction v on v.id = i.id
			left join lateral (
				select t.* from deal_touches t where t.deal_id = i.deal_id and t.party_id = i.introduced_party_id
					and ${chicago("t.sent_at")} >= i."on" order by t.sent_at, t.id limit 1
			) t on true
		), origin_rows as (
			select deal_id, id, "on", label, href, offer, timing, channel, introducer, touch_id from introduction_origins
			union all
			select link.deal_id, attr.post_id::text, ${chicago("post.published_at")}, 'Marketing post',
				'/marketing?post=' || attr.post_id, null, null, post.platform, null, null
			from deal_endpoints d join deal_party link on link.deal_id = d.deal_id
			join marketing_attribution attr on attr.party_id = link.party_id
			join post on post.id = attr.post_id
			where link.role in ('lead', 'client', 'client_contact') and post.published_at is not null
			union all
			select t.deal_id, t.id::text, ${chicago("t.sent_at")},
				'Delivered outreach', '/leads/' || t.party_id, t.arm, t.timing, 'email', null, t.id
			from deal_touches t
			where not exists (
				select from introduction_origins i where i.deal_id = t.deal_id and i.touch_id = t.id
			)
		)
		select coalesce((
			select jsonb_agg(jsonb_build_object(
				'id', e.id, 'kind', e.kind, 'on', e."on", 'name', e.name, 'href', e.href, 'cents', e.cents, 'deal_id', e.deal_id,
				'origins', coalesce((
					select jsonb_agg(to_jsonb(o) - 'deal_id' order by o."on", o.id)
					from (select distinct * from origin_rows o where o.deal_id = e.deal_id and o."on" <= e."on") o
				), case when reply.id is not null then jsonb_build_array(jsonb_build_object(
					'id', reply.id, 'on', ${chicago("reply.sent_at")}, 'label', 'Delivered outreach',
					'href', e.href, 'offer', reply.arm, 'timing', reply.timing, 'channel', 'email', 'introducer', null, 'touch_id', reply.id
				)) else '[]' end),
				'recorded_sources', coalesce((
					select jsonb_agg(to_jsonb(source) order by source.label, source.detail nulls first)
					from (
						select distinct h.label, p.how_found_detail as detail
						from (
							select link.party_id from deal_party link
							where link.deal_id = e.deal_id and link.role in ('lead', 'client', 'client_contact')
							union all
							select e.party_id where e.deal_id is null
						) parties
						join party p on p.id = parties.party_id
						join how_found h on h.slug = p.how_found
						where p.how_found <> 'not_recorded'
					) source
				), '[]')
			) order by e."on" desc, e.kind, e.id)
			from period e left join delivered reply on reply.id = e.send_id
		), '[]') as items, jsonb_build_object(
			'deliverable', coalesce((select to_jsonb(t) - 'group_name' from trial t where group_name = 'deliverable'), '{"delivered":0,"replies":0}'),
			'consultation', coalesce((select to_jsonb(t) - 'group_name' from trial t where group_name = 'consultation'), '{"delivered":0,"replies":0}'),
			'unknown_replies', (select count(*) from period where kind = 'response') - (select coalesce(sum(replies), 0) from trial)
		) as trial
	`.execute(tx);
	if (!report) throw new Error("Missing opportunity outcomes");
	const timingClaims = new Set(
		report.items.flatMap(({ origins }) =>
			origins.flatMap(({ touch_id, timing }) =>
				touch_id && (timing === "confirmed" || timing === "possible")
					? [touch_id]
					: [],
			),
		),
	);
	const supported = timingClaims.size
		? await supportedTrialTiming(tx, [...timingClaims])
		: new Set<string>();
	const items = report.items.map(({ origins, ...item }) => ({
		...item,
		origins: origins.map(({ touch_id, ...origin }) =>
			touch_id && timingClaims.has(touch_id) && !supported.has(touch_id)
				? { ...origin, timing: "unknown" as const }
				: origin,
		),
	}));
	const counts: OpportunityOutcomes["counts"] = {
		response: 0,
		qualified: 0,
		signed: 0,
		won: 0,
		lost: 0,
		collected: 0,
	};
	let received_cents = 0;
	for (const item of items) {
		counts[item.kind] += 1;
		received_cents += item.cents;
	}
	return { from, through, counts, received_cents, items, trial: report.trial };
}

type LessonCase = {
	item: OpportunityOutcome;
	origin: OpportunityOrigin;
	trial: OpportunityOutcomes["trial"];
	deal_id: string;
};

export async function opportunityLessonCase(
	tx: Transaction<DB>,
	dealId: string,
	from: string,
	through: string,
): Promise<LessonCase | null> {
	const results = await readOpportunityOutcomes(tx, from, through);
	const item = results.items.find(
		(candidate) =>
			candidate.kind === "won" &&
			candidate.id === dealId &&
			candidate.origins.length === 1,
	);
	const origin = item?.origins[0];
	return item && origin
		? { item, origin, trial: results.trial, deal_id: dealId }
		: null;
}
