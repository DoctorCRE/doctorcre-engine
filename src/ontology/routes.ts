import { Hono } from "hono";
import type { Transaction } from "kysely";
import { answerNextRead, checkFields, Refusal, refuse } from "../answer.ts";
import { PARTNERS } from "../clients/read.ts";
import { sqlState } from "../failure.ts";
import type { DB } from "../next-database.d.ts";
import type { DatabaseEnv } from "../reader.ts";
import { isOneOf } from "../request-shape.ts";
import { readConnections } from "./connections.ts";
import {
	openDealsScope,
	readOpenDeals,
	readOpenDealsDay,
	readOpenDealsDefinition,
} from "./open-deals.ts";

async function readDefinition(db: Transaction<DB>) {
	try {
		return await readOpenDealsDefinition(db);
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
				? readOpenDeals(db, input.data, definition, await readOpenDealsDay(db))
				: unavailable();
		});
	});
