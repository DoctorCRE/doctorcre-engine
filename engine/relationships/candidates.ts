import type { Transaction } from "kysely";
import type { Exclusions, Service } from "../../shared/relationships-core.ts";
import type { Candidates } from "../../shared/relationships-team.ts";
import type { DB } from "../next-database.d.ts";

export async function readCandidates(
	_db: Transaction<DB>,
	_seat: { deal_id: string; service: Service },
	_exclusions: Exclusions,
): Promise<Candidates> {
	return {
		people: 0,
		known_firms: 0,
		uncertain: 0,
		shown: [],
		rest: [],
		check_first: [],
	};
}
