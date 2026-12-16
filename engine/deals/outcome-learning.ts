import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import type {
	DealOutcomeLearning,
	OutcomeLessonReceipt,
	OutcomeLessonRequest,
	ParkingReason,
	ReasonPrompt,
	RevisitTrigger,
	SignedComp,
	VendorHistoryEntry,
} from "../../shared/deal-outcome.ts";
import { answerNextRead, Refusal, refuse } from "../answer.ts";
import { knowledgeDraftSourcesAvailable } from "../doc-knowledge-draft.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import type { DatabaseEnv } from "../reader.ts";
import { fit, isOneOf, isStoredText, isUuid } from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";

const revisitAfter: Record<ParkingReason, { days: number; ask: string }> = {
	client_paused: {
		days: 90,
		ask: "Ask the client whether the pause has ended",
	},
	prospect_never_active: {
		days: 180,
		ask: "Check whether the prospect is ready to start",
	},
	other: { days: 60, ask: "Check whether the reason for parking still holds" },
};

function revisitTrigger(
	parking_reason: ParkingReason,
	parked_on: string,
): RevisitTrigger {
	const { days, ask } = revisitAfter[parking_reason];
	const on = new Date(`${parked_on}T00:00:00Z`);
	on.setUTCDate(on.getUTCDate() + days);
	return { on: on.toISOString().slice(0, 10), ask };
}

// "Other" with no note says nothing about why the deal stopped.
function reasonPrompt(
	outcome:
		| { state: "lost"; reason: string | null }
		| { state: "parked"; parking_reason: ParkingReason; note: string | null },
): ReasonPrompt | null {
	if (outcome.state === "lost")
		return outcome.reason === null ? { field: "loss_reason" } : null;
	return outcome.parking_reason === "other" && outcome.note === null
		? { field: "parking_note" }
		: null;
}

type Outcome = {
	deal_id: string;
	phase: string | null;
	cohort: "open" | "lost" | "closed_won";
	parking_reason: ParkingReason | null;
	parking_note: string | null;
	parked_on: string | null;
	loss_reason: string | null;
};

async function outcomeOf(tx: Transaction<DB>, deal_id: string) {
	const { rows } = await sql<Outcome>`
		select d.id as deal_id, state.phase, state.cohort, d.parking_reason, d.parking_note,
			(d.parked_at at time zone 'America/Chicago')::date::text as parked_on,
			nullif(case when current.phase = 'dead' then current.reason end,
				'not recorded before this system') as loss_reason
		from deal d join deal_state state on state.deal_id = d.id
		left join lateral (select (state.phase_events[1]).*) current on true
		where d.id = ${deal_id}::uuid
	`.execute(tx);
	return rows[0] ?? null;
}

// Only a won deal's executed lease or accepted round is a signed comp; a lost bid never is.
async function signedCompsOf(tx: Transaction<DB>, deal_id: string) {
	const { rows } = await sql<{ comp: SignedComp }>`
		with signed as (
			select 'executed_lease' as basis, v.id as terms_id, l.property_id, v.executed_on as signed_on,
				v.rent_per_sf_yr, v.nnn_per_sf_yr, v.ti_per_sf, v.free_rent_months, v.term_months,
				v.escalation_pct, array[v.document_id] as document_ids
			from lease l join lease_version v on v.lease_id = l.id
			where l.deal_id = ${deal_id}::uuid and v.executed_on is not null
				and not exists (select from lease_version newer
					where newer.lease_id = v.lease_id and newer.version > v.version)
			union all
			select 'accepted_offer', o.id, o.property_id, (o.offered_at at time zone 'America/Chicago')::date,
				o.rent_per_sf_yr, o.nnn_per_sf_yr, o.ti_per_sf, o.free_rent_months, o.term_months,
				o.escalation_pct, array(select od.document_id from offer_document od where od.offer_id = o.id)
			from offer o
			where o.deal_id = ${deal_id}::uuid and o.status = 'accepted'
				and not exists (select from lease_version v where v.offer_id = o.id)
		)
		select jsonb_build_object(
			'basis', s.basis, 'terms_id', s.terms_id,
			'property', jsonb_build_object('id', p.id, 'name', p.name, 'address', p.address),
			'town', coalesce(closing.city, (select min(t.city) from property_market_city t
				where t.property_id = p.id and property_town_current(t) having count(*) = 1)),
			'agents', coalesce((select jsonb_agg(jsonb_build_object('party_id', a.party_id, 'name', agent.name)
				order by agent.name, a.party_id)
				from deal_town_history_agent a join party agent on agent.id = a.party_id
				where a.history_id = closing.id), '[]'),
			'signed_on', s.signed_on,
			'rent_per_sf_yr', s.rent_per_sf_yr::text, 'nnn_per_sf_yr', s.nnn_per_sf_yr::text,
			'ti_per_sf', s.ti_per_sf::text, 'free_rent_months', s.free_rent_months::text,
			'term_months', s.term_months, 'escalation_pct', s.escalation_pct::text,
			'document_ids', array(select id from unnest(s.document_ids) id
				where knowledge_source_accessible(null, id) order by id)
		) as comp
		from signed s join property p on p.id = s.property_id
		left join lateral (
			select h.id, h.city from deal_town_history h
			where (h.deal_id, h.property_id) = (${deal_id}::uuid, p.id)
				and not exists (select from deal_town_history newer where newer.supersedes_id = h.id)
			order by h.closed_on desc, h.id limit 1
		) closing on true
		order by s.signed_on desc, s.terms_id
	`.execute(tx);
	return rows.map(({ comp }) => comp);
}

async function vendorHistoryOf(tx: Transaction<DB>, deal_id: string) {
	const { rows } = await sql<VendorHistoryEntry>`
		select * from (
			select dp.party_id, vendor.name, dp.role, array(
				select jsonb_build_object('activity_id', a.id,
					'happened_on', (a.happened_at at time zone 'America/Chicago')::date)
				from activity a join activity_about about on about.activity_id = a.id
				where about.deal_id = dp.deal_id and a.from_party_id = dp.party_id
					and knowledge_source_accessible(a.id, null)
				order by a.happened_at desc, a.id
			) as evidence
			from deal_party dp join role r on r.slug = dp.role join party vendor on vendor.id = dp.party_id
			where dp.deal_id = ${deal_id}::uuid and 'vendor' in (r.slug, r.category_of)
		) entry
		where cardinality(evidence) > 0
		order by name, party_id, role
	`.execute(tx);
	return rows;
}

async function readOutcomeLearning(
	tx: Transaction<DB>,
	deal_id: string,
): Promise<DealOutcomeLearning | Refusal> {
	const outcome = await outcomeOf(tx, deal_id);
	if (!outcome) return new Refusal(404, "not_found");
	const won = outcome.cohort === "closed_won";
	const learning = {
		deal_id,
		phase: outcome.phase,
		reason_prompt: null,
		comps: won ? await signedCompsOf(tx, deal_id) : [],
		vendor_history: won ? await vendorHistoryOf(tx, deal_id) : [],
		revisit: null,
	};
	if (outcome.cohort === "lost") {
		const lost = { state: "lost", reason: outcome.loss_reason } as const;
		return { ...learning, ...lost, reason_prompt: reasonPrompt(lost) };
	}
	if (won || !outcome.parking_reason || !outcome.parked_on)
		return { ...learning, state: won ? "won" : "open" };
	const parked = {
		state: "parked",
		parking_reason: outcome.parking_reason,
		note: outcome.parking_note,
	} as const;
	return {
		...learning,
		state: "parked",
		parked_on: outcome.parked_on,
		parking_reason: outcome.parking_reason,
		reason_prompt: reasonPrompt(parked),
		revisit: revisitTrigger(outcome.parking_reason, outcome.parked_on),
	};
}

const LESSON = {
	idempotency_key: isUuid,
	title: isStoredText,
	notes: isStoredText,
	visibility: (value: unknown): value is OutcomeLessonRequest["visibility"] =>
		isOneOf(["private", "shared"], value),
};

// A loss lesson stays with the partner who wrote it, and no lesson leaves draft here.
async function saveOutcomeLesson(
	tx: Transaction<DB>,
	{
		deal_id,
		title,
		notes,
		visibility,
	}: OutcomeLessonRequest & { deal_id: string },
): Promise<OutcomeLessonReceipt> {
	const outcome = await outcomeOf(tx, deal_id);
	if (!outcome) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (outcome.cohort === "open" && !outcome.parking_reason)
		throw new SaveRefusal(new Refusal(409, "deal_outcome_open"));
	if (visibility === "shared") {
		if (outcome.cohort === "lost")
			throw new SaveRefusal(new Refusal(422, "loss_lesson_private"));
		if (!(await knowledgeDraftSourcesAvailable(tx, [{ deal_id }])))
			throw new SaveRefusal(new Refusal(422, "knowledge_source_unavailable"));
	}
	const clientStory =
		outcome.cohort === "closed_won" && visibility === "shared";
	const {
		rows: [item],
	} = await sql<{ id: string }>`
		insert into knowledge_item (kind, private_to_user_id)
		values (${clientStory ? "playbook" : "lesson"},
			case when ${visibility} = 'private' then knowledge_partner() end)
		returning id
	`.execute(tx);
	if (!item) throw new Error("Outcome lesson was not saved");
	const {
		rows: [saved],
	} = await sql<{ item_id: string; version: number }>`
		insert into knowledge_revision (item_id, title, notes)
		values (${item.id}::uuid, ${title}, ${notes}) returning item_id, version
	`.execute(tx);
	if (!saved) throw new Error("Outcome lesson was not saved");
	await sql`
		insert into knowledge_source (item_id, version, deal_id)
		values (${saved.item_id}::uuid, ${saved.version}, ${deal_id}::uuid)
	`.execute(tx);
	if (clientStory)
		await sql`
			insert into knowledge_revision_topic (item_id, version, topic)
			values (${saved.item_id}::uuid, ${saved.version}, 'case_study')
		`.execute(tx);
	return { ...saved, status: "draft", visibility };
}

// Reviving keeps the phase, since parking never touches it; reminders that came due while parked go.
// Run before the revival clears the deal's parking stamp. Editing a parked deal's reason or note
// stamps it again, so the period starts at the earliest stamp since the deal was last revived.
export async function dropRemindersDueWhileParked(
	tx: Transaction<DB>,
	deal_id: string,
) {
	await sql`
		with history as (
			select c.id, c.new_value from change c
			where c.table_name = 'deal' and c.record = jsonb_build_object('id', ${deal_id}::uuid)
		), parked as (
			select min((h.new_value ->> 'parked_at')::timestamptz) as since from history h
			where h.id > coalesce((select max(revival.id) from history revival
				where revival.new_value -> 'parking_reason' = 'null'), 0)
		)
		update next_step s set resolution = 'cancelled', resolved_at = clock_timestamp(),
			resolution_reason = 'Came due while the deal was parked'
		from deal d, parked
		where d.id = ${deal_id}::uuid and d.parking_reason is not null
			and s.deal_id = d.id and s.status = 'open'
			and s.due_on >= (parked.since at time zone 'America/Chicago')::date
			and s.due_on < (now() at time zone 'America/Chicago')::date
	`.execute(tx);
}

export const dealOutcomeLearning = new Hono<DatabaseEnv & NextSaveEnv>()
	.get("/deals/:deal/outcome-learning", (c): Promise<Response> | Response => {
		const deal_id = c.req.param("deal");
		if (!isUuid(deal_id)) return refuse(c, new Refusal(404, "not_found"));
		return answerNextRead(c, "read-knowledge", (tx) =>
			readOutcomeLearning(tx, deal_id),
		);
	})
	.post("/deals/:deal/outcome-lessons", (c): Promise<Response> | Response => {
		if (!c.get("stamp")?.user)
			return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
		const deal_id = c.req.param("deal");
		if (!isUuid(deal_id)) return refuse(c, new Refusal(404, "not_found"));
		return answerNextSave(
			c,
			"save-outcome-lesson",
			(body) => {
				const lesson = fit(body, LESSON, [
					"idempotency_key",
					"title",
					"notes",
					"visibility",
				]);
				return lesson instanceof Refusal ? lesson : { ...lesson, deal_id };
			},
			saveOutcomeLesson,
			201,
			undefined,
			{ partnerReceipt: true },
		);
	});
