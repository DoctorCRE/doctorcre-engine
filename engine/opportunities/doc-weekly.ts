import { sql, type Transaction } from "kysely";
import type { OpportunityPractice } from "../../shared/opportunities.ts";
import { practiceContactHeld } from "../contact-holds.ts";
import { docRunCeilings } from "../doc-run-ceilings.ts";
import { failureKind } from "../failure.ts";
import { enrollCampaign, sequences } from "../lead-management/campaigns.ts";
import { candidateFields } from "../lead-management/classify.ts";
import { balancedPicks } from "../lead-management/daily-outreach.ts";
import {
	candidateById,
	promoteCandidate,
	sourceEmail,
	usableCandidateEmail,
} from "../lead-management/hub.ts";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { stampNextSave } from "../next-save.ts";
import { createStep } from "../next-steps.ts";
import { prospectBlock } from "../prospect-eligibility.ts";
import { lockLead } from "../prospects/membership.ts";
import { centralDay, centralWeek, shiftDay } from "./timing.ts";
import { readOpportunityWeek } from "./week.ts";

type Tx = Transaction<DB>;
type Contact = {
	candidate_id: string | null;
	id: string;
	name: string;
	source_row: unknown;
	postal_region: string | null;
	usable_email: boolean;
	visits: number;
	outcome: string | null;
	staff: string | null;
	rapport: string | null;
	last_letter_date: string | null;
	notes: string | null;
	return_on: string | null;
	vendor: string | null;
};
type Touch = {
	id: string;
	record_kind: "party" | "candidate";
	channel: "email" | "mail" | "walk_in";
	title: string;
	why_now: string;
};
const weeklyLimit = 8;
const listPrefix = (week: string) => `weekly_practice_list:${week}:`;
export const markSentVerb = "doc-work-mark-sent";
const letterTitle = "Mail a letter to ";
export const fieldNotesTitle = "Field Notes · ";
const emailTitle = "Email ";
export const unsentLetter = sql`w.state = 'approved' and e.kind = 'weekly_practice_list'
	and starts_with(w.title, ${letterTitle})
	and not exists (
		select from save_receipt r where r.knowledge_user_id = w.owner_user_id
			and r.verb = ${markSentVerb} and r.answer->>'work_id' = w.id::text
	)`;

type WeeklyWork = {
	record_id: string;
	record_kind: string;
	owner_user_id: string;
	title: string;
};

export async function weeklyLead(tx: Tx, work: WeeklyWork) {
	const { record_kind, record_id: id, owner_user_id: owner } = work;
	if (record_kind !== "candidate" && record_kind !== "party") return;
	const party =
		record_kind === "candidate"
			? (await promoteCandidate(tx, { id, owner, stage: "new" })).party_id
			: id;
	const lead = await lockLead(tx, party);
	return lead?.owner_user_id === owner ? party : undefined;
}

export async function approveWeeklyTouch(tx: Tx, work: WeeklyWork) {
	const { record_kind, record_id: id, owner_user_id: owner, title } = work;
	if (record_kind !== "candidate" && record_kind !== "party") return false;
	const at = new Date().toISOString();
	const contact = (await contacts(tx, owner, [id], at)).get(id);
	if (!contact) return false;
	if (title.startsWith(fieldNotesTitle)) return !!contact.candidate_id;
	if (title.startsWith(letterTitle)) return !!(await weeklyLead(tx, work));
	if (!title.startsWith(emailTitle) || !contact.usable_email) return false;
	const candidate =
		contact.candidate_id && (await candidateById(tx, contact.candidate_id));
	if (candidate) {
		const [pick] = balancedPicks(
			[candidate],
			(await sequences(tx)).filter((s) => s.active && s.steps.length),
		);
		if (pick) {
			const audience =
				record_kind === "candidate"
					? { candidate_ids: [id] }
					: { party_ids: [id] };
			const batch = await enrollCampaign(tx, owner, {
				sequence_id: pick.sequence.id,
				...audience,
			});
			return batch.previews.length > 0;
		}
	}
	const party_id = await weeklyLead(tx, work);
	if (!party_id) return false;
	await createStep(tx, {
		party_id,
		what: title,
		due_on: centralDay(at),
	});
	return true;
}

const vendorPath = (today: string) => sql`
	with practice as (
		select p.id union select company_id from party_company where person_id = p.id
			and (started_on is null or started_on <= ${today}::date)
			and (ended_on is null or ended_on > ${today}::date)
	)
	select vendor.name
	from (
		select case when l.party_id in (select id from practice) then l.other_party_id else l.party_id end as vendor_id,
			case when l.kind = 'can_introduce' then 1 else 2 end as priority
		from party_link l
		where (l.other_party_id in (select id from practice) or (l.kind = 'knows' and l.party_id in (select id from practice)))
			and (l.started_on is null or l.started_on <= ${today}::date)
			and (l.ended_on is null or l.ended_on > ${today}::date)
		union all
		select i.vendor_id, 1 from introduction i where i.introduced_party_id in (select id from practice)
			and i.made_by = 'vendor' and i.confirmed and (i.introduced_on is null or i.introduced_on <= ${today}::date)
	) path join party_role r on r.party_id = path.vendor_id and r.role = 'vendor' and r.disposition is null
	join party vendor on vendor.id = r.party_id
	where not ${practiceContactHeld(sql.ref("vendor.id"))}
	order by path.priority, vendor.id limit 1`;

async function contacts(tx: Tx, owner: string, ids: string[], at: string) {
	const { rows } = await sql<Contact>`
		with sources as (
			select distinct on (coalesce(promoted_party_id, id)) id, promoted_party_id, name, source_row, state, status, action_channel
			from candidate where (status = 'unreviewed' and id = any(${ids}::uuid[])
				or promoted_party_id = any(${ids}::uuid[]))
				and (changed_for_user_id is null or changed_for_user_id = ${owner})
			order by coalesce(promoted_party_id, id), changed_at desc, id
		), visits as (
			select distinct on (target) target, count(*) over (partition by target)::int as visits,
				visited_at, outcome, next_visit_on, notes, first_value(staff_contact_name) over (
					partition by target order by staff_contact_name is null, visited_at desc, id
				) as staff
			from (
				select coalesce(w.party_id, source.promoted_party_id, w.candidate_id) as target, w.*
				from lead_walkin_log w left join candidate source on source.id = w.candidate_id
				where w.owner_user_id = ${owner} and w.visited_at <= ${at}::timestamptz
			) history where target = any(${ids}::uuid[])
			order by target, visited_at desc, id
		)
		select target.id, c.id as candidate_id, coalesce(p.name, c.name) as name, c.source_row, c.state as postal_region,
			case when p.id is null then ${usableCandidateEmail} and ch.checked_at <= ${at}::timestamptz
				else pe.address is not null end
				and (ch.status is distinct from 'mx_ok' or coalesce(control.allow_mx_only, true)) as usable_email,
			coalesce(visit.visits, 0) as visits, visit.outcome, visit.staff, visit.notes, visit.next_visit_on::text as return_on,
			(select (max(a.happened_at) at time zone 'America/Chicago')::date::text
				from activity_about link join activity a on a.id = link.activity_id
				where link.party_id = p.id and a.kind = 'mail' and a.happened_at <= ${at}::timestamptz
					and (visit.visited_at is null or a.happened_at > visit.visited_at)
					and coalesce(a.changed_by_user_id, a.changed_for_user_id) = ${owner}) as last_letter_date,
			(select left(a.summary, 140) from activity_about link join activity a on a.id = link.activity_id
				where link.party_id = p.id and a.kind in ('note', 'meeting') and a.happened_at <= ${at}::timestamptz
					and a.summary ~* '(front desk|office manager|receptionist|staff)'
					and coalesce(a.changed_by_user_id, a.changed_for_user_id) = ${owner}
				order by a.happened_at desc, a.id limit 1) as rapport,
			case when visit.visits > 0 then (${vendorPath(centralDay(at))}) end as vendor
		from unnest(${ids}::uuid[]) target(id)
		left join party p on p.id = target.id
		left join party_role lead on lead.party_id = p.id and lead.role = 'lead'
		left join party_email pe on pe.party_id = p.id and pe.is_primary
		left join sources c on coalesce(c.promoted_party_id, c.id) = target.id
		left join candidate_email_check ch on ch.email = coalesce(pe.address, ${sourceEmail})
		left join lead_outreach_control control on control.owner_user_id = ${owner}
		left join visits visit on visit.target = target.id
		where (c.status = 'unreviewed' or (lead.owner_user_id = ${owner} and
			${prospectBlock({ party: sql.ref("p.id"), email: sql.ref("pe.address"), phone: sql`null`, npi: sql`null` })} is null))
			and visit.outcome is distinct from 'not_interested'
			and not exists (
				select from doc_work w join doc_event e on e.id = w.event_id and e.owner_user_id = w.owner_user_id
				left join candidate original on e.record_kind = 'candidate' and original.id = e.record_id
				where w.owner_user_id = ${owner} and ${unsentLetter}
					and coalesce(original.promoted_party_id, e.record_id) = target.id
			)
			and not exists (select from lead_contact_draft d where d.party_id = p.id)
			and not exists (
				select from lead_sequence_enrollment e left join candidate ec on ec.id=e.candidate_id
				where e.status in ('draft_batch','active','paused') and
				(coalesce(e.party_id,ec.promoted_party_id,e.candidate_id)=target.id
					or e.recipient_email = ${sourceEmail}
					or e.recipient_email in (select address from party_email where party_id=p.id))
			)
		limit ${ids.length}
	`.execute(tx);
	return new Map(rows.map((row) => [row.id, row]));
}

const compact = (text: string) =>
	text.replace(/\s+/g, " ").trim().slice(0, 140);
const address = (text: string | null) =>
	text && !text.includes("@") ? text : null;

// Some sources store the city at the end of the street line.
function withoutCity(street: string, city: string | null) {
	const comma = street.lastIndexOf(",");
	const last = street.slice(comma + 1).trim();
	return comma >= 0 && last.toLowerCase() === city?.toLowerCase()
		? street.slice(0, comma).trim()
		: street;
}

function fieldNotes(
	p: OpportunityPractice,
	c: Contact,
	{
		name,
		location,
		hook,
		planned,
	}: { name: string; location: string; hook: string; planned: boolean },
) {
	const bullets = [
		[...new Set([name, c.name, p.specialty])].filter(Boolean).join(" · "),
		location,
		[p.timing.window?.label, hook].filter(Boolean).join(" · "),
		...(c.last_letter_date ? [`Letter mailed · ${c.last_letter_date}`] : []),
		...(c.staff ? [`Front desk · ${c.staff}`] : []),
		...(c.rapport ? [c.rapport] : []),
	];
	if (planned) bullets.push(`Return on ${c.return_on}`);
	if (c.visits === 0) bullets.push("First visit");
	else {
		bullets.push(
			[
				`Visit ${c.visits + 1}`,
				`Last visit · ${c.outcome?.replaceAll("_", " ")}`,
				c.notes,
			]
				.filter(Boolean)
				.join(" · "),
			c.vendor
				? `Explore a warm introduction through ${c.vendor} before returning.`
				: "Build on the last conversation. Check what changed before planning another stop.",
		);
	}
	return bullets.map((b) => `• ${compact(b)}`).join("\n");
}

function touchFor(
	p: OpportunityPractice,
	c: Contact,
	week: string,
): Touch | null {
	const field = candidateFields(c.source_row);
	const name =
		field("practice_name", "org_name", "organization_name") ?? p.name;
	const hook =
		p.changes[0]?.text ??
		p.suggestion?.reason ??
		p.timing.evidence[0]?.text ??
		"Confirm the next lease decision.";
	const base: Pick<Touch, "id" | "record_kind"> = {
		id: p.id,
		record_kind: p.review ? "party" : "candidate",
	};
	if (c.usable_email && (!p.review || p.contact === "reachable"))
		return {
			...base,
			channel: "email",
			title: emailTitle + name,
			why_now: compact(hook),
		};
	const street =
		c.outcome === "wrong_address"
			? null
			: address(
					field(
						"street_address",
						"practice_address",
						"property_address",
						"address",
					),
				);
	const state = c.postal_region;
	const zip = field("zip", "postal_code");
	const location = [
		street && withoutCity(street, p.city),
		field("suite", "unit"),
		p.city,
		[state, zip].filter(Boolean).join(" "),
	]
		.filter(Boolean)
		.join(", ");
	const mail =
		address(field("mailing_address", "mailing_address_1")) ??
		(street && p.city && state && zip ? location : null);
	const office = street && !/^p\.?\s*o\.?\s*box\b/i.test(street);
	const planned =
		c.return_on !== null &&
		c.return_on >= week &&
		c.return_on < shiftDay(week, 7);
	if (mail && !c.last_letter_date && !(office && planned))
		return {
			...base,
			channel: "mail",
			title: letterTitle + name,
			why_now: `${compact(hook)}\n${compact(mail)}`,
		};
	if (!office) return null;
	return {
		...base,
		channel: "walk_in",
		title: fieldNotesTitle + name,
		why_now: fieldNotes(p, c, { name, location, hook, planned }),
	};
}

async function queue(
	tx: Tx,
	owner: string,
	week: string,
	at: string,
	touches: Touch[],
) {
	const prefix = listPrefix(week);
	const ceiling = docRunCeilings.weekly_practice_list;
	const inputs = touches.map((item, position) => ({ ...item, position }));
	await stampNextSave(tx, { job: "doc_work" });
	await sql`select pg_advisory_xact_lock(hashtextextended(${prefix},0))`.execute(
		tx,
	);
	const { rows } = await sql<{ id: string }>`
		with existing as (
			select record_id, owner_user_id from doc_event where kind = 'weekly_practice_list'
				and starts_with(occurrence_key, ${prefix})
		), selected as (
			select i.* from jsonb_to_recordset(${JSON.stringify(inputs)}::jsonb)
				i(id uuid, record_kind text, position int, title text, why_now text)
			where not exists (select from existing where record_id = i.id)
			order by position limit greatest(0, ${weeklyLimit}-(select count(*) from existing where owner_user_id = ${owner}))
		), recorded as (
			insert into doc_event(occurrence_key, kind, owner_user_id, record_kind, record_id, source_version, detected_at, job_id)
			select ${prefix} || s.id, 'weekly_practice_list', ${owner}, s.record_kind, s.id,
				coalesce((select max(id)::text from change where table_name = s.record_kind and record = jsonb_build_object('id', s.id)), s.id::text),
				${at}, gen_random_uuid() from selected s
			on conflict (occurrence_key) do nothing returning id, job_id, record_id, owner_user_id
		), queued as (
			insert into doc_work(id, event_id, owner_user_id, run_ceiling_seconds, spend_ceiling_cents, title, why_now)
			select e.job_id, e.id, e.owner_user_id, ${Math.max(1200, ceiling.runCeilingSeconds)}, ${ceiling.spendCeilingCents}, s.title, s.why_now
			from recorded e join selected s on s.id = e.record_id
		)
		select record_id as id from recorded limit ${weeklyLimit}
	`.execute(tx);
	const inserted = new Set(rows.map((r) => r.id));
	return touches.filter((t) => inserted.has(t.id));
}

export function buildWeeklyDocList(
	connection: string,
	slug: string,
	now: Date,
) {
	const at = now.toISOString();
	const week = centralWeek(at);
	return nextTransaction(connection, "save", async (tx) => {
		await stampNextSave(tx, { user: slug });
		const { id: owner } = await tx
			.selectFrom("app_user")
			.select("id")
			.where("slug", "=", slug)
			.where("is_account_partner", "=", true)
			.executeTakeFirstOrThrow();
		const { practices } = await readOpportunityWeek(tx, owner, week, at);
		const ids = practices
			.filter(
				(p) =>
					p.contact !== "do_not_contact" &&
					(!p.review?.reviewer || p.review.own),
			)
			.map((p) => p.id);
		const byId = await contacts(tx, owner, ids, at);
		const touches: Touch[] = [];
		const refused: { id: string; reason: "no_channel" }[] = [];
		for (const practice of practices) {
			const contact = byId.get(practice.id);
			if (!contact) continue;
			const touch = touchFor(practice, contact, week);
			if (touch) touches.push(touch);
			else refused.push({ id: practice.id, reason: "no_channel" });
		}
		return { queued: await queue(tx, owner, week, at, touches), refused };
	});
}

export async function buildWeeklyDocLists(connection: string, now: Date) {
	const prefix = listPrefix(centralWeek(now.toISOString()));
	const {
		rows: [partners],
	} = await nextTransaction(connection, "job", async (tx) => {
		await stampNextSave(tx, { job: "doc_work" });
		return sql<{ slugs: string[] | null }>`
			select array_agg(u.slug order by u.slug) as slugs from app_user u
			where u.is_account_partner and not exists (
				select from doc_event e where e.kind = 'weekly_practice_list'
					and e.owner_user_id = u.id and starts_with(e.occurrence_key, ${prefix})
			)
		`.execute(tx);
	});
	for (const slug of partners?.slugs ?? []) {
		await buildWeeklyDocList(connection, slug, now).catch((error) =>
			console.warn("Doc weekly list failed", failureKind(error)),
		);
	}
}
