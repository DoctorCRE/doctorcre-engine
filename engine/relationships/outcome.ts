import type { Transaction } from "kysely";
import type {
	CommandReceipt,
	Evidence,
} from "../../shared/relationships-core.ts";
import type {
	OffSystemCommand,
	OutcomeCommand,
} from "../../shared/relationships-ref.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { SaveRefusal } from "../save.ts";

const unavailable = () => new Refusal(404, "view_unavailable");

export async function saveReferralOutcome(
	_tx: Transaction<DB>,
	_command: OutcomeCommand,
): Promise<CommandReceipt> {
	throw new SaveRefusal(unavailable());
}

export async function saveOffSystem(
	_tx: Transaction<DB>,
	_command: OffSystemCommand,
): Promise<CommandReceipt> {
	throw new SaveRefusal(unavailable());
}

export async function readOutcomeEvidence(
	_db: Transaction<DB>,
	_outcomeId: string,
): Promise<Evidence | Refusal> {
	return unavailable();
}
