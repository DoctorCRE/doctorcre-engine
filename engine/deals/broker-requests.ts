import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	type BrokerClaim,
	type BrokerClaimReview,
	type BrokerContact,
	type BrokerEvidence,
	type BrokerQuestion,
	type BrokerRequestGroup,
	type BrokerRequests,
	brokerInquiry,
	brokerQuestions,
	quotePricing,
} from "../../shared/broker-requests.ts";
import { answerNextRead, checkFields, Refusal, refuse } from "../answer.ts";
import { sourceInMailbox } from "../home-email-thread.ts";
import type { DB } from "../next-database.d.ts";
import type { DatabaseEnv } from "../reader.ts";
import { isUuid } from "../request-shape.ts";
import { readNextDealDocumentText } from "./next-detail.ts";

const uuid = z.custom<string>(isUuid).transform((id) => id.toLowerCase());
const evidence = z.strictObject({
	kind: z.enum(["reply", "document"]),
	id: uuid,
	quote: z.string().trim().min(1).max(2000),
});
const compareInput = z.strictObject({
	property_id: uuid,
	question: z.enum(brokerQuestions),
	incoming: evidence,
	earlier: evidence.optional(),
});

type Suite = { id: string; area_sf: string | null; condition: string | null };
type Building = {
	id: string;
	address: string;
	contacts: BrokerContact[];
	suites: Suite[];
	rates: { id: string; party_id: string; amount: string }[];
};

async function inventory(db: Transaction<DB>, deal: string, property?: string) {
	const { rows } = await sql<Building>`
		select p.id, p.address,
			coalesce((select jsonb_agg(jsonb_build_object(
				'kind', choice.kind, 'id', contact.id, 'name', contact.name, 'email', work.email))
				from (
					select b.party_id, b.kind from building_ownership b
					where b.property_id = p.id and b.kind in ('listing_agent', 'landlord_rep')
						and (b.started_on is null or b.started_on <= current_date)
						and (b.ended_on is null or b.ended_on >= current_date)
					union
					select party_id, 'market_contact' from deal_party
					where deal_id = d.id and role = 'market_agent'
						and (d.market_id is null or exists (
							select from market_county where market_id = d.market_id and county_fips = p.county_fips
						))
				) choice join party contact on contact.id = choice.party_id
				cross join lateral (
					select coalesce(max(address::text) filter (where is_primary),
						case when count(*) = 1 then max(address::text) end) as email
					from party_email work_email where party_id = contact.id and label = 'work'
						and not exists (select from party_email other
							where other.address = work_email.address and other.party_id <> contact.id)
				) work
			), '[]'::jsonb) as contacts,
			coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'condition', s.condition,
				'area_sf', case when s.area_basis in ('rentable', 'usable') then s.area_sf::text end))
				from suite s where s.property_id = p.id), '[]'::jsonb) as suites,
			coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'party_id', o.from_party_id,
				'amount', o.rent_per_sf_yr::text) order by o.round desc)
				from offer o where o.deal_id = d.id and o.property_id = p.id
					and o.from_role in ('listing_agent', 'landlord_rep', 'market_agent')
					and o.rent_per_sf_yr is not null and o.rent_per_sf_yr <> 'NaN'::numeric
			), '[]'::jsonb) as rates
		from deal d join deal_property link on link.deal_id = d.id
		join property p on p.id = link.property_id where d.id = ${deal}::uuid
		${property ? sql`and p.id = ${property}::uuid` : sql``}
		order by p.address, p.id
	`.execute(db);
	return rows;
}

function recipient(contacts: BrokerContact[]): BrokerRequestGroup["contact"] {
	for (const kind of ["listing_agent", "landlord_rep", "market_contact"]) {
		const [one, two] = contacts.filter((contact) => contact.kind === kind);
		if (one) return two ? { kind: "ambiguous" } : one;
	}
	return { kind: "missing" };
}

function recordedClaims(building: Building, contact: BrokerContact | null) {
	const claims = new Map<BrokerQuestion, BrokerClaim>();
	const [suite, otherSuite] = building.suites;
	if (suite && !otherSuite) {
		const source = { kind: "suite", id: suite.id } as const;
		if (suite.condition)
			claims.set("delivery", { source, quote: suite.condition });
		if (suite.area_sf)
			claims.set("dimensions", { source, quote: `${suite.area_sf} SF` });
	}
	const rate =
		contact && building.rates.find((rate) => rate.party_id === contact.id);
	if (rate)
		claims.set("rate", {
			source: { kind: "offer", id: rate.id },
			quote: `$${rate.amount} per SF per year`,
		});
	return claims;
}

function group(building: Building): BrokerRequestGroup {
	const contact = recipient(building.contacts);
	const resolved = "id" in contact ? contact : null;
	const claims = recordedClaims(building, resolved);
	const open_questions = brokerQuestions.filter(
		(question) => !claims.has(question),
	);
	return {
		property: { id: building.id, address: building.address },
		contact,
		open_questions,
		pricing: claims.has("rate") ? "quoted" : "missing",
		draft: resolved
			? brokerInquiry(building.address, resolved.email, open_questions)
			: null,
	};
}

const textKey = (text: string) =>
	text.trim().replace(/\s+/g, " ").toLowerCase();

function citationMatches(text: string, quote: string) {
	const body = textKey(text);
	const phrase = textKey(quote);
	for (
		let start = body.indexOf(phrase);
		start >= 0;
		start = body.indexOf(phrase, start + 1)
	) {
		const end = start + phrase.length;
		if (/^\w/.test(phrase) && /\w/.test(body[start - 1] ?? "")) continue;
		if (/\w$/.test(phrase) && /\w/.test(body[end] ?? "")) continue;
		if (/\d$/.test(phrase) && /^[.,]\d/.test(body.slice(end, end + 2)))
			continue;
		return true;
	}
	return false;
}

async function emailExcerpt(
	db: Transaction<DB>,
	user: string,
	deal: string,
	property: string,
	id: string,
) {
	return db
		.selectFrom("email as e")
		.innerJoin(
			"activity_about as filing",
			"filing.activity_id",
			"e.activity_id",
		)
		.select((eb) => eb.fn.coalesce("e.authored", "e.body").as("text"))
		.where("filing.deal_id", "=", deal)
		.where("e.activity_id", "=", id)
		.where(
			sourceInMailbox(sql.ref("e.activity_id"), user, { requireMailbox: true }),
		)
		.where(sql<boolean>`(not exists (select from activity_about where activity_id = e.activity_id and property_id is not null)
			or exists (select from activity_about where activity_id = e.activity_id and property_id = ${property}::uuid))`)
		.executeTakeFirst();
}

async function readClaim(
	db: Transaction<DB>,
	user: string,
	deal: string,
	property: string,
	{ id, kind, quote }: BrokerEvidence,
) {
	const source =
		kind === "reply"
			? await emailExcerpt(db, user, deal, property, id).then(
					(message) => message && [message.text],
				)
			: await readNextDealDocumentText(db, { deal, document: id }).then(
					(file) => file?.pages,
				);
	if (!source) return new Refusal(404, "not_found");
	if (!source.some((text) => citationMatches(text, quote)))
		return new Refusal(422, "invalid_field_value", { fields: ["quote"] });
	return { quote, source: { kind, id } } satisfies BrokerClaim;
}

async function compare(
	db: Transaction<DB>,
	user: string,
	deal: string,
	input: z.infer<typeof compareInput>,
) {
	const [building] = await inventory(db, deal, input.property_id);
	if (!building) return new Refusal(404, "not_found");
	const contact = recipient(building.contacts);
	const recorded =
		recordedClaims(building, "id" in contact ? contact : null).get(
			input.question,
		) ??
		(input.earlier
			? await readClaim(db, user, deal, building.id, input.earlier)
			: null);
	if (recorded instanceof Refusal) return recorded;
	const incoming = await readClaim(db, user, deal, building.id, input.incoming);
	if (incoming instanceof Refusal) return incoming;
	return {
		state: !recorded
			? "new"
			: textKey(recorded.quote) === textKey(incoming.quote)
				? "matches"
				: "disputed",
		recorded,
		incoming,
		pricing: input.question === "rate" ? quotePricing(incoming.quote) : null,
	} satisfies BrokerClaimReview;
}

export const brokerRequests = new Hono<DatabaseEnv>()
	.get("/broker-requests/:deal", async (c) => {
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		if (refused) return refuse(c, refused);
		const deal = c.req.param("deal");
		if (!isUuid(deal)) return refuse(c, new Refusal(404, "not_found"));
		return answerNextRead(c, "read-market-survey", async (db) => {
			const buildings = await inventory(db, deal);
			if (
				!buildings.length &&
				!(await db
					.selectFrom("deal")
					.select("id")
					.where("id", "=", deal)
					.executeTakeFirst())
			)
				return new Refusal(404, "not_found");
			return { groups: buildings.map(group) } satisfies BrokerRequests;
		});
	})
	.post(
		"/broker-requests/:deal/compare",
		bodyLimit({ maxSize: 24_000 }),
		async (c) => {
			const deal = c.req.param("deal");
			if (!isUuid(deal)) return refuse(c, new Refusal(404, "not_found"));
			const input = compareInput.safeParse(
				await c.req.json().catch(() => undefined),
			);
			if (!input.success)
				return refuse(c, new Refusal(400, "invalid_field_value"));
			return answerNextRead(c, "read-market-survey", (db, user) =>
				compare(db, user, deal, input.data),
			);
		},
	);
