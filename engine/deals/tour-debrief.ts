import { sql, type Transaction } from "kysely";
import type { TourDebrief } from "../../shared/tours.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";

type Stop = TourDebrief["stops"][number];
type Visit = Pick<
	Stop,
	"property_id" | "name" | "address" | "notes" | "reactions"
>;

const fitByReaction = {
	love: "Favorite",
	maybe: "Maybe",
	pass: "Pass",
} as const;
const followUp = {
	"Mixed feedback": "Ask the respondents to compare priorities.",
	Favorite: "Confirm the client wants to request a proposal.",
	Maybe: "Ask what would make this space a fit.",
	Pass: "Confirm the decision before dropping this option.",
	Unrated: "Ask the client how the space fits.",
};

function propose(visit: Visit, drop: boolean): Stop {
	const [first] = visit.reactions;
	const mixed = visit.reactions.some((r) => r.reaction !== first?.reaction);
	const fit = mixed
		? "Mixed feedback"
		: first
			? fitByReaction[first.reaction]
			: "Unrated";
	const tags = new Set(visit.reactions.flatMap(({ tags }) => tags));
	return {
		...visit,
		fit,
		follow_up: drop ? "Confirm the exclusion with the client." : followUp[fit],
		broker_question: tags.size
			? `What can you confirm about ${[...tags].join(", ")}?`
			: "What terms and move-in date can the owner offer?",
		next_round: drop ? "drop" : fit === "Favorite" ? "rfp" : "shortlist",
	};
}

export async function tourDebrief(
	db: Transaction<DB>,
	deal: string,
	tour: string,
	drops: string[],
): Promise<TourDebrief | Refusal> {
	const plan = await db
		.selectFrom("tour_plan")
		.select("notes as packet_notes")
		.where("deal_id", "=", deal)
		.where("id", "=", tour)
		.where("completed_activity_id", "is not", null)
		.executeTakeFirst();
	if (!plan) return new Refusal(404, "not_found");

	// A property note has no tour id. Keep it with the most recent actual visit on this deal.
	const { rows } = await sql<Visit>`
		with visits as (
			select t.id, v.property_id, a.happened_at,
				lead(a.happened_at) over (partition by v.property_id order by a.happened_at, t.id) as next_visit
			from tour_plan t join activity a on a.id = t.completed_activity_id
			join activity_about v on v.activity_id = a.id and v.property_id is not null
			where t.deal_id = ${deal}
		), notes as (
			select link.property_id, n.from_party_id as party_id, n.summary as note
			from activity_about d join activity n on n.id = d.activity_id
			join activity_about link on link.activity_id = n.id
			join visits v on v.property_id = link.property_id and v.id = ${tour}
			where d.deal_id = ${deal} and n.kind = 'note' and n.summary is not null
				and n.happened_at >= v.happened_at and (v.next_visit is null or n.happened_at < v.next_visit)
			union
			select v.property_id, r.party_id, r.stop_notes->>s.position::text
			from portal_tour_revision rev join portal_tour_response r on r.tour_revision_id = rev.id
			cross join lateral jsonb_array_elements(rev.itinerary->'stops') with ordinality s(stop, position)
			join visits v on v.id = rev.tour_plan_id and v.property_id::text = s.stop->>'property_id'
			where rev.tour_plan_id = ${tour} and r.stop_notes->>s.position::text is not null
		)
		select p.id as property_id, p.name, p.address,
			array(select json_build_object('respondent', who.name, 'note', n.note)
				from notes n left join party who on who.id = n.party_id
				where n.property_id = p.id order by who.name nulls first, n.party_id, n.note) as notes,
			array(select json_build_object('respondent', who.name, 'reaction', r.reaction, 'note', r.note, 'tags', r.tags)
				from portal_property_reaction r left join party who on who.id = r.party_id
				where r.deal_id = ${deal} and r.property_id = p.id order by who.name, r.party_id) as reactions
		from visits v join property p on p.id = v.property_id
		where v.id = ${tour}
		order by (select min(position) from tour_stop s where s.tour_plan_id = v.id and s.property_id = v.property_id), p.address, p.id
	`.execute(db);
	if (drops.some((id) => !rows.some((stop) => stop.property_id === id)))
		return new Refusal(400, "invalid_field_value", { fields: ["drop"] });
	return {
		...plan,
		stops: rows.map((visit) =>
			propose(visit, drops.includes(visit.property_id)),
		),
	};
}
