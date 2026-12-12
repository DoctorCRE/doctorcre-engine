import { z } from "zod";

const stamp = z.iso.datetime().nullable();
const reading = z.strictObject({
	status: z.enum(["current", "behind", "unknown"]),
	last_success_at: stamp,
	oldest_unresolved_at: stamp,
});

export const sourceHealth = z.strictObject({
	checked_at: z.iso.datetime(),
	sources: z.strictObject({
		mail: reading,
		calendar: reading,
		doc: reading,
		calls: reading,
		nightly: reading,
		lead_radar: reading,
		territory_radar: reading,
		documents: reading,
		publisher: reading,
	}),
});

export type SourceHealth = z.infer<typeof sourceHealth>;
