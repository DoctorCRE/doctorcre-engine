import { z } from "zod";
import {
	day,
	evidenceId,
	named,
	partner,
	services,
} from "./relationships-core.ts";
import { origin, originCounts } from "./relationships-origin.ts";
import { seatRow, teamBody } from "./relationships-team.ts";

/** The last contact either partner had, from both mailboxes. */
const contactEvidence = z.object({
	id: evidenceId,
	kind: z.enum(["email", "call", "meeting"]),
	on: day,
	direction: z.enum(["from_us", "from_them", "together"]),
	partner,
	/** Every contact with either partner, including this one. */
	count: z.int().positive(),
});
export type ContactEvidence = z.infer<typeof contactEvidence>;

const contact = contactEvidence.nullable();
export const recordBody = z.discriminatedUnion("context", [
	z.object({
		context: z.literal("client"),
		how_found: z.string().nullable(),
		referred_by: named.nullable(),
		/** The one deal whose origin to ask about. */
		origin: origin.nullable(),
		/** The next open need. */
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
		contact,
	}),
	z.object({
		context: z.literal("deal"),
		origin,
		...teamBody.pick({ seat: true, seats: true, roster: true }).shape,
	}),
]);
export type RecordBody = z.infer<typeof recordBody>;
