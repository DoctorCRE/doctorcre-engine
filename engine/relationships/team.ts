import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	type Action,
	type CommandReceipt,
	type Decision,
	day,
	type Evidence,
	type Exclusions,
	type Fact,
	recordId,
	type Subject,
	services,
} from "../../shared/relationships-core.ts";
import {
	type SeatAnswerCommand,
	type SeatBookQuery,
	type SeatChoiceCommand,
	type SeatOfferCommand,
	type SeatRow,
	seatStates,
	type TeamBody,
	type TeamBook,
} from "../../shared/relationships-team.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { ACTING_USER } from "../next-save.ts";
import { SaveRefusal, sortedHash } from "../save.ts";
import { candidatesFrom, readCandidateFacts, today } from "./candidates.ts";
import {
	readOffers,
	readRoster,
	readSeatRecords,
	type SeatKey,
	type SeatRecord,
	seatVersion,
} from "./team-seats.ts";

const noExclusions: Exclusions = { people: [], firms: [] };
const notFound = () => new Refusal(404, "not_found");
const mismatch = () => new Refusal(400, "context_mismatch");

function offerableNames(rows: Awaited<ReturnType<typeof readCandidateFacts>>) {
	const { shown, rest } = candidatesFrom(rows, noExclusions);
	return new Map(
		[...shown, ...rest].map(({ id, firms }) => [
			id,
			firms.length === 1 ? (firms[0]?.id ?? null) : null,
		]),
	);
}

/** Every seat on these deals, for the records that embed them. @public */
export async function readSeats(
	db: Transaction<DB>,
	dealIds: readonly string[],
): Promise<SeatRow[]> {
	return (await readSeatRecords(db, dealIds)).map(({ seat }) => seat);
}

const pageSize = 50;
const cursorShape = z.tuple([
	day.nullable(),
	z.string(),
	recordId,
	z.enum(services),
]);
type Cursor = z.infer<typeof cursorShape>;

function cursorOf(row: SeatRow): Cursor {
	return [row.due_on, row.deal.name, row.deal.id, row.service];
}

function readCursor(given: string): Cursor | undefined {
	try {
		return cursorShape.safeParse(JSON.parse(given)).data;
	} catch (error) {
		if (error instanceof SyntaxError) return undefined;
		throw error;
	}
}

function compare(a: Cursor, b: Cursor) {
	for (const [i, x] of a.entries()) {
		const y = b[i];
		if (x === y || y === undefined) continue;
		if (x === null) return 1;
		if (y === null) return -1;
		return x < y ? -1 : 1;
	}
	return 0;
}

async function matchingDeals(db: Transaction<DB>, { q, owner }: SeatBookQuery) {
	if (!q && !owner) return undefined;
	const match = (column: string) =>
		sql`strpos(lower(${sql.ref(column)}), lower(${q})) > 0`;
	const { rows } = await sql<{ ids: string[] | null }>`
		select array_agg(d.id) as ids from deal d join app_user u on u.id = d.owner_user_id
		where ${owner ? sql`u.slug = ${owner}` : sql`true`}
		${
			q
				? sql`and (
			${match("d.name")} or exists (
				select from deal_party dp join party p on p.id = dp.party_id
				where dp.deal_id = d.id and (${match("p.name")} or exists (
					select from party_company pc join party f on f.id = pc.company_id
					where pc.person_id = p.id and daterange(pc.started_on, pc.ended_on) @> ${today}
						and ${match("f.name")}
				))
			) or exists (
				select from deal_service_offer o join deal_service_offer_name n on n.offer_id = o.id
				join party p on p.id = n.provider_party_id left join party f on f.id = n.firm_party_id
				where o.deal_id = d.id and (${match("p.name")} or ${match("f.name")})
			)
		)`
				: sql``
		}
	`.execute(db);
	return rows[0]?.ids ?? [];
}

export async function readTeamBook(
	db: Transaction<DB>,
	query: SeatBookQuery,
): Promise<TeamBook | Refusal> {
	const cursor = query.cursor ? readCursor(query.cursor) : undefined;
	if (query.cursor && !cursor) return new Refusal(400, "invalid_field_value");
	const deals = await matchingDeals(db, query);
	const rows = (await readSeatRecords(db, deals))
		.map(({ seat }) => seat)
		.filter((row) => !query.kind || row.service === query.kind)
		.sort((a, b) => compare(cursorOf(a), cursorOf(b)));
	const counts = Map.groupBy(rows, (row) => row.state);
	const remaining = cursor
		? rows.filter((row) => compare(cursorOf(row), cursor) > 0)
		: rows;
	const page = remaining.slice(0, pageSize);
	const groups = Map.groupBy(page, (row) => row.state);
	const last = page.at(-1);
	return {
		view: "team",
		mode: "seats",
		groups: seatStates.flatMap((state) => {
			const count = counts.get(state)?.length;
			return count ? [{ state, count, rows: groups.get(state) ?? [] }] : [];
		}),
		total: rows.length,
		next_cursor:
			last && remaining.length > pageSize
				? JSON.stringify(cursorOf(last))
				: null,
	};
}

const headlines: Record<SeatRow["state"], string> = {
	open: "Ask what the client wants",
	has_own: "The client has their own provider",
	declined: "The client declined help",
	wants_names: "The client wants names",
	names_offered: "Names offered",
	chosen: "The client chose a provider",
};

function seatFact({ seat, facts }: SeatRecord): Fact {
	const answer = seat.state === "open" ? null : facts.answer;
	const sentence = answer
		? headlines[answer.answer]
		: "The deal plan calls for this service";
	const on = answer?.answered_on ?? null;
	return {
		id: `seat:${seat.deal.id}:${seat.service}`,
		text: seat.provider
			? `${sentence}. ${seat.provider.name} is on the deal.`
			: `${sentence}.`,
		on,
		precision: on ? "day" : "unknown",
		trust: "recorded",
		partner: answer?.partner ?? null,
	};
}

function offerFact(offer: TeamBody["offers"][number]): Fact {
	const by = offer.offered_by === "joe" ? "Joe" : "Dell";
	const names = new Intl.ListFormat("en-US").format(
		offer.names.map(({ name, firm }) =>
			firm ? `${name} at ${firm.name}` : name,
		),
	);
	return {
		id: `offer:${offer.id}`,
		text: names ? `${by} offered ${names}.` : `${by} recorded an offer.`,
		on: offer.offered_on,
		precision: "day",
		trust: "offered",
		partner: offer.offered_by,
	};
}

const canOffer = (state: SeatRow["state"]) =>
	state === "wants_names" || state === "names_offered";
const canChoose = (state: SeatRow["state"]) =>
	canOffer(state) || state === "chosen";

function seatActions(seat: SeatRow, hasCandidates: boolean): Action[] {
	const needsClient = seat.client ? null : "Add a client to this deal first.";
	return [
		{
			command: "seat-answer",
			label: "Record client answer",
			blocked: needsClient,
		},
		{
			command: "seat-offer",
			label: "Record names offered",
			blocked:
				needsClient ??
				(canOffer(seat.state)
					? hasCandidates
						? null
						: "Verify a provider first."
					: "Available when the client wants names."),
		},
		{
			command: "seat-choice",
			label: "Record client choice",
			blocked:
				needsClient ??
				(canChoose(seat.state)
					? null
					: "Record that the client wants names first."),
		},
	];
}

async function partyDecision(
	db: Transaction<DB>,
	subject: Extract<Subject, { kind: "party" }>,
): Promise<Decision<TeamBody> | Refusal> {
	if (subject.context === "lead" || subject.context === "contact")
		return mismatch();
	const about = await db
		.selectFrom("party")
		.select("name")
		.where("id", "=", subject.id)
		.executeTakeFirst();
	if (!about) return notFound();
	const { rows } = await sql<{ deal_id: string }>`
		select deal_id from deal_party where party_id = ${subject.id}
			and ${subject.context === "client" ? sql`role = 'client'` : sql`role in (select slug from role where 'vendor' in (slug, category_of))`}
		${
			subject.context === "vendor"
				? sql`union
			select o.deal_id from deal_service_offer o join deal_service_offer_name n on n.offer_id = o.id
			where n.provider_party_id = ${subject.id}`
				: sql``
		}
	`.execute(db);
	const records = await readSeatRecords(
		db,
		rows.map(({ deal_id }) => deal_id),
	);
	return {
		view: "team",
		subject,
		headline: about.name,
		reason: records.length
			? "Open service needs on related deals."
			: "No open service needs on related deals.",
		limit: null,
		facts: records.map(seatFact),
		actions: [],
		body: {
			seat: null,
			seats: records.map(({ seat }) => seat),
			roster: [],
			offers: [],
			candidates: null,
		},
		version: sortedHash({ subject }),
	};
}

export async function readTeamDecision(
	db: Transaction<DB>,
	subject: Subject,
	exclusions: Exclusions,
): Promise<Decision<TeamBody> | Refusal> {
	if (subject.kind === "party") return partyDecision(db, subject);
	const deal = await db
		.selectFrom("deal")
		.select("name")
		.where("id", "=", subject.id)
		.executeTakeFirst();
	if (!deal) return notFound();
	const [records, roster] = await Promise.all([
		readSeatRecords(db, [subject.id]),
		readRoster(db, subject.id),
	]);
	const service = subject.service ?? records[0]?.seat.service;
	const active = records.find(({ seat }) => seat.service === service);
	const seat = active?.seat ?? null;
	const offers = service
		? await readOffers(db, { seat: { deal_id: subject.id, service } })
		: [];
	const names = await candidateFactsForSeat(db, active);
	const candidates = seat ? candidatesFrom(names, exclusions) : null;
	const limit =
		seat?.client === null
			? "Client unknown"
			: seat?.market === null
				? seat.imported_place
					? `Outside our markets (${seat.imported_place})`
					: "Market unknown"
				: null;
	return {
		view: "team",
		subject,
		headline: seat ? headlines[seat.state] : deal.name,
		reason: seat
			? "The current deal plan calls for this service."
			: "There is no open need to show.",
		limit,
		facts: [...(active ? [seatFact(active)] : []), ...offers.map(offerFact)],
		actions: seat ? seatActions(seat, !!candidates?.people) : [],
		body: {
			seat,
			seats: records.map(({ seat }) => seat),
			roster,
			offers,
			candidates,
		},
		version: seatVersion(
			{ deal_id: subject.id, service: service ?? null },
			active,
			offerableNames(names),
		),
	};
}

function evidenceOf(
	fact: Fact,
	provenance: string,
	corrections: Action[],
): Evidence {
	const { text, ...fields } = fact;
	return {
		...fields,
		sentence: text,
		provenance,
		disagreement: null,
		corrections,
	};
}

export async function readSeatEvidence(
	db: Transaction<DB>,
	key: SeatKey,
): Promise<Evidence | Refusal> {
	const record = await getSeat(db, key);
	if (record) {
		const fact = seatFact(record);
		return evidenceOf(
			fact,
			fact.on ? "Client answer on the deal" : "Open deal plan steps",
			[
				{
					command: "seat-answer",
					label: "Correct client answer",
					blocked: record.seat.client
						? null
						: "Add a client to this deal first.",
				},
			],
		);
	}
	const saved = await db
		.selectFrom("deal_service_answer as a")
		.leftJoin("app_user as actor", "actor.id", "a.changed_by_user_id")
		.select([
			"a.answer",
			"actor.slug",
			sql<string>`a.answered_on::text`.as("on"),
		])
		.where("a.deal_id", "=", key.deal_id)
		.where("a.service", "=", key.service)
		.executeTakeFirst();
	return saved
		? evidenceOf(
				{
					id: `seat:${key.deal_id}:${key.service}`,
					text: `${saved.answer === "has_own" ? headlines.has_own : saved.answer === "declined" ? headlines.declined : headlines.wants_names}.`,
					on: saved.on,
					precision: "day",
					trust: "recorded",
					partner:
						saved.slug === "joe" || saved.slug === "dell" ? saved.slug : null,
				},
				"Previous client answer on the deal",
				[],
			)
		: notFound();
}

export async function readOfferEvidence(
	db: Transaction<DB>,
	offerId: string,
): Promise<Evidence | Refusal> {
	const [offer] = await readOffers(db, { offerId });
	return offer
		? evidenceOf(offerFact(offer), "Recorded deal service offer", [])
		: notFound();
}

async function getSeat(db: Transaction<DB>, key: SeatKey) {
	return (await readSeatRecords(db, [key.deal_id])).find(
		({ seat }) => seat.service === key.service,
	);
}

const conflict = (current_version: string) =>
	new SaveRefusal(new Refusal(409, "version_conflict", { current_version }));
const ineligible = (party_id: string) =>
	new SaveRefusal(new Refusal(422, "provider_ineligible", { party_id }));

function candidateFactsForSeat(
	db: Transaction<DB>,
	record: SeatRecord | undefined,
) {
	const seat = record?.seat;
	return seat
		? readCandidateFacts(db, { deal_id: seat.deal.id, service: seat.service })
		: [];
}

async function lockSeat(
	tx: Transaction<DB>,
	command: SeatKey & { version: string },
) {
	const deal = await tx
		.selectFrom("deal")
		.select("id")
		.where("id", "=", command.deal_id)
		.forNoKeyUpdate()
		.executeTakeFirst();
	if (!deal) throw new SaveRefusal(notFound());
	const record = await getSeat(tx, command);
	const offerable = offerableNames(await candidateFactsForSeat(tx, record));
	const version = seatVersion(command, record, offerable);
	if (command.version !== version) throw conflict(version);
	if (!record) throw new SaveRefusal(notFound());
	const client = record.seat.client;
	if (!client) throw new SaveRefusal(mismatch());
	return { ...record, client, version, offerable };
}

async function receipt(
	tx: Transaction<DB>,
	key: SeatKey,
	offerable: ReadonlyMap<string, string | null>,
): Promise<CommandReceipt> {
	return { version: seatVersion(key, await getSeat(tx, key), offerable) };
}

export async function saveSeatAnswer(
	tx: Transaction<DB>,
	command: SeatAnswerCommand,
): Promise<CommandReceipt> {
	const { client, facts, offerable } = await lockSeat(tx, command);
	const { deal_id, service, answer } = command;
	if (answer === "open") {
		if (facts.offer_clients.length)
			throw new SaveRefusal(new Refusal(409, "names_already_offered"));
		await tx
			.deleteFrom("deal_service_answer")
			.where("deal_id", "=", deal_id)
			.where("service", "=", service)
			.execute();
	} else {
		const provider_party_id =
			answer === "has_own"
				? (command.provider_party_id?.toLowerCase() ?? null)
				: null;
		if (
			provider_party_id &&
			(provider_party_id === client.id ||
				!facts.service_roster.includes(provider_party_id))
		) {
			throw ineligible(provider_party_id);
		}
		const values = {
			client_party_id: client.id,
			answer,
			provider_party_id,
			answered_on: today,
		};
		await tx
			.insertInto("deal_service_answer")
			.values({ deal_id, service, ...values, changed_at: sql<string>`now()` })
			.onConflict((row) =>
				row.columns(["deal_id", "service"]).doUpdateSet(values),
			)
			.execute();
	}
	return receipt(tx, command, offerable);
}

export async function saveSeatOffer(
	tx: Transaction<DB>,
	command: SeatOfferCommand,
): Promise<CommandReceipt> {
	const { client, seat, version, offerable } = await lockSeat(tx, command);
	if (!canOffer(seat.state)) throw conflict(version);
	const ids = new Set(command.provider_party_ids.map((id) => id.toLowerCase()));
	if (ids.size !== command.provider_party_ids.length)
		throw new SaveRefusal(new Refusal(400, "invalid_field_value"));
	const names = Array.from(ids, (id, index) => {
		const firm_party_id = offerable.get(id);
		if (firm_party_id === undefined) throw ineligible(id);
		return { provider_party_id: id, position: index + 1, firm_party_id };
	});
	const offer = await tx
		.insertInto("deal_service_offer")
		.values({
			deal_id: command.deal_id,
			service: command.service,
			client_party_id: client.id,
			offered_by_user_id: ACTING_USER,
			offered_on: today,
			changed_at: sql<string>`now()`,
		})
		.returning("id")
		.executeTakeFirstOrThrow();
	await tx
		.insertInto("deal_service_offer_name")
		.values(
			names.map((name) => ({
				offer_id: offer.id,
				...name,
				changed_at: sql<string>`now()`,
			})),
		)
		.execute();
	return receipt(tx, command, offerable);
}

export async function saveSeatChoice(
	tx: Transaction<DB>,
	command: SeatChoiceCommand,
): Promise<CommandReceipt> {
	const { client, seat, version, offerable } = await lockSeat(tx, command);
	if (!canChoose(seat.state)) throw conflict(version);
	const { deal_id, service, provider_party_id } = command;
	const provider = await tx
		.selectFrom("party")
		.select("id")
		.where("id", "=", provider_party_id)
		.executeTakeFirst();
	if (!provider || provider.id === client.id)
		throw ineligible(provider_party_id);
	await tx
		.insertInto("deal_party")
		.values({
			deal_id,
			party_id: provider.id,
			role: service,
			changed_at: sql<string>`now()`,
		})
		.onConflict((row) =>
			row.columns(["deal_id", "party_id", "role"]).doNothing(),
		)
		.execute();
	await tx
		.updateTable("deal_service_answer")
		.set({ provider_party_id: provider.id, answered_on: today })
		.where("deal_id", "=", deal_id)
		.where("service", "=", service)
		.execute();
	return receipt(tx, command, offerable);
}
