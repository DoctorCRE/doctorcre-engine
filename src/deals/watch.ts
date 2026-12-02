import { Hono } from "hono";
import {
	dealWatchCommand,
	dealWatchReadResult,
	dealWatchWriteResult,
	type WatchCommand,
} from "../../shared/watch-schemas.ts";
import type { DealWatchRead } from "../../shared/watches.ts";
import { failureKind } from "../failure.ts";
import { nextTransaction } from "../next-connection.ts";
import type { PartnerSessionEnv } from "../partner-session.ts";
import { isUuid } from "../uuid.ts";

export type DealWatchEnv = PartnerSessionEnv & {
	Bindings: {
		DATABASE?: { connectionString: string };
		CARR_WATCH_SETTINGS?: {
			run(
				partner: "joe" | "dell",
				deal: string,
				input: WatchCommand,
			): Promise<unknown>;
		};
	};
};

function refusalStatus(error: string) {
	switch (error) {
		case "watch_stale_version":
		case "key_reuse":
			return 409;
		case "watch_target_not_found":
			return 404;
		case "invalid_request":
		case "watch_command_invalid":
		case "watch_policy_invalid":
			return 400;
	}
}

export const dealWatch = new Hono<DealWatchEnv>().on(
	["GET", "POST"],
	"/deals/:deal/watch",
	async (c) => {
		const errorBody = (error: string) => ({ ok: false, error });
		const partner = c.get("partnerSession").actor.slug;
		if (partner !== "joe" && partner !== "dell")
			return c.json(errorBody("unknown_partner"), 403);
		const deal = c.req.param("deal").toLowerCase();
		if (!isUuid(deal)) return c.json(errorBody("not_found"), 404);
		if (new URL(c.req.url).searchParams.size > 0)
			return c.json(errorBody("invalid_request"), 400);

		let input: WatchCommand = { command: "read" };
		if (c.req.method === "POST") {
			const body: unknown = await c.req.json().catch(() => undefined);
			const parsed = dealWatchCommand.safeParse(body);
			if (!parsed.success) return c.json(errorBody("invalid_request"), 400);
			input = parsed.data;
		}

		const database = c.env.DATABASE;
		if (!database) return c.json(errorBody("database_unavailable"), 503);
		try {
			const copied = await nextTransaction(
				database.connectionString,
				"read",
				(db) =>
					db
						.selectFrom("outside_id")
						.select("deal_id")
						.where("source", "=", "old_system")
						.where("value", "=", deal)
						.where("deal_id", "=", deal)
						.executeTakeFirst(),
			);
			if (!copied) return c.json(errorBody("not_found"), 404);
		} catch (error) {
			console.warn("deal watch target lookup failed:", failureKind(error));
			return c.json(errorBody("database_unavailable"), 503);
		}

		const unavailable = () =>
			c.json(errorBody("watch_settings_unavailable"), 502);
		const service = c.env.CARR_WATCH_SETTINGS;
		if (!service) return unavailable();
		try {
			const schema =
				input.command === "read" ? dealWatchReadResult : dealWatchWriteResult;
			const result = schema.safeParse(await service.run(partner, deal, input));
			if (!result.success) return unavailable();
			const answer = result.data;
			if (!answer.ok) {
				const status = refusalStatus(answer.error);
				return status ? c.json(answer, status) : unavailable();
			}
			return input.command === "read"
				? c.json({
						watch: answer.watch,
						health: answer.health,
					} satisfies DealWatchRead)
				: c.json(answer);
		} catch (error) {
			console.warn("deal watch RPC failed:", failureKind(error));
			return unavailable();
		}
	},
);
