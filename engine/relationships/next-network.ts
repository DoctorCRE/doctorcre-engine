import { sql, type Transaction } from "kysely";
import type { RelationshipEdge } from "../../shared/relationships.ts";
import { heldParties } from "../contact-holds.ts";
import { selectNextDeals } from "../deals/next-board.ts";
import type { DB } from "../next-database.d.ts";
import { MAX_EDGES, type Snapshot } from "./network.ts";
import { relationshipOutcomes } from "./next-network-outcomes.ts";
import { activeDates, warmEvidence } from "./next-network-paths.ts";

// The app rejects names consisting only of characters removed by String.trim().
const nameWhitespace =
	"\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
const automatedMailbox =
	"^(noreply|no-reply|donotreply|mailer-daemon|postmaster|notifications)([+][^@]+)?@";

export const readNextNetwork = (db: Transaction<DB>) => readNetwork(db, "all");

export const readSharedNextNetwork = (db: Transaction<DB>) =>
	readNetwork(db, "shared");

async function readNetwork(
	db: Transaction<DB>,
	contactScope: "all" | "shared",
) {
	const deals = db
		.selectFrom(selectNextDeals(db).as("board"))
		.select([
			"id",
			"name",
			"owner",
			"phase",
			"outcome",
			"market",
			"client_id",
			"closed_on",
		]);
	const network = sql<Snapshot>`
		(with parties as (
			select * from party where btrim(name, ${nameWhitespace}) <> ''
				and id not in (
					select party_id from party_email group by party_id
					having bool_and(address ~* ${automatedMailbox})
				)
		), deals as (
			select * from (${deals}) d where btrim(d.name, ${nameWhitespace}) <> ''
		), holds as (${heldParties}), introductions as (
			select i.*, coalesce(i.introduced_on::timestamptz, i.created_at) as happened_at,
				nullif(nullif(i.introduced_by_user_id, i.introduced_party_id), i.vendor_id) as via
			from introduction i join parties v on v.id = i.vendor_id
			join parties p on p.id = i.introduced_party_id where i.confirmed
		), credits (party_id, deal_id, kind, happened_at, summary, detail) as (
			select i.vendor_id, i.deal_id, 'referred', i.happened_at, 'referred',
				i.happened_at::date::text
			from introductions i join deals d on d.id = i.deal_id where i.made_by = 'vendor'
			union all
			select referrer.id, dp.deal_id, 'referred',
				coalesce(d.closed_on::timestamptz, dp.created_at), 'referred',
				coalesce(d.closed_on::text, dp.created_at::date::text)
			from deal_party dp join deals d on d.id = dp.deal_id
			join parties client_party on client_party.id = dp.party_id
			join parties referrer on referrer.id = client_party.referred_by_party_id
			where dp.role = 'client'
			union all
			select p.party_id, p.deal_id,
				case when p.role = 'client' then 'client_deal'
					when r.slug = 'vendor' or r.category_of = 'vendor' then 'worked'
					else 'works_with' end,
				case when d.outcome = 'won' and p.role <> 'client' then d.closed_on::timestamptz end,
				case when p.role = 'client' then d.phase else r.label end,
				case when p.role <> 'client' then concat(r.label, ' (recorded ', p.created_at::date, ')') end
			from deal_party p join role r on r.slug = p.role join deals d on d.id = p.deal_id
			join parties party on party.id = p.party_id
		), deal_edges as (
			select party_id, deal_id, kind, min(happened_at) as happened_at,
				string_agg(distinct summary, ', ' order by summary) as summary,
				string_agg(distinct detail, chr(10) order by detail) as detail
			from credits group by party_id, deal_id, kind
		), team_members as (
			select p.deal_id, p.party_id, min(p.created_at) as joined_at,
				string_agg(r.label, ', ' order by r.label) as roles
			from deal_party p join parties party on party.id = p.party_id
			join role r on r.slug = p.role
			group by p.deal_id, p.party_id
		), vendor_types as (
			select distinct on (cr.party_id) cr.party_id, r.label
			from party_role cr join role r on r.slug = cr.role
			where r.category_of = 'vendor' order by cr.party_id, r.slug
		), active_companies as (
			select distinct on (pc.person_id) pc.person_id, company.name
			from party_company pc join parties company on company.id = pc.company_id
			where (pc.started_on is null or pc.started_on <= current_date)
				and (pc.ended_on is null or pc.ended_on > current_date)
			order by pc.person_id, pc.started_on desc nulls last, company.id
		), copied_refs as (
			select distinct on (party_id) party_id, ref
			from (
				select o.party_id, left(o.value, 2) as prefix, min(o.value) as ref
				from outside_id o
				where o.source = 'old_system_ref' and o.party_id is not null
					and left(o.value, 2) in ('V-', 'C-', 'L-', 'P-')
				group by o.party_id, left(o.value, 2) having count(*) = 1
			) refs
			order by party_id, array_position(array['V-', 'C-', 'L-', 'P-'], prefix)
		), copied_notes as (
			select distinct on (o.party_id) o.party_id, a.summary
			from outside_id o
			join party_role r on r.party_id = o.party_id and r.role in ('client', 'lead')
			join activity a on a.id = md5('old_system:' || r.role || ':' || o.value || ':notes')::uuid
			join activity_about ab on ab.activity_id = a.id and ab.party_id = o.party_id
			where o.source = 'old_system' and a.kind = 'note'
			order by o.party_id, r.role, a.happened_at desc, a.id
		), edges (id, "from", "to", via, kind, "when", summary, detail) as (
			select 'link:' || l.id, 'party:' || l.party_id, 'party:' || l.other_party_id, null,
				l.kind, coalesce(l.started_on::timestamptz, l.created_at), left(coalesce(l.note, ''), 180), l.note
			from party_link l join parties f on f.id = l.party_id join parties t on t.id = l.other_party_id
			where ${activeDates}
			union all
			select 'introduction:' || i.id,
				'party:' || case when i.made_by = 'vendor' then i.vendor_id else i.introduced_party_id end,
				'party:' || case when i.made_by = 'vendor' then i.introduced_party_id else i.vendor_id end,
				'party:' || i.via, 'introduced', i.happened_at, left(i.note, 180), i.note
			from introductions i
			where i.via is null or exists (select from parties p where p.id = i.via)
			union all
			select 'deal-credit:' || e.party_id || ':' || e.deal_id || ':' || e.kind,
				'party:' || e.party_id, 'deal:' || e.deal_id, null, e.kind, e.happened_at, e.summary, e.detail
			from deal_edges e
			union all
			select 'team:' || a.party_id || ':' || b.party_id,
				'party:' || a.party_id, 'party:' || b.party_id, null, 'works_with',
				max(coalesce(d.closed_on::timestamptz, greatest(a.joined_at, b.joined_at))),
				left(string_agg(d.name, ', ' order by d.name, d.id), 180),
				string_agg(concat(d.name, ' (', a.roles, ' & ', b.roles, ')'), chr(10) order by d.name, d.id)
			from team_members a join team_members b on a.deal_id = b.deal_id and a.party_id < b.party_id
			join deals d on d.id = a.deal_id
			group by a.party_id, b.party_id
		), nodes as (
			select jsonb_build_object(
				'id', 'party:' || p.id, 'record_id', p.id, 'name', p.name,
				'city', p.city,
				'company_name', company.name,
				'kind', case when v.party_id is not null then 'vendor'
					when cr.party_id is not null then 'client'
					when l.party_id is not null then 'lead' else 'contact' end,
				'also_client', v.party_id is not null and c.party_id is not null,
				'ref', refs.ref,
				'territory', coalesce((select t.name from party_territory pt join territory t on t.id = pt.territory_id
					where pt.party_id = p.id and (pt.started_on is null or pt.started_on <= current_date)
						and (pt.ended_on is null or pt.ended_on > current_date)
					order by exists (select from outside_id o where o.source = 'old_system' and o.party_id = p.id
						and t.id = md5('old_system:vendor_territory:' || o.value)::uuid) desc, t.name limit 1), p.city),
				'verticals', coalesce(
					(select array_agg(vertical order by vertical) from vendor_vertical where party_id = p.id),
					array_remove(array[coalesce(cv.vertical, l.segment)], null)),
				'owner', owner.slug, 'summary', coalesce(v.offers, notes.summary),
				'contact_state', case when h.party_id is null then 'active'
					when held.until_date is null then 'do_not_contact' else 'paused' end,
				'contact_state_until', held.until_date,
				'restricted', v.disposition is not distinct from 'avoid',
				'vendor_type', vendor_type.label) as item
			from parties p
			left join active_companies company on company.person_id = p.id
			left join copied_refs refs on refs.party_id = p.id
			left join copied_notes notes on notes.party_id = p.id
			left join party_role v on v.party_id = p.id and v.role = 'vendor'
			left join vendor_types vendor_type on vendor_type.party_id = v.party_id
			left join party_role cr on cr.party_id = p.id and cr.role = 'client'
			left join client c on c.party_id = cr.party_id
			left join client_vertical cv on cv.party_id = p.id
			left join party_role l on l.party_id = p.id and l.role = 'lead'
			left join app_user owner on owner.id = coalesce(v.owner_user_id, c.owner_user_id, l.owner_user_id)
			left join holds h on h.party_id = p.id
			left join lateral (
				select case when bool_and(until_date is not null) then max(until_date) end as until_date
				from active_do_not_contact dnc where dnc.party_id = h.party_id or dnc.party_id in (
					select company_id from party_company where person_id = h.party_id and ${activeDates})
			) held on h.party_id is not null
			where v.party_id is not null or cr.party_id is not null or l.party_id is not null
				or ('party:' || p.id) in (select unnest(array["from", "to", via]) from edges)
			union all
			select jsonb_build_object(
				'id', 'deal:' || d.id, 'record_id', d.id, 'name', d.name, 'kind', 'deal',
				'territory', d.market, 'verticals', array_remove(array[cv.vertical], null),
				'owner', d.owner, 'summary', d.phase, 'outcome', d.outcome, 'contact_state', 'active')
			from deals d left join client_vertical cv on cv.party_id = d.client_id
		)
		select jsonb_build_object(
			'nodes', coalesce((select jsonb_agg(item order by item->>'name', item->>'id') from nodes), '[]'),
			'edges', coalesce((select jsonb_agg(to_jsonb(e) order by e.id) from edges e), '[]'),
			'relationship_outcomes', ${relationshipOutcomes},
			'warm_facts', coalesce((select jsonb_object_agg('party:' || p.id, ${warmEvidence(sql.ref("p.id"), sql.ref("v.disposition"), contactScope)})
				from parties p left join party_role v on v.party_id = p.id and v.role = 'vendor'
				where exists (select from party_link l where l.kind = 'can_introduce'
					and ${activeDates} and p.id in (l.party_id, l.other_party_id))), '{}'),
			'referrals', coalesce((select jsonb_agg(to_jsonb(t) order by t.node_id) from (
				select 'party:' || r.party_id as node_id, count(*) as deals,
					count(*) filter (where d.outcome = 'won') as won,
					count(*) filter (where d.outcome = 'lost') as lost
				from deal_edges r join deals d on d.id = r.deal_id
				where r.kind = 'referred' group by r.party_id
			) t), '[]')))
	`;
	const { snapshot } = await db
		.selectNoFrom(network.as("snapshot"))
		.executeTakeFirstOrThrow();
	if (snapshot.edges.length <= MAX_EDGES) return snapshot;

	const { base = [], team = [] } = Object.groupBy(snapshot.edges, (edge) =>
		edge.id.startsWith("team:") ? "team" : "base",
	);
	const clients = new Set(
		base.filter((edge) => edge.kind === "client_deal").map((edge) => edge.from),
	);
	const involvesClient = (edge: RelationshipEdge) =>
		Number(clients.has(edge.from) || clients.has(edge.to));
	team.sort(
		(a, b) =>
			involvesClient(b) - involvesClient(a) ||
			(b.when ?? "").localeCompare(a.when ?? "") ||
			a.id.localeCompare(b.id),
	);
	const remaining = Math.max(0, MAX_EDGES - base.length);
	return { ...snapshot, edges: base.concat(team.slice(0, remaining)) };
}
