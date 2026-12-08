import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	RADAR_PARTNER_STATE_LABELS,
	type RadarPartnerState,
	type RadarStateResponse,
} from "../../shared/territory-radar.ts";
import type { DB } from "../next-database.d.ts";
import { ACTING_USER } from "../next-save.ts";
import { radarTimestamp } from "./snapshot.ts";

export const partnerStateSchema = z.custom<RadarPartnerState>(
	(value) =>
		typeof value === "string" &&
		Object.hasOwn(RADAR_PARTNER_STATE_LABELS, value),
);

export function partnerStateChange({
	current,
	requested,
}: {
	current: RadarPartnerState | null;
	requested: unknown;
}) {
	if (requested === null) return current === null ? "unchanged" : "delete";
	const parsed = partnerStateSchema.safeParse(requested);
	if (!parsed.success) return "invalid_state";
	if (parsed.data === current) return "unchanged";
	return current === null ? "insert" : "update";
}

export async function saveRadarState(
	tx: Transaction<DB>,
	itemId: string,
	requested: RadarPartnerState | null,
): Promise<RadarStateResponse | undefined> {
	await sql`select pg_advisory_xact_lock(hashtextextended(
		'territory_radar_partner_state ' || ${ACTING_USER}::text || ' ' || ${itemId}::uuid::text, 0
	))`.execute(tx);
	const {
		rows: [stored],
	} = await sql<{ state: RadarPartnerState | null; updated_at: string | null }>`
		select s.state, s.updated_at from territory_radar_item i
		left join territory_radar_partner_state s on s.item_id = i.id and s.user_id = ${ACTING_USER}
		where i.id = ${itemId}::uuid`.execute(tx);
	if (!stored) return undefined;
	const action = partnerStateChange({ current: stored.state, requested });
	if (action === "unchanged")
		return {
			item_id: itemId,
			state: stored.state,
			updated_at: stored.updated_at && radarTimestamp(stored.updated_at),
		};
	if (requested === null) {
		await sql`delete from territory_radar_partner_state
			where item_id = ${itemId} and user_id = ${ACTING_USER}`.execute(tx);
		return { item_id: itemId, state: null, updated_at: null };
	}
	const { updated_at } = await tx
		.insertInto("territory_radar_partner_state")
		.values({
			item_id: itemId,
			user_id: ACTING_USER,
			is_account_partner: sql`default`,
			state: requested,
			updated_at: sql`statement_timestamp()`,
		})
		.onConflict((key) =>
			key.columns(["item_id", "user_id"]).doUpdateSet(({ ref }) => ({
				state: ref("excluded.state"),
				updated_at: ref("excluded.updated_at"),
			})),
		)
		.returning("updated_at")
		.executeTakeFirstOrThrow();
	return {
		item_id: itemId,
		state: requested,
		updated_at: radarTimestamp(updated_at),
	};
}
