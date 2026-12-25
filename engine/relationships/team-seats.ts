import { sql, type Transaction } from "kysely";
import {
	type Named,
	partner,
	type Service,
} from "../../shared/relationships-core.ts";
import type {
	SeatRow,
	SeatState,
	TeamBody,
} from "../../shared/relationships-team.ts";
import { focusDay } from "../calendar/scheduling.ts";
import { readServiceNeeds } from "../deals/service-needs.ts";
import type { DB } from "../next-database.d.ts";
import { sortedHash } from "../save.ts";
import { firmsOf, importedPlaceSql } from "./candidates.ts";

export type SeatKey = { deal_id: string; service: Service };
type SeatNeed = SeatKey & { due_on: string | null; steps: number };

type Answer = {
	client_party_id: string;
	answer: "has_own" | "wants_names" | "declined";
	provider_party_id: string | null;
	answered_on: string;
	changed_at: string;
	partner: SeatRow["owner"];
};

type SeatFacts = SeatNeed & {
	deal: Named;
	client: Named | null;
	market: Named | null;
	imported_place: string | null;
	owner: string;
	answer: Answer | null;
	provider: Named | null;
	offer_clients: { id: string; client_party_id: string }[];
	service_roster: string[];
};

export type SeatRecord = { seat: SeatRow; facts: SeatFacts };

function groupNeeds(steps: Awaited<ReturnType<typeof readServiceNeeds>>) {
	const bySeat = Map.groupBy(
		steps,
		({ deal_id, service }) => `${deal_id}:${service}`,
	);
	return Array.from(bySeat.values()).flatMap((group): SeatNeed[] => {
		const [first] = group;
		if (!first) return [];
		const due_on = group.reduce<string | null>(
			(due, step) => (step.due && (!due || step.due < due) ? step.due : due),
			null,
		);
		return [
			{
				deal_id: first.deal_id,
				service: first.service,
				due_on,
				steps: group.length,
			},
		];
	});
}

function stateOf({ client, answer, offer_clients }: SeatFacts): SeatState {
	if (!answer || answer.client_party_id !== client?.id) return "open";
	if (answer.answer !== "wants_names") return answer.answer;
	if (answer.provider_party_id) return "chosen";
	return offer_clients.some((offer) => offer.client_party_id === client.id)
		? "names_offered"
		: "wants_names";
}

export async function readSeatRecords(
	db: Transaction<DB>,
	dealIds?: readonly string[],
): Promise<SeatRecord[]> {
	const needs = groupNeeds(
		await readServiceNeeds(db, focusDay(Date.now()), {
			...(dealIds && { dealIds }),
		}),
	);
	if (!needs.length) return [];
	const { rows } = await sql<SeatFacts>`
		select n.*, jsonb_build_object('id', d.id, 'name', d.name) as deal, owner.slug as owner,
			case when c.id is not null then jsonb_build_object('id', c.id, 'name', c.name) end as client,
			case when m.id is not null then jsonb_build_object('id', m.id, 'name', m.name) end as market,
			${importedPlaceSql} as imported_place,
			case when a.deal_id is not null then jsonb_build_object(
				'client_party_id', a.client_party_id, 'answer', a.answer, 'provider_party_id', a.provider_party_id,
				'answered_on', a.answered_on, 'changed_at', a.changed_at, 'partner', actor.slug
			) end as answer,
			case when provider.id is not null then jsonb_build_object('id', provider.id, 'name', provider.name) end as provider,
			coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'client_party_id', o.client_party_id) order by o.id)
				from deal_service_offer o where (o.deal_id, o.service) = (n.deal_id, n.service)), '[]') as offer_clients,
			array(select dp.party_id from deal_party dp where (dp.deal_id, dp.role) = (n.deal_id, n.service)
				order by dp.party_id) as service_roster
		from jsonb_to_recordset(${JSON.stringify(needs)}::jsonb) n(deal_id uuid, service text, due_on text, steps int)
		join deal d on d.id = n.deal_id join app_user owner on owner.id = d.owner_user_id
		left join market m on m.id = d.market_id
		left join imported_deal_board imported on imported.deal_id = d.id
		left join deal_party cp on cp.deal_id = d.id and cp.role = 'client'
		left join party c on c.id = cp.party_id
		left join deal_service_answer a on (a.deal_id, a.service) = (n.deal_id, n.service)
		left join party provider on provider.id = a.provider_party_id
		left join app_user actor on actor.id = a.changed_by_user_id
		order by n.due_on nulls last, d.name collate "C", d.id, n.service
	`.execute(db);
	return rows.map((facts) => {
		const state = stateOf(facts);
		return {
			facts,
			seat: {
				deal: facts.deal,
				service: facts.service,
				owner: partner.safeParse(facts.owner).data ?? null,
				client: facts.client,
				market: facts.market,
				...(facts.imported_place && { imported_place: facts.imported_place }),
				state,
				due_on: facts.due_on,
				steps: facts.steps,
				provider: state === "open" ? null : facts.provider,
			},
		};
	});
}

export function seatVersion(
	key: { deal_id: string; service: Service | null },
	record: SeatRecord | undefined,
	offerable: ReadonlyMap<string, string | null>,
) {
	return sortedHash({
		deal_id: key.deal_id.toLowerCase(),
		service: key.service,
		active: record !== undefined,
		client: record?.seat.client?.id ?? null,
		market: record?.seat.market?.id ?? null,
		answer: record?.facts.answer ?? null,
		offers: record?.facts.offer_clients ?? [],
		roster: record?.facts.service_roster ?? [],
		offerable: [...offerable.entries()].sort(),
	});
}

export async function readRoster(db: Transaction<DB>, dealId: string) {
	const { rows } = await sql<TeamBody["roster"][number]>`
		select p.id, p.name, dp.role, r.label as role_label, ${firmsOf(sql.ref("p.id"), sql.ref("p.kind"))} as firms
		from deal_party dp join party p on p.id = dp.party_id join role r on r.slug = dp.role
		where dp.deal_id = ${dealId}
		order by r.label collate "C", p.name collate "C", p.id, dp.role
	`.execute(db);
	return rows;
}

type OfferFilter = { seat: SeatKey } | { offerId: string };
type Offer = TeamBody["offers"][number];

export async function readOffers(
	db: Transaction<DB>,
	filter: OfferFilter,
): Promise<Offer[]> {
	const where =
		"seat" in filter
			? sql`(o.deal_id, o.service) = (${filter.seat.deal_id}::uuid, ${filter.seat.service})`
			: sql`o.id = ${filter.offerId}`;
	const { rows } = await sql<Offer>`
		select o.id, o.offered_on::text, actor.slug as offered_by, coalesce((
			select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'firm',
				case when f.id is not null then jsonb_build_object('id', f.id, 'name', f.name) end)
				order by n.position)
			from deal_service_offer_name n join party p on p.id = n.provider_party_id
			left join party f on f.id = n.firm_party_id
			where n.offer_id = o.id
		), '[]') as names
		from deal_service_offer o join app_user actor on actor.id = o.offered_by_user_id
		where ${where}
		order by o.offered_on desc, o.changed_at desc, o.id
	`.execute(db);
	return rows;
}
