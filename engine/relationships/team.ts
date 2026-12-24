import type { Transaction } from "kysely";
import type {
	CommandReceipt,
	Decision,
	Evidence,
	Exclusions,
	Service,
	Subject,
} from "../../shared/relationships-core.ts";
import type {
	SeatAnswerCommand,
	SeatBookQuery,
	SeatChoiceCommand,
	SeatOfferCommand,
	SeatRow,
	TeamBody,
	TeamBook,
} from "../../shared/relationships-team.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { SaveRefusal } from "../save.ts";

const unavailable = () => new Refusal(404, "view_unavailable");

/** Every seat on these deals, for the records that embed them. @public */
export async function readSeats(
	_db: Transaction<DB>,
	_dealIds: readonly string[],
): Promise<SeatRow[]> {
	return [];
}

export async function readTeamBook(
	_db: Transaction<DB>,
	_query: SeatBookQuery,
): Promise<TeamBook | Refusal> {
	return unavailable();
}

export async function readTeamDecision(
	_db: Transaction<DB>,
	_subject: Subject,
	_exclusions: Exclusions,
): Promise<Decision<TeamBody> | Refusal> {
	return unavailable();
}

export async function readSeatEvidence(
	_db: Transaction<DB>,
	_seat: { deal_id: string; service: Service },
): Promise<Evidence | Refusal> {
	return unavailable();
}

export async function readOfferEvidence(
	_db: Transaction<DB>,
	_offerId: string,
): Promise<Evidence | Refusal> {
	return unavailable();
}

export async function saveSeatAnswer(
	_tx: Transaction<DB>,
	_command: SeatAnswerCommand,
): Promise<CommandReceipt> {
	throw new SaveRefusal(unavailable());
}

export async function saveSeatOffer(
	_tx: Transaction<DB>,
	_command: SeatOfferCommand,
): Promise<CommandReceipt> {
	throw new SaveRefusal(unavailable());
}

export async function saveSeatChoice(
	_tx: Transaction<DB>,
	_command: SeatChoiceCommand,
): Promise<CommandReceipt> {
	throw new SaveRefusal(unavailable());
}
