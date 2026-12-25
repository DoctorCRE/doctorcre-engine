import { type Expression, sql, type Transaction } from "kysely";
import { z } from "zod";
import type { HandledHomeNote } from "../shared/doc-handled.ts";
import type { HomeDocNotes, HomeDocNotice } from "../shared/home.ts";
import {
	type HomeDocBinding,
	isVendorFocusTarget,
	type HomeDocNoteTarget as Target,
} from "../shared/home-doc-note.ts";
import { partyMapHref } from "../shared/relationships-core-wire.ts";
import {
	type Intro,
	type VendorFocusRead,
	vendorFocusTarget,
} from "../shared/vendor-focus.ts";
import { Refusal } from "./answer.ts";
import { docLinkState } from "./doc-link.ts";
import { homeWatchEvidence } from "./doc-watches.ts";
import type { applyHomeDocAction } from "./home-doc-action.ts";
import { lockHomeDocSource, readHomeDocSources } from "./home-doc-source.ts";
import { mailFilingKinds } from "./home-inbox-review.ts";
import { dealStepUrl } from "./home-steps.ts";
import { backupGraceMinutes } from "./live/timers.ts";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER } from "./next-save.ts";
import { activityDay } from "./plain-activity.ts";
import { SaveRefusal } from "./save.ts";
import { isUuid } from "./uuid.ts";
import { introPairKey } from "./vendors/focus-introductions.ts";

type Tx = Transaction<DB>;
const id = z.string().refine(isUuid).toLowerCase();
const text = z
	.string()
	.min(1)
	.refine((s) => s.trim() === s && !s.includes("\0") && s.isWellFormed());
const item = (...prefixes: string[]) => ({
	item_id: text.refine((s) => {
		const [prefix, uuid, ...extra] = s.split(":");
		return (
			!!prefix && prefixes.includes(prefix) && isUuid(uuid) && !extra.length
		);
	}),
	base_version: z.string().regex(/^\d+:\d+:(inbox|snoozed|done)$/),
});
const review = item("suggestion", "reply_draft");
const version = z.int().positive();
const target = z.discriminatedUnion("kind", [
	...vendorFocusTarget.options,
	z.strictObject({
		kind: z.literal("step"),
		...item("next_action", "capture_post_call_action"),
	}),
	z.strictObject({ kind: z.literal("update"), ...item("notification") }),
	z.strictObject({
		kind: z.literal("proposal"),
		...review,
		proposal_id: id,
		activity_id: id.nullable(),
		routing_revision: text,
	}),
	z.strictObject({ kind: z.literal("reply_draft"), ...review, id, version }),
	z.strictObject({ kind: z.literal("decision"), key: text, digest: text }),
	z.strictObject({ kind: z.literal("watch"), id, version }),
	z.strictObject({
		kind: z.literal("quiet"),
		subject_type: z.enum(["vendor", "lead"]),
		subject_id: text,
		party_id: id,
		due_on: z.iso.date(),
		last_contact_on: z.iso.date().nullable(),
	}),
	z.strictObject({
		kind: z.literal("date"),
		id,
		deal_id: id,
		due_on: z.iso.date(),
	}),
]) satisfies z.ZodType<Target>;
const continuation = { idempotency_key: id, conversation_id: id, turn_id: id };
export const homeCommand = z.discriminatedUnion("action", [
	z.strictObject({
		action: z.literal("leave"),
		idempotency_key: id,
		target,
		question: z.string(),
	}),
	z.strictObject({
		action: z.literal("reply"),
		...continuation,
		question: z.string(),
	}),
	z.strictObject({ action: z.literal("retry"), ...continuation }),
]);
type Command = z.infer<typeof homeCommand>;
type Effect = Awaited<ReturnType<typeof applyHomeDocAction>>;
type Attempt = {
	conversation_id: string;
	turn_id: string;
	binding: HomeDocBinding;
	question: string;
	state: string;
	kind: string | null;
	text: string | null;
	effect: Effect | null;
	created_at: string;
	answered_at: string | null;
	delayed: boolean;
	live: "pending" | "answered" | null;
	busy: boolean;
};

export function objective(t: Target) {
	switch (t.kind) {
		case "step":
		case "update":
			return t.item_id;
		case "decision":
			return t.key;
		case "quiet":
			return `quiet:${t.subject_type}:${t.party_id}`;
		case "proposal":
			return `suggestion:${t.proposal_id}`;
		case "vendor_meeting":
			return `vendor_meeting:${t.vendor_id}`;
		case "vendor_intro":
			return `vendor_intro:${introPairKey(t.vendor_id, t.peer.id)}`;
		default:
			return `${t.kind}:${t.id}`;
	}
}

export type HomeNoteAttempt = Attempt;

export function homeNoteAttemptsSql(now: string) {
	return sql<Attempt>`
		with latest as (
			select distinct on (conversation_id) conversation_id, owner_user_id, position, id,
				context, question, state, answer, created_at, answered_at, claim_until, requeued_at
			from doc_turn
			where owner_user_id = knowledge_partner() and context ? 'home_note'
			order by conversation_id, position desc
		)
		select n.conversation_id, n.id turn_id, n.context -> 'home_note' binding, n.question, n.state,
			n.answer ->> 'kind' kind, n.answer ->> 'text' text, n.answer -> 'home_effect' effect,
			to_char(n.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') created_at,
			to_jsonb(n.answered_at) #>> '{}' answered_at,
			case when n.state = 'working' then n.claim_until <= ${now}::timestamptz
				when n.state = 'queued' then coalesce(n.requeued_at,n.created_at)
					<= ${now}::timestamptz - ${backupGraceMinutes} * interval '1 minute'
			end delayed, later.live, later.busy
		from latest n cross join lateral (
			select case
				when bool_or(state = 'answered' and not coalesce(context ? 'second_opinion_of',false)) then 'answered'
				when bool_or(state in ('queued','working','waiting') and not coalesce(context ? 'second_opinion_of',false)) then 'pending'
			end live, bool_or(state in ('queued','working','waiting')) busy
			from doc_turn where conversation_id = n.conversation_id
				and position > n.position and owner_user_id = n.owner_user_id
		) later order by n.created_at desc, n.id desc
	`;
}

async function attempts(tx: Tx, now: string) {
	const { rows } = await homeNoteAttemptsSql(now).execute(tx);
	return rows;
}

function sourceHref({ subject, activity_id, target }: HomeDocBinding) {
	if (target.kind === "vendor_intro" && target.peer.kind === "client")
		return `/deals?deal=${target.peer.deal_id}`;
	if (isVendorFocusTarget(target)) return `/vendors?record=${target.vendor_id}`;
	if (target.kind === "watch" && activity_id)
		return `/doc-chats?email=${activity_id}`;
	if (target.kind === "proposal" || target.kind === "reply_draft")
		return `/inbox/card/${encodeURIComponent(objective(target))}`;
	if (subject?.kind === "deal")
		return target.kind === "step"
			? dealStepUrl(
					subject.id,
					target.item_id.slice(target.item_id.indexOf(":") + 1),
				)
			: `/deals?deal=${subject.id}`;
	if (subject?.kind === "lead") return `/leads?lead=${subject.id}`;
	if (subject?.kind === "client") return `/clients?client=${subject.id}`;
	if (subject?.kind === "vendor") return partyMapHref(subject.id, "vendor");
	// This party holds several roles or none, so the App settles which one to open.
	if (subject?.kind === "party")
		return `/relationships?node=party:${subject.id}`;
	return activity_id ? `/doc-chats?email=${activity_id}` : null;
}

export const docWaitingReason = sql<string>`coalesce(link.reason, case link.status
		when 'not_set_up' then 'Doc isn''t set up on your Mac yet.'
		when 'mac_off' then 'Doc answers when your Mac is on.'
		when 'signed_out' then 'Sign in to Claude Code on your Mac.'
		when 'unavailable' then 'Doc cannot start chat on your Mac right now.'
		when 'plan_limited' then 'Doc is paused until your Claude plan resets.'
		when 'ready' then 'Doc is waiting for a free slot on your Mac.'
	end)`;

async function waitingReason(tx: Tx) {
	const {
		rows: [link],
	} = await sql<{ reason: string }>`
		select ${docWaitingReason} as reason from ${docLinkState(ACTING_USER)} link limit 1
	`.execute(tx);
	return link?.reason;
}

function noticeState(
	n: Attempt,
	current: boolean,
): HomeDocNotice["state"] | null {
	if (n.live || n.effect || n.state === "cancelled") return null;
	if (!current) return "changed";
	if (n.state === "failed") return "failed";
	if (n.kind === "clarification") return "question";
	if (n.kind === "refusal") return "refused";
	return n.delayed ? "waiting" : null;
}

async function waitingWatches(tx: Tx, rows: Attempt[], now: string) {
	const ids = rows.flatMap((n) =>
		n.effect?.action.kind === "watch" ? [n.effect.result_id] : [],
	);
	if (!ids.length) return new Set<string>();
	return new Set(
		(await homeWatchEvidence(tx, now, ids, []))
			.filter(
				(w) => w.state === "waiting" && (!w.stored || w.stored === w.revision),
			)
			.map((w) => w.id),
	);
}

type Source = NonNullable<
	Awaited<ReturnType<typeof readHomeDocSources>>[number]
>;
function clears(n: Attempt, source: Source, now: string, waiting: Set<string>) {
	if (n.state === "cancelled") return false;
	if (!n.effect) return n.kind !== "refusal" && n.live !== "answered";
	const { action, target, result_id, returns_at } = n.effect;
	if (action.kind === "dismiss" || action.kind === "pause") return false;
	if (action.kind === "watch")
		return (
			target.kind !== "reply_draft" &&
			!(source.proposal && mailFilingKinds.includes(source.proposal)) &&
			waiting.has(result_id)
		);
	if (returns_at)
		return (
			Date.parse(returns_at) > Date.parse(now) &&
			(target.kind !== "date" || activityDay(now) < target.due_on)
		);
	return !!n.answered_at && activityDay(n.answered_at) === activityDay(now);
}

function deferredIntro(n: Attempt, now: string) {
	const effect = n.effect;
	if (
		n.state !== "cancelled" &&
		effect?.target.kind === "vendor_intro" &&
		effect.action.kind === "defer" &&
		effect.returns_at &&
		Date.parse(effect.returns_at) > Date.parse(now)
	)
		return effect.target;
}

function direction(action?: Effect["action"]) {
	if (action?.kind === "context") return action.text;
	if (action?.kind === "reframe") return action.what;
}

function notice(
	n: Attempt,
	state: HomeDocNotice["state"],
	source: Source | null,
	reason?: string,
): HomeDocNotice {
	const text =
		state === "changed"
			? "This changed before Doc could act."
			: state === "waiting"
				? `Doc is still waiting. ${reason}`
				: (n.text ??
					"Doc couldn’t act on your note. Try again or open Ask Doc.");
	return {
		conversation_id: n.conversation_id,
		turn_id: n.turn_id,
		state,
		text,
		note: state === "changed" ? null : n.question,
		source_href: source ? sourceHref(source.binding) : null,
	};
}

async function changedLinks(tx: Tx, stale: Attempt[], now: string) {
	const links = new Map<string, Source>();
	if (!stale.length) return links;
	const readable = await readHomeDocSources(
		tx,
		stale.map((n) => n.binding.target),
		now,
		true,
	);
	for (const [i, n] of stale.entries()) {
		const source = readable[i];
		if (
			source &&
			source.binding.subject?.id === n.binding.subject?.id &&
			source.binding.subject?.kind === n.binding.subject?.kind
		)
			links.set(n.turn_id, source);
	}
	return links;
}

type Direction = Omit<HomeDocNotes["directions"][number], "target"> & {
	target: Target;
};

function noteTargets(cleared: Target[], directions: Direction[]) {
	const notes: HomeDocNotes = { cleared: [], directions: [] };
	const focus: {
		cleared: Extract<Target, { kind: "vendor_meeting" | "vendor_intro" }>[];
		directions: Extract<VendorFocusRead, { active: true }>["directions"];
	} = { cleared: [], directions: [] };
	for (const target of cleared) {
		if (isVendorFocusTarget(target)) focus.cleared.push(target);
		else notes.cleared.push(target);
	}
	for (const { target, ...direction } of directions) {
		if (isVendorFocusTarget(target))
			focus.directions.push({ target, ...direction });
		else notes.directions.push({ target, ...direction });
	}
	return { notes, focus };
}

export async function homeNotes(tx: Tx, now: string) {
	const notices: {
		doc_note: HomeDocNotice;
		created_at: string;
		target: Target;
	}[] = [];
	const deferredIntros: Intro[] = [];
	const cleared: Target[] = [];
	const directions: Direction[] = [];
	const rows = await attempts(tx, now);
	const sources = rows.length
		? await readHomeDocSources(
				tx,
				rows.map((n) => n.effect?.target ?? n.binding.target),
				now,
			)
		: [];
	const waiting = await waitingWatches(tx, rows, now);
	const seen = new Set<string>();
	const directed = new Set<string>();
	const pending: {
		n: Attempt;
		state: HomeDocNotice["state"];
		current: Source | null;
	}[] = [];
	for (const [index, n] of rows.entries()) {
		const source = sources[index];
		const key = objective(n.binding.target);
		const current =
			source?.binding.version === (n.effect ?? n.binding).version
				? source
				: null;
		const text = direction(n.effect?.action);
		if (current && text && !directed.has(key)) {
			directed.add(key);
			directions.push({
				target: current.binding.target,
				conversation_id: n.conversation_id,
				text,
			});
		}
		if (seen.has(key)) continue;
		seen.add(key);
		const deferred = deferredIntro(n, now);
		if (deferred) deferredIntros.push(deferred);
		if (current && clears(n, current, now, waiting))
			cleared.push(current.binding.target);
		const state = noticeState(n, !!current);
		if (state) pending.push({ n, state, current });
	}
	const links = await changedLinks(
		tx,
		pending.filter((p) => p.state === "changed").map((p) => p.n),
		now,
	);
	const reason = pending.some((p) => p.state === "waiting")
		? await waitingReason(tx)
		: undefined;
	for (const { n, state, current } of pending) {
		notices.push({
			target: n.binding.target,
			created_at: n.created_at,
			doc_note: notice(
				n,
				state,
				current ?? links.get(n.turn_id) ?? null,
				reason,
			),
		});
	}
	return { ...noteTargets(cleared, directions), notices, deferredIntros };
}

function isClearCandidate(n: Attempt) {
	if (n.state === "cancelled") return false;
	if (!n.effect && (n.kind === "refusal" || n.live === "answered"))
		return false;
	return !(
		n.effect &&
		(n.effect.action.kind === "dismiss" || n.effect.action.kind === "pause")
	);
}

export async function clearedHomeNoteObjectives(
	tx: Tx,
	rows: Attempt[],
	now: string,
) {
	if (!rows.length) return new Set<string>();
	const seen = new Set<string>();
	const latest: Attempt[] = [];
	for (const n of rows) {
		const key = objective(n.binding.target);
		if (seen.has(key)) continue;
		seen.add(key);
		if (isClearCandidate(n)) latest.push(n);
	}
	if (!latest.length) return new Set<string>();
	const sources = await readHomeDocSources(
		tx,
		latest.map((n) => n.effect?.target ?? n.binding.target),
		now,
	);
	const waiting = await waitingWatches(tx, latest, now);
	const cleared: Target[] = [];
	for (const [index, n] of latest.entries()) {
		const source = sources[index];
		const current =
			source?.binding.version === (n.effect ?? n.binding).version
				? source
				: null;
		if (current && clears(n, current, now, waiting))
			cleared.push(current.binding.target);
	}
	return new Set(noteTargets(cleared, []).notes.cleared.map(objective));
}

export async function bindHomeCommand(tx: Tx, command: Command) {
	const now = new Date().toISOString();
	if (command.action === "leave") {
		const target = command.target;
		if (target.kind === "watch") {
			const watch = await tx
				.selectFrom("doc_watch")
				.select("id")
				.where("id", "=", target.id)
				.where("owner_user_id", "=", ACTING_USER)
				.executeTakeFirst();
			if (!watch) throw new SaveRefusal(new Refusal(404, "not_found"));
		}
		const source = await lockHomeDocSource(tx, target, now);
		const prior = (await attempts(tx, now)).find(
			(n) => objective(n.binding.target) === objective(target),
		);
		if (
			prior &&
			(deferredIntro(prior, now) ||
				((prior.effect ?? prior.binding).version === source.binding.version &&
					clears(prior, source, now, await waitingWatches(tx, [prior], now))))
		)
			throw new SaveRefusal(new Refusal(409, "version_conflict"));
		return { binding: source.binding, question: command.question };
	}
	const rows = await attempts(tx, now);
	const previous = rows.find(
		(n) => n.conversation_id === command.conversation_id,
	);
	if (
		!previous ||
		previous.turn_id !== command.turn_id ||
		previous.live === "answered" ||
		rows.find(
			(n) => objective(n.binding.target) === objective(previous.binding.target),
		) !== previous
	)
		throw new SaveRefusal(new Refusal(409, "turn_superseded"));
	if (
		previous.busy ||
		previous.state === "working" ||
		previous.state === "queued"
	)
		throw new SaveRefusal(new Refusal(409, "turn_in_progress"));
	if (
		command.action === "retry"
			? previous.state !== "failed"
			: previous.kind !== "clarification"
	)
		throw new SaveRefusal(new Refusal(409, "turn_superseded"));
	const { binding } = await lockHomeDocSource(tx, previous.binding, now);
	return {
		binding: { ...binding, previous_turn_id: previous.turn_id },
		question: command.action === "retry" ? previous.question : command.question,
	};
}

export type HandledHomeNoteRow = Omit<HandledHomeNote, "source_href"> & {
	target: Target;
};

export const handledHomeNoteRows = (
	start: Expression<unknown>,
	end: Expression<unknown>,
) => sql<HandledHomeNoteRow[]>`(
	select coalesce(json_agg(note order by answered_at desc, id desc), '[]')
	from doc_turn cross join lateral (
		select conversation_id, id turn_id, to_jsonb(answered_at) #>> '{}' time,
			answer ->> 'text' text, answer #> '{home_effect,target}' target
	) note
	where owner_user_id = knowledge_partner()
		and state = 'answered' and answer ? 'home_effect'
		and answered_at >= ${start} and answered_at < ${end}
)`;

export async function handledHomeNotes(
	tx: Tx,
	rows: HandledHomeNoteRow[],
): Promise<HandledHomeNote[]> {
	if (!rows.length) return [];
	const sources = await readHomeDocSources(
		tx,
		rows.map((r) => r.target),
		new Date().toISOString(),
		true,
	);
	return rows.map(({ target, ...row }, i) => ({
		...row,
		time: new Date(row.time).toISOString(),
		source_href: sources[i] ? sourceHref(sources[i].binding) : null,
	}));
}
