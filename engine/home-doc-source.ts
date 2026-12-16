import { sql, type Transaction } from "kysely";
import type {
	DealDecisions,
	NudgeDecision,
} from "../shared/doc-deal-decisions.ts";
import {
	type HomeDocBinding,
	isVendorFocusTarget,
	type HomeDocNoteTarget as Target,
} from "../shared/home-doc-note.ts";
import type { Intro, Meeting } from "../shared/vendor-focus.ts";
import { Refusal } from "./answer.ts";
import { focusDay } from "./calendar/scheduling.ts";
import type { JsonObject } from "./database.d.ts";
import { activeOpenDeal } from "./deals/attention.ts";
import { vendorFocusEvidence } from "./doc-prompt.ts";
import { homeWatchEvidence, lockHomeWatches } from "./doc-watches.ts";
import { homeDisplayDeal } from "./home-deal-context.ts";
import {
	lockHomeDocReview,
	mailFilingKinds,
	readHomeDealDecisions,
	readHomeReviewCards,
} from "./home-inbox-review.ts";
import {
	dateReminderRef,
	homeUpdateScope,
} from "./home-inbox-reviews-updates.ts";
import { itemKinds } from "./home-marks.ts";
import {
	type HomeStepTarget,
	homeDayAt,
	homeStepEligible,
	opportunityStepFields,
	stepItemId,
} from "./home-steps.ts";
import {
	lockFocusParties,
	vendorFocusExclusions,
} from "./home-vendor-focus.ts";
import { partnerQuietFollowUps } from "./leads/quiet-follow-ups.ts";
import { mailReviewId, reviewEmail, reviewStep } from "./mail-guidance.ts";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER } from "./next-save.ts";
import { lockStepForLifecycle, lockSubject } from "./next-steps.ts";
import { activityDay } from "./plain-activity.ts";
import { isUuid } from "./request-shape.ts";
import { SaveRefusal, sortedHash } from "./save.ts";
import { resolveFocusIntroduction } from "./vendors/focus-introductions.ts";
import { resolveFocusMeeting } from "./vendors/focus-meetings.ts";

type Tx = Transaction<DB>;
type Watch = Awaited<ReturnType<typeof homeWatchEvidence>>[number];
type Link = {
	deal_id?: string | null;
	party_id?: string | null;
	property_id?: string | null;
	activity_id?: string | null;
};
type Member = Link & {
	target: Target;
	id: string;
	text: string;
	revision: JsonObject;
	due_on?: string | null;
	hold_until?: string | null;
	mark?: "next_step" | "call_follow_up" | "home_update" | "proposal";
	proposal?: string;
	decision?: NudgeDecision;
	watch?: Watch;
};
const conflict = (): never => {
	throw new SaveRefusal(new Refusal(409, "version_conflict"));
};
const missing = (): never => {
	throw new SaveRefusal(new Refusal(404, "not_found"));
};
function item(target: Extract<Target, { kind: "step" | "update" }>) {
	const [prefix, id, extra] = target.item_id.split(":");
	const kind = itemKinds.get(prefix ?? "");
	if (!isUuid(id) || extra !== undefined) return missing();
	if (
		target.kind === "step"
			? kind === "next_step" || kind === "call_follow_up"
			: kind === "home_update"
	)
		return id;
	return missing();
}
const change = (table: string, alias: string) =>
	sql<string>`coalesce((select max(c.id) from change c where c.table_name=${table} and c.record=jsonb_build_object('id',${sql.ref(`${alias}.id`)})),0)::text`;

async function steps(
	tx: Tx,
	ids: string[],
	now: string,
	after: boolean,
): Promise<Member[]> {
	const { rows } = await sql<
		HomeStepTarget & {
			id: string;
			party_id: string | null;
			due_on: string | null;
			hold_until: string | null;
			what: string;
			activity_id: string | null;
			call_follow_up: boolean;
			version: string;
			mark: string;
			snoozed: boolean;
			waiting_reason: string | null;
		}
	>`
 select s.id,s.deal_id,s.party_id,s.property_id,s.what,s.due_on::text,s.hold_until::text,
 s.call_activity_id is not null call_follow_up,coalesce(s.call_activity_id,a.activity_id) activity_id,
 ${opportunityStepFields(tx, sql`${now}::timestamptz`)},
 case when s.party_id is not null then ${homeDisplayDeal({ source: sql.ref("a.activity_id"), party: sql.ref("s.party_id") })} end display_deal,
 ${change("next_step", "s")} as version, m.snoozed_until>now() snoozed,m.waiting_reason,
 coalesce((select max(id) from change where table_name='home_mark' and record=jsonb_build_object(
 'user_id',s.owner_party_id,'item_kind',case when s.call_activity_id is null then 'next_step' else 'call_follow_up' end,'item_id',s.id)),0)::text mark
 from next_step s left join deal d on d.id=s.deal_id left join party p on p.id=s.party_id left join property on property.id=s.property_id
 left join proposal a on a.id=s.id and a.kind='next_step' and a.status='accepted'
 left join home_mark m on m.user_id=s.owner_party_id and m.item_id=s.id and m.item_kind=case when s.call_activity_id is null then 'next_step' else 'call_follow_up' end
 where s.id=any(${ids}::uuid[]) and s.owner_party_id=${ACTING_USER} and s.status='open' and m.disposition is distinct from 'dropped'`.execute(
		tx,
	);
	const today = activityDay(now);
	return rows.flatMap((s) => {
		const shown = s.lead_reminder
			? s.due_on && (s.due_on <= today || s.lead_reminder.early)
			: homeStepEligible(s, today);
		if (
			!after &&
			(!shown ||
				s.snoozed ||
				s.waiting_reason ||
				(s.hold_until && s.hold_until > today))
		)
			return [];
		const target = {
			kind: "step",
			item_id: stepItemId(s),
			base_version: `${s.version}:${s.mark}:${s.snoozed ? "snoozed" : "inbox"}`,
		} as const;
		return [
			{
				target,
				id: s.id,
				deal_id: s.deal_id,
				party_id: s.party_id,
				property_id: s.property_id,
				activity_id: s.activity_id,
				text: s.what,
				due_on: s.due_on,
				hold_until: s.hold_until,
				mark: s.call_follow_up ? "call_follow_up" : "next_step",
				revision: { version: s.version, mark: s.mark },
			},
		];
	});
}

async function updates(
	tx: Tx,
	owner: string,
	ids: string[],
	now: string,
	after: boolean,
): Promise<Member[]> {
	const today = homeDayAt(sql`${now}::timestamptz`);
	const { rows } = await sql<{
		id: string;
		deal_id: string | null;
		party_id: string | null;
		what: string;
		due_on: string | null;
		held_until: string | null;
		activity_id: string | null;
		version: string;
		mark: string;
		snoozed: boolean;
	}>`
 select u.id,u.deal_id,coalesce(u.lead_id,u.vendor_id) party_id,u.what,u.due_on::text,u.held_until::text,
 case when u.what in (${reviewEmail},${reviewStep}) then (
 select m.activity_id from email_mailbox m join activity_about a on a.activity_id=m.activity_id and a.deal_id=u.deal_id
 where m.user_id=u.user_id and u.id=${mailReviewId}) end activity_id,
 ${change("home_update", "u")} version,m.snoozed_until>now() snoozed,
 coalesce((select max(id) from change where table_name='home_mark' and record=jsonb_build_object(
 'user_id',u.user_id,'item_kind','home_update','item_id',u.id)),0)::text mark
 from next_partner.home_update u left join home_mark m on m.user_id=u.user_id and m.home_update_id=u.id
 left join next_step item on item.deal_id=u.deal_id and 'deal-item:'||item.id=u.checklist_item_ref
 where u.id=any(${ids}::uuid[]) and ${homeUpdateScope(tx, sql`${owner}::uuid`)} and u.read_at is null
 and not (${dateReminderRef} and u.due_on<${today}) and (u.kind<>'update' or u.checklist_item_ref is not null)
 and case when item.due_on>${today} then item.item_title is null
 when item.status='open' and item.owner_party_id=u.user_id then exists(select from home_mark h where h.user_id=u.user_id and h.call_follow_up_id=item.id and h.disposition='dropped')
 else true end and m.waiting_reason is null`.execute(tx);
	return rows.flatMap((r) => {
		if (!after && r.snoozed) return [];
		const base_version = `${r.version}:${r.mark}:${r.snoozed ? "snoozed" : "inbox"}`;
		return [
			{
				...r,
				target: {
					kind: "update",
					item_id: `notification:${r.id}`,
					base_version,
				},
				text: r.what,
				mark: "home_update",
				revision: { base_version, held_until: r.held_until },
			},
		];
	});
}

async function reviews(
	tx: Tx,
	owner: string,
	ids: string[],
	now: string,
	decisions: DealDecisions,
	after: boolean,
): Promise<Member[]> {
	const cards = await readHomeReviewCards(
		tx,
		owner,
		null,
		true,
		undefined,
		now,
		undefined,
		true,
	);
	const { rows } = await sql<{
		id: string;
		kind: string;
		what: string | null;
		evidence: string;
		due_on: string | null;
		version: string;
		mark: string;
	}>`
 select p.id,p.kind,p.what,p.evidence,p.due_on::text,${change("proposal", "p")} version,
 coalesce((select max(id) from change where table_name='home_mark' and record=jsonb_build_object('user_id',${owner}::uuid,'item_kind','proposal','item_id',p.id)),0)::text mark
 from proposal p where p.id=any(${ids}::uuid[]) and p.status='pending' and p.ball_user_id=${owner}
 and not exists(select from home_mark m where m.user_id=${owner} and m.proposal_id=p.id and
 (m.disposition='dropped' or (not ${after} and m.snoozed_until>now()) or m.waiting_on_party_id is not null))`.execute(
		tx,
	);
	const covered = decisions.decisions.flatMap((d) => d.covered);
	const unavailable = new Set([
		...covered
			.filter((c) => c.kind === "proposal" || c.kind === "reply")
			.map((c) => c.id),
		...decisions.withdrawn.flatMap((c) => (c.kind === "reply" ? [c.id] : [])),
	]);
	return cards.flatMap((card) => {
		const members: Member[] = [];

		if ((!after && card.disposition !== "inbox") || card.waiting_reason)
			return [];
		const { base_version, item_id } = card;
		const draft = "reply_draft_id" in card ? card : null;
		const suggestions = new Map(card.suggestions?.map((s) => [s.id, s]));
		for (const f of card.filing_members ?? [])
			suggestions.set(f.proposal_id, { ...f, id: f.proposal_id });
		const single = suggestions.size + Number(!!draft) === 1;
		const groupMark = base_version.split(":")[1];
		if (
			draft &&
			draft.reply_draft_status === "pending" &&
			ids.includes(draft.reply_draft_id) &&
			!unavailable.has(draft.reply_draft_id)
		) {
			const id = draft.reply_draft_id,
				version = Number(draft.source_version);
			members.push({
				id,
				target: { kind: "reply_draft", id, version, item_id, base_version },
				text: "Pending reply",
				activity_id: draft.source_activity.id,
				deal_id: draft.source_activity.deal_id,
				revision: { groupMark, version },
			});
		}
		for (const row of rows) {
			const ref = suggestions.get(row.id);
			if (!ref || ref.ball_user_id !== owner || unavailable.has(row.id))
				continue;
			const {
				id,
				activity_id,
				routing_revision,
				deal_id,
				party_id,
				property_id,
			} = ref;
			const target = {
				kind: "proposal",
				proposal_id: id,
				activity_id,
				routing_revision,
				item_id,
				base_version,
			} as const;
			members.push({
				id,
				target,
				activity_id,
				deal_id,
				party_id,
				property_id,
				proposal: row.kind,
				text: row.what ?? row.evidence,
				due_on: row.due_on,
				...(single &&
					!mailFilingKinds.includes(row.kind) &&
					item_id === `suggestion:${id}` && { mark: "proposal" }),
				revision: { groupMark, version: row.version, mark: row.mark },
			});
		}
		return members;
	});
}

async function quietContacts(tx: Tx, owner: string): Promise<Member[]> {
	const { rows } = await sql<
		Omit<Extract<Target, { kind: "quiet" }>, "kind"> & {
			name: string;
			last_id: string | null;
			last_at: string | null;
		}
	>`
 select q.*,a.id last_id,a.happened_at::text last_at from jsonb_to_recordset((${partnerQuietFollowUps(owner, 10)})) as q(subject_type text,subject_id text,party_id uuid,due_on text,last_contact_on text,name text)
 left join lateral (select a.id,a.happened_at from activity_about l join activity a on a.id=l.activity_id where l.party_id=q.party_id and a.kind in ('email','call','meeting') order by a.happened_at desc,a.id desc limit 1)a on true`.execute(
		tx,
	);
	return rows.map(({ name, last_id, last_at, ...r }) => ({
		target: { kind: "quiet", ...r },
		id: r.party_id,
		party_id: r.party_id,
		text: name,
		due_on: r.due_on,
		revision: { last_id, last_at },
	}));
}
async function dates(tx: Tx, ids: string[], now: string): Promise<Member[]> {
	const { rows } = await sql<{
		id: string;
		deal_id: string;
		due_on: string;
		kind: string;
		version: string;
	}>`
 select c.id,c.deal_id,c.due_on::text,c.kind,${change("critical_date", "c")} version from critical_date c where c.id=any(${ids}::uuid[]) and c.status='open' and c.due_on>=${activityDay(now)}::date`.execute(
		tx,
	);
	return rows.map(({ id, deal_id, due_on, kind, version }) => ({
		target: { kind: "date", id, deal_id, due_on },
		id,
		deal_id,
		due_on,
		text: kind,
		revision: { version },
	}));
}

function watchStamp(w: Watch) {
	const { id, key, version, revision, state, docOnly, snoozed } = w;
	return { id, key, version, revision, state, docOnly, snoozed };
}

async function privateMembers(
	tx: Tx,
	targets: Target[],
	now: string,
	decisions: DealDecisions,
): Promise<Member[]> {
	const ids = targets.flatMap((t) => (t.kind === "watch" ? [t.id] : []));
	const keys = targets.flatMap((t) => (t.kind === "decision" ? [t.key] : []));
	const selected = decisions.decisions.filter((d) => keys.includes(d.key));
	const covered = decisions.decisions.flatMap((d) =>
		d.covered.filter((c) => c.kind === "watch").map((c) => c.id),
	);
	const watches = await homeWatchEvidence(tx, now, [...ids, ...covered], keys);
	const members: Member[] = [];
	for (const w of watches) {
		const { choice, state, id, version } = w;
		if (
			!ids.includes(id) ||
			covered.includes(id) ||
			!choice ||
			w.snoozed ||
			w.docOnly ||
			w.stored !== w.revision ||
			!["ready", "outcome", "verify", "withdrawn"].includes(state)
		)
			continue;
		members.push({
			target: { kind: "watch", id, version },
			id,
			watch: w,
			text: w.summary,
			revision: watchStamp(w),
			...(choice.kind === "thread" && { activity_id: choice.scope[0] }),
			...(["meeting", "stalled", "deadline"].includes(choice.kind) && {
				deal_id: choice.scope[0],
			}),
		});
	}
	for (const d of selected) {
		const watch = watches.find((w) => w.key === d.key);
		const attached = watches.filter(
			(w) =>
				w === watch ||
				d.covered.some((c) => c.kind === "watch" && c.id === w.id),
		);
		if (attached.some((w) => w.stored !== null && w.stored !== w.revision))
			continue;
		const target = { kind: "decision", key: d.key, digest: d.digest } as const;
		members.push({
			target,
			id: d.key,
			deal_id: d.deal_id,
			text: d.reason,
			revision: {
				covered: d.covered,
				watches: attached.map(watchStamp),
				source: d.source,
			},
			...("activity_id" in d.source && { activity_id: d.source.activity_id }),
			...(d.kind === "nudge" && { decision: d, due_on: d.due_on }),
			...(watch && { watch }),
		});
	}
	return members;
}

async function candidates(
	tx: Tx,
	owner: string,
	targets: Target[],
	now: string,
	after: boolean,
) {
	const members: Member[] = [];
	const stepIds = targets.flatMap((t) => (t.kind === "step" ? [item(t)] : []));
	const updateIds = targets.flatMap((t) =>
		t.kind === "update" ? [item(t)] : [],
	);
	const reviewIds = targets.flatMap((t) =>
		t.kind === "proposal"
			? [t.proposal_id]
			: t.kind === "reply_draft"
				? [t.id]
				: [],
	);
	const dateIds = targets.flatMap((t) => (t.kind === "date" ? [t.id] : []));
	const personal = targets.some(
		(t) => t.kind === "watch" || t.kind === "decision",
	);
	if (stepIds.length) members.push(...(await steps(tx, stepIds, now, after)));
	if (updateIds.length)
		members.push(...(await updates(tx, owner, updateIds, now, after)));
	if (dateIds.length) members.push(...(await dates(tx, dateIds, now)));
	const focus = targets.filter(isVendorFocusTarget);
	if (focus.length)
		members.push(...(await focusMembers(tx, owner, focus, new Date(now))));
	if (targets.some((t) => t.kind === "quiet"))
		members.push(...(await quietContacts(tx, owner)));
	if (reviewIds.length || personal) {
		const decisions = await readHomeDealDecisions(tx, owner, now);
		if (reviewIds.length)
			members.push(
				...(await reviews(tx, owner, reviewIds, now, decisions, after)),
			);
		if (personal)
			members.push(...(await privateMembers(tx, targets, now, decisions)));
	}
	return members;
}

async function focusMembers(
	tx: Tx,
	owner: string,
	targets: (Meeting | Intro)[],
	now: Date,
): Promise<Member[]> {
	const excluded = await vendorFocusExclusions(tx, focusDay(now));
	const members: Member[] = [];
	for (const target of new Map(
		targets.map((t) => [sortedHash(t), t]),
	).values()) {
		const resolved =
			target.kind === "vendor_meeting"
				? await resolveFocusMeeting(tx, owner, now, target, excluded.meetings)
				: await resolveFocusIntroduction(
						tx,
						owner,
						now,
						target,
						excluded.intros,
					);
		if (resolved.state !== "ready") continue;
		members.push({
			target: resolved.item.target,
			id: target.vendor_id,
			text: vendorFocusEvidence(resolved.item),
			revision: {},
		});
	}
	return members;
}

type Subject = NonNullable<HomeDocBinding["subject"]>;
type RecordState = {
	id: string;
	kind: Subject["kind"];
	owner: string | null;
	revision: string;
	current: { id: string; what: string; version: string } | null;
};
async function records(tx: Tx, members: Member[]) {
	const deals = members.flatMap((m) => (m.deal_id ? [m.deal_id] : []));
	const parties = members.flatMap((m) => (m.party_id ? [m.party_id] : []));
	if (!deals.length && !parties.length) return [];
	const { rows } = await sql<RecordState>`
 with subjects as (
 select d.id,'deal' kind,d.owner_user_id owner,${change("deal", "d")} revision from deal d join deal_state state on state.deal_id=d.id
 where d.id=any(${deals}::uuid[]) and ${activeOpenDeal}
 union all
 select p.id,coalesce(case when count(r.role)=1 then min(r.role) end,'party'),null,
 coalesce(string_agg(r.role||r.changed_at::text,',' order by r.role),'')
 from party p left join party_role r on r.party_id=p.id and r.role in ('vendor','lead','client')
 where p.id=any(${parties}::uuid[]) group by p.id)
 select subject.*,(select jsonb_build_object('id',s.id,'what',s.what,'version',${change("next_step", "s")}) from next_step s
 where (s.deal_id=subject.id or s.party_id=subject.id) and (s.deal_id is not null or s.owner_party_id=${ACTING_USER}) and s.status='open' and s.call_activity_id is null and s.item_title is null
 order by (s.owner_party_id=${ACTING_USER}) desc nulls last,s.id limit 1) as current
 from subjects subject`.execute(tx);
	return rows;
}

async function messages(tx: Tx, members: Member[]) {
	const ids = members.flatMap((m) => (m.activity_id ? [m.activity_id] : []));
	if (!ids.length) return [];
	const { rows } = await sql<{
		id: string;
		kind: string;
		summary: string | null;
		revision: string;
		mail: {
			thread_id: string | null;
			subject: string;
			authored: string;
			revision: string;
		} | null;
	}>`
 select a.id,a.kind,a.summary,a.changed_at::text revision,
 case when e.activity_id is not null then jsonb_build_object('thread_id',e.conversation_id,'subject',e.subject,'authored',left(coalesce(e.authored,e.body),2000),'revision',e.changed_at::text) end mail
 from activity a left join email e on e.activity_id=a.id
 where a.id=any(${ids}::uuid[]) and (a.kind<>'email' or exists(select from email_mailbox m where m.activity_id=a.id and m.user_id=${ACTING_USER}))`.execute(
		tx,
	);
	return rows;
}

function stable(target: Target) {
	if (target.kind !== "proposal" && target.kind !== "reply_draft")
		return target;
	const { item_id: _, base_version: __, ...member } = target;
	return member;
}
async function resolve(
	tx: Tx,
	owner: string,
	targets: Target[],
	now: string,
	after = false,
) {
	const members = await candidates(tx, owner, targets, now, after);
	const subjects = new Map((await records(tx, members)).map((r) => [r.id, r]));
	const activities = new Map(
		(await messages(tx, members)).map((a) => [a.id, a]),
	);
	const key = (t: Target) =>
		after && (t.kind === "step" || t.kind === "update")
			? t.item_id
			: sortedHash(stable(t));
	const byKey = new Map(members.map((m) => [key(m.target), m]));
	return targets.map((target) => {
		const m = byKey.get(key(target));
		if (!m) return null;
		const record = subjects.get(m.deal_id ?? m.party_id ?? "");
		if ((m.deal_id || m.party_id) && !record) return null;
		const subject = record
			? { kind: record.kind, id: record.id }
			: m.property_id
				? { kind: "property" as const, id: m.property_id }
				: null;
		const activity = activities.get(m.activity_id ?? "");
		if (m.activity_id && !activity) return null;
		const mail = activity?.mail ?? null;
		const version = sortedHash({
			owner,
			member: stable(m.target),
			revision: m.revision,
			record,
			activity,
			subject,
		});
		const binding: HomeDocBinding = {
			target: m.target,
			version,
			subject,
			activity_id: m.activity_id ?? null,
			thread_id: mail?.thread_id ?? null,
			previous_turn_id: null,
		};
		return {
			binding,
			mail,
			owner,
			id: m.id,
			text: m.text,
			due_on: m.due_on ?? null,
			hold_until: m.hold_until ?? null,
			current: record?.current ?? null,
			mark: m.mark,
			proposal: m.proposal,
			decision: m.decision,
			watch: m.watch,
		};
	});
}
async function partner(tx: Tx) {
	const {
		rows: [user],
	} = await sql<{
		id: string;
		slug: string;
	}>`select id,slug from app_user where id=knowledge_partner()`.execute(tx);
	if (!user) throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
	return user;
}

export async function readHomeDocSources(
	tx: Tx,
	targets: Target[],
	now: string,
	after = false,
) {
	return resolve(tx, (await partner(tx)).id, targets, now, after);
}
async function lockCopy(
	tx: Tx,
	owner: string,
	t: Extract<Target, { kind: "step" | "update" }>,
) {
	const id = item(t);
	const before = await tx
		.selectFrom("next_step")
		.select(["party_id", "deal_id", "property_id"])
		.where("id", "=", id)
		.where("owner_party_id", "=", owner)
		.executeTakeFirst();
	if (!before) return missing();
	const locked = await lockStepForLifecycle(tx, id);
	if (
		locked.owner_party_id !== owner ||
		locked.status !== "open" ||
		before.party_id !== locked.party_id ||
		before.deal_id !== locked.deal_id ||
		before.property_id !== locked.property_id
	)
		conflict();
}
async function lockRecord(tx: Tx, subject: HomeDocBinding["subject"]) {
	if (subject && subject.kind !== "property") {
		await lockSubject(tx, {
			kind: subject.kind === "deal" ? "deal" : "party",
			id: subject.id,
		});
		if (subject.kind !== "deal")
			await sql`select from party_role where party_id=${subject.id} order by role for share`.execute(
				tx,
			);
	}
}

async function lockFocusSource(tx: Tx, target: Meeting | Intro, now: string) {
	const ids = [target.vendor_id, target.contact_id];
	if (target.kind === "vendor_intro")
		ids.push(target.peer.id, target.peer.contact_id);
	await lockFocusParties(tx, ids, focusDay(new Date(now)));
	await sql`select from party_role where party_id = any(${ids}::uuid[])
		order by party_id, role for share`.execute(tx);
	if (target.kind === "vendor_intro" && target.peer.kind === "client")
		await lockSubject(tx, { kind: "deal", id: target.peer.deal_id });
}

async function lockSource(tx: Tx, owner: string, t: Target, now: string) {
	if (t.kind === "step") return lockCopy(tx, owner, t);
	if (isVendorFocusTarget(t)) return lockFocusSource(tx, t, now);
	if (t.kind === "proposal" || t.kind === "reply_draft") {
		if (
			!(await lockHomeDocReview(
				tx,
				owner,
				t.kind,
				t.kind === "proposal" ? t.proposal_id : t.id,
				now,
			))
		)
			return missing();
	}
	if (t.kind === "update") {
		const row = await tx
			.selectFrom("home_update")
			.select("id")
			.where("id", "=", item(t))
			.where("user_id", "=", owner)
			.forNoKeyUpdate()
			.executeTakeFirst();
		if (!row) return missing();
	}
	const [prior] = await resolve(tx, owner, [t], now);
	if (!prior) return conflict();
	await lockRecord(tx, prior.binding.subject);
	if (t.kind === "date")
		await sql`select from critical_date where id=${t.id} and deal_id=${t.deal_id} for update`.execute(
			tx,
		);
	if (t.kind === "watch" || t.kind === "decision") await lockHomeWatches(tx);
	return prior.binding.version;
}
export async function lockHomeDocSource(
	tx: Tx,
	input: Target | HomeDocBinding,
	now: string,
) {
	const { id, slug } = await partner(tx);
	const target = "target" in input ? input.target : input;
	const prior = await lockSource(tx, id, target, now);
	if ((await partner(tx)).id !== id) return missing();
	const [source] = await resolve(tx, id, [target], now);
	if (!source || (prior && source.binding.version !== prior)) return conflict();
	if ("target" in input) {
		if (
			source.binding.version !== input.version ||
			source.binding.activity_id !== input.activity_id ||
			source.binding.thread_id !== input.thread_id ||
			sortedHash({ subject: source.binding.subject }) !==
				sortedHash({ subject: input.subject })
		)
			return conflict();
		source.binding.previous_turn_id = input.previous_turn_id;
	} else if (sortedHash(target) !== sortedHash(source.binding.target))
		return conflict();
	return { ...source, slug };
}
