import { z } from "zod";
import {
	day,
	evidenceId,
	named,
	partner,
	services,
} from "./relationships-core.ts";
import { routeBasis } from "./relationships-intro.ts";
import { origin, originCounts } from "./relationships-origin.ts";
import {
	type ContactEvidence,
	contactDirections,
	contactKinds,
	type LeadRouteSummary,
	type RecordBody,
} from "./relationships-record-wire.ts";
import { seatRow, teamBody } from "./relationships-team.ts";

export * from "./relationships-record-wire.ts";

const contactEvidence = z.object({
	id: evidenceId,
	kind: z.enum(contactKinds),
	on: day,
	direction: z.enum(contactDirections),
	partner,
	count: z.int().positive(),
}) satisfies z.ZodType<ContactEvidence>;

const leadRoute = z.object({
	sentence: z.string(),
	limit: z.string().nullable(),
	connector: named.nullable(),
	basis: routeBasis.nullable(),
	partner,
	routes: z.int().positive(),
}) satisfies z.ZodType<LeadRouteSummary>;

const contact = contactEvidence.nullable();
export const recordBody = z.discriminatedUnion("context", [
	z.object({
		context: z.literal("client"),
		how_found: z.string().nullable(),
		referred_by: named.nullable(),
		origin: origin.nullable(),
		seat: seatRow.nullable(),
		earlier_choices: z.array(
			z.object({ service: z.enum(services), provider: named, deal: named }),
		),
		contact,
	}),
	z.object({
		context: z.literal("vendor"),
		level: z.int().nullable(),
		owner: partner.nullable(),
		credit: originCounts.pick({ credited: true, to_confirm: true }),
		contact,
	}),
	z.object({
		context: z.literal("lead"),
		holder: partner.nullable(),
		route: leadRoute.nullable(),
		contact,
	}),
	z.object({
		context: z.literal("deal"),
		origin,
		...teamBody.pick({ seat: true, seats: true, roster: true }).shape,
	}),
]) satisfies z.ZodType<RecordBody>;
