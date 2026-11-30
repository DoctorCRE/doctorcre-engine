import { sql, type Transaction } from "kysely";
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
			"set local role engine; set local search_path = next, pg_temp; set local TimeZone = 'UTC'",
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
	try {
		return await db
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
				return run(tx);
			});
	} finally {
		await db.destroy();
	}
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
