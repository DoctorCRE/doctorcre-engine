import { Hono } from "hono";
import { LEAD_GROUPS, type QuietFollowUps } from "../../shared/leads.ts";
import {
	answer,
	answerNextRead,
	checkFields,
	Refusal,
	refuse,
} from "../answer.ts";
import { documentTextRequest } from "../attachments.ts";
import type { Stamp } from "../next-save.ts";
import type { DatabaseEnv } from "../reader.ts";
import { isUuid } from "../uuid.ts";
import { readNextLeadBoard, readNextLeadCallList } from "./board.ts";
import { readLeadCounts } from "./counts.ts";
import {
	historyCursors,
	readNextLeadDetail,
	readNextLeadDocumentText,
} from "./detail.ts";
import { DEFAULT_CADENCE, readQuietFollowUps } from "./quiet-follow-ups.ts";
import { readReasonsToReachOut } from "./reasons-to-reach-out.ts";

const BOARD_FIELDS = [
	"workspace",
	"group",
	"lead_id",
	"correspondence_cursor",
	"stage_history_cursor",
];
const QUIET_FIELDS = ["lead_days", "vendor_days", "owner_slug"];
const REASON_FIELDS = ["limit", "before_id"];
const BEFORE_ID = /^[1-9][0-9]{0,18}$/u;

type LeadsEnv = DatabaseEnv & {
	Variables: { stamp?: Stamp };
};

export const leads = new Hono<LeadsEnv>();

leads.get("/leads", async (c) => {
	const params = new URL(c.req.url).searchParams;
	const refused = checkFields(params, BOARD_FIELDS, {
		vocabularies: { workspace: ["leads"], group: LEAD_GROUPS },
		objects: { correspondence_cursor: ["occurred_at", "id"] },
	});
	if (refused) return refuse(c, refused);
	const cursors = historyCursors(params);
	// The old refusal of a cursor was not public, so it answered generically.
	if (!cursors) return refuse(c, new Refusal(400, "unhandled_verb_failure"));
	const leadId = params.get("lead_id");
	const group = LEAD_GROUPS.find((key) => key === params.get("group"));
	const signedInPartner = c.get("stamp")?.user !== undefined;
	const asOf = new Date().toISOString();
	return answerNextRead(c, "lead-board", async (db, id) => {
		const viewer = signedInPartner ? id : undefined;
		const board =
			leadId && !group
				? await readNextLeadDetail(db, leadId, cursors, { viewer, asOf })
				: await readNextLeadBoard(db, group, viewer, asOf);
		if ("error" in board) return new Refusal(422, "unhandled_verb_failure");
		return board;
	});
});

leads.get("/leads/:lead/documents/:document/text", async (c) => {
	const args = documentTextRequest(new URL(c.req.url).searchParams);
	if (args instanceof Refusal) return refuse(c, args);
	const { lead, document } = c.req.param();
	if (!isUuid(lead) || !isUuid(document))
		return refuse(c, new Refusal(404, "not_found"));
	return answerNextRead(
		c,
		"lead-board",
		async (db) =>
			(await readNextLeadDocumentText(db, {
				lead,
				document,
				...(args.extraction && { extraction: args.extraction }),
			})) ?? new Refusal(404, "not_found"),
	);
});

leads.get("/leads/counts", async (c) => {
	const refused = checkFields(new URL(c.req.url).searchParams, []);
	if (refused) return refuse(c, refused);
	return answerNextRead(c, "lead-counts", (db) => readLeadCounts(db));
});

leads.get("/leads/call-list", async (c) => {
	const refused = checkFields(new URL(c.req.url).searchParams, []);
	if (refused) return refuse(c, refused);
	const signedInPartner = c.get("stamp")?.user !== undefined;
	const asOf = new Date().toISOString();
	return answerNextRead(c, "lead-board", (db, id) =>
		readNextLeadCallList(
			db,
			c.get("partner").slug,
			signedInPartner ? id : undefined,
			asOf,
		),
	);
});

leads.get("/leads/:lead", async (c) => {
	const lead = c.req.param("lead");
	if (!isUuid(lead)) return refuse(c, new Refusal(404, "not_found"));
	const cursors = historyCursors(new URL(c.req.url).searchParams);
	if (!cursors) return refuse(c, new Refusal(400, "unhandled_verb_failure"));
	const signedInPartner = c.get("stamp")?.user !== undefined;
	const asOf = new Date().toISOString();
	return answerNextRead(c, "lead-board", async (db, id) => {
		const board = await readNextLeadDetail(db, lead, cursors, {
			exact: true,
			viewer: signedInPartner ? id : undefined,
			asOf,
		});
		if ("error" in board) return new Refusal(422, "unhandled_verb_failure");
		if (!("detail" in board) || !board.detail)
			return new Refusal(404, "not_found");
		return board;
	});
});

leads.get("/quiet-follow-ups", async (c) => {
	const params = new URL(c.req.url).searchParams;
	const refused = checkFields(params, QUIET_FIELDS, {
		numbers: ["lead_days", "vendor_days"],
	});
	if (refused) return refuse(c, refused);
	// The old read checked neither whole numbers nor their 1 to 365 range.
	const lead_days = Number(
		params.get("lead_days") ?? DEFAULT_CADENCE.lead_days,
	);
	const vendor_days = Number(
		params.get("vendor_days") ?? DEFAULT_CADENCE.vendor_days,
	);
	const [ownerSlug = null, ...more] = params.getAll("owner_slug");
	// Its own error code was not public, so the old system answered generically.
	if (
		more.length > 0 ||
		(ownerSlug !== null && (!ownerSlug.trim() || ownerSlug.length > 100))
	)
		return refuse(c, new Refusal(422, "unhandled_verb_failure"));
	return answerNextRead(c, "quiet-follow-ups", async (db) => {
		const quiet = await readQuietFollowUps(
			db,
			{ lead_days, vendor_days },
			ownerSlug,
		);
		return "error" in quiet
			? new Refusal(422, "unhandled_verb_failure")
			: (quiet satisfies QuietFollowUps);
	});
});

leads.get("/reasons-to-reach-out", async (c) => {
	const params = new URL(c.req.url).searchParams;
	const refused = checkFields(params, REASON_FIELDS, { numbers: ["limit"] });
	if (refused) return refuse(c, refused);
	const limit = Number(params.get("limit") ?? 25);
	const [before_id = null, ...more] = params.getAll("before_id");
	// The old schema check refused with a private code, so it answered generically.
	if (
		!Number.isInteger(limit) ||
		limit < 1 ||
		limit > 100 ||
		more.length > 0 ||
		(before_id !== null && !BEFORE_ID.test(before_id))
	)
		return refuse(c, new Refusal(400, "unhandled_verb_failure"));
	return answer(c, "list-practice-origination", (db) =>
		readReasonsToReachOut(db, { limit, before_id }),
	);
});
