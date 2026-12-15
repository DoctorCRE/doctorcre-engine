import { type Expression, type Kysely, sql, type Transaction } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import type { DB } from "../next-database.d.ts";

export const tourBrokers = (
	db: Pick<Kysely<DB>, "selectFrom">,
	property: Expression<string>,
	day: Expression<string>,
) =>
	db
		.selectFrom("building_ownership as b")
		.innerJoin("party", "party.id", "b.party_id")
		.select(["b.party_id", "party.name"])
		.select((broker) =>
			broker
				.selectFrom("party_email as e")
				.select("e.address")
				.whereRef("e.party_id", "=", "b.party_id")
				.where("e.label", "=", "work")
				.orderBy("e.is_primary", "desc")
				.orderBy("e.address")
				.limit(1)
				.as("email"),
		)
		.where("b.property_id", "=", property)
		.where("b.kind", "in", ["listing_agent", "landlord_rep"])
		.where((q) =>
			q.or([q("b.started_on", "is", null), q("b.started_on", "<=", day)]),
		)
		.where((q) =>
			q.or([q("b.ended_on", "is", null), q("b.ended_on", ">=", day)]),
		)
		.distinct()
		.orderBy("party.name")
		.orderBy("b.party_id");

export const planningStops = (db: Transaction<DB>) =>
	db
		.selectFrom("tour_stop as s")
		.innerJoin("tour_plan as t", "t.id", "s.tour_plan_id")
		.innerJoin("property as p", "p.id", "s.property_id")
		.select([
			"s.tour_plan_id",
			"s.property_id",
			"s.position",
			"s.planned_start_time",
			"p.address",
			"p.name",
			sql<number | null>`p.latitude::float8`.as("latitude"),
			sql<number | null>`p.longitude::float8`.as("longitude"),
		])
		.select((eb) =>
			jsonArrayFrom(tourBrokers(db, eb.ref("p.id"), eb.ref("t.planned_on"))).as(
				"brokers",
			),
		)
		.orderBy("s.position");
