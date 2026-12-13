import { type Expression, sql } from "kysely";
import type { HomeDisplayDeal } from "../shared/home.ts";

type Evidence = {
	explicit?: Expression<string | null>;
	building?: Expression<string | null>;
	source?: Expression<string | null>;
	party?: Expression<string | null>;
};

const none = sql<string | null>`null::uuid`;

const dealCandidate = (rank: number, deals: Expression<unknown>) => sql`
	select ${sql.lit(rank)} as rank, d.id, d.name::text,
		coalesce(state.cohort = 'open' and not state.parked, false) as active
	from deal d left join deal_state state on state.deal_id = d.id
	where d.id in (${deals})`;

// A partner took the source off a deal, so the party's other work must not stand in for it.
const sourceUnlinked = (
	source: Expression<string | null>,
) => sql<boolean>`exists (
	select from change removed
	where ${source} is not null and removed.table_name = 'activity_about' and removed.action = 'delete'
		and removed.changed_by_user_id is not null
		and removed.old_value->>'activity_id' = ${source}::text and removed.old_value->>'deal_id' is not null)`;

// The strongest evidence decides alone: an explicit deal, then the building's only open deal, then the exact
// source's filing, then the party's only open client deal. Any doubt at that rank (several deals, a removed
// link, parked or ended work) shows no deal instead of falling through to a weaker guess.
export function homeDisplayDeal({
	explicit = none,
	building = none,
	source = none,
	party = none,
}: Evidence) {
	return sql<HomeDisplayDeal | null>`(
		select case when count(*) = 1 and bool_and(candidate.active)
				and (candidate.rank < 4 or not ${sourceUnlinked(source)})
			then jsonb_build_object('id', (array_agg(candidate.id))[1], 'name', (array_agg(candidate.name))[1]) end
		from (
			${dealCandidate(1, sql`select ${explicit}`)}
			union all
			${dealCandidate(
				2,
				sql`select dp.deal_id from deal_property dp
					join deal_state state on state.deal_id = dp.deal_id and state.cohort = 'open'
					where dp.property_id = ${building}`,
			)}
			union all
			${dealCandidate(3, sql`select about.deal_id from activity_about about where about.activity_id = ${source}`)}
			union all
			${dealCandidate(
				4,
				sql`select dp.deal_id from deal_party dp
					join deal_state state on state.deal_id = dp.deal_id and state.cohort = 'open'
					where dp.party_id = ${party} and dp.role = 'client'`,
			)}
		) candidate
		group by candidate.rank
		order by candidate.rank
		limit 1
	)`;
}
