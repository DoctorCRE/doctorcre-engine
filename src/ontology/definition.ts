import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { sqlState } from "../failure.ts";
import type { DB } from "../next-database.d.ts";
import { openDealsRead } from "./open-deals.ts";

const metricDefinition = z.object({
	key: z.literal("open_deals"),
	revision: z.int().positive(),
	label: z.string(),
	definition: z.string(),
	effective_on: z.iso.date(),
	release: z.string(),
	read_key: z.literal(openDealsRead),
	grain_key: z.string(),
	scope_inputs: z.array(z.string()),
	time_inputs: z.array(z.string()),
	date_basis: z.string(),
	unit: z.literal("deals"),
	empty_result: z.literal(0),
	scope_definitions: z.object({
		local_deals: z.string(),
		home: z.string(),
		national_accounts: z.string(),
	}),
	sources: z
		.array(
			z.object({
				kind: z.enum(["schema", "read", "decision"]),
				reference: z.string(),
			}),
		)
		.min(1),
});

export async function readDefinition(db: Transaction<DB>) {
	try {
		const {
			rows: [definition],
		} = await sql<unknown>`
			select key, revision, label, definition, effective_on::text, release,
				read_key, grain_key, scope_inputs, time_inputs, date_basis,
				unit, empty_result, scope_definitions, sources
			from next_partner.ontology_metric_definition where key = 'open_deals'
		`.execute(db);
		const result = metricDefinition.safeParse(definition);
		return result.success ? result.data : null;
	} catch (error) {
		if (sqlState(error) === "42P01") return null;
		throw error;
	}
}
