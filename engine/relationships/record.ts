import type { Transaction } from "kysely";
import type { Decision, Subject } from "../../shared/relationships-core.ts";
import type { RecordBody } from "../../shared/relationships-record.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";

export async function readRecordDecision(
	_db: Transaction<DB>,
	_subject: Subject,
): Promise<Decision<RecordBody> | Refusal> {
	return new Refusal(404, "view_unavailable");
}
