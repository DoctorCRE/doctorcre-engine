import { type RawBuilder, sql } from "kysely";
import {
	decodeRecordInsight,
	type RecordInsight,
	recordInsightOpeners,
	recordInsightPriority,
} from "../../shared/record-insight.ts";
import { refusedPhone } from "../contact-holds.ts";
import {
	pendingFirstAttempt,
	responseOwners,
} from "../marketing/inquiries/policy.ts";
import { asText } from "../reader.ts";

export type MarketingInsightCandidate = {
	partyId: string;
	insight: Extract<RecordInsight, { kind: "inquiry" | "post_origin" }>;
};

type Inquiry = Extract<RecordInsight, { kind: "inquiry" }>;
type PostOrigin = Extract<RecordInsight, { kind: "post_origin" }>;
export type InquiryRow = {
	id: string;
	party_id: string;
	received_at: string;
	unseen: boolean;
	offer: Inquiry["evidence"]["offer"];
	post: NonNullable<Inquiry["evidence"]["post"]> | null;
};
export type PostOriginRow = {
	party_id: string;
	attribution: PostOrigin["evidence"]["attribution"];
	post: Omit<PostOrigin["evidence"], "attribution">;
};

const centralDate = (instant: RawBuilder<unknown>) =>
	sql`(${instant} at time zone 'America/Chicago')::date`;

const recent = (instant: RawBuilder<unknown>, asOf: RawBuilder<unknown>) =>
	sql`${instant} <= ${asOf} and ${instant} >=
		(${centralDate(asOf)} - 29)::timestamp at time zone 'America/Chicago'`;

const distribution = sql`case when l.ad_id is null then 'organic' else 'paid' end`;

function publishedPost(
	asOf: RawBuilder<unknown>,
	distribution: RawBuilder<unknown>,
) {
	return sql`jsonb_strip_nulls(jsonb_build_object(
		'post_id', p.id, 'platform', p.platform,
		'published_on', ${centralDate(sql.ref("p.published_at"))},
		'distribution', ${distribution},
		'whole_post_metrics', (
			select jsonb_build_object(
				'measured_on', ${centralDate(sql`max(d.taken_at)`)},
				'window_days', 7,
				'reactions', max(d.value) filter (where d.metric = 'reactions'),
				'reactions_measured_on', ${centralDate(sql`max(d.taken_at) filter (where d.metric = 'reactions')`)},
				'comments', max(d.value) filter (where d.metric = 'comments'),
				'comments_measured_on', ${centralDate(sql`max(d.taken_at) filter (where d.metric = 'comments')`)}
			)
			from post_day_7(${asOf}) d
			where d.id = p.id and d.metric in ('reactions', 'comments') and d.value is not null
			having count(*) > 0
		)
	))`;
}

const linkReason = "Same saved contact";

// Expects upstream CTE `eligible` (already filtered for holds) and returns `inquiries` and `origins`.
export function marketingInsightCtes(viewer: string, at: RawBuilder<unknown>) {
	return sql`
		-- The inquiry, offer, link, post and seen joins each have at most one row per submission.
		inquiries as (
			select i.id, i.party_id, ${asText(sql.ref("i.received_at"))} as received_at,
				s.inquiry_id is null as unseen,
				jsonb_build_object('slug', o.slug, 'label', o.label) as offer,
				case when p.id is not null then ${publishedPost(at, distribution)} end as post
			from marketing_inquiry i
			join eligible el on el.party_id = i.party_id
			join inquiry_offer o on o.slug = i.offer
			left join marketing_inquiry_seen s on s.inquiry_id = i.id and s.seen_by_user_id = ${viewer}::uuid
			left join tracked_link l on l.code = i.link_code
			left join post p on p.id = l.post_id and p.status = 'published' and p.published_at <= ${at}
			${responseOwners}
			where i.outcome in ('new_lead', 'known_contact')
				and ${recent(sql.ref("i.received_at"), at)} and ${pendingFirstAttempt(viewer)}
				and not ${refusedPhone(sql.ref("i.phone"))}
				and exists (
					select from party_email e where e.party_id = i.party_id and e.address = i.email
					union all
					select from party_phone ph where ph.party_id = i.party_id and ph.number = i.phone
				)
		),
		origins as (
			select subject.id as party_id, a.how as attribution,
				${publishedPost(at, sql`case when l.code is not null then ${distribution} end`)} as post
			from marketing_attribution a
			join eligible el on el.party_id = a.party_id
			join party subject on subject.id = a.party_id
			join post p on p.id = a.post_id and p.status = 'published'
			left join tracked_link l on l.code = a.link_code and l.post_id = p.id
			where subject.how_found = 'marketing_post'
				and ((a.how = 'lead_said' and a.link_code is null) or (a.how = 'tracked_link' and l.code is not null))
				and ${recent(sql.ref("p.published_at"), at)}
				and not exists (
					select from marketing_inquiry i join tracked_link submitted on submitted.code = i.link_code
					where i.party_id = subject.id and submitted.post_id = p.id
				)
		)
	`;
}

export function buildMarketingInsights(
	inquiries: readonly InquiryRow[],
	origins: readonly PostOriginRow[],
	openerAllowedPartyIds?: ReadonlySet<string>,
): MarketingInsightCandidate[] {
	return [
		...inquiries.map<MarketingInsightCandidate>((row) => ({
			partyId: row.party_id,
			insight: {
				kind: "inquiry",
				priority: recordInsightPriority.inquiry,
				source_id: row.id,
				headline: `${row.offer.label} requested`,
				event_date: row.received_at,
				date_basis: "event",
				link_reason: linkReason,
				unseen: row.unseen,
				...(row.offer.slug === "lease_timeline_audit" &&
					openerAllowedPartyIds?.has(row.party_id.toLowerCase()) && {
						opener_prompt: recordInsightOpeners.lease_timeline_audit,
					}),
				evidence: { offer: row.offer, ...(row.post && { post: row.post }) },
			},
		})),
		...origins.map<MarketingInsightCandidate>((row) => ({
			partyId: row.party_id,
			insight: {
				kind: "post_origin",
				priority: recordInsightPriority.post_origin,
				source_id: row.post.post_id,
				headline:
					row.attribution === "lead_said"
						? "Self-reported source"
						: "Tracked source",
				event_date: row.post.published_on,
				date_basis: "published",
				link_reason: linkReason,
				evidence: { ...row.post, attribution: row.attribution },
			},
		})),
	].filter(({ insight }) => decodeRecordInsight(insight) !== undefined);
}
