import { sql, type Transaction } from "kysely";
import type { PlanContractReview } from "../../shared/deals.ts";
import type { DB } from "../next-database.d.ts";
import {
	type ComparisonFacts,
	compareContract,
	type DraftFile,
} from "./contract-comparison.ts";
import { extractionCoverage, groundedEvidence } from "./lease-projection.ts";

type Subject = {
	id: string;
	name: string;
	kind: string | null;
	cohort: string | null;
	parked: boolean | null;
	participants: { role: string; name: string; email: string | null }[];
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

type FiledDraft = Omit<DraftFile, "coverage" | "evidence" | "pages"> & {
	coverage: string | null;
	pages: string[] | null;
	pdf_grounded: unknown;
	structured_grounded: unknown;
};

// Grounded readings stand only when the page-text reading parses; a structured reading needs that base.
function draftFile(found: FiledDraft | null): DraftFile | null {
	if (!found) return null;
	const { pdf_grounded, structured_grounded, coverage, pages, ...file } = found;
	const pdf = groundedEvidence.safeParse(pdf_grounded);
	const structured = groundedEvidence.safeParse(structured_grounded);
	return {
		...file,
		coverage: extractionCoverage.nullable().catch(null).parse(coverage),
		pages: pages ?? [],
		evidence: pdf.success
			? [pdf.data, ...(structured.success ? [structured.data] : [])]
			: null,
	};
}

export function contractReviewApplies<
	S extends Pick<Subject, "cohort" | "parked" | "kind">,
>(subject: S): subject is S & { kind: PlanContractReview["kind"] } {
	const { cohort, parked, kind } = subject;
	return (
		cohort === "open" &&
		!parked &&
		(kind === "purchase" || kind === "land" || kind === "lease")
	);
}

// The signed-in page already selected the deal's workflow and scoped steps. Never fall back to baseline instructions.
export async function readContractReview(
	db: Transaction<DB>,
	userId: string,
	subject: Subject,
): Promise<PlanContractReview | undefined> {
	if (!contractReviewApplies(subject)) return;
	const { kind, id, checklist } = subject;
	const workflow =
		checklist.workflow?.state === "current" ? checklist.workflow : null;
	const keys = checklist.phases.flatMap(({ items }) =>
		items.flatMap(({ id, position }) => (position == null ? [] : [id])),
	);
	const {
		rows: [facts],
	} = await sql<
		Pick<PlanContractReview, "workflow" | "steps" | "terms" | "offers"> &
			Pick<ComparisonFacts, "offer" | "versions"> & {
				outdated: string[];
				draft: FiledDraft | null;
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
			(select jsonb_build_object('round',o.round,'other_terms',o.other_terms,'terms',jsonb_build_object(
				'rent_per_sf_yr',o.rent_per_sf_yr::text,'nnn_per_sf_yr',o.nnn_per_sf_yr::text,'term_months',o.term_months::text,
				'ti_per_sf',o.ti_per_sf::text,'free_rent_months',o.free_rent_months::text,'escalation_pct',o.escalation_pct::text,
				'commencement_on',o.commencement_on::text,
				'commencement_days_after_delivery',o.commencement_days_after_delivery::text))
				from offer o left join current_lease c on c.deal_id=d.id
				where o.deal_id=d.id and case when c.offer_id is not null then o.id=c.offer_id
					else o.status='accepted' and o.property_id=coalesce(c.property_id,o.property_id) end) as offer,
			(select coalesce(jsonb_agg(jsonb_build_object('version',v.version,'document_id',v.document_id,
				'other_terms',v.other_terms,'terms',jsonb_build_object(
					'rent_per_sf_yr',v.rent_per_sf_yr::text,'nnn_per_sf_yr',v.nnn_per_sf_yr::text,'term_months',v.term_months::text,
					'ti_per_sf',v.ti_per_sf::text,'free_rent_months',v.free_rent_months::text,'escalation_pct',v.escalation_pct::text,
					'commencement_on',v.commencement_on::text,'rent_starts_on',v.rent_starts_on::text,
					'rent_days_after_delivery',v.rent_days_after_delivery::text,'expiration_on',v.expiration_on::text),
				'options',(select coalesce(jsonb_agg(jsonb_build_object('number',o.number,'kind',o.kind,
					'notice_on',o.notice_on::text,'terms',o.terms) order by o.number),'[]')
					from lease_option o where o.lease_version_id=v.id))
				order by v.version desc),'[]')
				from current_lease c join lease_version v on v.lease_id=c.lease_id and v.version>=c.version-1
				where d.kind='lease' and c.deal_id=d.id) as versions,
			(select jsonb_build_object('id',f.id,'name',f.name,'version',f.version,'sha256',f.sha256,
				'coverage',p.coverage,'pages',e.pages,'pdf_grounded',p.pdf_grounded,'structured_grounded',p.structured_grounded)
				from (select f.id,f.deal_id,f.name,f.version,f.sha256 from document f
					where f.deal_id=d.id and f.content_type='application/pdf'
					and f.kind = any(case when d.kind='lease' then array['lease','amendment'] else array['lease','amendment','other'] end)
					and not exists(select from document successor where successor.supersedes_id=f.id)
					order by f.created_at desc,f.id desc limit 1) f
				left join lease_projection p on p.deal_id=f.deal_id and p.document_id=f.id
				left join document_extraction e on e.id=p.extraction_id) as draft,
			array(select c.id from critical_date c where c.deal_id=d.id and c.status in ('open','proposed') and (
				exists(select from document newer where newer.deal_id=d.id and newer.supersedes_id=c.document_id)
				or (c.lease_version_id is not null and not exists(select from current_lease l where l.deal_id=d.id and l.id=c.lease_version_id))
				or exists(select from offer o where o.id=c.offer_id and o.status in ('superseded','rejected','withdrawn')))) as outdated
		from deal d
		left join lateral live_knowledge_revision(${workflow?.id ?? null}::uuid) r on r.version=${workflow?.version ?? null}
		where d.id=${id} and knowledge_partner()=${userId}::uuid
	`.execute(db);
	if (!facts) return;
	const { outdated, offer, versions, draft, ...review } = facts;
	const comparison = compareContract({
		deal: subject.name,
		attorneys: subject.participants.filter(({ role }) => role === "attorney"),
		file: draftFile(draft),
		offer,
		versions,
	});
	return {
		...review,
		...(comparison && { comparison }),
		kind,
		dates: reviewDates(subject.critical_dates, outdated),
		lenders: subject.participants
			.filter(({ role }) => role === "lender")
			.map(({ name }) => name),
	};
}
