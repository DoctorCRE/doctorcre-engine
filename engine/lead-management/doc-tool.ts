import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	actionChannelSchema,
	emailCheckStatusSchema,
	leadPlayCategorySchema,
	leadVerticalSchema,
} from "../../shared/lead-management.ts";
import { LEAD_RESERVOIR_SEARCH_LIMIT } from "../../shared/lead-management-wire.ts";
import type { DB } from "../next-database.d.ts";
import { radarTimestamp } from "../territory-radar/snapshot.ts";
import {
	reservoirEmailStatus,
	reservoirRows,
	type StoredClassification,
	sourcePractice,
} from "./hub.ts";

export const reservoirSearchInput = z.strictObject({
	play: leadPlayCategorySchema.optional(),
	vertical: leadVerticalSchema.optional(),
	county: z.string().trim().min(1).optional(),
	state: z.enum(["FL", "AL"]).optional(),
	action_channel: actionChannelSchema.optional(),
	email_status: emailCheckStatusSchema.optional(),
	since_days: z.int().min(1).max(3650).optional(),
	query: z.string().trim().max(100).optional(),
});

export async function searchLeadReservoir(
	db: Transaction<DB>,
	input: z.infer<typeof reservoirSearchInput>,
) {
	const {
		play,
		vertical,
		county,
		state,
		action_channel,
		email_status,
		since_days,
		query,
	} = input;
	const term = query?.toLowerCase();
	const { rows } = await sql<
		StoredClassification & {
			total: number;
			id: string;
			name: string;
			practice_name: string | null;
			email_status: z.infer<typeof emailCheckStatusSchema>;
			first_seen_at: string;
		}
	>`
		select count(*) over ()::int as total, c.id, c.name, ${sourcePractice} as practice_name,
			c.play_category, c.vertical, c.city, c.county, c.state, c.action_channel,
			${reservoirEmailStatus} as email_status, c.created_at as first_seen_at
		${reservoirRows}
		where c.status = 'unreviewed'
			${play ? sql`and c.play_category = ${play}` : sql``}
			${vertical ? sql`and c.vertical = ${vertical}` : sql``}
			${county ? sql`and lower(c.county) = ${county.toLowerCase().replace(/ county$/, "")}` : sql``}
			${state ? sql`and c.state = ${state}` : sql``}
			${action_channel ? sql`and c.action_channel = ${action_channel}` : sql``}
			${email_status ? sql`and ${reservoirEmailStatus} = ${email_status}` : sql``}
			${since_days ? sql`and c.created_at >= now() - make_interval(days => ${since_days})` : sql``}
			${
				term
					? sql`and (
				strpos(lower(c.name), ${term}) > 0 or strpos(lower(${sourcePractice}), ${term}) > 0
				or strpos(lower(c.city), ${term}) > 0
			)`
					: sql``
			}
		order by c.created_at desc, c.id desc limit ${LEAD_RESERVOIR_SEARCH_LIMIT}
	`.execute(db);
	return {
		total: rows[0]?.total ?? 0,
		candidates: rows.map(({ total: _total, first_seen_at, ...candidate }) => ({
			...candidate,
			first_seen_at: radarTimestamp(first_seen_at),
			open_url: `/leads/${candidate.id}`,
		})),
	};
}
