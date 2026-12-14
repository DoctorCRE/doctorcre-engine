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
		'territory_radar_partner_state ' || ${ACTING_USER}::text || ' ' ||
		(select story_key from territory_radar_item where id = ${itemId}::uuid), 0
	))`.execute(tx);
	const {
		rows: [stored],
	} = await sql<{
		story_key: string;
		state: RadarPartnerState | null;
		updated_at: string | null;
	}>`
		select i.story_key, s.state, s.updated_at from territory_radar_item i
		left join lateral (
			select s.state, s.updated_at from territory_radar_partner_state s
			join territory_radar_item source on source.id = s.item_id
			where s.user_id = ${ACTING_USER} and source.story_key = i.story_key
			order by s.updated_at desc, s.item_id limit 1
		) s on true where i.id = ${itemId}::uuid`.execute(tx);
	if (!stored) return undefined;
	const action = partnerStateChange({ current: stored.state, requested });
	if (action === "unchanged")
		return {
			item_id: itemId,
			state: stored.state,
			updated_at: stored.updated_at && radarTimestamp(stored.updated_at),
		};
	const clearState = sql`
		delete from territory_radar_partner_state s using territory_radar_item i
		where s.user_id = ${ACTING_USER} and i.id = s.item_id and i.story_key = ${stored.story_key}`;
	if (requested === null) {
		await clearState.execute(tx);
		return { item_id: itemId, state: null, updated_at: null };
	}
	const {
		rows: [saved],
	} = await sql<{ updated_at: string }>`
		with cleared as (
			${clearState} and i.id <> ${itemId}::uuid
		)
		insert into territory_radar_partner_state (item_id, user_id, is_account_partner, state, updated_at)
		values (${itemId}::uuid, ${ACTING_USER}, default, ${requested}, statement_timestamp())
		on conflict (item_id, user_id) do update set state = excluded.state, updated_at = excluded.updated_at
		returning updated_at`.execute(tx);
	return {
		item_id: itemId,
		state: requested,
		updated_at: saved ? radarTimestamp(saved.updated_at) : null,
	};
}
