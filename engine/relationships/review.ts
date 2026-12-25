import type { Transaction } from "kysely";
import type {
	CommandReceipt,
	Evidence,
} from "../../shared/relationships-core.ts";
import type {
	ReviewDecisionCommand,
	ReviewPage,
	ReviewQuery,
} from "../../shared/relationships-review.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { SaveRefusal } from "../save.ts";

const unavailable = () => new Refusal(404, "view_unavailable");

/** Runs as the Engine for the stamped partner, because the read role cannot see mail judgments. */
export async function readClaimReview(
	_tx: Transaction<DB>,
	_query: ReviewQuery & { mode: "claims" },
): Promise<ReviewPage | Refusal> {
	return unavailable();
}

/** `id` is the claim's. */
export async function saveClaimReview(
	_tx: Transaction<DB>,
	_command: ReviewDecisionCommand & { id: string },
): Promise<CommandReceipt> {
	throw new SaveRefusal(unavailable());
}

/** `id` is a recorded introduction's or a claim's. Runs as `readClaimReview` does. */
export async function readIntroductionEvidence(
	_tx: Transaction<DB>,
	_id: string,
): Promise<Evidence | Refusal> {
	return unavailable();
}
