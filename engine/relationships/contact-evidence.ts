import type { Transaction } from "kysely";
import type { Evidence } from "../../shared/relationships-core.ts";
import type { ContactEvidence } from "../../shared/relationships-record.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";

/** The last contact either partner had with this party. @public */
export async function readLastContact(
	_db: Transaction<DB>,
	_partyId: string,
): Promise<ContactEvidence | null> {
	return null;
}

export async function readContactEvidence(
	_db: Transaction<DB>,
	_activityId: string,
): Promise<Evidence | Refusal> {
	return new Refusal(404, "view_unavailable");
}
