import {
	type Expression,
	type RawBuilder,
	sql,
	type Transaction,
} from "kysely";
import type { DB } from "../next-database.d.ts";
import { ACTING_USER } from "../next-save.ts";
import type { LinkFacts } from "./link-ladder.ts";

export type About =
	| { deal_id: string }
	| { party_id: string }
	| { property_id: string };

export const filingReviewEvidence = "Needs filing review.";
export const filingReviewTitle = "Review where to file this email";

// Home also reads databases where the filing judgment migration is still pending.
export const filingScope = (proposal: string) =>
	sql<string | null>`to_jsonb(${sql.ref(proposal)})->>'filing_scope'`;

export function filingChoices(scope: string | null | undefined) {
	return [
		...(scope === "deal" || scope === "both"
			? [{ kind: "deal", label: "Choose deal" }]
			: []),
		...(scope === "vendor" || scope === "both"
			? [{ kind: "vendor", label: "Choose vendor" }]
			: []),
	];
}

export const filingReceiptKey = (activityId: Expression<string | null>) =>
	sql<string>`md5('email_filing:' || ${activityId}::uuid)::uuid`;

export function hasFiledFacts(
	activityId: Expression<string | null>,
	toDeal = false,
) {
	return sql<boolean>`exists (select from save_receipt r
		where r.idempotency_key = ${filingReceiptKey(activityId)} and r.verb = 'file-email-facts'
			and (not ${toDeal} or r.answer->>'deal_id' is not null))`;
}

function partnerUnlinked(
	activityId: Expression<string | null>,
	target: Expression<unknown>,
) {
	return sql<boolean>`exists (
		select from change removed
		where removed.table_name = 'activity_about' and removed.action = 'delete'
			and removed.changed_by_user_id is not null
			and removed.old_value->>'activity_id' = ${activityId}::uuid::text
			and removed.old_value @> ${target}
	)`;
}

export function filingReviewNeeded(
	activityId: Expression<string | null>,
	dealId: Expression<string | null>,
) {
	return sql<boolean>`not exists (
		select from activity_about filed
		where filed.activity_id = ${activityId} and filed.deal_id = ${dealId}
	) and not ${partnerUnlinked(
		activityId,
		sql`jsonb_build_object('deal_id', ${dealId})`,
	)} and not ${hasFiledFacts(activityId, true)}`;
}

// The email already sits on the proposed deal, or a deal-only question was answered by filing the email to a deal
// after it was asked. A vendor question, a different deal than proposed, or a correction asked after the email was
// filed is still a decision for the partner.
export function filedDealRequest(alias: string) {
	const kind = sql.ref(`${alias}.kind`);
	const activity = sql.ref<string | null>(`${alias}.activity_id`);
	const deal = sql.ref<string | null>(`${alias}.deal_id`);
	const asked = sql.ref<string>(`${alias}.created_at`);
	return sql<boolean>`(
		(${kind} = 'file_to_deal' and exists (
			select from activity_about filed where filed.activity_id = ${activity} and filed.deal_id = ${deal}))
		or (${kind} = 'possible_new_deal' and coalesce(${filingScope(alias)}, 'deal') = 'deal' and exists (
			select from activity_about filed
			where filed.activity_id = ${activity} and filed.deal_id is not null and filed.created_at > ${asked}))
	)`;
}

export function pendingFilingReviewEligible(alias: string) {
	const kind = sql.ref(`${alias}.kind`);
	const activity = sql.ref<string | null>(`${alias}.activity_id`);
	const deal = sql.ref<string | null>(`${alias}.deal_id`);
	return sql<boolean>`case
		when ${filedDealRequest(alias)} then false
		when ${kind} in ('file_to_deal', 'possible_new_deal') and exists (
			select from email sent join party_email pe on pe.address = sent.sender
			join app_user u on u.id = pe.party_id and u.is_account_partner
			where sent.activity_id = ${activity}
		) then false
		when ${kind} = 'file_to_deal'
			and not (${filingReviewNeeded(activity, deal)}) then false
		when ${kind} = 'possible_new_deal' and (
			${hasFiledFacts(activity, true)} or
			(${filingScope(alias)} is not null and ${hasFiledFacts(activity)})
		) then false
		else true end`;
}

// An ask about a filing request the email already answers is as stale as the request itself.
export function askedProposalCurrent(proposalId: Expression<string | null>) {
	return sql<boolean>`not exists (
		select from proposal asked
		where asked.id = ${proposalId} and asked.status = 'pending' and not ${pendingFilingReviewEligible("asked")}
	)`;
}

export async function eligibleMailLinks(
	tx: Transaction<DB>,
	activityId: string,
	about: About[],
	allowConflictingDeals = false,
) {
	if (!about.length) return about;
	const { rows } = await sql<{ link: About }>`
		select jsonb_strip_nulls(to_jsonb(candidate)) as link
		from jsonb_to_recordset(${JSON.stringify(about)}::jsonb)
			candidate(deal_id uuid, party_id uuid, property_id uuid)
		where not ${partnerUnlinked(sql.val(activityId), sql`jsonb_strip_nulls(to_jsonb(candidate))`)}
			and (${allowConflictingDeals} or not exists (
				select from activity_about filed
				where filed.activity_id = ${activityId} and filed.deal_id <> candidate.deal_id
			))
			and not exists (
				select from proposal p
				where p.activity_id = ${activityId} and p.deal_id = candidate.deal_id
					and p.kind = 'file_to_deal' and p.status = 'dismissed'
			)
	`.execute(tx);
	return rows.map(({ link }) => link);
}

export async function reviewedDeal(
	tx: Transaction<DB>,
	activityId: string | null,
) {
	const {
		rows: [reviewed],
	} = await sql<{ deal_id: string }>`
		select a.deal_id from activity_about a
		where a.activity_id = ${activityId}::uuid and a.deal_id is not null
			and a.changed_by_user_id is not null
			and exists (select from change c where c.table_name = 'activity_about'
				and c.action = 'insert' and c.changed_by_user_id is not null
				and c.new_value @> jsonb_build_object(
					'activity_id', a.activity_id, 'deal_id', a.deal_id, 'created_at', a.created_at))
		order by a.created_at, a.deal_id
		limit 1
	`.execute(tx);
	return reviewed?.deal_id ?? null;
}

const outsideAddresses = (addresses: RawBuilder<string[]>) => sql<string[]>`
	array(select distinct lower(value) from unnest(${addresses}) as address(value)
		where not exists (select from party_email pe join app_user u on u.id = pe.party_id
			where pe.address = lower(value)))`;

const emailAddresses = sql<string[]>`array[e.sender::text] || array(
	select r.address::text from email_recipient r where r.activity_id = e.activity_id)`;

const day = (time: string | RawBuilder<string>) =>
	sql<string>`(${time}::timestamptz at time zone 'America/Chicago')::date`;

type MessageFacts = {
	activity_id: string | null;
	happened_at: string | RawBuilder<string>;
	conversation_id: string | null;
	subject: string;
	body: string;
	addresses: string[];
	explicit_deal_id: string | null;
};

export async function linkFacts(
	tx: Transaction<DB>,
	message: MessageFacts,
): Promise<LinkFacts> {
	const { activity_id, explicit_deal_id } = message;
	const {
		rows: [source],
	} = await sql<
		Omit<LinkFacts["item"], "corroborators" | "explicit_deal_id"> & {
			subject: string;
			body: string;
			happened_at: string;
		}
	>`
		select ${ACTING_USER}::text as mailbox,
			${day(sql.ref("captured.happened_at"))}::text as occurred_on,
			captured.happened_at::text as happened_at,
			case when e.activity_id is null then ${message.conversation_id} else e.conversation_id end as conversation_id,
			coalesce(e.subject, ${message.subject}) as subject, coalesce(e.body, ${message.body}) as body,
			${outsideAddresses(sql`case when e.activity_id is null then ${message.addresses}::text[] else ${emailAddresses} end`)} as external_addresses
		from (values (${activity_id}::uuid)) as source(id)
		left join email e on e.activity_id = source.id
		left join activity a on a.id = e.activity_id
		cross join lateral (select coalesce(a.happened_at, ${message.happened_at}::timestamptz) as happened_at) captured
	`.execute(tx);
	if (!source) throw new Error("Missing mail link facts");
	const { subject, body, happened_at, ...mail } = source;
	const reviewed_deal_id = activity_id
		? await reviewedDeal(tx, activity_id)
		: null;
	const facts: LinkFacts = {
		item: { ...mail, explicit_deal_id, corroborators: [] },
		conversation: [],
		deals: [],
		decisions: [],
		reviewed_deal_id,
	};
	if (explicit_deal_id || reviewed_deal_id) return facts;
	if (activity_id) {
		const { rows } = await sql<LinkFacts["decisions"][number]>`
			select removed.old_value->>'deal_id' as deal_id, 'unlinked' as decision
			from change removed
			where removed.table_name = 'activity_about' and removed.action = 'delete'
				and removed.changed_by_user_id is not null
				and removed.old_value->>'activity_id' = ${activity_id}::uuid::text
				and removed.old_value->>'deal_id' is not null
			union
			select p.deal_id::text, 'dismissed'
			from proposal p where p.activity_id = ${activity_id}::uuid
				and p.kind = 'file_to_deal' and p.status = 'dismissed'
		`.execute(tx);
		facts.decisions = rows;
		if (rows.length) return facts;
	}
	if (mail.conversation_id) {
		const { rows } = await sql<LinkFacts["conversation"][number]>`
			select m.user_id as mailbox, link.deal_id,
				${day(sql.ref("a.happened_at"))}::text as occurred_on,
				${outsideAddresses(emailAddresses)} as external_addresses
			from email e
			join email_mailbox m on m.activity_id = e.activity_id and m.user_id = ${ACTING_USER}
			join activity a on a.id = e.activity_id
			join lateral (
				select direct.deal_id from activity_about direct
				where direct.activity_id = e.activity_id and direct.deal_id is not null
				union
				select dp.deal_id from activity_about about
				join deal_party dp on dp.party_id = about.party_id and dp.role = 'client'
				where about.activity_id = e.activity_id
					and not exists (
						select from deal_party other_dp
						where other_dp.party_id = dp.party_id and other_dp.role = 'client'
							and other_dp.deal_id <> dp.deal_id
					)
					and not exists (
						select from activity_about other_ab
						where other_ab.activity_id = e.activity_id and other_ab.deal_id is not null
							and other_ab.deal_id <> dp.deal_id
					)
					and not ${partnerUnlinked(sql.ref("e.activity_id"), sql`jsonb_build_object('deal_id', dp.deal_id)`)}
			) link on true
			where e.conversation_id = ${mail.conversation_id}
				and e.activity_id is distinct from ${activity_id}::uuid
				and a.happened_at <= ${happened_at}::timestamptz
				and ${day(sql.ref("a.happened_at"))} between ${mail.occurred_on}::date - 180 and ${mail.occurred_on}::date
		`.execute(tx);
		facts.conversation = rows;
	}
	const known = new Set(
		facts.conversation.flatMap((row) => row.external_addresses),
	);
	const matched = await matchedDealFacts(
		tx,
		activity_id,
		mail.external_addresses.filter((address) => !known.has(address)),
		subject,
		body,
	);
	facts.deals = matched;
	facts.item.corroborators = [
		...new Set(matched.flatMap((deal) => deal.corroborators)),
	];
	return facts;
}

const withoutSpaces = (text: string) => text.toLowerCase().replace(/\s+/gu, "");

function mentionsSource(subject: string, value: string) {
	const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(
		`(?:^|[^\\p{L}\\p{N}_])${escaped}(?=$|[^\\p{L}\\p{N}_])`,
		"u",
	).test(subject);
}

async function matchedDealFacts(
	tx: Transaction<DB>,
	activityId: string | null,
	addresses: string[],
	subject: string,
	body: string,
): Promise<LinkFacts["deals"]> {
	if (!addresses.length) return [];
	const { rows } = await sql<
		Omit<LinkFacts["deals"][number], "corroborators"> & {
			properties: { id: string; address: string }[];
			sources: { source: string; value: string }[];
			hashes: string[];
		}
	>`
		with matches as (
			select dp.deal_id, array_agg(distinct pe.address::text) as party_addresses,
				coalesce(array_agg(distinct pe.address::text) filter (where dp.role = 'client'
					or (dp.role = 'client_contact' and dp.party_id = pe.party_id)), '{}') as client_addresses
			from party_email pe
			join lateral (
				select pe.party_id
				union all
				select pc.company_id from party_company pc where pc.person_id = pe.party_id and pc.ended_on is null
			) participant on true
			join deal_party dp on dp.party_id = participant.party_id
			where pe.address = any(${addresses}::text[])
			group by dp.deal_id
		)
		select m.*, state.cohort,
			coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'address', p.address))
				from deal_property dp join property p on p.id = dp.property_id
				where dp.deal_id = m.deal_id), '[]') as properties,
			coalesce((select jsonb_agg(jsonb_build_object('source', o.source, 'value', o.value))
				from outside_id o where o.deal_id = m.deal_id), '[]') as sources,
			array(select d.sha256 from document d where d.deal_id = m.deal_id and d.sha256 is not null
				and exists (select from email_document ed join document attached on attached.id = ed.document_id
					where ed.email_activity_id = ${activityId}::uuid and attached.sha256 = d.sha256)) as hashes
		from matches m join deal_state state on state.deal_id = m.deal_id
	`.execute(tx);
	const text = [withoutSpaces(subject), withoutSpaces(body)];
	return rows.map(({ properties, sources, hashes, ...deal }) => ({
		...deal,
		corroborators: [
			...properties
				.filter(({ address }) => {
					const normalized = withoutSpaces(address);
					return normalized && text.some((part) => part.includes(normalized));
				})
				.map(({ id }) => `property:${id}`),
			...sources
				.filter(({ value }) => mentionsSource(subject, value))
				.map(({ source, value }) => `source:${source}:${value}`),
			...hashes.map((hash) => `document:${hash}`),
		],
	}));
}

export async function firstDeliveryVendor(tx: Transaction<DB>, sender: string) {
	const {
		rows: [vendor, another],
	} = await sql<{ party_id: string }>`
		with senders as (
			select party_id from party_email where address = ${sender} limit 2
		), sender_vendors as (
			select role.party_id
			from senders s
			join party_role role on role.role = 'vendor' and (
				role.party_id = s.party_id or exists (
					select from party_company pc
					where pc.person_id = s.party_id and pc.company_id = role.party_id
						and pc.ended_on is null and (pc.started_on is null or pc.started_on <= current_date)
				)
			)
			where (select count(*) from senders) = 1
				and not exists (select from app_user where id = s.party_id)
			limit 2
		)
		select party_id from sender_vendors
	`.execute(tx);
	return another ? undefined : vendor;
}
