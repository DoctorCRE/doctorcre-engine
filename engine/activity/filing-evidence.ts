import {
	type Expression,
	type RawBuilder,
	sql,
	type Transaction,
} from "kysely";
import type { DB } from "../next-database.d.ts";
import { ACTING_USER } from "../next-save.ts";
import { type LinkFacts, linkLadder, matchFiling } from "./link-ladder.ts";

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

export function selfNoteEnvelope(
	owner: Expression<string | null>,
	sender: Expression<string>,
	subject: Expression<string>,
	recipients: Expression<unknown>,
) {
	return sql<boolean>`(${recipients} = array[array['to', ${sender}::text]]
		and exists (
			select from party_email pe join app_user u on u.id = pe.party_id
			where pe.address = ${sender} and pe.label = 'work'
				and u.id = ${owner} and u.is_account_partner
				and not exists (select from party_email other
					where other.address = pe.address and other.party_id <> pe.party_id)
		)
		and not exists (
			select from reply_draft_release r
			where r.mailbox_user_id = ${owner} and r.doc_email_draft_id is not null
				and r.dispatched_at is not null and r.outcome = 'pending'
				and r.manifest ->> 'subject' = ${subject}
				and r.manifest ->> 'to' = ${sender}::text and r.manifest ->> 'cc' = ''
		)) is true`;
}

export function storedSelfNote(
	activity: Expression<string | null>,
	mailbox?: Expression<string | null>,
) {
	return sql<boolean>`exists (
		select from email note
		join activity captured on captured.id = note.activity_id
		join email_mailbox box on box.activity_id = note.activity_id
			and box.user_id = captured.changed_for_user_id
		where note.activity_id = ${activity} and captured.changed_by_job = 'mail_capture'
			${mailbox ? sql`and box.user_id = ${mailbox}` : sql``}
			and ${selfNoteEnvelope(
				sql.ref("box.user_id"),
				sql.ref("note.sender"),
				sql.ref("note.subject"),
				sql`(select array_agg(array[er.kind::text, er.address::text])
					from email_recipient er where er.activity_id = note.activity_id)`,
			)}
			and not exists (select from reply_draft_release sent
				where sent.mailbox_user_id = box.user_id and sent.email_activity_id = note.activity_id
					and sent.outcome = 'confirmed_sent')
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
		) and not (
			${kind} = 'possible_new_deal' and coalesce(${filingScope(alias)}, 'deal') = 'both'
			and ${sql.ref(`${alias}.proposed_by_job`)} is not distinct from 'mail_capture'
			and ${storedSelfNote(activity, sql.ref(`${alias}.changed_for_user_id`))}
		) then false
		when ${kind} = 'file_to_deal'
			and not (${filingReviewNeeded(activity, deal)}) then false
		when ${kind} = 'possible_new_deal' and (
			${hasFiledFacts(activity, true)} or
			(${filingScope(alias)} is not null and ${hasFiledFacts(activity)})
		) then false
		else true end`;
}

export async function eligibleMailLinks(
	tx: Transaction<DB>,
	activityId: string,
	about: About[],
	allowConflictingDeals = false,
	verifiedRequest?: string,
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
			and (${allowConflictingDeals} or candidate.deal_id is null or not exists (
				select from proposal p where p.activity_id = ${activityId}
					and p.id is distinct from ${verifiedRequest ?? null}::uuid
					and (p.kind = 'file_to_deal' or p.kind = 'possible_new_deal' and coalesce(${filingScope("p")}, 'deal') <> 'vendor')
					and (p.status in ('accepted', 'dismissed') or p.status = 'pending' and (
						p.deal_id is distinct from candidate.deal_id or p.changed_for_user_id is distinct from ${ACTING_USER}
						or p.ball_user_id is distinct from ${ACTING_USER} or p.routing_revision <> 0
						or p.proposed_by_job <> 'mail_capture'
					))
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
	sender: string;
	authored: string | null;
	activity_id: string | null;
	happened_at: string | RawBuilder<string>;
	conversation_id: string | null;
	subject: string;
	body: string;
	addresses: string[];
	explicit_deal_id: string | null;
	selfNote?: boolean;
};

export async function linkFacts(
	tx: Transaction<DB>,
	message: MessageFacts,
	catalog?: FilingDeals,
): Promise<LinkFacts> {
	const { activity_id, explicit_deal_id, selfNote = false } = message;
	const {
		rows: [source],
	} = await sql<
		Omit<LinkFacts["item"], "corroborators" | "explicit_deal_id"> & {
			subject: string;
			sender: string;
			authored: string | null;
			internal: boolean;
			lead: boolean;
			body: string;
			happened_at: string;
		}
	>`
		select ${ACTING_USER}::text as mailbox,
			${day(sql.ref("captured.happened_at"))}::text as occurred_on,
			captured.happened_at::text as happened_at,
			case when e.activity_id is null then ${message.conversation_id} else e.conversation_id end as conversation_id,
			source_mail.sender, case when e.activity_id is null then ${message.authored} else e.authored end as authored,
			exists (select from party_email pe join app_user u on u.id = pe.party_id where pe.label = 'work' and split_part(pe.address, '@', 2) = split_part(source_mail.sender, '@', 2)) as internal,
			exists (select from lead_source_sender l where lower(l.address) = source_mail.sender or l.domain = split_part(source_mail.sender, '@', 2))
			or exists (select from lead_email_source l where l.activity_id = e.activity_id) as lead,
			coalesce(e.subject, ${message.subject}) as subject, coalesce(e.body, ${message.body}) as body,
			case when ${selfNote} then array[]::text[]
				else ${outsideAddresses(sql`case when e.activity_id is null then ${message.addresses}::text[] else ${emailAddresses} end`)}
			end as external_addresses
		from (values (${activity_id}::uuid)) as source(id)
		left join email e on e.activity_id = source.id
		left join activity a on a.id = e.activity_id
		cross join lateral (select coalesce(e.sender::text, ${message.sender}) as sender) source_mail
		cross join lateral (select coalesce(a.happened_at, ${message.happened_at}::timestamptz) as happened_at) captured
	`.execute(tx);
	if (!source) throw new Error("Missing mail link facts");
	const {
		subject,
		body,
		authored,
		sender,
		internal,
		lead,
		happened_at,
		...mail
	} = source;
	const reviewed_deal_id = activity_id
		? await reviewedDeal(tx, activity_id)
		: null;
	const facts: LinkFacts = {
		internal: !selfNote && internal,
		excluded: lead || automatedMailSender(sender),
		item: { ...mail, explicit_deal_id, corroborators: [] },
		conversation: [],
		deals: [],
		decisions: [],
		reviewed_deal_id,
	};
	if (explicit_deal_id || reviewed_deal_id || facts.excluded) return facts;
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
	const deals = catalog ?? (await filingDeals(tx));
	const envelope = {
		subject,
		body,
		authored,
		sender: selfNote ? "" : sender,
		addresses: mail.external_addresses,
	};
	const evidence = mailEvidence(envelope, deals);
	facts.choices = evidence.choices;
	const matched = await matchedDealFacts(
		tx,
		activity_id,
		mail.external_addresses,
		subject,
		evidence.mentionsStreet,
	);
	facts.deals = matched;
	facts.item.corroborators = [
		...new Set(matched.flatMap((deal) => deal.corroborators)),
	];
	return facts;
}

const automatedLocalPart =
	/^(?:no-?reply|do-?not-?reply|auto-?reply|mailer-daemon|postmaster|bounce|notifications|alerts|newsletter|bulk|quarantine|digest)(?:[+._-][^@]*)?@/u;
// Security gateways send quarantine notices from any local part.
const mailGatewayDomain =
	/(?:^|\.)(?:barracuda\.com|barracudanetworks\.com|mimecast\.com|pphosted\.com|proofpoint\.com|messaging\.microsoft\.com|protection\.outlook\.com)$/u;
const newsletterDomain =
	/(?:^|\.)(?:substack\.com|beehiiv\.com|mailchimpapp\.com|mcsv\.net|constantcontact\.com|ccsend\.com|hubspotemail\.net|sendgrid\.net|mailgun\.org|amazonses\.com|linkedin\.com|facebookmail\.com)$/u;
// Campaign tools send from a subdomain such as news.example.com; a person writes from the bare domain.
const marketingSubdomain =
	/^(?:e|em|email|mail|mailer|mailing|news|newsletter|info|marketing|mkt|promo|offers)\d*\.[^.]+\.[^.]+/u;

function senderDomain(sender: string) {
	return sender.slice(sender.lastIndexOf("@") + 1);
}

function automatedMailSender(sender: string) {
	return (
		automatedLocalPart.test(sender) ||
		mailGatewayDomain.test(senderDomain(sender))
	);
}

export function bulkMailSender(sender: string) {
	const domain = senderDomain(sender);
	return (
		automatedMailSender(sender) ||
		newsletterDomain.test(domain) ||
		marketingSubdomain.test(domain)
	);
}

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
	streets: (address: string) => boolean,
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
				select pc.company_id from party_company pc where pc.person_id = pe.party_id and ${currentAffiliation}
			) participant on true
			join deal_party dp on dp.party_id = participant.party_id
			where pe.address = any(${addresses}::text[])
			group by dp.deal_id
		)
		select m.*, state.cohort, state.parked,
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
	return rows.map(({ properties, sources, hashes, ...deal }) => ({
		...deal,
		corroborators: [
			...properties
				.filter(({ address }) => streets(address))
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

type FilingMail = {
	subject: string;
	body: string;
	authored: string | null;
	sender?: string;
	addresses?: string[];
};
type FilingDeals = Parameters<typeof matchFiling>[0]["deals"];

export function rankMailFiling(mail: FilingMail, deals: FilingDeals) {
	return mailEvidence(mail, deals).choices;
}

function mailEvidence(mail: FilingMail, deals: FilingDeals) {
	return matchFiling({
		text: mail.authored ?? mail.body,
		subject: mail.subject,
		sender: mail.sender ?? "",
		addresses: mail.addresses ?? [],
		deals,
		vendors: [],
		leads: [],
	});
}

export async function mailFilingAllowed(tx: Transaction<DB>) {
	const {
		rows: [storage],
	} = await sql<{
		installed: boolean;
	}>`select to_regprocedure('next.mail_filing_choice()') is not null as installed`.execute(
		tx,
	);
	if (!storage?.installed) return false;
	const {
		rows: [policy],
	} = await sql<{
		choice: string | null;
	}>`select mail_filing_choice() as choice`.execute(tx);
	return policy?.choice === "current_rules";
}

const currentAffiliation = sql`(pc.started_on is null or pc.started_on <= current_date) and (pc.ended_on is null or pc.ended_on > current_date)`;

export const filingDealJoins = sql`
		join deal_state ph on ph.deal_id = d.id
		left join lateral (
			with represented as (
				select p.id, p.name, p.kind from deal_party dp join party p on p.id = dp.party_id
				where dp.deal_id = d.id and dp.role = 'client'
			), practices as (
				select r.id, coalesce(pc.company_id, r.id) as practice from represented r
				left join party_company pc on pc.person_id = r.id and ${currentAffiliation}
			), contacts as (
				select id from represented
				union select pc.person_id from represented r join party_company pc on pc.company_id = r.id and ${currentAffiliation}
				union select party_id from deal_party where deal_id = d.id and role = 'client_contact'
			)
			select (select id from represented order by id limit 1) as party_id,
				(select name from represented order by id limit 1) as name,
				(select coalesce(jsonb_agg(jsonb_build_object('name', name, 'kind', kind) order by id), '[]') from represented) as clients,
				array(select distinct pe.address::text from contacts c join party_email pe on pe.party_id = c.id) as client_addresses,
				(select coalesce(jsonb_agg(distinct jsonb_build_object('id', pr.practice, 'domain', split_part(pe.address, '@', 2))), '[]')
					from practices pr join party_email pe on pe.party_id in (pr.id, pr.practice)
					where pe.label = 'work' and not exists (select from party_email internal join app_user u on u.id = internal.party_id
						where internal.label = 'work' and split_part(internal.address, '@', 2) = split_part(pe.address, '@', 2))) as practices
		) cl on true
		left join lateral (select jsonb_agg(jsonb_build_object('property_id', p.id, 'address', p.address, 'name', p.name)
			order by dp.created_at, p.id) as properties from deal_property dp join property p on p.id = dp.property_id
			where dp.deal_id = d.id) prop on true
		where ph.cohort = 'open'`;

export async function filingDeals(tx: Transaction<DB>) {
	const {
		rows: [page],
	} = await sql<{ deals: FilingDeals | null }>`
		select jsonb_agg(candidate) as deals from (
			select d.id as deal_id, d.name, ph.parked, cl.name as client_name,
				cl.clients, cl.practices, cl.client_addresses, coalesce(prop.properties, '[]') as properties
			from deal d ${filingDealJoins}
		) candidate
	`.execute(tx);
	return page?.deals ?? [];
}

type Recheck = { request: string; imported: boolean; deals: FilingDeals };

// Callers hold the email lock across this read and the link insert.
export async function decideAutomaticFiling(
	tx: Transaction<DB>,
	source: string,
	proposedDeal: string | null,
	mode?: "direct" | Recheck,
) {
	const review = { outcome: "review" } as const;
	const recheck = typeof mode === "object" ? mode : undefined;
	const genericRequest = proposedDeal === null ? recheck?.request : undefined;
	const {
		rows: [mail],
	} = await sql<{
		filed: boolean;
		self_note: boolean;
		happened_at: string;
	}>`
		select a.happened_at::text, exists (
			select from activity_about aa where aa.activity_id = a.id and aa.deal_id is not null
				and (${proposedDeal}::uuid is null or aa.deal_id = ${proposedDeal}::uuid)
		) as filed, ${storedSelfNote(sql.ref("a.id"), ACTING_USER)} as self_note
		from activity a join email_mailbox m on m.activity_id = a.id
		where a.id = ${source} and m.user_id = ${ACTING_USER}
		and not exists (
			select from reply_draft_release r join email e on e.activity_id = a.id
			where r.mailbox_user_id = m.user_id and r.doc_email_draft_id is not null
				and r.dispatched_at is not null and r.outcome = 'pending' and r.manifest ->> 'subject' = e.subject
				and (select array_agg(array[er.kind::text, er.address::text] order by er.kind::text desc)
					from email_recipient er where er.activity_id = a.id) =
					case when r.manifest ->> 'cc' = '' then array[array['to', r.manifest ->> 'to']]
					else array[array['to', r.manifest ->> 'to'], array['cc', r.manifest ->> 'cc']] end
		)
		and (${mode !== undefined} or (a.changed_for_user_id = m.user_id and a.changed_by_job = 'mail_capture'))
		and not exists (select from proposal p where p.activity_id = a.id and p.status = 'pending'
			and p.id is distinct from ${genericRequest ?? null}::uuid
			and p.kind = 'possible_new_deal' and coalesce(${filingScope("p")}, 'deal') <> 'vendor')
		`.execute(tx);
	if (!mail) return review;
	if (mail.filed && proposedDeal) return { outcome: "unchanged" } as const;
	if (mail.self_note || !(await mailFilingAllowed(tx))) return review;
	const deals = recheck?.deals ?? (await filingDeals(tx));
	const facts = await linkFacts(
		tx,
		{
			activity_id: source,
			happened_at: mail.happened_at,
			conversation_id: null,
			subject: "",
			body: "",
			authored: null,
			sender: "",
			addresses: [],
			explicit_deal_id: null,
		},
		deals,
	);
	const target = automaticTarget(facts, proposedDeal, mode);
	if (!target || !deals.some((d) => d.deal_id === target.dealId && !d.parked))
		return review;
	if (
		!(
			await eligibleMailLinks(
				tx,
				source,
				[{ deal_id: target.dealId }],
				false,
				genericRequest,
			)
		).length
	)
		return review;
	if (mail.filed) return { outcome: "unchanged" } as const;
	return { outcome: "file", ...target } as const;
}

function automaticTarget(
	facts: LinkFacts,
	proposed: string | null,
	mode: "direct" | Recheck | undefined,
) {
	if (facts.excluded) return;
	const match = linkLadder(facts);
	if (
		match.outcome === "review" &&
		match.reason === "no_match" &&
		mode === "direct" &&
		proposed
	)
		return { dealId: proposed, reason: "studio" } as const;
	if (
		match.outcome !== "linked" ||
		match.rule === "explicit" ||
		match.rule === "reviewed"
	)
		return;
	if (proposed && match.deal_id !== proposed) return;
	if (
		typeof mode === "object" &&
		mode.imported &&
		!facts.choices?.some((c) => c.id === proposed)
	)
		return;
	return { dealId: match.deal_id, reason: match.rule };
}
