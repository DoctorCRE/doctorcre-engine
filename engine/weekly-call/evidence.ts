import { sql, type Transaction } from "kysely";
import type { DB } from "../next-database.d.ts";

const SOURCE_KINDS = [
	"activity",
	"email",
	"document",
	"tour_plan",
	"offer",
	"deal_phase_change",
	"next_step",
	"weekly_call_excerpt",
] as const;
type SourceKind = (typeof SOURCE_KINDS)[number];

// Mirrors weekly_source_set in SQL: a pinned revision, never source text.
export type SourceRef = { kind: SourceKind; id: string; revision: string };
type Visibility = "shared" | "private";

export type Detail =
	| { kind: "activity"; deals: number; note: boolean }
	| { kind: "email"; deals: number; quoted_history: boolean }
	| {
			kind: "tour_plan";
			status: "scheduled" | "completed" | "cancelled" | "unknown";
			on: string;
	  }
	| {
			kind: "offer";
			status:
				| "unknown"
				| "open"
				| "countered"
				| "accepted"
				| "rejected"
				| "withdrawn"
				| "superseded";
			latest: boolean;
	  }
	| { kind: "deal_phase_change"; phase: string; latest: boolean }
	| {
			kind: "document";
			document_kind: string;
			version: number;
			superseded: boolean;
	  }
	| {
			kind: "next_step";
			status: "open" | "done" | "cancelled" | "expired";
			owner_party_id: string | null;
			due_on: string | null;
	  }
	| { kind: "weekly_call_excerpt" };

export type SourceRow = {
	source: SourceRef;
	visibility: Visibility;
	filed_at: string;
	// Filed before the frozen cutoff, and on or after the window's start.
	settled: boolean;
	recent: boolean;
	detail: Detail;
};

export type EvidenceState =
	| "added"
	| "changed"
	| "current"
	| "withdrawn"
	| "contradicted";
export type Evidence = {
	source: SourceRef;
	state: EvidenceState;
	detail: Detail | null;
};

// One reader's view of a deal at a frozen cutoff.
export type Scope = {
	call_id: string;
	deal_id: string;
	viewer: string;
	window_start: string;
	cutoff: string;
};

// Every source the scope can see, current revision first by filing time.
function sourcePage(
	tx: Transaction<DB>,
	{ call_id, deal_id, viewer, window_start, cutoff }: Scope,
	after: SourceRow | undefined,
	size: number,
) {
	const stamp = (at: string) =>
		sql`to_char(${sql.ref(at)} at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS')`;
	return sql<SourceRow>`
		with partners as (select id from app_user where is_account_partner),
		excerpt_notes as (
			select note_activity_id as id from weekly_call_excerpt
			where call_id = ${call_id} and note_activity_id is not null
		),
		filed as (
			select a.id, a.kind, a.changed_at, greatest(a.changed_at, ab.changed_at) as filed_at,
				e.activity_id is not null as is_email, e.history is not null as quoted,
				md5(coalesce(e.authored, e.body)) as digest,
				(select count(*)::int from activity_about other
					where other.activity_id = a.id and other.deal_id is not null) as deals,
				case
					when e.activity_id is null then 'shared'
					when not exists (select from partners p where not exists (select from email_mailbox m
						where m.activity_id = a.id and m.user_id = p.id))
						or not exists (select from email_mailbox m where m.activity_id = a.id) then 'shared'
					when exists (select from email_mailbox m where m.activity_id = a.id and m.user_id = ${viewer})
						then 'private'
				end as visibility
			from activity_about ab join activity a on a.id = ab.activity_id
			left join email e on e.activity_id = a.id
			where ab.deal_id = ${deal_id} and a.id not in (select id from excerpt_notes)
		),
		sources as (
			select case when is_email then 'email' else 'activity' end as kind, id,
				case when is_email then digest else ${stamp("changed_at")} end as revision,
				visibility, filed_at,
				case when is_email then jsonb_build_object('kind', 'email', 'deals', deals, 'quoted_history', quoted)
					else jsonb_build_object('kind', 'activity', 'deals', deals, 'note', kind = 'note') end as detail
			from filed where visibility is not null
			union all
			select 'tour_plan', t.id, ${stamp("t.changed_at")}, 'shared', t.changed_at,
				jsonb_build_object('kind', 'tour_plan', 'status', case
					when t.completed_activity_id is not null then 'completed'
					when t.cancelled_at is not null then 'cancelled'
					when t.planned_on >= (${cutoff}::timestamptz at time zone 'America/Chicago')::date then 'scheduled'
					else 'unknown' end,
					'on', coalesce((done.happened_at at time zone 'America/Chicago')::date, t.planned_on))
			from tour_plan t left join activity done on done.id = t.completed_activity_id
			where t.deal_id = ${deal_id}
			union all
			select 'offer', o.id, ${stamp("o.changed_at")}, 'shared', o.changed_at,
				jsonb_build_object('kind', 'offer', 'status', o.status,
					'latest', o.round = max(o.round) over ())
			from offer o where o.deal_id = ${deal_id}
			union all
			select 'deal_phase_change', id, revision, 'shared', changed_at,
				jsonb_build_object('kind', 'deal_phase_change', 'phase', phase, 'latest', latest)
			from (
				select (substr(h, 1, 12) || '8' || substr(h, 14, 3)
						|| substr('89ab', get_byte(decode(substr(h, 17, 2), 'hex'), 0) % 4 + 1, 1)
						|| substr(h, 18, 15))::uuid as id,
					${stamp("changed_at")} as revision, changed_at, phase,
					happened_at = max(happened_at) over () as latest
				from deal_phase_change, md5(deal_id::text || extract(epoch from happened_at)::text) h
				where deal_id = ${deal_id}
			) phases
			union all
			select 'document', d.id, d.sha256, 'shared', d.changed_at,
				jsonb_build_object('kind', 'document', 'document_kind', d.kind, 'version', d.version,
					'superseded', exists (select from document newer where newer.supersedes_id = d.id))
			from document d where d.deal_id = ${deal_id}
			union all
			select 'next_step', s.id, ${stamp("s.changed_at")}, 'shared', s.changed_at,
				jsonb_build_object('kind', 'next_step', 'status', s.status,
					'owner_party_id', s.owner_party_id, 'due_on', s.due_on)
			from next_step s where s.deal_id = ${deal_id}
			union all
			select 'weekly_call_excerpt', x.id, x.revision::text, 'shared', note.changed_at,
				jsonb_build_object('kind', 'weekly_call_excerpt')
			from weekly_call_excerpt x join activity note on note.id = x.note_activity_id
			where x.call_id = ${call_id} and x.deal_id = ${deal_id} and x.status = 'filed'
		)
		select jsonb_build_object('kind', kind, 'id', id, 'revision', revision) as source,
			visibility, to_jsonb(filed_at)#>>'{}' as filed_at, detail,
			filed_at < ${cutoff}::timestamptz as settled, filed_at >= ${window_start}::timestamptz as recent
		from sources
		where ${
			after
				? sql`(filed_at, kind, id) > (${after.filed_at}::timestamptz, ${after.source.kind}, ${after.source.id}::uuid)`
				: sql`true`
		}
		order by filed_at, kind, id
		limit ${size}
	`.execute(tx);
}

// Paginates to exhaustion, so a partial page never reads as the whole deal.
export async function readSources(
	tx: Transaction<DB>,
	scope: Scope,
	pageSize = 200,
): Promise<SourceRow[]> {
	const rows: SourceRow[] = [];
	for (;;) {
		const { rows: page } = await sourcePage(tx, scope, rows.at(-1), pageSize);
		rows.push(...page);
		if (page.length < pageSize) return rows;
	}
}

const keyOf = ({ kind, id }: Pick<SourceRef, "kind" | "id">) => `${kind}:${id}`;

const unresolved = (detail: Detail) =>
	(detail.kind === "tour_plan" || detail.kind === "offer") &&
	detail.status === "unknown";
const isNote = (detail: Detail) => detail.kind === "activity" && detail.note;

export type Comparison = {
	evidence: Evidence[];
	// The baseline the next call compares against. Unresolved sources stay out of it.
	pinned: SourceRef[];
	complete: boolean;
};

// How one source reads this week, or null when it neither changed nor stays in view.
function evidenceState(
	{ source, detail, recent }: Pick<SourceRow, "source" | "detail" | "recent">,
	seen: SourceRef | undefined,
	compared: boolean,
	own: boolean,
): EvidenceState | null {
	const fresh =
		compared && !isNote(detail) ? seen?.revision !== source.revision : recent;
	const ongoing =
		(detail.kind === "next_step" && detail.status === "open") ||
		detail.kind === "weekly_call_excerpt" ||
		own;
	if (!fresh && !ongoing) return null;
	if (unresolved(detail)) return "contradicted";
	if (!fresh) return "current";
	return seen && !isNote(detail) ? "changed" : "added";
}

// The week's evidence for one visibility: changes against the last complete
// preparation, or the window itself when there is none. A note enters the week
// by its filing time; the call's own notes always do, and keep the entry the
// call saved for them.
export function compareSources(
	rows: readonly SourceRow[],
	prior: readonly SourceRef[] | null,
	session: readonly SourceRef[] = [],
): Comparison {
	const own = new Set(session.map(keyOf));
	const before = rows.filter(
		({ settled, source }) => settled || own.has(keyOf(source)),
	);
	const later = new Set(
		rows.filter(({ settled }) => !settled).map(({ source }) => keyOf(source)),
	);
	const earlier = new Map(prior?.map((ref) => [keyOf(ref), ref]));
	const evidence: Evidence[] = [];
	for (const { source, detail, recent } of before) {
		const key = keyOf(source);
		const state = evidenceState(
			{ source, detail, recent },
			earlier.get(key),
			prior !== null,
			own.has(key),
		);
		if (state) evidence.push({ source, state, detail });
	}
	const present = new Set(rows.map(({ source }) => keyOf(source)));
	for (const ref of prior ?? [])
		if (!present.has(keyOf(ref)))
			evidence.push({ source: ref, state: "withdrawn", detail: null });

	const held = new Set(
		evidence
			.filter(({ state }) => state === "contradicted")
			.map(({ source }) => keyOf(source)),
	);
	const pinned = [
		...before
			.filter(
				({ source, detail }) =>
					!held.has(keyOf(source)) &&
					!isNote(detail) &&
					!own.has(keyOf(source)),
			)
			.map(({ source }) => source),
		...session,
		...[...earlier.values()].filter(
			(ref) =>
				(held.has(keyOf(ref)) || later.has(keyOf(ref))) && !own.has(keyOf(ref)),
		),
	];
	return { evidence, pinned, complete: held.size === 0 };
}

export type DealEvidence = {
	shared: Comparison;
	private: Comparison;
};

type Baseline = { shared: SourceRef[] | null; private: SourceRef[] | null };

// The last complete preparation from an earlier call: shared coverage for the
// deal, and only this owner's own private set.
async function readBaseline(
	tx: Transaction<DB>,
	{ deal_id, viewer }: Pick<Scope, "deal_id" | "viewer">,
	week_of: string,
): Promise<Baseline> {
	const shared = await tx
		.selectFrom("weekly_call_deal as d")
		.innerJoin("weekly_call as c", "c.id", "d.call_id")
		.select("d.sources")
		.where("d.deal_id", "=", deal_id)
		.where("c.week_of", "<", week_of)
		.where("c.prepared_revision", "is not", null)
		.orderBy("c.week_of", "desc")
		.limit(1)
		.$narrowType<{ sources: SourceRef[] }>()
		.executeTakeFirst();
	const owned = await tx
		.selectFrom("weekly_call_deal_owner as d")
		.innerJoin("weekly_call as c", "c.id", "d.call_id")
		.select("d.sources")
		.where("d.deal_id", "=", deal_id)
		.where("d.owner_user_id", "=", viewer)
		.where("c.week_of", "<", week_of)
		.orderBy("c.week_of", "desc")
		.limit(1)
		.$narrowType<{ sources: SourceRef[] }>()
		.executeTakeFirst();
	return { shared: shared?.sources ?? null, private: owned?.sources ?? null };
}

export async function readDealEvidence(
	tx: Transaction<DB>,
	scope: Scope & { week_of: string },
	pageSize?: number,
): Promise<DealEvidence> {
	const rows = await readSources(tx, scope, pageSize);
	const baseline = await readBaseline(tx, scope, scope.week_of);
	const call = await tx
		.selectFrom("weekly_call_deal")
		.select("sources")
		.where("call_id", "=", scope.call_id)
		.where("deal_id", "=", scope.deal_id)
		.$narrowType<{ sources: SourceRef[] }>()
		.executeTakeFirst();
	const notes = new Set(
		rows.filter(({ detail }) => isNote(detail)).map(({ source }) => source.id),
	);
	// The call's notes, as the session saved them during the live call.
	const session = (call?.sources ?? []).filter(
		(ref) => ref.kind === "activity" && notes.has(ref.id),
	);
	const of = (visibility: Visibility) =>
		rows.filter((row) => row.visibility === visibility);
	return {
		shared: compareSources(of("shared"), baseline.shared, session),
		private: compareSources(of("private"), baseline.private),
	};
}
