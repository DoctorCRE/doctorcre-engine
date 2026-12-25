import type { Partner } from "./directory.ts";
import type {
	CommandBase,
	Fact,
	Named,
	Service,
} from "./relationships-core-wire.ts";

export const seatStates = [
	"open",
	"wants_names",
	"names_offered",
	"chosen",
	"has_own",
	"declined",
] as const;
export type SeatState = (typeof seatStates)[number];

/** One service on one deal, however many plan steps need it. */
export type SeatRow = {
	deal: Named;
	service: Service;
	owner: Partner | null;
	client: Named | null;
	/** Null reads as "market unknown" unless `imported_place` gives a place outside our markets. */
	market: Named | null;
	/** Unedited imported place when `market` is null; never makes a vendor eligible. */
	imported_place?: string | null | undefined;
	state: SeatState;
	due_on: string | null;
	steps: number;
	provider: Named | null;
};

export type SeatBookQuery = {
	view: "team";
	mode: "seats";
	/** A person, firm or deal name. */
	q?: string | undefined;
	kind?: Service | undefined;
	owner?: Partner | undefined;
	cursor?: string | undefined;
};

export type TeamBook = {
	view: "team";
	mode: "seats";
	/** `count` and `total` cover every matching seat, not only this page. */
	groups: { state: SeatState; count: number; rows: SeatRow[] }[];
	total: number;
	next_cursor: string | null;
};

export type Candidate = Named & {
	/** Every current firm: none is unknown, one is known, more is uncertain. */
	firms: Named[];
	facts: Fact[];
	/** What is missing before the name can be offered. Empty when eligible. */
	missing: string[];
};
/** Counts cover every eligible name after exclusions, before the first three are shown. */
export type Candidates = {
	people: number;
	known_firms: number;
	uncertain: number;
	shown: Candidate[];
	rest: Candidate[];
	check_first: Candidate[];
};

export type TeamBody = {
	/** Null when the subject has no open need. */
	seat: SeatRow | null;
	seats: SeatRow[];
	roster: (Named & { role: string; role_label: string; firms: Named[] })[];
	offers: {
		id: string;
		offered_on: string;
		offered_by: Partner;
		names: (Named & { firm: Named | null })[];
	}[];
	candidates: Candidates | null;
};

type SeatCommand = CommandBase & { deal_id: string; service: Service };
export type SeatAnswerCommand = SeatCommand &
	(
		| { answer: "has_own"; provider_party_id?: string | undefined }
		| { answer: "wants_names" | "declined" | "open" }
	);
export type SeatOfferCommand = SeatCommand & { provider_party_ids: string[] };
export type SeatChoiceCommand = SeatCommand & { provider_party_id: string };
