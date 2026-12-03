import { sql, type Transaction } from "kysely";
import { collectPartnerPings } from "./live/partner-ping.ts";
import { livePublishContext, publishLiveNotices } from "./live/publish.ts";
import { changeNotices, type LiveChange } from "./live/topics.ts";
import type { DB } from "./next-database.d.ts";
import { connect } from "./reader.ts";

const modes = {
	read: {
		isolation: "repeatable read",
		access: "read only",
		setup: sql.raw(
			"set local role engine_reader; set local search_path = next_partner, next, pg_temp",
		),
	},
	save: {
		isolation: "read committed",
		access: "read write",
		setup: sql.raw(
			"set local role engine; set local search_path = next, pg_temp; set local TimeZone = 'UTC'; set local engine.attention_sweep_holds = 'on'",
		),
	},
	job: {
		isolation: "repeatable read",
		access: "read only",
		setup: sql.raw(
			"set local role engine; set local search_path = next, pg_temp; select set_config('TimeZone', 'UTC', true)",
		),
	},
} as const;

export async function nextTransaction<T>(
	connectionString: string,
	mode: keyof typeof modes,
	run: (db: Transaction<DB>) => Promise<T>,
): Promise<T> {
	const db = connect<DB>(connectionString);
	const settings = modes[mode];
	const live = mode === "save" ? livePublishContext.getStore() : undefined;
	const { result, notices } = await db
		.transaction()
		.setIsolationLevel(settings.isolation)
		.setAccessMode(settings.access)
		.execute(async (tx) => {
			await settings.setup.execute(tx);
			if (mode === "read") {
				const {
					rows: [schema],
				} = await sql<{ protected: boolean }>`
						select current_schema() = 'next_partner'
							and to_regclass('next_partner.activity') is not null as protected,
							set_config('TimeZone', 'UTC', true)
					`.execute(tx);
				if (!schema?.protected)
					throw new Error("Protected reader schema is unavailable");
			}
			const start = live?.LIVE_CHANNEL
				? await tx
						.selectFrom("change")
						.select(({ fn }) => fn.max<string | null>("id").as("id"))
						.executeTakeFirstOrThrow()
				: undefined;
			const result = await run(tx);
			return {
				result,
				notices: start
					? [
							...(await collectNotices(tx, start.id ?? "0")),
							...(await collectPartnerPings(tx)),
						]
					: [],
			};
		})
		.finally(() => db.destroy());
	if (live) await publishLiveNotices(live, notices);
	return result;
}

async function collectNotices(tx: Transaction<DB>, start: string) {
	const { rows } = await sql<LiveChange>`
		select c.id, c.table_name, c.record,
			case when c.table_name = 'home_update' then coalesce(
				c.new_value ->> 'user_id', c.old_value ->> 'user_id',
				(select user_id::text from home_update where id = (c.record ->> 'id')::uuid)
			) else c.record ->> 'user_id' end as user_id,
			case when c.table_name = 'activity' then coalesce(
				c.new_value ->> 'kind', c.old_value ->> 'kind',
				(select kind from activity where id = (c.record ->> 'id')::uuid)
			) = 'meeting' end as is_meeting,
			case when c.table_name = 'reply_draft' and c.action = 'update' and c.new_value ? 'revision'
				then exists (select from reply_draft where id = (c.record ->> 'id')::uuid
					and revision = (c.new_value ->> 'revision')::integer and status = 'approved')
				else false end as is_reply_approval
		from change c
		where c.id > ${start} and c.saved_in = pg_current_xact_id_if_assigned()
		order by c.id
	`.execute(tx);
	return rows.flatMap(changeNotices);
}

export function setNextReadViewer(tx: Transaction<DB>, id: string) {
	return sql`select set_config('engine.user_id', ${id}, true)`.execute(tx);
}

export function nextPartnerRead<T>(
	connectionString: string,
	slug: string,
	run: (db: Transaction<DB>, userId: string | undefined) => Promise<T>,
): Promise<T> {
	return nextTransaction(connectionString, "read", async (tx) => {
		const {
			rows: [viewer],
		} = await sql<{ id: string | null }>`
			with viewer as (select id from app_user where slug = ${slug})
			select (select id from viewer) as id,
				set_config('engine.user_id', coalesce((select id::text from viewer), ''), true)
		`.execute(tx);
		return run(tx, viewer?.id ?? undefined);
	});
}
