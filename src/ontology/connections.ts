import { sql, type Transaction } from "kysely";
import { sqlState } from "../failure.ts";
import type { DB } from "../next-database.d.ts";

type ConnectionInventory = {
	release: string;
	relationships: Record<string, unknown>[];
};

export async function readConnections(
	db: Transaction<DB>,
	release?: string,
): Promise<ConnectionInventory | null> {
	try {
		const {
			rows: [inventory],
		} = await sql<ConnectionInventory>`
			select release, relationships from next_partner.ontology_connections
			where ${release === undefined ? sql`active` : sql`release = ${release}`}
		`.execute(db);
		return inventory ?? null;
	} catch (error) {
		if (sqlState(error) === "42P01") return null;
		throw error;
	}
}
