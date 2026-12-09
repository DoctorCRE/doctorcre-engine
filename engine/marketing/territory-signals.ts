import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	RADAR_CORRIDORS,
	type RadarItem,
} from "../../shared/territory-radar.ts";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { DATABASE_UNAVAILABLE, type DatabaseEnv } from "../reader.ts";
import type { WriterEnv } from "../save.ts";
import { radarTimestamp } from "../territory-radar/snapshot.ts";
import { isLookbackDate } from "./spikes.ts";

const ownerQuery = z.tuple([z.string().regex(/\S/)]).optional();
const corridorLabels = new Map<string, string>(
	RADAR_CORRIDORS.map(({ corridor, label }) => [corridor, label]),
);

type SignalRow = Pick<
	RadarItem,
	| "corridor"
	| "jurisdiction"
	| "source_name"
	| "story_key"
	| "signal_tier"
	| "category"
	| "stage"
	| "confidence"
	| "relevance"
	| "title"
	| "summary"
	| "location_text"
	| "source_url"
	| "detected_at"
>;

async function readSignals(
	db: Transaction<DB>,
	since: string,
	owner: string | undefined,
) {
	const { rows } = await sql<SignalRow>`
		select i.corridor, i.jurisdiction, i.source_name, i.story_key, i.signal_tier,
			i.category, i.stage, i.confidence, i.relevance, i.title, i.summary,
			i.location_text, i.source_url, i.detected_at
		from territory_radar_item i
		${owner ? sql`left join territory_radar_partner_state s on s.item_id = i.id and s.user_id = ${owner}::uuid` : sql``}
		where i.detected_at >= (${since}::date::timestamp at time zone 'America/Chicago')
			and i.detected_at <= now()
			and i.stage <> 'withdrawn'
			${owner ? sql`and s.state is distinct from 'dismissed'` : sql``}
		order by i.relevance desc, i.detected_at desc, i.id desc
		limit 200
	`.execute(db);
	return rows.map(({ location_text, summary, ...row }) => ({
		...row,
		corridor_label: corridorLabels.get(row.corridor) ?? row.corridor,
		summary:
			summary.trim() || location_text?.trim() || row.jurisdiction || row.title,
		detected_at: radarTimestamp(row.detected_at),
	}));
}

export const marketingTerritorySignals = new Hono<
	DatabaseEnv & WriterEnv
>().get("/territory-signals", async (c) => {
	c.header("Cache-Control", "private, no-store");
	const since = c.req.query("since");
	if (!isLookbackDate(since)) return c.json({ error: "invalid_since" }, 400);
	const ownerQueryResult = ownerQuery.safeParse(c.req.queries("owner"));
	if (!ownerQueryResult.success) return c.json({ error: "unknown_owner" }, 400);
	const slug = ownerQueryResult.data?.[0];
	const database = c.env.DATABASE ?? c.env.DATABASE_WRITER;
	if (!database) return c.json(DATABASE_UNAVAILABLE, 503);
	const signals = await nextTransaction(
		database.connectionString,
		"read",
		async (db) => {
			if (slug === undefined) return readSignals(db, since, undefined);
			const owner = await db
				.selectFrom("app_user")
				.select("id")
				.where("slug", "=", slug)
				.where("is_account_partner", "=", true)
				.executeTakeFirst();
			return owner && readSignals(db, since, owner.id);
		},
	);
	return signals
		? c.json({ signals })
		: c.json({ error: "unknown_owner" }, 400);
});
