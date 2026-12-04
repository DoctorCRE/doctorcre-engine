import { Hono } from "hono";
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
						.selectFrom("metric_sync")
						.distinctOn("source")
						.select(["source", "run_on", "outcome", "posts_read", "error"])
						.select(({ ref }) => [
							asText(ref("started_at")).$notNull().as("started_at"),
							asText(ref("finished_at")).$notNull().as("finished_at"),
						])
						.orderBy("source")
						.orderBy("run_on", "desc")
						.execute()
				: Promise.resolve(undefined),
	);
	return syncs ? c.json({ syncs }) : c.json({ error: "unauthenticated" }, 422);
});
