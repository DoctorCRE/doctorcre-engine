import type { Transaction } from "kysely";
import type { Partner } from "../../shared/directory.ts";
import type {
	Decision,
	Evidence,
	Exclusions,
	PartySubject,
} from "../../shared/relationships-core.ts";
import type {
	IntroBody,
	IntroBook,
	IntroBookQuery,
} from "../../shared/relationships-intro.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";

const unavailable = () => new Refusal(404, "view_unavailable");

export async function readIntroBook(
	_db: Transaction<DB>,
	_query: IntroBookQuery,
): Promise<IntroBook | Refusal> {
	return unavailable();
}

/** The target is known to hold the role it names. Who asks, answers or uses a name depends on the viewer. */
export async function readIntroDecision(
	_db: Transaction<DB>,
	_target: PartySubject,
	_exclusions: Exclusions,
	_viewer: Partner,
): Promise<Decision<IntroBody> | Refusal> {
	return unavailable();
}

export async function readLinkEvidence(
	_db: Transaction<DB>,
	_linkId: string,
): Promise<Evidence | Refusal> {
	return unavailable();
}
