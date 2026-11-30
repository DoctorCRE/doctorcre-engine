import { Hono } from "hono";
import { sql } from "kysely";
import {
	answer,
	answerNextRead,
	checkFields,
	Refusal,
	refuse,
} from "../answer.ts";
import { attempt } from "../calendar/snapshot.ts";
import { failureKind } from "../failure.ts";
import {
	readOpenDeals,
	readOpenDealsDay,
	readOpenDealsDefinition,
} from "../ontology/open-deals.ts";
import { type DatabaseEnv, readSnapshot } from "../reader.ts";
import { isUuid } from "../uuid.ts";
import {
	activityFindQuery,
	decodeActivityFindCursor,
	readDealActivityMatches,
	readDealActivityMatchSource,
} from "./activity-find.ts";
import { readBoard, WORKSPACES } from "./board.ts";
import {
	parseCalendarList,
	readCalendarDates,
	readCalendarList,
	readNextCalendarDates,
} from "./calendar.ts";
import { readCaptureQueue } from "./capture-queue.ts";
import { decodeCursor, readChanges } from "./changes.ts";
import { readClientFit } from "./client-fit.ts";
import { readDealDetail } from "./detail.ts";
import { readDealPhaseHistory } from "./field-history.ts";
import { readNextBoardWithHeadline } from "./next-board.ts";
import {
	readNextDealDetail,
	readNextDealDocumentText,
	readNextDealEmailThread,
} from "./next-detail.ts";
import { lookupRefusal } from "./resolve.ts";

export const dealSourceReads = new Hono<DatabaseEnv>()
	.get("/calendar/list", async (c): Promise<Response> => {
		const input = parseCalendarList(new URL(c.req.url).searchParams);
		if (input instanceof Refusal) return refuse(c, input);
		return answerNextRead(c, "calendar-critical-dates", (db, userId) =>
			readCalendarList(db, userId, input),
		);
	})
	.get("/deals/step-owners", async (c): Promise<Response> => {
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		if (refused) return refuse(c, refused);
		return answerNextRead(c, "read-proposal", (db) =>
			db
				.selectFrom("app_user")
				.select([
					"id as owner_party_id",
					"slug",
					sql<string>`initcap(slug)`.as("label"),
				])
				.where("is_account_partner", "=", true)
				.orderBy("slug")
				.execute(),
		);
	})
	.get("/deals/:deal/activity/find", async (c): Promise<Response> => {
		const params = new URL(c.req.url).searchParams;
		const refused = checkFields(params, ["query", "cursor"]);
		if (refused) return refuse(c, refused);
		const deal = c.req.param("deal");
		if (!isUuid(deal)) return refuse(c, new Refusal(404, "not_found"));
		const [text, ...moreQueries] = params.getAll("query");
		if (text === undefined)
			return refuse(
				c,
				new Refusal(400, "missing_required", { fields: ["query"] }),
			);
		const query = activityFindQuery.safeParse(text);
		if (!query.success || moreQueries.length)
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", { fields: ["query"] }),
			);
		const [after, ...moreCursors] = params.getAll("cursor");
		const cursor = after === undefined ? null : decodeActivityFindCursor(after);
		if (after !== undefined && (!cursor || moreCursors.length))
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", { fields: ["cursor"] }),
			);
		return answerNextRead(
			c,
			"find",
			async (db, userId) =>
				(await readDealActivityMatches(db, userId, {
					deal,
					query: query.data,
					cursor,
				})) ?? new Refusal(404, "not_found"),
		);
	})
	.get("/deals/:deal/activity/:activity", async (c): Promise<Response> => {
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		if (refused) return refuse(c, refused);
		const { deal, activity } = c.req.param();
		if (!isUuid(deal) || !isUuid(activity))
			return refuse(c, new Refusal(404, "not_found"));
		return answerNextRead(
			c,
			"get-deal-room",
			async (db, userId) =>
				(await readDealActivityMatchSource(db, userId, { deal, activity })) ??
				new Refusal(404, "not_found"),
		);
	})
	.get("/deals/:deal/field-history/:field", async (c): Promise<Response> => {
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		if (refused) return refuse(c, refused);
		const { deal, field } = c.req.param();
		if (!isUuid(deal) || field !== "phase")
			return refuse(c, new Refusal(404, "not_found"));
		return answerNextRead(
			c,
			"read-changes",
			async (db) =>
				(await readDealPhaseHistory(db, deal)) ?? new Refusal(404, "not_found"),
		);
	})
	.get(
		"/deals/:deal/documents/:document/text",
		async (c): Promise<Response> => {
			const params = new URL(c.req.url).searchParams;
			const refused = checkFields(
				params,
				["include_extraction", "extraction_id"],
				{
					vocabularies: { include_extraction: ["true"] },
				},
			);
			if (refused) return refuse(c, refused);
			const [extractionId = null, ...more] = params.getAll("extraction_id");
			if (more.length)
				return refuse(
					c,
					new Refusal(400, "invalid_field_value", {
						fields: ["extraction_id"],
					}),
				);
			const { deal, document } = c.req.param();
			if (
				!isUuid(deal) ||
				!isUuid(document) ||
				(extractionId !== null && !isUuid(extractionId))
			)
				return refuse(c, new Refusal(404, "not_found"));
			const includeExtraction =
				params.has("include_extraction") || extractionId !== null;
			return answerNextRead(
				c,
				"read-deal-document-text",
				async (db) =>
					(await readNextDealDocumentText(db, {
						deal,
						document,
						...(includeExtraction && { extraction: { id: extractionId } }),
					})) ?? new Refusal(404, "not_found"),
			);
		},
	)
	.get("/deals/:deal/emails/:email", async (c): Promise<Response> => {
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		if (refused) return refuse(c, refused);
		const { deal, email } = c.req.param();
		if (!isUuid(deal) || !isUuid(email))
			return refuse(c, new Refusal(404, "not_found"));
		return answerNextRead(
			c,
			"read-deal-email-thread",
			async (db, userId) =>
				(await readNextDealEmailThread(db, userId, { deal, email })) ??
				new Refusal(404, "not_found"),
		);
	});

export const deals = new Hono<
	DatabaseEnv & {
		Bindings: { DEALS_READ_SCHEMA?: string };
	}
>();

deals.get("/deals", async (c): Promise<Response> => {
	const params = new URL(c.req.url).searchParams;
	const refused = checkFields(params, ["workspace", "account_client_id"], {
		vocabularies: { workspace: WORKSPACES },
	});
	if (refused) return refuse(c, refused);
	const given = params.get("workspace");
	const input = {
		partner: c.get("partner").slug,
		workspace: WORKSPACES.find((workspace) => workspace === given) ?? "all",
		account_client_id: params.get("account_client_id"),
	};
	if (c.env.DEALS_READ_SCHEMA !== "next")
		return answer(c, "deal-room-board", (db) => readBoard(db, input));
	return answerNextRead(c, "deal-room-board", async (db) => {
		const { board, headline } = await readNextBoardWithHeadline(db, input);
		if (input.workspace !== "team") return board;

		const definition = await attempt(db, () => readOpenDealsDefinition(db));
		const open_deals = definition
			? await readOpenDeals(
					db,
					{ surface: "local_deals", owner: "all", shortcut: "all" },
					definition,
					await readOpenDealsDay(db),
					headline,
				)
			: { status: "unavailable" };
		return { ...board, open_deals };
	});
});

deals.get("/calendar/critical-dates", async (c): Promise<Response> => {
	const refused = checkFields(new URL(c.req.url).searchParams, []);
	if (refused) return refuse(c, refused);
	return c.env.DEALS_READ_SCHEMA === "next"
		? answerNextRead(c, "calendar-critical-dates", readNextCalendarDates)
		: answer(c, "calendar-critical-dates", readCalendarDates);
});

// The deal page's argument is its path, never a query field.
function dealArguments(url: string, deal?: string) {
	const params = new URL(url).searchParams;
	params.delete("deal");
	if (deal !== undefined) params.set("deal", deal);
	return params;
}

deals.get("/deals/", (c) =>
	refuse(
		c,
		checkFields(dealArguments(c.req.url), ["deal"]) ??
			new Refusal(400, "missing_required", { fields: ["deal"] }),
	),
);

deals.get("/deals/:deal{.+}", async (c): Promise<Response> => {
	const deal = c.req.param("deal");
	const refused = checkFields(dealArguments(c.req.url, deal), ["deal"]);
	if (refused) return refuse(c, refused);
	if (c.env.DEALS_READ_SCHEMA === "next") {
		return answerNextRead(c, "get-deal-room", async (db, userId) => {
			const detail = isUuid(deal)
				? await readNextDealDetail(db, deal, userId)
				: null;
			return !detail || "error" in detail
				? new Refusal(404, "not_found")
				: detail;
		});
	}
	return answer(c, "get-deal-room", async (db) => {
		const detail = await readDealDetail(db, deal);
		if (!("error" in detail)) return detail;
		return detail.error === "not_found"
			? new Refusal(404, "not_found")
			: lookupRefusal(detail);
	});
});

deals.get("/client-fit", async (c) => {
	const params = new URL(c.req.url).searchParams;
	const refused = checkFields(params, ["vertical", "city", "state"]);
	if (refused) return refuse(c, refused);
	return answerNextRead(c, "ideal-client-profile", async (db) => {
		const fit = await readClientFit(db, {
			vertical: params.get("vertical") || null,
			city: params.get("city") || null,
			state: params.get("state") || null,
		});
		// The old system's limit error was not public, so it answered generically.
		return "error" in fit ? new Refusal(422, "unhandled_verb_failure") : fit;
	});
});

deals.get("/capture-queue", async (c) => {
	const refused = checkFields(new URL(c.req.url).searchParams, []);
	return refused
		? refuse(c, refused)
		: answer(c, "capture-queue", readCaptureQueue);
});

// The old feed checked the partner, then the method, then the cursor, ignored
// any other query field and answered with bare error bodies.
deals.all("/pipeline/changes", async (c) => {
	if (c.req.method !== "GET")
		return c.json({ error: "method_not_allowed" }, 405);
	const given = new URL(c.req.url).searchParams.get("cursor") || "";
	const after = given ? decodeCursor(given) : null;
	if (after === undefined) return c.json({ error: "invalid_cursor" }, 400);
	const database = c.env.DATABASE;
	try {
		if (database)
			return c.json(
				await readSnapshot(database.connectionString, (db) =>
					readChanges(db, after, given),
				),
			);
	} catch (error) {
		console.warn("read failed:", failureKind(error));
	}
	// The old feed answered any failure this way, a missing database included.
	return refuse(c, new Refusal(503, "database_unavailable"));
});
