import type { Transaction } from "kysely";
import type { Evidence } from "../../shared/relationships-core.ts";
import type {
	AskCommand,
	AskReceipt,
	AskResponseCommand,
	AskResponseReceipt,
} from "../../shared/relationships-intro.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { SaveRefusal } from "../save.ts";

const unavailable = () => new Refusal(404, "view_unavailable");

export async function saveConnectorAsk(
	_tx: Transaction<DB>,
	_command: AskCommand,
): Promise<AskReceipt> {
	throw new SaveRefusal(unavailable());
}

/** `id` is the ask's. */
export async function saveAskResponse(
	_tx: Transaction<DB>,
	_command: AskResponseCommand & { id: string },
): Promise<AskResponseReceipt> {
	throw new SaveRefusal(unavailable());
}

export async function readAskEvidence(
	_db: Transaction<DB>,
	_askId: string,
): Promise<Evidence | Refusal> {
	return unavailable();
}
