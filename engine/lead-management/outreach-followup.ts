import { sql, type Transaction } from "kysely";
import type { DocWorkClaimPayload } from "../../shared/doc-work.ts";
import { contactHolds } from "../contact-holds.ts";
import { currentLeadPractice, leadSpecialty } from "../leads/board.ts";
import type { DB } from "../next-database.d.ts";
import { partnerName } from "./campaigns.ts";
import { validateOutreachDraft } from "./outreach-text.ts";

const OUTREACH_FOLLOWUP_DRAFT_WINDOW_DAYS = 3;
export const OUTREACH_FOLLOWUP_SWEEP_LIMIT = 25;

type OutreachFollowupContext = NonNullable<
	DocWorkClaimPayload["context"]["outreach_followup"]
>;

const eligibleFollowupSend = sql`
	s.step_order > 1
	and s.status = 'queued'
	and s.sent_at is null
	and s.personalized_at is null
	and e.status = 'active'
	and (c.status is null or c.status not in ('declined', 'suppressed'))
	and not exists (
		select from (${contactHolds}) h
		where h.address = s.recipient_email
			or h.party_id = coalesce(c.promoted_party_id, e.party_id)
	)
	and exists (
		select from lead_outreach_send first
		where first.enrollment_id = s.enrollment_id
			and first.step_order = 1
			and first.status = 'sent'
			and first.sent_at is not null
	)
	and not exists (
		select from lead_outreach_send earlier
		where earlier.enrollment_id = s.enrollment_id
			and earlier.step_order < s.step_order
			and earlier.status <> 'sent'
	)
`;

export const outreachFollowupDraftEvents = sql`(
	select 'outreach_followup_draft:' || s.id, 'outreach_followup_draft', s.owner_user_id,
		'lead_outreach_send', s.id, null::timestamptz
	from lead_outreach_send s
	join lead_sequence_enrollment e on e.id = s.enrollment_id and e.owner_user_id = s.owner_user_id
	left join candidate c on c.id = e.candidate_id
	cross join local_day
	where ${eligibleFollowupSend}
		and s.scheduled_for <= local_day.instant + make_interval(days => ${OUTREACH_FOLLOWUP_DRAFT_WINDOW_DAYS})
		and not exists (
			select from doc_event de
			where de.occurrence_key = 'outreach_followup_draft:' || s.id
		)
	order by s.scheduled_for asc, s.id asc
	limit ${OUTREACH_FOLLOWUP_SWEEP_LIMIT}
)`;

function draftingGuidance(stepOrder: number) {
	const cadence =
		stepOrder === 2
			? "Write a brief, human, natural Touch 2 follow-up referencing Touch 1 and the practice facts above."
			: `Write a brief, human, natural Touch ${stepOrder} final check-in referencing Touch 1 and any earlier sent follow-up plus the practice facts above, with an easy close-the-loop opt-out.`;
	return `${cadence} Never reuse static boilerplate or placeholders (no {{...}}, [...], <...>, or TBD). Keep DoctorCRE strictly as a healthcare tenant-representation real estate advisor and never conflate it with CARR, a landlord broker, or a practice-sale broker. Return plain text without markdown asterisks or a partner sign-off (Outlook appends the signature).`;
}

export async function readOutreachFollowupContext(
	tx: Transaction<DB>,
	owner: string,
	sendId: string,
): Promise<OutreachFollowupContext | null> {
	const {
		rows: [row],
	} = await sql<Omit<OutreachFollowupContext, "drafting_guidance">>`
		select s.id as send_id, s.enrollment_id, s.step_order,
			to_jsonb(s.scheduled_for) as scheduled_for,
			s.recipient_email,
			coalesce(partner.name, '') as partner_name,
			seq.slug as sequence_slug,
			seq.name as sequence_name,
			seq.play_category as sequence_play_category,
			seq.vertical as sequence_vertical,
			seq.description as sequence_description,
			jsonb_build_object(
				'contact_name', coalesce(p.name, c.name, ''),
				'practice_name', coalesce(
					practice.name,
					candidate_field(c.source_row, array['practice_name', 'org_name', 'organization_name'])
				),
				'city', coalesce(c.city, p.city),
				'county', coalesce(c.county, regexp_replace(county.name, ' County$', '')),
				'state', coalesce(c.state, county.state),
				'vertical', coalesce(c.vertical, specialty.label, seq.vertical),
				'play_category', coalesce(c.play_category, seq.play_category),
				'qualification', c.qualification,
				'website_url', candidate_field(c.source_row, array['website_url', 'website']),
				'notes', notes.items,
				'signals', signals.items
			) as practice,
			prior.touches as prior_touches
		from lead_outreach_send s
		join lead_sequence_enrollment e on e.id = s.enrollment_id and e.owner_user_id = s.owner_user_id
		join lead_sequence seq on seq.id = e.sequence_id
		join party partner on partner.id = s.owner_user_id
		left join candidate c on c.id = coalesce(
			e.candidate_id,
			(select linked.id from candidate linked where linked.promoted_party_id = e.party_id
				order by linked.created_at, linked.id limit 1)
		)
		left join party p on p.id = coalesce(e.party_id, c.promoted_party_id)
		left join census_county county on county.county_fips = p.county_fips
		left join ${currentLeadPractice} practice on practice.person_id = p.id
		left join ${leadSpecialty} specialty on specialty.person_id = p.id
		cross join lateral (
			select coalesce(jsonb_agg(jsonb_build_object(
				'step_order', pt.step_order,
				'sent_at', to_jsonb(pt.sent_at),
				'subject', left(pt.subject, 998),
				'body', left(pt.body, 4000),
				'has_message_id', pt.sent_message_id is not null
			) order by pt.step_order), '[]'::jsonb) as touches
			from (
				select step_order, sent_at, subject, body, sent_message_id
				from lead_outreach_send
				where enrollment_id = s.enrollment_id and step_order < s.step_order
					and status = 'sent' and sent_at is not null
				order by step_order limit 5
			) pt
		) prior
		cross join lateral (
			select coalesce(jsonb_agg(jsonb_build_object(
				'signal_kind', g.signal_kind,
				'signal_date', g.signal_date::text,
				'summary', left(g.summary, 400)
			) order by g.signal_date desc nulls last, g.id desc), '[]'::jsonb) as items
			from (
				select id, signal_kind, signal_date, summary
				from candidate_signal
				where candidate_id = c.id
				order by signal_date desc nulls last, id desc limit 8
			) g
		) signals
		cross join lateral (
			select coalesce(jsonb_agg(left(n.note, 600) order by n.at desc nulls last, n.ord), '[]'::jsonb) as items
			from (
				select note, at, ord from (
					select w.notes as note, w.visited_at as at, 1 as ord
					from lead_walkin_log w
					where w.owner_user_id = ${owner} and w.notes ~ '\\S'
						and ((c.id is not null and w.candidate_id = c.id)
							or (p.id is not null and w.party_id = p.id))
					union all
					select a.summary as note, a.happened_at as at, 2 as ord
					from activity_about aa join activity a on a.id = aa.activity_id
					where p.id is not null and aa.party_id = p.id and a.kind = 'note'
						and a.summary ~ '\\S' and not starts_with(a.summary, 'Outreach email sent:')
						and ${owner}::uuid in (a.changed_for_user_id, a.changed_by_user_id)
					union all
					select p.how_found_detail as note, p.created_at as at, 3 as ord
					where p.id is not null and p.how_found_detail ~ '\\S'
				) combined
				order by at desc nulls last, ord limit 5
			) n
		) notes
		where s.id = ${sendId}
			and ${eligibleFollowupSend}
		limit 1
	`.execute(tx);
	if (!row?.prior_touches.length) return null;
	return {
		...row,
		drafting_guidance: draftingGuidance(row.step_order),
	};
}

export async function saveOutreachFollowupDraft(
	tx: Transaction<DB>,
	owner: string,
	sendId: string,
	draft: { subject: string; body: string },
) {
	const partner = await partnerName(tx, owner);
	const validated = validateOutreachDraft(draft, partner);
	if (!validated.ok)
		return { status: "invalid", reason: validated.reason } as const;
	const {
		rows: [saved],
	} = await sql<{
		id: string;
		subject: string;
		body: string;
		body_sha256: string;
		personalized_at: string;
	}>`
		update lead_outreach_send s
		set subject = ${validated.subject},
			body = ${validated.body},
			body_sha256 = ${validated.body_sha256},
			personalized_at = now()
		from lead_sequence_enrollment e
		left join candidate c on c.id = e.candidate_id
		where s.id = ${sendId} and s.owner_user_id = ${owner}
			and e.id = s.enrollment_id and e.owner_user_id = s.owner_user_id
			and ${eligibleFollowupSend}
		returning s.id, s.subject, s.body, s.body_sha256, to_jsonb(s.personalized_at) as personalized_at
	`.execute(tx);
	if (!saved) return { status: "not_eligible" } as const;
	return { status: "saved", ...saved } as const;
}
