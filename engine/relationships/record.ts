import { type SqlBool, sql, type Transaction } from "kysely";
import { jsonArrayFrom, jsonObjectFrom } from "kysely/helpers/postgres";
import { PARTNERS, type Partner } from "../../shared/directory.ts";
import {
	type Decision,
	recordViews,
	type Subject,
} from "../../shared/relationships-core.ts";
import type { Origin } from "../../shared/relationships-origin.ts";
import type { RecordBody } from "../../shared/relationships-record.ts";
import type { SeatRow } from "../../shared/relationships-team.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { sortedHash } from "../save.ts";
import { affiliationOn } from "../vendors/meetings-calendar.ts";
import { contactFact, readLastContact } from "./contact-evidence.ts";
import { readLeadRoute } from "./intro-routes.ts";
import { readOriginCounts, readOrigins } from "./origin.ts";
import { readSeats } from "./team.ts";

const recordReaders = { readSeats, readOrigins, readOriginCounts };
type PartySubject = Extract<Subject, { kind: "party" }>;
type DealSubject = Extract<Subject, { kind: "deal" }>;
type Readers = typeof recordReaders;

async function openMove(db: Transaction<DB>, subject: Subject) {
	const step = await db
		.selectFrom("next_step")
		.select("what")
		.where(subject.kind === "deal" ? "deal_id" : "party_id", "=", subject.id)
		.where("status", "=", "open")
		.orderBy("due_on")
		.orderBy("created_at")
		.orderBy("id")
		.executeTakeFirst();
	return step?.what;
}

function openSeat(seats: SeatRow[], service?: DealSubject["service"]) {
	return (
		seats
			.filter((seat) =>
				service
					? seat.service === service
					: seat.state === "open" ||
						seat.state === "wants_names" ||
						seat.state === "names_offered",
			)
			.sort(
				(a, b) =>
					(a.due_on ?? "9999").localeCompare(b.due_on ?? "9999") ||
					a.deal.id.localeCompare(b.deal.id) ||
					a.service.localeCompare(b.service),
			)[0] ?? null
	);
}

const serviceNames: Record<SeatRow["service"], string> = {
	lender: "lender",
	attorney: "attorney",
	contractor: "contractor",
	title: "title company",
	inspector: "inspector",
};

function seatMove(seat: SeatRow | null) {
	if (!seat) return undefined;
	const service = serviceNames[seat.service];
	switch (seat.state) {
		case "open":
			return `Ask about the ${service} for ${seat.deal.name}.`;
		case "wants_names":
			return `Review ${service} options for ${seat.deal.name}.`;
		case "names_offered":
			return `Follow up on ${service} names for ${seat.deal.name}.`;
	}
}

function originHeadline(origin: Origin) {
	switch (origin.kind) {
		case "referred":
			return origin.source
				? `Referred by ${origin.source.name}`
				: "Referral recorded";
		case "returning":
			return "Returning client";
		case "direct":
			return "Direct client";
		case "unknown":
			return "Deal origin recorded as unknown";
		case "disputed":
			return "Deal origin is disputed";
		case "unanswered":
			return "Deal origin needs an answer";
	}
}

function decision(
	subject: Subject,
	body: RecordBody,
	headline: string,
	reason: string,
): Decision<RecordBody> {
	const origin = "origin" in body ? body.origin : null;
	const contact = "contact" in body ? body.contact : null;
	return {
		view: recordViews[body.context],
		subject,
		headline,
		reason,
		limit: null,
		facts: contact ? [contactFact(contact)] : [],
		actions: origin
			? [
					{
						command: "deal-origin",
						label:
							origin.kind === "unanswered"
								? "Answer deal origin"
								: "Correct deal origin",
						blocked: origin.client
							? null
							: "Add a client to answer deal origin.",
					},
				]
			: [],
		body,
		version: origin?.version ?? sortedHash({ subject, body, headline, reason }),
	};
}

async function clientDecision(
	db: Transaction<DB>,
	subject: PartySubject,
	readers: Readers,
) {
	const record = await db
		.selectFrom("party as p")
		.leftJoin("how_found as h", "h.slug", "p.how_found")
		.select((eb) => [
			"h.label as how_found",
			jsonObjectFrom(
				eb
					.selectFrom("party as referrer")
					.select(["referrer.id", "referrer.name"])
					.whereRef("referrer.id", "=", "p.referred_by_party_id"),
			).as("referred_by"),
			jsonArrayFrom(
				eb
					.selectFrom("deal_party as dp")
					.innerJoin("deal as d", "d.id", "dp.deal_id")
					.select(["d.id"])
					.whereRef("dp.party_id", "=", "p.id")
					.where("dp.role", "=", "client")
					.orderBy("d.created_at", "desc")
					.orderBy("d.id"),
			).as("deals"),
		])
		.where("p.id", "=", subject.id)
		.executeTakeFirstOrThrow();
	const dealIds = record.deals.map(({ id }) => id);
	const [seats, origins, contact, move] = await Promise.all([
		readers.readSeats(db, dealIds),
		readers.readOrigins(db, dealIds),
		readLastContact(db, subject.id),
		openMove(db, subject),
	]);
	const orderedOrigins = dealIds.flatMap((id) => {
		const origin = origins.find((candidate) => candidate.deal.id === id);
		return origin ? [origin] : [];
	});
	const origin =
		orderedOrigins.find((answer) => answer.kind === "unanswered") ??
		orderedOrigins[0] ??
		null;
	const seat = openSeat(seats);
	const earlier_choices = seats.flatMap(({ state, service, provider, deal }) =>
		state === "chosen" && provider ? [{ service, provider, deal }] : [],
	);
	const { how_found, referred_by } = record;
	const headline = origin
		? originHeadline(origin)
		: (how_found ?? "Client relationship");
	const next =
		move ??
		seatMove(seat) ??
		(origin?.kind === "unanswered"
			? `Confirm how ${origin.deal.name} started.`
			: "Open the full map to review the client’s deal team.");
	return decision(
		subject,
		{
			context: "client",
			how_found,
			referred_by,
			origin,
			seat,
			earlier_choices,
			contact,
		},
		headline,
		next,
	);
}

async function partyRole(db: Transaction<DB>, subject: PartySubject) {
	return db
		.selectFrom("party_role as pr")
		.leftJoin("app_user as u", (join) =>
			join
				.onRef("u.id", "=", "pr.owner_user_id")
				.on("u.is_account_partner", "=", true)
				.on("u.slug", "in", PARTNERS),
		)
		.select([
			sql<Partner | null>`u.slug`.as("owner"),
			"pr.relationship_level as level",
		])
		.where("pr.party_id", "=", subject.id)
		.where("pr.role", "=", subject.context)
		.executeTakeFirstOrThrow();
}

async function vendorServices(db: Transaction<DB>, id: string) {
	const { rows } = await sql<{ label: string; active: number }>`
		select r.label, count(service.deal_id)::int as active
		from (
			select party_id, role, null::uuid as deal_id from party_role
			union all
			select dp.party_id, dp.role, dp.deal_id from deal_party dp
			join deal_state ds on ds.deal_id = dp.deal_id and ds.cohort = 'open' and not ds.parked
		) service
		join role r on r.slug = service.role and r.category_of = 'vendor'
		where service.party_id = ${id}
		group by r.slug, r.label
		order by r.label, r.slug
	`.execute(db);
	return rows
		.map(({ label, active }) =>
			active
				? `${label} on ${active} active ${active === 1 ? "deal" : "deals"}`
				: label,
		)
		.join(", ");
}

async function vendorDecision(
	db: Transaction<DB>,
	subject: PartySubject,
	readers: Readers,
) {
	const [{ level, owner }, { credited, to_confirm }, contact, services, move] =
		await Promise.all([
			partyRole(db, subject),
			readers.readOriginCounts(db, subject.id),
			readLastContact(db, subject.id),
			vendorServices(db, subject.id),
			openMove(db, subject),
		]);
	const confirmed = `${credited} credited ${credited === 1 ? "referral" : "referrals"}`;
	const pending = `${to_confirm} ${to_confirm === 1 ? "deal" : "deals"} to confirm.`;
	const next =
		move ??
		(to_confirm
			? "Review deal origins in the full map."
			: "Review the vendor relationship in the full map.");
	const reason = services
		? `${pending} ${services}. ${next}`
		: `${pending} ${next}`;
	return decision(
		subject,
		{
			context: "vendor",
			level,
			owner,
			credit: { credited, to_confirm },
			contact,
		},
		confirmed,
		reason,
	);
}

async function leadDecision(db: Transaction<DB>, subject: PartySubject) {
	const [{ owner: holder }, contact, move] = await Promise.all([
		partyRole(db, subject),
		readLastContact(db, subject.id),
		openMove(db, subject),
	]);
	const route = await readLeadRoute(db, subject.id);
	const headline = holder
		? `${holder === "joe" ? "Joe" : "Dell"} holds this lead`
		: "Lead has no holder";
	const next =
		move ??
		(!route
			? "Who advises this practice?"
			: holder
				? "Review the next follow-up."
				: "Agree who will follow up.");
	return decision(
		subject,
		{ context: "lead", holder, route, contact },
		headline,
		next,
	);
}

async function rosterFor(db: Transaction<DB>, dealId: string) {
	return db
		.selectFrom("deal_party as dp")
		.innerJoin("party as p", "p.id", "dp.party_id")
		.innerJoin("role as r", "r.slug", "dp.role")
		.select((eb) => [
			"p.id",
			"p.name",
			"dp.role",
			"r.label as role_label",
			jsonArrayFrom(
				eb
					.selectFrom("party_company as pc")
					.innerJoin("party as firm", "firm.id", "pc.company_id")
					.select(["firm.id", "firm.name"])
					.distinct()
					.whereRef("pc.person_id", "=", "p.id")
					.where(
						affiliationOn(sql`knowledge_business_day()`).$castTo<SqlBool>(),
					)
					.orderBy("firm.name")
					.orderBy("firm.id"),
			).as("firms"),
		])
		.where("dp.deal_id", "=", dealId)
		.orderBy("dp.role")
		.orderBy("p.name")
		.orderBy("p.id")
		.execute();
}

async function dealDecision(
	db: Transaction<DB>,
	subject: DealSubject,
	readers: Readers,
) {
	const [origins, seats, roster, move] = await Promise.all([
		readers.readOrigins(db, [subject.id]),
		readers.readSeats(db, [subject.id]),
		rosterFor(db, subject.id),
		openMove(db, subject),
	]);
	const [origin] = origins;
	if (!origin) return new Refusal(404, "not_found");
	const seat = openSeat(seats, subject.service);
	const next = !origin.client
		? "Add the client to this deal."
		: origin.kind === "unanswered"
			? "Confirm how this deal started."
			: (move ??
				seatMove(seat) ??
				"Open the full map to review the deal team.");
	return decision(
		subject,
		{ context: "deal", origin, seat, seats, roster },
		originHeadline(origin),
		next,
	);
}

export function readRecordDecision(
	db: Transaction<DB>,
	subject: Subject,
	readers: Readers = recordReaders,
): Promise<Decision<RecordBody> | Refusal> {
	if (subject.kind === "deal") return dealDecision(db, subject, readers);
	switch (subject.context) {
		case "client":
			return clientDecision(db, subject, readers);
		case "vendor":
			return vendorDecision(db, subject, readers);
		case "lead":
			return leadDecision(db, subject);
		case "contact":
			return Promise.resolve(new Refusal(400, "context_mismatch"));
	}
}
