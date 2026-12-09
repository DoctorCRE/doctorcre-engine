import { sql, type Transaction } from "kysely";
import type { DB } from "../next-database.d.ts";
import { connect } from "../reader.ts";

type PortalDatabase = Pick<DB, Extract<keyof DB, `portal_${string}`>>;

const roles = {
	client: sql`set local role client_portal`,
	preview: sql`set local role client_portal_preview`,
};

export async function portalTransaction<T>(
	connectionString: string,
	kind: keyof typeof roles,
	sessionRef: string | null,
	run: (db: Transaction<PortalDatabase>) => Promise<T>,
): Promise<T> {
	const db = connect<PortalDatabase>(connectionString);
	try {
		return await db
			.transaction()
			.setAccessMode(kind === "preview" ? "read only" : "read write")
			.execute(async (tx) => {
				await roles[kind].execute(tx);
				await sql`set local search_path = next, pg_temp`.execute(tx);
				await sql`select set_config('portal.session', ${sessionRef ?? ""}, true)`.execute(
					tx,
				);
				return run(tx);
			});
	} finally {
		await db.destroy();
	}
}
