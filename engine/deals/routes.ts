import { Hono } from "hono";
import { sql } from "kysely";
import { BOARD_INCLUDES, WORKSPACES } from "../../shared/deals.ts";
import {
	answer,
	answerNextRead,
	checkFields,
	Refusal,
	refuse,
} from "../answer.ts";
import { documentTextRequest } from "../attachments.ts";
import { failureKind } from "../failure.ts";
import type { NextSaveEnv } from "../next-door.ts";
import { readLocalOpenDeals } from "../ontology/open-deals.ts";
import { type DatabaseEnv, readSnapshot } from "../reader.ts";
import { isUuid } from "../uuid.ts";
import {
	activityFindQuery,
	decodeActivityFindCursor,
	readDealActivityMatches,
	readDealActivityMatchSource,
} from "./activity-find.ts";
import type { BoardInputs } from "./board.ts";
import {
	parseCalendarList,
	readCalendarList,
	readNextCalendarDates,
} from "./calendar.ts";
import { readCaptureQueue } from "./capture-queue.ts";
import { decodeCursor, readChanges } from "./changes.ts";
import { readClientFit, readPracticeFeasibility } from "./client-fit.ts";
import { dealDocumentComments } from "./document-comments.ts";
import { dealEmailDraft } from "./email-draft.ts";
import { readDealPhaseHistory } from "./field-history.ts";
import { readNextBoardWithHeadline } from "./next-board.ts";
import {
	readNextDealClosingRoom,
	readNextDealContractReview,
	readNextDealDocumentText,
	readNextDealEmailThread,
	readNextDealPage,
} from "./next-detail.ts";
import { readFilingDeals, readHomeDeals } from "./next-read.ts";
import { readDealWorkflowReferences } from "./plan-read.ts";
import { rfpLoi } from "./rfp-loi.ts";
import { dealRequirements } from "./space-needs.ts";

const notFound = () => new Refusal(404, "not_found");
const noQuery = (url: string) => checkFields(new URL(url).searchParams, []);

export const dealSourceReads = new Hono<DatabaseEnv & NextSaveEnv>()
	.route("/", dealDocumentComments)
	.route("/", dealEmailDraft)
	.route("/", rfpLoi)
	.route("/", dealRequirements)
	.get("/calendar/list", async (c): Promise<Response> => {
		const input = parseCalendarList(new URL(c.req.url).searchParams);
		if (input instanceof Refusal) return refuse(c, input);
		return answerNextRead(c, "calendar-critical-dates", (db, userId) =>
			readCalendarList(db, userId, input),
		);
	})
	.get("/deals/step-owners", async (c): Promise<Response> => {
		const refused = noQuery(c.req.url);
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
		if (!isUuid(deal)) return refuse(c, notFound());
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
				})) ?? notFound(),
		);
	})
	.get("/deals/:deal/activity/:activity", async (c): Promise<Response> => {
		const refused = noQuery(c.req.url);
		if (refused) return refuse(c, refused);
		const { deal, activity } = c.req.param();
		if (!isUuid(deal) || !isUuid(activity)) return refuse(c, notFound());
		return answerNextRead(
			c,
			"get-deal-room",
			async (db, userId) =>
				(await readDealActivityMatchSource(db, userId, { deal, activity })) ??
				notFound(),
		);
	})
	.get("/deals/:deal/field-history/:field", async (c): Promise<Response> => {
		const refused = noQuery(c.req.url);
		if (refused) return refuse(c, refused);
		const { deal, field } = c.req.param();
		if (!isUuid(deal) || field !== "phase") return refuse(c, notFound());
		return answerNextRead(
			c,
			"read-changes",
			async (db) => (await readDealPhaseHistory(db, deal)) ?? notFound(),
		);
	})
	.get(
		"/deals/:deal/documents/:document/text",
		async (c): Promise<Response> => {
			const args = documentTextRequest(new URL(c.req.url).searchParams);
			if (args instanceof Refusal) return refuse(c, args);
			const { deal, document } = c.req.param();
			if (!isUuid(deal) || !isUuid(document)) return refuse(c, notFound());
			return answerNextRead(
				c,
				"read-deal-document-text",
				async (db) =>
					(await readNextDealDocumentText(db, {
						deal,
						document,
						...(args.extraction && { extraction: args.extraction }),
					})) ?? notFound(),
			);
		},
	)
	.get("/deals/:deal/emails/:email", async (c): Promise<Response> => {
		const refused = noQuery(c.req.url);
		if (refused) return refuse(c, refused);
		const { deal, email } = c.req.param();
		if (!isUuid(deal) || !isUuid(email)) return refuse(c, notFound());
		return answerNextRead(
			c,
			"read-deal-email-thread",
			async (db, userId) =>
				(await readNextDealEmailThread(db, userId, { deal, email })) ??
				notFound(),
		);
	});

export const deals = new Hono<
	DatabaseEnv & {
		Bindings: {
			CLIENT_PORTAL_ORIGIN?: string;
		};
	}
>();

deals.get("/deals", async (c): Promise<Response> => {
	const params = new URL(c.req.url).searchParams;
	const refused = checkFields(
		params,
		["workspace", "account_client_id", "include", "defer_timeline"],
		{
			vocabularies: {
				workspace: WORKSPACES,
				include: BOARD_INCLUDES,
				defer_timeline: ["true"],
			},
		},
	);
	if (refused) return refuse(c, refused);
	const given = params.get("workspace");
	const givenInclude = params.get("include");
	const include =
		BOARD_INCLUDES.find((value) => value === givenInclude) ?? "open";
	const input: BoardInputs = {
		partner: c.get("partner").slug,
		workspace: WORKSPACES.find((workspace) => workspace === given) ?? "all",
		account_client_id: params.get("account_client_id"),
		include,
		defer_timeline: params.get("defer_timeline") === "true",
	};
	return answerNextRead(c, "deal-room-board", async (db) => {
		const { board, headline } = await readNextBoardWithHeadline(
			db,
			input,
			c.env.CLIENT_PORTAL_ORIGIN,
		);
		if (
			input.workspace !== "team" ||
			include === "closed" ||
			include === "lost"
		)
			return board;

		return { ...board, open_deals: await readLocalOpenDeals(db, headline) };
	});
});

deals.get("/deals/filing-options", async (c): Promise<Response> => {
	const refused = noQuery(c.req.url);
	return refused
		? refuse(c, refused)
		: answerNextRead(c, "deal-room-board", readFilingDeals);
});

deals.get("/deals/home-context", async (c): Promise<Response> => {
	const refused = noQuery(c.req.url);
	return refused
		? refuse(c, refused)
		: answerNextRead(c, "deal-room-board", readHomeDeals);
});

deals.get("/calendar/critical-dates", async (c): Promise<Response> => {
	const refused = noQuery(c.req.url);
	if (refused) return refuse(c, refused);
	return answerNextRead(c, "calendar-critical-dates", readNextCalendarDates);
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

deals.get("/deals/:deal/workflow-references", async (c): Promise<Response> => {
	const refused = noQuery(c.req.url);
	if (refused) return refuse(c, refused);
	const deal = c.req.param("deal");
	if (!isUuid(deal)) return refuse(c, notFound());
	return answerNextRead(
		c,
		"get-deal-room",
		async (db) => (await readDealWorkflowReferences(db, deal)) ?? notFound(),
	);
});

for (const [section, readSection] of [
	["contract-review", readNextDealContractReview],
	["closing-room", readNextDealClosingRoom],
] as const) {
	deals.get(`/deals/:deal/${section}`, async (c): Promise<Response> => {
		const refused = noQuery(c.req.url);
		if (refused) return refuse(c, refused);
		const deal = c.req.param("deal");
		if (!isUuid(deal)) return refuse(c, notFound());
		return answerNextRead(
			c,
			"get-deal-room",
			async (db, userId) => (await readSection(db, deal, userId)) ?? notFound(),
		);
	});
}

deals.get("/deals/:deal{.+}", async (c): Promise<Response> => {
	const deal = c.req.param("deal");
	const params = dealArguments(c.req.url, deal);
	const refused = checkFields(params, ["deal", "defer_sections"], {
		vocabularies: { defer_sections: ["true"] },
	});
	if (refused) return refuse(c, refused);
	return answerNextRead(c, "get-deal-room", async (db, userId) => {
		const page = isUuid(deal)
			? await readNextDealPage(
					db,
					deal,
					userId,
					c.env.CLIENT_PORTAL_ORIGIN,
					params.has("defer_sections"),
				)
			: null;
		return !page || "error" in page ? notFound() : page;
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

deals.get("/practice-feasibility", async (c) => {
	const params = new URL(c.req.url).searchParams;
	const refused = checkFields(params, ["deal_id"]);
	if (refused) return refuse(c, refused);
	const deal = params.get("deal_id");
	if (!deal)
		return refuse(
			c,
			new Refusal(400, "missing_required", { fields: ["deal_id"] }),
		);
	if (!isUuid(deal)) return refuse(c, new Refusal(400, "invalid_field_value"));
	return answerNextRead(
		c,
		"read-practice-feasibility",
		async (db) => (await readPracticeFeasibility(db, deal)) ?? notFound(),
	);
});

deals.get("/capture-queue", async (c) => {
	const refused = noQuery(c.req.url);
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
	// The old feed answered any failure this way, a missing database included.
	const unavailable = new Refusal(503, "database_unavailable");
	if (!database) return refuse(c, unavailable);
	try {
		return c.json(
			await readSnapshot(database.connectionString, (db) =>
				readChanges(db, after, given),
			),
		);
	} catch (error) {
		return refuse(c, unavailable, undefined, { kind: failureKind(error) });
	}
});
