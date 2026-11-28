import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { answerNextRead, checkFields, Refusal, refuse } from "../answer.ts";
import { PARTNERS } from "../clients/read.ts";
import { sqlState } from "../failure.ts";
import type { DB } from "../next-database.d.ts";
import type { DatabaseEnv } from "../reader.ts";
import { isOneOf } from "../request-shape.ts";
import { readConnections } from "./connections.ts";
import { openDealsRead, openDealsScope, readOpenDeals } from "./open-deals.ts";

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

async function readDefinition(db: Transaction<DB>) {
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

const unavailable = () =>
	new Refusal(503, "unhandled_verb_failure", { verb: "read-open-deals" });

export const ontologyReads = new Hono<DatabaseEnv>()
	.use("/ontology/*", async (c, next) => {
		if (!isOneOf(PARTNERS, c.get("partner").slug))
			return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
		await next();
	})
	.get("/ontology/connections", async (c) => {
		const params = new URL(c.req.url).searchParams;
		const error = checkFields(params, ["release"]);
		if (error) return refuse(c, error);
		const release = params.get("release") ?? undefined;
		if (
			params.getAll("release").length > 1 ||
			(release !== undefined &&
				(release.length === 0 || release.includes("\0")))
		)
			return refuse(c, new Refusal(400, "invalid_field_value"));
		return answerNextRead(
			c,
			"read-connections",
			async (db) =>
				(await readConnections(db, release)) ??
				new Refusal(release === undefined ? 503 : 404, "not_found"),
		);
	})
	.get("/ontology/definitions/open_deals", async (c) => {
		const error = checkFields(new URL(c.req.url).searchParams, []);
		if (error) return refuse(c, error);
		return answerNextRead(
			c,
			"read-open-deals",
			async (db) => (await readDefinition(db)) ?? unavailable(),
		);
	})
	.get("/ontology/metrics/open_deals", async (c) => {
		const params = new URL(c.req.url).searchParams;
		const error = checkFields(params, [
			"surface",
			"owner",
			"shortcut",
			"account_client_id",
		]);
		if (error) return refuse(c, error);
		const input = openDealsScope.safeParse(Object.fromEntries(params));
		if (!input.success || new Set(params.keys()).size !== params.size)
			return refuse(c, new Refusal(400, "invalid_field_value"));
		return answerNextRead(c, "read-open-deals", async (db) => {
			const definition = await readDefinition(db);
			return definition
				? readOpenDeals(db, input.data, definition)
				: unavailable();
		});
	});
