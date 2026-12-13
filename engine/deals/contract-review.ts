import { sql, type Transaction } from "kysely";
import type { PlanContractReview } from "../../shared/deals.ts";
import type { DB } from "../next-database.d.ts";

type Subject = {
	id: string;
	kind: string | null;
	cohort: string | null;
	parked: boolean | null;
	participants: { role: string; name: string }[];
	critical_dates: {
		id: string;
		label: string;
		kind: string;
		due_on: string | null;
		source: string | null;
		status: string;
	}[];
	checklist: {
		workflow?: { id: string; version: number | null; state: string } | null;
		phases: { items: { id: string; position?: number }[] }[];
	};
};

const dateKinds = new Set([
	"phase_effective_date",
	"due_diligence",
	"lease_commencement",
	"rent_start",
]);

function reviewDates(
	dates: Subject["critical_dates"],
	outdated: string[],
): PlanContractReview["dates"] {
	const relevant = dates.filter(
		({ kind, status }) =>
			dateKinds.has(kind) && (status === "open" || status === "proposed"),
	);
	const days = Map.groupBy(relevant, ({ kind }) => kind);
	return relevant.flatMap(({ id, kind, due_on, label, source, status }) =>
		due_on && (status === "open" || status === "proposed")
			? [
					{
						id,
						kind,
						label,
						source: source ?? "Source missing",
						status,
						on: due_on,
						outdated: outdated.includes(id),
						conflict:
							days.get(kind)?.some((other) => other.due_on !== due_on) ?? false,
					},
				]
			: [],
	);
}

// The signed-in page already selected the deal's workflow and scoped steps. Never fall back to baseline instructions.
export async function readContractReview(
	db: Transaction<DB>,
	userId: string,
	subject: Subject,
): Promise<PlanContractReview | undefined> {
	const { kind, id, checklist } = subject;
	if (
		subject.cohort !== "open" ||
		subject.parked ||
		(kind !== "purchase" && kind !== "land" && kind !== "lease")
	)
		return;
	const workflow =
		checklist.workflow?.state === "current" ? checklist.workflow : null;
	const keys = checklist.phases.flatMap(({ items }) =>
		items.flatMap(({ id, position }) => (position == null ? [] : [id])),
	);
	const {
		rows: [facts],
	} = await sql<
		Pick<PlanContractReview, "workflow" | "steps" | "terms" | "offers"> & {
			outdated: string[];
		}
	>`
		select
			case when r.item_id is not null then jsonb_build_object('id',r.item_id,'version',r.version) end as workflow,
			(select coalesce(jsonb_agg(jsonb_build_object('key',p.todo_key,'label',p.label,'track',p.track,
				'owner_role',p.owner_role,'subtasks',p.subtasks)
				order by array_position(array['legal','due_diligence','closing'],p.phase),p.position),'[]')
				from playbook_step p
				where (p.workflow_id,p.version)=(r.item_id,r.version)
				and p.phase in ('legal','due_diligence','closing')
				and ((p.track in ('main','alongside') and p.todo_key = any(${keys}::text[]))
					or (d.kind = 'land' and p.track = 'conditional' and p.common))) as steps,
			(select jsonb_build_object('version',l.version, 'executed_on',l.executed_on,'ti_per_sf',l.ti_per_sf,
				'commencement_on',l.commencement_on,'rent_starts_on',l.rent_starts_on,
				'rent_days_after_delivery',l.rent_days_after_delivery)
				from current_lease l where d.kind='lease' and l.deal_id=d.id) as terms,
			(select coalesce(jsonb_agg(jsonb_build_object('id',o.id,'round',o.round,'property',p.address,
				'ti_per_sf',o.ti_per_sf,'commencement_on',o.commencement_on,
				'commencement_days_after_delivery',o.commencement_days_after_delivery)
				order by o.offered_at,o.id),'[]')
				from offer o join property p on p.id=o.property_id
				where d.kind='lease' and o.deal_id=d.id and o.status='accepted') as offers,
			array(select c.id from critical_date c where c.deal_id=d.id and c.status in ('open','proposed') and (
				exists(select from document newer where newer.deal_id=d.id and newer.supersedes_id=c.document_id)
				or (c.lease_version_id is not null and not exists(select from current_lease l where l.deal_id=d.id and l.id=c.lease_version_id))
				or exists(select from offer o where o.id=c.offer_id and o.status in ('superseded','rejected','withdrawn')))) as outdated
		from deal d
		left join lateral live_knowledge_revision(${workflow?.id ?? null}::uuid) r on r.version=${workflow?.version ?? null}
		where d.id=${id} and knowledge_partner()=${userId}::uuid
	`.execute(db);
	if (!facts) return;
	const { outdated, ...review } = facts;
	return {
		...review,
		kind,
		dates: reviewDates(subject.critical_dates, outdated),
		lenders: subject.participants
			.filter(({ role }) => role === "lender")
			.map(({ name }) => name),
	};
}
