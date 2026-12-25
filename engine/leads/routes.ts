import { Hono } from "hono";
import type { Transaction } from "kysely";
import {
	LEAD_GROUPS,
	type NextLeadDetail,
	type NextLeadWorkspace,
	type QuietFollowUps,
} from "../../shared/leads.ts";
import { insightSubjectKey } from "../../shared/record-insight.ts";
import {
	answer,
	answerNextRead,
	checkFields,
	Refusal,
	refuse,
} from "../answer.ts";
import { documentTextRequest } from "../attachments.ts";
import type { DB as NextDB } from "../next-database.d.ts";
import type { Stamp } from "../next-save.ts";
import type { DatabaseEnv } from "../reader.ts";
import { readRecordInsights } from "../record-insights/read.ts";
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

type NextLeadWorkspaceRead = NextLeadWorkspace & {
	detail?: NextLeadDetail | null;
};

async function enrichLeadDetail(
	db: Transaction<NextDB>,
	viewer: string,
	board: NextLeadWorkspaceRead,
): Promise<NextLeadWorkspaceRead> {
	const detail = board.detail;
	if (
		!detail ||
		!isUuid(detail.party_id) ||
		detail.do_not_contact ||
		detail.is_client ||
		detail.linked_client ||
		detail.stage === "archived"
	)
		return board;
	const subject = { kind: "lead", id: detail.party_id } as const;
	// readRecordInsights isolates the optional read inside a savepoint.
	const insights = await readRecordInsights(
		db,
		viewer,
		[subject],
		board.generated_at,
	);
	const insight = insights.get(insightSubjectKey(subject));
	return insight ? { ...board, detail: { ...detail, insight } } : board;
}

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
	return answerNextRead(c, "lead-board", async (db, viewer) => {
		const board =
			leadId && !group
				? await readNextLeadDetail(db, leadId, cursors)
				: await readNextLeadBoard(db, group);
		if ("error" in board) return new Refusal(422, "unhandled_verb_failure");
		return leadId && !group && signedInPartner
			? enrichLeadDetail(db, viewer, board)
			: (board satisfies NextLeadWorkspaceRead);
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
	return answerNextRead(c, "lead-board", (db) =>
		readNextLeadCallList(db, c.get("partner").slug),
	);
});

leads.get("/leads/:lead", async (c) => {
	const lead = c.req.param("lead");
	if (!isUuid(lead)) return refuse(c, new Refusal(404, "not_found"));
	const cursors = historyCursors(new URL(c.req.url).searchParams);
	if (!cursors) return refuse(c, new Refusal(400, "unhandled_verb_failure"));
	const signedInPartner = c.get("stamp")?.user !== undefined;
	return answerNextRead(c, "lead-board", async (db, viewer) => {
		const board = await readNextLeadDetail(db, lead, cursors, { exact: true });
		if ("error" in board) return new Refusal(422, "unhandled_verb_failure");
		if (!("detail" in board) || !board.detail)
			return new Refusal(404, "not_found");
		return signedInPartner ? enrichLeadDetail(db, viewer, board) : board;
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
