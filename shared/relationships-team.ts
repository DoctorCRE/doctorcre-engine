import { z } from "zod";
import {
	commandBase,
	day,
	fact,
	named,
	partner,
	recordId,
	services,
} from "./relationships-core.ts";

/** @public */
export const seatStates = [
	"open",
	"wants_names",
	"names_offered",
	"chosen",
	"has_own",
	"declined",
] as const;
/** @public */
export type SeatState = (typeof seatStates)[number];

const count = z.int().nonnegative();
/** One service on one deal, however many plan steps need it. */
export const seatRow = z.object({
	deal: named,
	service: z.enum(services),
	owner: partner.nullable(),
	client: named.nullable(),
	/** Null reads as "market unknown". */
	market: named.nullable(),
	state: z.enum(seatStates),
	due_on: day.nullable(),
	steps: count,
	provider: named.nullable(),
});
export type SeatRow = z.infer<typeof seatRow>;

export const seatBookQuery = z.strictObject({
	view: z.literal("team"),
	mode: z.literal("seats"),
	/** A person, firm or deal name. */
	q: z.string().trim().min(1).optional(),
	kind: z.enum(services).optional(),
	owner: partner.optional(),
	cursor: z.string().min(1).optional(),
});
export type SeatBookQuery = z.infer<typeof seatBookQuery>;

export const teamBook = z.object({
	view: z.literal("team"),
	mode: z.literal("seats"),
	/** `count` and `total` cover every matching seat, not only this page. */
	groups: z.array(
		z.object({ state: z.enum(seatStates), count, rows: z.array(seatRow) }),
	),
	total: count,
	next_cursor: z.string().nullable(),
});
export type TeamBook = z.infer<typeof teamBook>;

const candidate = z.object({
	id: recordId,
	name: z.string(),
	/** Every current firm: none is unknown, one is known, more is uncertain. */
	firms: z.array(named),
	facts: z.array(fact),
	/** What is missing before the name can be offered. Empty when eligible. */
	missing: z.array(z.string()),
});
/** @public */
export type Candidate = z.infer<typeof candidate>;
/** Counts cover every eligible name after exclusions, before the first three are shown. */
const candidates = z.object({
	people: count,
	known_firms: count,
	uncertain: count,
	shown: z.array(candidate).max(3),
	rest: z.array(candidate),
	check_first: z.array(candidate),
});
/** @public */
export type Candidates = z.infer<typeof candidates>;

export const teamBody = z.object({
	/** Null when the subject has no open need. */
	seat: seatRow.nullable(),
	seats: z.array(seatRow),
	roster: z.array(
		z.object({
			id: recordId,
			name: z.string(),
			role: z.string(),
			role_label: z.string(),
			firms: z.array(named),
		}),
	),
	offers: z.array(
		z.object({
			id: recordId,
			offered_on: day,
			offered_by: partner,
			names: z.array(
				z.object({ id: recordId, name: z.string(), firm: named.nullable() }),
			),
		}),
	),
	candidates: candidates.nullable(),
});
export type TeamBody = z.infer<typeof teamBody>;

const seat = {
	...commandBase,
	deal_id: recordId,
	service: z.enum(services),
};
export const seatAnswerCommand = z.discriminatedUnion("answer", [
	z.strictObject({
		...seat,
		answer: z.literal("has_own"),
		provider_party_id: recordId.optional(),
	}),
	z.strictObject({
		...seat,
		answer: z.enum(["wants_names", "declined", "open"]),
	}),
]);
export type SeatAnswerCommand = z.infer<typeof seatAnswerCommand>;
export const seatOfferCommand = z.strictObject({
	...seat,
	provider_party_ids: z
		.array(recordId)
		.min(1)
		.max(3)
		.refine(
			(ids) => new Set(ids).size === ids.length,
			"Name each provider once.",
		),
});
export type SeatOfferCommand = z.infer<typeof seatOfferCommand>;
export const seatChoiceCommand = z.strictObject({
	...seat,
	provider_party_id: recordId,
});
export type SeatChoiceCommand = z.infer<typeof seatChoiceCommand>;
