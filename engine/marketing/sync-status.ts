import { Hono } from "hono";
import { sql } from "kysely";
import { nextPartnerRead } from "../next-connection.ts";
import { asText, DATABASE_UNAVAILABLE, type DatabaseEnv } from "../reader.ts";

export const syncStatus = new Hono<DatabaseEnv>();
syncStatus.get("/marketing/syncs", async (c) => {
	const database = c.env.DATABASE;
	if (!database) return c.json(DATABASE_UNAVAILABLE, 503);
	const syncs = await nextPartnerRead(
		database.connectionString,
		c.get("partner").slug,
		(db, userId) =>
			userId
				? db
						.selectFrom("metric_sync as m")
						.leftJoin("party as p", "p.id", "m.owner_party_id")
						.leftJoin("app_user as u", "u.id", "p.id")
						.distinctOn(["m.source", "m.owner_party_id"])
						.select([
							"m.source",
							"m.run_on",
							"m.outcome",
							"m.posts_read",
							"m.error",
						])
						.select(({ ref }) => [
							asText(ref("m.started_at")).$notNull().as("started_at"),
							asText(ref("m.finished_at")).$notNull().as("finished_at"),
							sql<{ id: string; slug: string; name: string } | null>`
								case when u.id is not null
									then jsonb_build_object('id', u.id, 'slug', u.slug, 'name', p.name)
								end
							`.as("owner"),
						])
						.orderBy("m.source")
						.orderBy("m.owner_party_id")
						.orderBy("m.run_on", "desc")
						.execute()
				: Promise.resolve(undefined),
	);
	return syncs ? c.json({ syncs }) : c.json({ error: "unauthenticated" }, 422);
});
