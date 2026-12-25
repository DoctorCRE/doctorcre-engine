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
import {
	type Candidate,
	type Candidates,
	type SeatAnswerCommand,
	type SeatBookQuery,
	type SeatChoiceCommand,
	type SeatOfferCommand,
	type SeatRow,
	seatStates,
	type TeamBody,
	type TeamBook,
} from "./relationships-team-wire.ts";

export * from "./relationships-team-wire.ts";

const count = z.int().nonnegative();
export const seatRow = z.object({
	deal: named,
	service: z.enum(services),
	owner: partner.nullable(),
	client: named.nullable(),
	market: named.nullable(),
	imported_place: z.string().nullable().optional(),
	state: z.enum(seatStates),
	due_on: day.nullable(),
	steps: count,
	provider: named.nullable(),
}) satisfies z.ZodType<SeatRow>;

export const seatBookQuery = z.strictObject({
	view: z.literal("team"),
	mode: z.literal("seats"),
	q: z.string().trim().min(1).optional(),
	kind: z.enum(services).optional(),
	owner: partner.optional(),
	cursor: z.string().min(1).optional(),
}) satisfies z.ZodType<SeatBookQuery>;

export const teamBook = z.object({
	view: z.literal("team"),
	mode: z.literal("seats"),
	groups: z.array(
		z.object({ state: z.enum(seatStates), count, rows: z.array(seatRow) }),
	),
	total: count,
	next_cursor: z.string().nullable(),
}) satisfies z.ZodType<TeamBook>;

const candidate = z.object({
	id: recordId,
	name: z.string(),
	firms: z.array(named),
	facts: z.array(fact),
	missing: z.array(z.string()),
}) satisfies z.ZodType<Candidate>;
const candidates = z.object({
	people: count,
	known_firms: count,
	uncertain: count,
	shown: z.array(candidate).max(3),
	rest: z.array(candidate),
	check_first: z.array(candidate),
}) satisfies z.ZodType<Candidates>;

export const teamBody = z.object({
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
}) satisfies z.ZodType<TeamBody>;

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
]) satisfies z.ZodType<SeatAnswerCommand>;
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
}) satisfies z.ZodType<SeatOfferCommand>;
export const seatChoiceCommand = z.strictObject({
	...seat,
	provider_party_id: recordId,
}) satisfies z.ZodType<SeatChoiceCommand>;
