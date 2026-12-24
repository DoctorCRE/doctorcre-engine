import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import type { Transaction } from "kysely";
import { z } from "zod";
import {
	bookModes,
	type Command,
	contexts,
	parseEvidenceId,
	recordId,
	type Subject,
	services,
	subject,
	views,
} from "../../shared/relationships-core.ts";
import { dealOriginCommand } from "../../shared/relationships-origin.ts";
import {
	seatAnswerCommand,
	seatBookQuery,
	seatChoiceCommand,
	seatOfferCommand,
} from "../../shared/relationships-team.ts";
import { answerNextRead, Refusal, refuse } from "../answer.ts";
import type { JsonObject } from "../database.d.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { readContactEvidence } from "./contact-evidence.ts";
import { readOriginEvidence, saveDealOrigin } from "./origin.ts";
import { readRecordDecision } from "./record.ts";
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
const unavailable = () => new Refusal(404, "view_unavailable");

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
	if (data.view !== "team" || data.mode !== "seats") return unavailable();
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
	const party = await db
		.selectFrom("party as p")
		.leftJoin("party_role as r", (join) =>
			join.onRef("r.party_id", "=", "p.id").on("r.role", "=", about.context),
		)
		.select("r.role")
		.where("p.id", "=", about.id)
		.executeTakeFirst();
	if (!party) return new Refusal(404, "not_found");
	return party.role ? undefined : mismatched();
}

function decisionRead(given: object): Read | Refusal {
	const query = decisionQuery.safeParse(given).data;
	if (!query) return invalid();
	const about = subjectOf(query);
	if (!about) return mismatched();
	const { form, view, exclude_people, exclude_firms } = query;
	if (form === "map" && view !== "team") return unavailable();
	return async (db) =>
		(await subjectRefusal(db, about)) ??
		(form === "record"
			? readRecordDecision(db, about)
			: readTeamDecision(db, about, {
					people: exclude_people,
					firms: exclude_firms,
				}));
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
		default:
			return unavailable();
	}
}

const answer = async (c: Context<NextSaveEnv>, read: Read | Refusal) =>
	read instanceof Refusal
		? refuse(c, read)
		: answerNextRead(c, "read-relationships", read);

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

const privately = createMiddleware(async (c, next) => {
	c.header("Cache-Control", "private, no-store");
	await next();
});

export const relationshipViews = new Hono<NextSaveEnv>()
	.get("/relationships/book", privately, (c) => answer(c, bookRead(queryOf(c))))
	.get("/relationships/decision", privately, (c) =>
		answer(c, decisionRead(queryOf(c))),
	)
	.get("/relationships/evidence/:id", privately, (c) =>
		answer(c, evidenceRead(c.req.param("id"))),
	)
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
	);
