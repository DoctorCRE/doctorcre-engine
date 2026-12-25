import type { Transaction } from "kysely";
import type {
	Decision,
	PartySubject,
} from "../../shared/relationships-core.ts";
import type {
	RefBody,
	RefBook,
	RefBookQuery,
} from "../../shared/relationships-ref.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { readCallBrief } from "./brief.ts";

const unavailable = () => new Refusal(404, "view_unavailable");

export async function readRefBook(
	_db: Transaction<DB>,
	_query: RefBookQuery,
): Promise<RefBook | Refusal> {
	return unavailable();
}

/** The source is known to hold the role it names. Both partners read the same answer. */
export async function readRefDecision(
	db: Transaction<DB>,
	source: PartySubject,
): Promise<Decision<RefBody> | Refusal> {
	const call = await readCallBrief(db, source);
	return call instanceof Refusal ? call : unavailable();
}
