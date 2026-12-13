import { type Expression, type RawBuilder, sql } from "kysely";
import type { HomeDisplayDeal } from "../shared/home.ts";

// Explicit deals, buildings and parties may each be one value or a set; several distinct ones are doubt.
type Evidence = {
	explicit?: Expression<unknown>;
	building?: Expression<unknown>;
	source?: Expression<string | null>;
	party?: Expression<unknown>;
};

const none = sql<string | null>`null::uuid`;

// Two rows are enough to tell one deal from several.
const candidates = (
	records: RawBuilder<unknown>,
	where: RawBuilder<boolean>,
) => sql`
	select d.id, d.name::text as name, state.cohort = 'open' and not state.parked as active
	from ${records} join deal_state state on state.deal_id = d.id
	where ${where}
	limit 2`;

// Null when this evidence names no deal, so the next kind is read; otherwise the decision, which is null on doubt.
const decide = (
	records: RawBuilder<unknown>,
	where: RawBuilder<boolean>,
	sure = sql<boolean>`true`,
) => sql<unknown>`(
	select case when count(*) > 0 then jsonb_build_object('deal',
		case when count(*) = 1 and bool_and(c.active) and ${sure}
			then jsonb_build_object('id', min(c.id::text), 'name', min(c.name)) end) end
	from (${candidates(records, where)}) c
)`;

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
// link, parked or ended work) shows no deal instead of falling through to a weaker guess. Coalesce reads a
// weaker kind only when every stronger kind named no deal.
export function homeDisplayDeal({
	explicit = none,
	building = none,
	source = none,
	party = none,
}: Evidence) {
	return sql<HomeDisplayDeal | null>`nullif(coalesce(
		${decide(sql`deal d`, sql`d.id in (${explicit})`)},
		${decide(
			sql`deal_property dp join deal d on d.id = dp.deal_id`,
			sql`dp.property_id in (${building}) and state.cohort = 'open'`,
		)},
		${decide(
			sql`activity_about about join deal d on d.id = about.deal_id`,
			sql`about.activity_id = ${source}`,
		)},
		${decide(
			sql`deal_party dp join deal d on d.id = dp.deal_id`,
			sql`dp.party_id in (${party}) and dp.role = 'client' and state.cohort = 'open'`,
			sql`not ${sourceUnlinked(source)}`,
		)}
	)->'deal', 'null'::jsonb)`;
}
