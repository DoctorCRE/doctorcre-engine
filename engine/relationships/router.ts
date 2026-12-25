import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import type { Transaction } from "kysely";
import { z } from "zod";
import { PARTNERS, type Partner } from "../../shared/directory.ts";
import {
	bookModes,
	type Command,
	contexts,
	parseEvidenceId,
	partyRoles,
	recordId,
	type Subject,
	services,
	subject,
	views,
} from "../../shared/relationships-core.ts";
import { coverageBookQuery } from "../../shared/relationships-coverage.ts";
import {
	askCommand,
	askResponseCommand,
	introBookQuery,
	namePermissionEndCommand,
} from "../../shared/relationships-intro.ts";
import { dealOriginCommand } from "../../shared/relationships-origin.ts";
import {
	offSystemCommand,
	outcomeCommand,
	refBookQuery,
} from "../../shared/relationships-ref.ts";
import {
	reviewDecisionCommand,
	reviewQuery,
} from "../../shared/relationships-review.ts";
import {
	seatAnswerCommand,
	seatBookQuery,
	seatChoiceCommand,
	seatOfferCommand,
} from "../../shared/relationships-team.ts";
import { answerNextRead, Refusal, refuse } from "../answer.ts";
import type { JsonObject } from "../database.d.ts";
import type { DB } from "../next-database.d.ts";
import {
	answerNextSave,
	answerStampedRead,
	type NextSaveEnv,
} from "../next-door.ts";
import { isOneOf } from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import { readAskEvidence, saveAskResponse, saveConnectorAsk } from "./ask.ts";
import { readContactEvidence } from "./contact-evidence.ts";
import { readCoverageBook, readOriginReview } from "./coverage.ts";
import {
	readIntroBook,
	readIntroDecision,
	readLinkEvidence,
} from "./intro-routes.ts";
import { readRefBook, readRefDecision } from "./ledger.ts";
import {
	readPermissionEvidence,
	saveNamePermissionEnd,
} from "./name-permission.ts";
import { readOriginEvidence, saveDealOrigin } from "./origin.ts";
import {
	readOutcomeEvidence,
	saveOffSystem,
	saveReferralOutcome,
} from "./outcome.ts";
import { readRecordDecision } from "./record.ts";
import {
	readClaimReview,
	readIntroductionEvidence,
	saveClaimReview,
} from "./review.ts";
import {
	readOfferEvidence,
	readSeatEvidence,
	readTeamBook,
	readTeamDecision,
	saveSeatAnswer,
	saveSeatChoice,
	saveSeatOffer,
} from "./team.ts";

type Read = (db: Transaction<DB>) => Promise<object>;

const invalid = () => new Refusal(400, "invalid_field_value");
const mismatched = () => new Refusal(400, "context_mismatch");

const lists = new Set(["exclude_people", "exclude_firms"]);
// A single value sent twice stays a list, which its schema refuses.
function queryOf(c: Context) {
	return Object.fromEntries(
		Object.entries(c.req.queries()).map(([name, values]) => [
			name,
			lists.has(name) || values.length > 1 ? values : values[0],
		]),
	);
}

const bookView = z.object({ view: z.enum(views), mode: z.string() });

function bookRead(query: object): Read | Refusal {
	const { data } = bookView.safeParse(query);
	const modes: readonly string[] = data ? bookModes[data.view] : [];
	if (!data || !modes.includes(data.mode)) return invalid();
	if (data.view === "intro") {
		const targets = introBookQuery.safeParse(query).data;
		return targets ? (db) => readIntroBook(db, targets) : invalid();
	}
	if (data.view === "ref") {
		const sources = refBookQuery.safeParse(query).data;
		return sources ? (db) => readRefBook(db, sources) : invalid();
	}
	if (data.mode === "coverage") {
		const coverage = coverageBookQuery.safeParse(query).data;
		return coverage ? (db) => readCoverageBook(db, coverage) : invalid();
	}
	const seats = seatBookQuery.safeParse(query).data;
	return seats ? (db) => readTeamBook(db, seats) : invalid();
}

const decisionQuery = z.strictObject({
	view: z.enum(views),
	node: z.templateLiteral([z.enum(["party", "deal"]), ":", recordId]),
	context: z.enum(contexts),
	service: z.enum(services).optional(),
	exclude_people: z.array(recordId).default([]),
	exclude_firms: z.array(recordId).default([]),
	form: z.enum(["map", "record"]).default("map"),
});

function subjectOf({ node, context, service }: z.infer<typeof decisionQuery>) {
	const [kind, id] = node.split(":");
	return subject.safeParse({
		kind,
		id,
		...(service && { service }),
		...((kind !== "deal" || context !== "deal") && { context }),
	}).data;
}

async function subjectRefusal(db: Transaction<DB>, about: Subject) {
	if (about.kind === "deal") {
		const deal = await db
			.selectFrom("deal")
			.select("id")
			.where("id", "=", about.id)
			.executeTakeFirst();
		return deal ? undefined : new Refusal(404, "not_found");
	}
	const rows = await db
		.selectFrom("party as p")
		.leftJoin("party_role as r", (join) =>
			join.onRef("r.party_id", "=", "p.id").on("r.role", "in", partyRoles),
		)
		.select("r.role")
		.where("p.id", "=", about.id)
		.execute();
	if (!rows.length) return new Refusal(404, "not_found");
	return rows.some(({ role }) => (role ?? "contact") === about.context)
		? undefined
		: mismatched();
}

function decisionRead(given: object, viewer: Partner): Read | Refusal {
	const query = decisionQuery.safeParse(given).data;
	if (!query) return invalid();
	const about = subjectOf(query);
	if (!about) return mismatched();
	const { form, view, exclude_people, exclude_firms } = query;
	const exclusions = { people: exclude_people, firms: exclude_firms };
	const checked =
		(read: Read): Read =>
		async (db) =>
			(await subjectRefusal(db, about)) ?? read(db);
	if (form === "record") return checked((db) => readRecordDecision(db, about));
	switch (view) {
		case "team":
			return checked((db) => readTeamDecision(db, about, exclusions));
		case "intro":
			return about.kind === "party"
				? checked((db) => readIntroDecision(db, about, exclusions, viewer))
				: mismatched();
		case "ref":
			return about.kind === "party"
				? checked((db) => readRefDecision(db, about))
				: mismatched();
	}
}

function evidenceRead(id: string): Read | Refusal {
	const evidence = parseEvidenceId(id);
	switch (evidence?.kind) {
		case undefined:
			return invalid();
		case "seat":
			return (db) => readSeatEvidence(db, evidence);
		case "offer":
			return (db) => readOfferEvidence(db, evidence.id);
		case "origin":
			return (db) => readOriginEvidence(db, evidence.id);
		case "contact":
			return (db) => readContactEvidence(db, evidence.id);
		case "link":
			return (db) => readLinkEvidence(db, evidence.id);
		case "ask":
			return (db) => readAskEvidence(db, evidence.id);
		case "permission":
			return (db) => readPermissionEvidence(db, evidence.id);
		case "outcome":
			return (db) => readOutcomeEvidence(db, evidence.id);
		case "introduction":
			return (db) => readIntroductionEvidence(db, evidence.id);
	}
}

const answer = async (c: Context<NextSaveEnv>, read: Read | Refusal) =>
	read instanceof Refusal
		? refuse(c, read)
		: answerNextRead(c, "read-relationships", read);

// The read role cannot see mail judgments, so these reads run as the Engine for the stamped partner.
const answerFromMail = async (c: Context<NextSaveEnv>, read: Read | Refusal) =>
	read instanceof Refusal
		? refuse(c, read)
		: answerStampedRead(c, async (tx) => {
				const answered = await read(tx);
				if (answered instanceof Refusal) throw new SaveRefusal(answered);
				return answered;
			});

const save = <Request extends JsonObject>(
	c: Context<NextSaveEnv>,
	command: Command,
	schema: z.ZodType<Request>,
	change: (tx: Transaction<DB>, request: Request) => Promise<JsonObject>,
) =>
	answerNextSave(
		c,
		command,
		(body) => schema.safeParse(body).data ?? invalid(),
		change,
	);

// The path names the row, so it is part of the request a receipt remembers.
const saveOn = <Request extends JsonObject>(
	c: Context<NextSaveEnv>,
	command: Command,
	schema: z.ZodType<Request>,
	change: (
		tx: Transaction<DB>,
		request: Request & { id: string },
	) => Promise<JsonObject>,
) =>
	answerNextSave(
		c,
		command,
		(body) => {
			const request = schema.safeParse(body).data;
			const id = recordId.safeParse(c.req.param("id")).data;
			return request && id ? { ...request, id } : invalid();
		},
		change,
	);

const privately = createMiddleware(async (c, next) => {
	c.header("Cache-Control", "private, no-store");
	await next();
});

export const relationshipBooks = new Hono<NextSaveEnv>().get(
	"/relationships/book",
	privately,
	(c) => answer(c, bookRead(queryOf(c))),
);

export const relationshipViews = new Hono<NextSaveEnv>()
	.get("/relationships/decision", privately, (c) => {
		const viewer = c.get("partner").slug;
		return answer(
			c,
			isOneOf(PARTNERS, viewer)
				? decisionRead(queryOf(c), viewer)
				: new Refusal(403, "AUTHORIZATION_REFUSED"),
		);
	})
	.get("/relationships/evidence/:id", privately, (c) => {
		const id = c.req.param("id");
		const fromMail = parseEvidenceId(id)?.kind === "introduction";
		return (fromMail ? answerFromMail : answer)(c, evidenceRead(id));
	})
	.get("/relationships/review", privately, (c) => {
		const { data } = reviewQuery.safeParse(queryOf(c));
		if (!data) return answer(c, invalid());
		const { mode, ...page } = data;
		return mode === "claims"
			? answerFromMail(c, (tx) => readClaimReview(tx, { mode, ...page }))
			: answer(c, (db) => readOriginReview(db, { mode, ...page }));
	})
	.post("/relationships/seat-answer", privately, (c) =>
		save(c, "seat-answer", seatAnswerCommand, saveSeatAnswer),
	)
	.post("/relationships/seat-offer", privately, (c) =>
		save(c, "seat-offer", seatOfferCommand, saveSeatOffer),
	)
	.post("/relationships/seat-choice", privately, (c) =>
		save(c, "seat-choice", seatChoiceCommand, saveSeatChoice),
	)
	.post("/relationships/deal-origin", privately, (c) =>
		save(c, "deal-origin", dealOriginCommand, saveDealOrigin),
	)
	.post("/relationships/ask", privately, (c) =>
		save(c, "ask", askCommand, saveConnectorAsk),
	)
	.post("/relationships/ask/:id/response", privately, (c) =>
		saveOn(c, "ask-response", askResponseCommand, saveAskResponse),
	)
	.post("/relationships/name-permission/:id/end", privately, (c) =>
		saveOn(
			c,
			"name-permission-end",
			namePermissionEndCommand,
			saveNamePermissionEnd,
		),
	)
	.post("/relationships/review/:id", privately, (c) =>
		saveOn(c, "review", reviewDecisionCommand, saveClaimReview),
	)
	.post("/relationships/outcome", privately, (c) =>
		save(c, "outcome", outcomeCommand, saveReferralOutcome),
	)
	.post("/relationships/off-system", privately, (c) =>
		save(c, "off-system", offSystemCommand, saveOffSystem),
	);
