import { z } from "zod";
import type { TourPlanningOptions } from "../../shared/tours.ts";

const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const minutes = z.int().min(0).max(1440);
const position = z.string().regex(/^[1-9]\d*$/);

export const planningOptions = z.strictObject({
	buffer_minutes: minutes.optional(),
	stops: z
		.record(
			position,
			z.strictObject({
				duration_minutes: minutes.min(1).optional(),
				travel_minutes: minutes.optional(),
				opens_at: time.optional(),
				closes_at: time.optional(),
				access_note: z
					.string()
					.min(1)
					.regex(/^[^\0]+$/)
					.optional(),
			}),
		)
		.optional(),
}) satisfies z.ZodType<TourPlanningOptions>;
