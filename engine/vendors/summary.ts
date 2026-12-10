import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import {
	PARTNERS,
	type VendorCounts,
	type VendorSummary,
} from "../../shared/directory.ts";
import { answerNextRead, checkFields, refuse } from "../answer.ts";
import {
	lastRecordedContacts,
	VENDOR_RELATIONSHIPS,
	vendorIsQuiet,
	vendorRelationship,
} from "../leads/follow-up-reads.ts";
import { DEFAULT_CADENCE } from "../leads/quiet-follow-ups.ts";
import type { DB } from "../next-database.d.ts";
import type { DatabaseEnv } from "../reader.ts";
import { activeTerritory } from "./markets.ts";

type Counted = VendorCounts & { across: boolean; category: string | null };
const EMPTY: VendorCounts = {
	count: 0,
	relationship: Object.fromEntries(
		VENDOR_RELATIONSHIPS.map(({ word }) => [word, 0]),
	) as VendorCounts["relationship"],
	quiet: 0,
	markets: [],
	elsewhere: 0,
	no_territory: 0,
};

const OWNERS = ["all", ...PARTNERS] as const;
type Owner = (typeof OWNERS)[number];

const byRelationship = sql.join(
	VENDOR_RELATIONSHIPS.map(
		({ word }) =>
			sql`${word}::text, count(distinct party_id) filter (where relationship = ${word})::int`,
	),
);

const tiles = (db: Transaction<DB>, owner: Owner) =>
	// Inlined, the planner reruns the quiet lookup once per vendor.
	sql<Counted>`with quiet as materialized (
		select pr.party_id from party_role pr
		left join (${lastRecordedContacts}) recorded on recorded.party_id = pr.party_id
		where pr.role = 'vendor' and ${vendorIsQuiet("pr", "recorded", DEFAULT_CADENCE.vendor_days)}
	), vendor as (
		select pr.party_id, ${vendorRelationship("pr")} as relationship, q.party_id is not null as quiet
		from party_role pr
		left join app_user u on u.id = pr.owner_user_id
		left join quiet q on q.party_id = pr.party_id
		where pr.role = 'vendor' and (${owner}::text = 'all' or u.slug = ${owner}::text)
	), territory_held as (
		select pt.party_id, pt.territory_id from party_territory pt where ${activeTerritory}
	), piece_market as (
		select piece.territory_id, piece.market_id from territory_piece piece where piece.market_id is not null
		union
		select piece.territory_id, mc.market_id from territory_piece piece
		join market_county mc on left(mc.county_fips, 2) = piece.state_fips
	), vendor_market as (
		select distinct t.party_id, m.id as market_id, m.name as market_name
		from territory_held t join piece_market pm on pm.territory_id = t.territory_id
		join market m on m.id = pm.market_id
	), coverage as (
		select v.*, vm.market_id, vm.market_name, held.party_id is not null as has_territory
		from vendor v
		left join vendor_market vm on vm.party_id = v.party_id
		left join (select distinct party_id from territory_held) held on held.party_id = v.party_id
	), placed as (
		select v.*, cr.role as category from coverage v
		left join (party_role cr join role r on r.slug = cr.role and r.category_of = 'vendor')
			on cr.party_id = v.party_id
	), market_counts as (
		select grouping(category) = 1 as across, category, market_id as id, market_name as name,
			count(distinct party_id)::int as count
		from placed where market_id is not null
		group by grouping sets ((market_id, market_name), (category, market_id, market_name))
	), market_lists as (
		select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'count', count) order by name) as markets,
			across, category
		from market_counts group by across, category
	), counts as (
		select grouping(category) = 1 as across, category,
			count(distinct party_id)::int as count,
			json_build_object(${byRelationship}) as relationship,
			count(distinct party_id) filter (where quiet)::int as quiet,
			count(distinct party_id) filter (where market_id is null and has_territory)::int as elsewhere,
			count(distinct party_id) filter (where not has_territory)::int as no_territory
		from placed group by grouping sets ((), (category))
	)
	select c.*, coalesce(ml.markets, '[]') as markets
	from counts c
	left join market_lists ml on ml.across = c.across and ml.category is not distinct from c.category`.execute(
		db,
	);

export async function readVendorSummary(
	db: Transaction<DB>,
	owner: Owner,
): Promise<VendorSummary> {
	const { rows } = await tiles(db, owner);
	const categories = await db
		.selectFrom("role")
		.select(["slug", "label"])
		.where("category_of", "=", "vendor")
		.orderBy("label")
		.orderBy("slug")
		.execute();
	const countsOf = (row?: Counted): VendorCounts => {
		if (!row) return EMPTY;
		const { across, category, ...counts } = row;
		return counts;
	};
	const inCategory = (slug: string | null) =>
		countsOf(rows.find((row) => !row.across && row.category === slug));
	return {
		all: countsOf(rows.find((row) => row.across)),
		no_category: inCategory(null),
		categories: categories.map((c) => ({ ...c, ...inCategory(c.slug) })),
	};
}

export const vendorSummary = new Hono<DatabaseEnv>().get(
	"/vendors/summary",
	async (c) => {
		const params = new URL(c.req.url).searchParams;
		const refused = checkFields(params, ["owner"], {
			vocabularies: { owner: OWNERS },
		});
		if (refused) return refuse(c, refused);
		const owner = OWNERS.find((o) => o === params.get("owner")) ?? "all";
		return answerNextRead(c, "read-vendor-summary", (db) =>
			readVendorSummary(db, owner),
		);
	},
);
