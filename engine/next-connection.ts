import { sql, type Transaction } from "kysely";
import { collectPartnerPings } from "./live/partner-ping.ts";
import {
	livePublishContext,
	publishLiveNotices,
	scheduleLivePublish,
} from "./live/publish.ts";
import { changeDealId, changeNotices, type LiveChange } from "./live/topics.ts";
import type { DB } from "./next-database.d.ts";
import { connect } from "./reader.ts";
import { recordDbTiming } from "./server-timing.ts";

const modes = {
	read: {
		isolation: "repeatable read",
		access: "read only",
		setup: sql.raw(
			"set local role engine_reader; set local search_path = next_partner, next, pg_temp; set local jit = off",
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

type ReadContext = { time_zone: string; id?: string | null };

const protectedRead = sql<ReadContext>`
	select set_config('TimeZone', 'UTC', true) as time_zone
	where current_schema() = 'next_partner'
		and to_regclass('next_partner.activity') is not null
`;

const phonePushSources = new Set([
	"home_update",
	"deal",
	"deal_phase_change",
	"next_step",
	"critical_date",
	"proposal",
	"lease_version",
	"lease_option",
]);

export function nextTransaction<T>(
	connectionString: string,
	mode: keyof typeof modes,
	run: (db: Transaction<DB>) => Promise<T>,
): Promise<T> {
	return runNextTransaction(connectionString, mode, (tx) => run(tx));
}

async function runNextTransaction<T>(
	connectionString: string,
	mode: keyof typeof modes,
	run: (db: Transaction<DB>, userId: string | undefined) => Promise<T>,
	slug?: string,
): Promise<T> {
	const started = performance.now();
	const db = connect<DB>(connectionString);
	const settings = modes[mode];
	const live = mode === "save" ? livePublishContext.getStore() : undefined;
	const { result, changes, partnerPings } = await db
		.transaction()
		.setIsolationLevel(settings.isolation)
		.setAccessMode(settings.access)
		.execute(async (tx) => {
			await settings.setup.execute(tx);
			let userId: string | undefined;
			if (mode === "read") {
				const setup =
					slug === undefined
						? protectedRead
						: sql<ReadContext>`
						select reader.time_zone, viewer.id,
							set_config('engine.user_id', coalesce(viewer.id::text, ''), true)
						from (${protectedRead}) reader
						left join app_user viewer on viewer.slug = ${slug}
						limit 1
					`;
				const {
					rows: [context],
				} = await setup.execute(tx);
				if (!context) throw new Error("Protected reader schema is unavailable");
				userId = context.id ?? undefined;
			}
			const start = live?.LIVE_CHANNEL
				? await tx
						.selectFrom("change")
						.select(({ fn }) => fn.max<string | null>("id").as("id"))
						.executeTakeFirstOrThrow()
				: undefined;
			const result = await run(tx, userId);
			return {
				result,
				changes: start ? await collectChanges(tx, start.id ?? "0") : [],
				partnerPings: start ? await collectPartnerPings(tx) : [],
			};
		})
		.finally(async () => {
			try {
				await db.destroy();
			} finally {
				recordDbTiming(performance.now() - started);
			}
		});
	if (!live) return result;

	const notices = [...changes.flatMap(changeNotices), ...partnerPings];
	const earliestReply = changes.reduce(
		(earliest, change) => Math.min(earliest, change.reply_ready_at ?? Infinity),
		Infinity,
	);
	const replyDueAt = earliestReply === Infinity ? undefined : earliestReply;
	const phonePushDueAt = changes.some(({ table_name }) =>
		phonePushSources.has(table_name),
	)
		? Date.now()
		: undefined;
	if (
		notices.length ||
		replyDueAt !== undefined ||
		phonePushDueAt !== undefined
	)
		await scheduleLivePublish(live, () =>
			publishLiveNotices(live, notices, replyDueAt, phonePushDueAt),
		);
	return result;
}

async function collectChanges(tx: Transaction<DB>, start: string) {
	const { rows } = await sql<LiveChange>`
		select c.id, c.table_name, c.record, ${changeDealId} as deal_id,
			case when c.table_name = 'home_update' then coalesce(
				c.new_value ->> 'user_id', c.old_value ->> 'user_id',
				(select user_id::text from home_update where id = (c.record ->> 'id')::uuid)
			) else c.record ->> 'user_id' end as user_id,
			case when c.table_name = 'activity' then coalesce(
				c.new_value ->> 'kind', c.old_value ->> 'kind',
				(select kind from activity where id = (c.record ->> 'id')::uuid)
			) = 'meeting' end as is_meeting,
			approved.draft_id is not null as is_reply_approval,
			approved.reply_ready_at
		from change c
		left join lateral (
			select d.id as draft_id,
				ceil(extract(epoch from r.ready_at) * 1000)::float8 as reply_ready_at
			from reply_draft d
			left join reply_draft_release r on r.draft_id = d.id
				and r.approved_revision = d.revision and r.scheduled_for is not null
			where d.id = case when c.table_name = 'reply_draft' and c.action = 'update'
				and c.new_value ? 'revision' then (c.record ->> 'id')::uuid end
				and d.revision::text = c.new_value ->> 'revision' and d.status = 'approved'
		) approved on true
		where c.id > ${start} and c.saved_in = pg_current_xact_id_if_assigned()
		order by c.id
	`.execute(tx);
	return rows;
}

export function setNextReadViewer(tx: Transaction<DB>, id: string) {
	return sql`select set_config('engine.user_id', ${id}, true)`.execute(tx);
}

export function nextPartnerRead<T>(
	connectionString: string,
	slug: string,
	run: (db: Transaction<DB>, userId: string | undefined) => Promise<T>,
): Promise<T> {
	return runNextTransaction(connectionString, "read", run, slug);
}
