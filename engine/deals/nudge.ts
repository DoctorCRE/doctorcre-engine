import { sql, type Transaction } from "kysely";
import type {
	DealDraft,
	NudgeDecision,
} from "../../shared/doc-deal-decisions.ts";
import type { NudgeTarget } from "../../shared/doc-watches.ts";
import { contactHolds } from "../contact-holds.ts";
import {
	dealDigest,
	type PrepareDealEmail,
	type ValidateDealSource,
} from "../doc-deal-contract.ts";
import { docLinkOwnerTransaction } from "../doc-link.ts";
import { lockDocQueue } from "../doc-queue.ts";
import type { DB } from "../next-database.d.ts";
import { ACTING_USER } from "../next-save.ts";
import { activeOpenDeal, nudgeEvidence, quietUntil } from "./attention.ts";

type Tx = Transaction<DB>;
type Source = {
	deal_id: string;
	name: string;
	target: NudgeTarget;
	source: NudgeDecision["source"];
	due_on: string;
	due_at: string;
	delta: number;
	label: string;
	summary: string | null;
	digest: string;
	party: string | null;
	recipient: string | null;
	conversation: string | null;
	blocked: boolean;
	newer_file: boolean;
	competing: boolean;
	deferred: boolean;
	doc_only: boolean;
	disposition: string;
	watch: { id: string; version: number } | null;
};

const nonMail = sql`
 select d.id deal_id,d.name,dates.*,broker.party,broker.recipient,null::text conversation,null::uuid activity_id
 from owned d
 cross join lateral (
  select 'deadline:'||d.id||':'||c.id target,c.due_on,
   jsonb_build_object('kind','deadline','date_id',c.id,'status',c.status) source,
   replace(c.kind,'_',' ') label,c.changed_at last_event
  from critical_date c where c.deal_id=d.id and c.status in ('open','proposed') and c.due_on<=d.today+7
  union all
  select 'stalled:'||d.id,last_day+14,
   jsonb_build_object('kind','stalled','last_day',last_day,'event',event,
    'seen_change_id',(select coalesce(max(ch.id),0) from change ch
      where ch.table_name='deal' and ch.record=jsonb_build_object('id',d.id))),event,at_time
  from (
   select (at_time at time zone 'America/Chicago')::date last_day,event,at_time from (
    select d.created_at at_time,'Deal created' event
    union all select a.happened_at,initcap(a.kind) from activity_about l join activity a on a.id=l.activity_id where l.deal_id=d.id
    union all select max(created_at),'Step created' from next_step where deal_id=d.id
    union all select max(done_at),'Step completed' from next_step where deal_id=d.id
    union all select max(happened_at),'Phase changed' from deal_phase_change where deal_id=d.id
   ) events order by at_time desc nulls last,event limit 1
  ) latest where last_day+14<=d.today
 ) dates
 left join lateral (
  select min(dp.party_id::text) party,min(pe.address::text) recipient
  from deal_party dp left join party_email pe on pe.party_id=dp.party_id and pe.label='work'
  where dp.deal_id=d.id and dp.role in ('listing_agent','landlord_rep')
  having count(distinct dp.party_id)=1 and count(distinct pe.address)=1
   and not exists(select from app_user where id=min(dp.party_id::text)::uuid and is_account_partner)
 ) broker on true`;

export async function nudgeSources(
	tx: Tx,
	owner: string,
	now: string,
	deal?: string,
): Promise<Source[]> {
	const instant = sql`${now}::timestamptz`;
	const mail = nudgeEvidence(
		tx,
		instant,
		deal ? sql`array[${deal}::uuid]` : undefined,
	).where("d.owner_user_id", "=", owner);
	const { rows } = await sql<
		Omit<Source, "digest"> & { facts: (string | null)[][] }
	>`
 with owned as (
  select d.id,d.name,d.created_at,(${instant} at time zone 'America/Chicago')::date today
  from deal d join deal_state state on state.deal_id=d.id
  where ${activeOpenDeal} and d.owner_user_id=${owner} and d.owner_user_id=${ACTING_USER}
   ${deal ? sql`and d.id=${deal}` : sql``}
 order by d.id
 ), sources as (
  ${nonMail}
  union all
  select q.deal_id,d.name,'thread:'||q.activity_id,q.due_on::date,
   jsonb_build_object('kind','thread','activity_id',q.activity_id,'request',left(coalesce(e.authored,e.body),2000)),
   e.subject,q.happened_at,null,q.destination,q.conversation_id,q.activity_id
  from (${mail}) q join owned d on d.id=q.deal_id join email e using(activity_id)
  where q.broker
 )
 select s.deal_id,s.name,s.target,s.source,s.label,s.due_on::text,
  case when s.source->>'kind'='stalled' then
   s.label||' on '||to_char((s.source->>'last_day')::date,'Mon FMDD, YYYY')||
   ' · '||(d.today-(s.source->>'last_day')::date)||' days quiet' end summary,
  (s.due_on::timestamp at time zone 'America/Chicago')::text due_at,s.due_on-d.today delta,
  s.party,s.recipient,s.conversation,c.doc_only,c.disposition,
 exists(select from document f where f.deal_id=s.deal_id and f.created_at>s.last_event) newer_file,
 exists(select from doc_email_draft other where other.owner_user_id=${owner}
  and other.target_kind='deal' and other.target_id=s.deal_id and other.approval_id is null
  and s.recipient=any(other.recipients)
  and not exists(select from doc_nudge_draft b where b.draft_turn_id=other.id)) competing,
  c.paused or c.snoozed or c.ended or ${quietUntil(sql`${owner}::uuid`, instant)} is not null deferred,
  exists(select from (${contactHolds}) h where h.address=s.recipient) blocked,
  doc_deal_evidence(s.deal_id,s.activity_id,s.target,s.recipient) facts,
  (select jsonb_build_object('id',w.id,'version',w.version) from doc_watch w
    where w.owner_user_id=${owner} and w.target=s.target and not w.ended) watch
 from sources s join owned d on d.id=s.deal_id
 cross join lateral doc_nudge_controls(s.deal_id,s.target,${instant},null,null,null) c
 order by case s.source->>'kind' when 'deadline' then 1 when 'thread' then 2 else 3 end,s.due_on,s.target`.execute(
		tx,
	);
	return rows.flatMap(({ facts, ...source }) =>
		facts ? [{ ...source, digest: dealDigest(facts) }] : [],
	);
}

/** The schedule's catch-all date kind names nothing. */
export function shownLabel({ source, label }: Source) {
	return source.kind === "deadline" && label === "other" ? "" : label;
}

export function nudgeReason({ source, delta }: Source) {
	if (source.kind === "thread") return "Awaiting broker";
	if (source.kind === "stalled") return "Stalled";
	if (source.status === "proposed") return "Confirm date";
	if (!delta) return "Today";
	const days = Math.abs(delta);
	return `${delta < 0 ? "Late by" : "Due in"} ${days} day${days === 1 ? "" : "s"}`;
}

type DraftState = Extract<
	NudgeDecision["effects"][number],
	{ kind: "draft" }
>["state"];
type Binding = {
	target: NudgeTarget;
	draft: DealDraft;
	state: DraftState | "dismissed";
	generated: boolean;
	matches: boolean;
};
async function bindings(
	tx: Tx,
	owner: string,
	now: string,
	sources: Source[],
	deal?: string,
) {
	const { rows } = await sql<Binding>`
 with owned as (
 select id, owner_user_id from deal where owner_user_id=${owner} and owner_user_id=${ACTING_USER}
 ${deal ? sql`and id=${deal}` : sql``}
 order by id
 ), evidence as (
  select * from unnest(${sources.map((s) => s.target)}::text[],${sources.map((s) => s.digest)}::text[],${sources.map((s) => s.recipient)}::text[]) as e(target,digest,recipient)
 )
 select n.target,jsonb_build_object('kind','doc_email','turn_id',m.id,'version',m.version) draft,
 case when m.approval_id is null then 'review' when r.outcome='confirmed_sent' then 'sent'
  when r.outcome='failed' then 'failed' when r.dispatched_at is not null then 'uncertain' else 'approved' end state,
 true generated,coalesce(n.basis_hash=e.digest and m.recipients::text[]=array[e.recipient],false) matches
 from doc_nudge_draft n join owned d on d.id=n.deal_id and d.owner_user_id=n.owner_user_id
 join doc_email_draft m on m.id=n.draft_turn_id left join evidence e using(target)
 left join reply_draft_release r on r.doc_email_draft_id=m.id and r.approved_revision=m.version

 union all
 select 'thread:'||a.activity_id,jsonb_build_object('kind','reply','id',r.id,'revision',r.revision),
 case when r.status='pending' then 'review' when r.status='approved' and delivery.dispatched_at is not null then 'uncertain' else r.status end,
 r.proposed_by_job is not distinct from 'follow_up_draft' and r.email_activity_id=a.activity_id and c.disposition='drafted',c.matches
 from owned d join activity_about a on a.deal_id=d.id
 join email original on original.activity_id=a.activity_id
 join email_mailbox mb on mb.activity_id=a.activity_id and mb.user_id=d.owner_user_id
 join reply_draft r on r.owner_user_id=d.owner_user_id
 join email m on m.activity_id=r.email_activity_id
 join email_mailbox rm on rm.activity_id=m.activity_id and rm.user_id=r.owner_user_id
 left join evidence e on e.target='thread:'||a.activity_id
 left join reply_draft_release delivery on delivery.home_draft_id=r.id and delivery.approved_revision=r.revision
 cross join lateral doc_nudge_controls(d.id,'thread:'||a.activity_id,${now}::timestamptz,r.id,e.digest,e.recipient) c
 where (r.email_activity_id=a.activity_id or (m.conversation_id=original.conversation_id and r.status in ('pending','approved','failed')))
 and (e.target is not null or (r.email_activity_id=a.activity_id and r.proposed_by_job='follow_up_draft'
  and exists(select from party_email sender where sender.address=original.sender and sender.party_id=d.owner_user_id)
  and exists(select from email_recipient addr join party_email pe on pe.address=addr.address
    join deal_party dp on dp.party_id=pe.party_id where dp.deal_id=d.id and addr.activity_id=a.activity_id
    and addr.kind='to' and dp.role in ('listing_agent','landlord_rep'))))`.execute(
		tx,
	);
	return rows;
}

const inactive = (s: Source) =>
	s.deferred || ["held", "merged", "none"].includes(s.disposition);
const proposed = (s: Source) =>
	s.source.kind === "deadline" && s.source.status === "proposed";
const pending = (b: Binding) => b.state !== "dismissed" && b.state !== "sent";
function eligible(s: Source) {
	return (
		(s.source.kind !== "thread" || !!s.conversation) &&
		!s.blocked &&
		!s.newer_file &&
		!s.competing &&
		!inactive(s) &&
		!proposed(s)
	);
}
function current(s: Source, items: Binding[]) {
	const independent = items.find((b) => !b.generated && pending(b));
	if (independent) return independent;
	if (!eligible(s)) return;
	return items.find((b) => b.matches && pending(b));
}

function nextAction(s: Source) {
	if (proposed(s)) return "Confirm date";
	if (s.newer_file) return "Review the latest file";
	if (s.competing) return "Review the existing email";
	if (s.blocked) return "Review the contact restriction";
	if (!s.recipient) return "Verify the broker and email address";
	return "Review the next step";
}

function decision(s: Source, binding: Binding | undefined): NudgeDecision {
	const href =
		s.source.kind === "thread"
			? "/doc-chats?email=" + s.source.activity_id
			: "/deals?deal=" + s.deal_id;
	const d: NudgeDecision = {
		kind: "nudge",
		key: s.target,
		target: s.target,
		source: s.source,
		deal_id: s.deal_id,
		deal_name: s.name,
		digest: s.digest,
		due_on: s.due_on,
		reason: nudgeReason(s),
		...(s.summary && { summary: s.summary }),
		evidence: s.summary
			? [
					{ label: s.name, href },
					{ label: s.summary, href },
				]
			: [{ label: [s.name, shownLabel(s)].filter(Boolean).join(" · "), href }],
		effects: [],
		questions: [],
		covered: [],
	};
	if (s.watch) {
		d.effects.push({ kind: "watch", ...s.watch });
		d.covered.push({ kind: "watch", ...s.watch });
	}
	if (s.source.kind === "thread")
		d.covered.push({
			kind: "quiet",
			id: s.source.activity_id,
			version: s.digest,
		});
	if (binding && binding.state !== "dismissed" && binding.state !== "sent") {
		const { draft, state } = binding;
		d.effects.push({ kind: "draft", audience: "broker", draft, state });
		d.covered.push(
			draft.kind === "reply"
				? { kind: "reply", id: draft.id, version: draft.revision }
				: { kind: "doc_email", id: draft.turn_id, version: draft.version },
		);
	} else {
		const text = nextAction(s);
		d.questions.push({ text, href });
	}
	return d;
}

export async function readNudges(tx: Tx, owner: string, now: string) {
	const sources = await nudgeSources(tx, owner, now);
	const drafts = await bindings(tx, owner, now, sources);
	const decisions: NudgeDecision[] = [];
	const first = new Map<string, NudgeDecision>();
	const automatic = new Set(candidates(sources));
	const live = new Set<Binding>();
	for (const s of sources) {
		if (inactive(s) || s.doc_only) continue;
		const items = drafts.filter((b) => b.target === s.target);
		if (
			items.some((b) => !pending(b) && (b.matches || b.draft.kind === "reply"))
		)
			continue;
		const binding =
			s.source.kind === "thread" || automatic.has(s)
				? current(s, items)
				: undefined;
		if (binding) live.add(binding);
		const key = audienceKey(s);
		const prior = first.get(key);
		if (s.source.kind === "stalled" && prior && !binding) {
			prior.evidence.push({
				label: `${s.label} · ${s.source.last_day}`,
				href: `/deals?deal=${s.deal_id}`,
			});
			if (s.watch) prior.covered.push({ kind: "watch", ...s.watch });
			continue;
		}
		const item = decision(s, binding);
		decisions.push(item);
		if (!prior && s.recipient && !proposed(s)) first.set(key, item);
	}
	const withdrawn = drafts
		.filter((b) => b.generated && pending(b) && !live.has(b))
		.map((b) => b.draft);
	return { decisions, withdrawn };
}

const audienceKey = (s: Source) => `${s.deal_id}:${s.recipient}`;

function candidates(sources: Source[]) {
	const targets = new Map<string, Source>();
	for (const s of sources) {
		if (!s.recipient || s.blocked || proposed(s)) continue;
		const key = audienceKey(s);
		if (!targets.has(key) || s.source.kind === "thread") targets.set(key, s);
	}
	return [...targets.values()].filter(
		(s) => s.source.kind !== "thread" && eligible(s),
	);
}

function hasDraft(drafts: Binding[]) {
	return drafts.some(
		(b) =>
			b.matches ||
			(pending(b) &&
				(b.draft.kind === "reply" ||
					b.draft.version > 1 ||
					b.state !== "review")),
	);
}

async function prepareOne(
	tx: Tx,
	owner: string,
	now: string,
	prior: Source,
	prepare: PrepareDealEmail,
) {
	const deal = prior.deal_id;
	await lockDocQueue(tx, owner);
	const locked = await tx
		.selectFrom("deal")
		.select("id")
		.where("id", "=", deal)
		.where("owner_user_id", "=", owner)
		.forUpdate()
		.executeTakeFirst();
	if (!locked || !prior.party) return;
	await sql`select lock_doc_deal_sources(${deal},null,'{}',array[${prior.party}::uuid])
 where exists(select from deal_party where deal_id=${deal} and party_id=${prior.party})`.execute(
		tx,
	);
	await sql`select from party_email where party_id=${prior.party} order by address for share`.execute(
		tx,
	);
	if (prior.source.kind === "deadline")
		await sql`select from critical_date where deal_id=${deal} and id=${prior.source.date_id} for share`.execute(
			tx,
		);
	await sql`select from document where deal_id=${deal} order by id for share`.execute(
		tx,
	);
	await sql`select from doc_watch where owner_user_id=${owner} and target=${prior.target} order by ended,id for update`.execute(
		tx,
	);
	const sources = await nudgeSources(tx, owner, now, deal);
	const s = candidates(sources).find(
		(c) => c.target === prior.target && c.digest === prior.digest,
	);
	if (!s?.party || !s.recipient) return;
	const drafts = await bindings(tx, owner, now, sources, deal);
	if (hasDraft(drafts)) return;
	const result = await prepare(
		tx,
		{
			kind: "nudge",
			owner_user_id: owner,
			deal_id: deal,
			target: s.target,
			digest: s.digest,
		},
		"broker",
		{
			recipient_party_id: s.party,
			recipient: s.recipient,
			subject: "Update on " + s.name.slice(0, 960),
			body:
				s.source.kind === "deadline"
					? `Could you share an update on the ${s.label} date of ${s.due_on}?`
					: "Could you share an update on " + s.name + "?",
		},
	);
	if (result.kind === "prepared")
		await tx
			.insertInto("doc_nudge_draft")
			.values({
				owner_user_id: owner,
				deal_id: deal,
				target: s.target,
				basis_hash: s.digest,
				draft_turn_id: result.draft.turn_id,
			})
			.execute();
}

export async function reconcileNudges(
	connection: string,
	owner: string,
	now: string,
	prepare: PrepareDealEmail,
) {
	const sources = await docLinkOwnerTransaction(connection, owner, (tx) =>
		nudgeSources(tx, owner, now),
	);
	for (const s of candidates(sources))
		await docLinkOwnerTransaction(connection, owner, (tx) =>
			prepareOne(tx, owner, now, s, prepare),
		);
}

export const validateNudgeSource: ValidateDealSource = async (
	tx,
	source,
	draft,
	phase,
) => {
	const stale = { kind: "refused", reason: "source_changed" } as const;
	if (source.kind !== "nudge") return stale;
	const now = new Date().toISOString();
	const { owner_user_id: owner, deal_id: deal } = source;
	const sources = await nudgeSources(tx, owner, now, deal);
	const s = sources.find(
		(s) => s.target === source.target && s.digest === source.digest,
	);
	if (!s?.recipient || !eligible(s)) return stale;
	const items = await bindings(tx, owner, now, sources, deal);
	const binding = current(
		s,
		items.filter((b) => b.target === s.target),
	);
	const verdict = {
		kind: "current",
		recipient: s.recipient,
		audience: "broker",
	} as const;
	if (
		!binding &&
		phase === "edit" &&
		draft.kind === "doc_email" &&
		candidates(sources).includes(s) &&
		!hasDraft(items)
	) {
		const existing = await tx
			.selectFrom("doc_email_draft")
			.select("id")
			.where("id", "=", draft.turn_id)
			.executeTakeFirst();
		return existing ? stale : verdict;
	}
	if (!binding?.matches) return stale;
	const saved = binding.draft;
	if (
		draft.kind === "reply"
			? saved.kind !== "reply" ||
				saved.id !== draft.id ||
				saved.revision !== draft.revision
			: saved.kind !== "doc_email" ||
				saved.turn_id !== draft.turn_id ||
				saved.version !== draft.version ||
				!candidates(sources).includes(s)
	)
		return stale;
	return verdict;
};
