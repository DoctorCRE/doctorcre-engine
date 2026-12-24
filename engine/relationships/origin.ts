import type { Transaction } from "kysely";
import type {
	CommandReceipt,
	Evidence,
} from "../../shared/relationships-core.ts";
import type {
	DealOriginCommand,
	Origin,
	OriginCounts,
} from "../../shared/relationships-origin.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { SaveRefusal } from "../save.ts";

const unavailable = () => new Refusal(404, "view_unavailable");

/** The origin of each deal, answered or not, for the records that embed it. @public */
export async function readOrigins(
	_db: Transaction<DB>,
	_dealIds: readonly string[],
): Promise<Origin[]> {
	return [];
}

/** @public */
export async function readOriginCounts(
	_db: Transaction<DB>,
	_sourcePartyId: string,
): Promise<OriginCounts> {
	return { total: 0, answered: 0, resolved: 0, credited: 0, to_confirm: 0 };
}

export async function readOriginEvidence(
	_db: Transaction<DB>,
	_dealId: string,
): Promise<Evidence | Refusal> {
	return unavailable();
}

export async function saveDealOrigin(
	_tx: Transaction<DB>,
	_command: DealOriginCommand,
): Promise<CommandReceipt> {
	throw new SaveRefusal(unavailable());
}
