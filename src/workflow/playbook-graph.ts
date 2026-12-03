import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { jsonArrayFrom, jsonObjectFrom } from "kysely/helpers/postgres";
import { z } from "zod";
import {
	type DealPlaybook,
	type PlaybookDeal,
	type PlaybookGate,
	type PlaybookKind,
	type PlaybookPhase,
	type PlaybookPlacement,
	type PlaybookProof,
	type PlaybookResource,
	type PlaybookRole,
	type PlaybookStatus,
	type PlaybookStep,
	playbookPhases,
} from "../../shared/deal-playbook.ts";
import { answerNextRead, Refusal, refuse } from "../answer.ts";
import { type AttachmentEnv, documentDisposition } from "../attachments.ts";
import {
	checklistOf,
	checklistType,
	type WorkflowPlan,
} from "../deals/checklist.ts";
import { selectDealState } from "../deals/next-board.ts";
import { commissionsOf, currentLeaseOf } from "../deals/plan-read.ts";
import { ENDED_PHASES } from "../deals/shared.ts";
import { docFileBytes } from "../doc-file-binding.ts";
import { templateMime } from "../doc-file-templates.ts";
import { nextPartnerRead } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import type { DatabaseEnv } from "../reader.ts";
import { isUuid } from "../request-shape.ts";

type Branch = PlaybookGate["kind"];
type Revision = {
	id: string;
	kind: Branch;
	version: number | null;
	baseline: boolean;
};
type PlacementRow = Omit<PlaybookPlacement, "resources" | "kind"> & {
	todo_key: string;
	completion_mode: PlaybookStep["completion_mode"];
	resources: PlaybookResource[];
	conditional: boolean;
};
type Baseline = Pick<
	PlacementRow,
	"todo_key" | "phase" | "label" | "completion_mode"
> & {
	templates: Branch[];
	placement: number;
};

const branch = sql<Branch>`case when w.selector = 'standard' then w.deal_kind else w.selector end`;
const phaseIndex = new Map<string, number>(
	playbookPhases.map(({ id }, index) => [id, index]),
);

function warnings(gates: PlaybookGate[], progress: PlaybookDeal["progress"]) {
	function recorded({ todo_keys }: PlaybookProof) {
		return todo_keys.some((key) => {
			const status = progress[key]?.status;
			return status === "evidence" || status === "partner_checked";
		});
	}

	return gates.flatMap(({ key, target_phase, all_of, any_of }) => {
		const missing = all_of.filter((proof) => !recorded(proof));
		if (any_of.length && !any_of.some(recorded)) missing.push(...any_of);
		return missing.length ? [{ gate_key: key, target_phase, missing }] : [];
	});
}

function baselinePlacement(step: Baseline): PlacementRow {
	return {
		todo_key: step.todo_key,
		label: step.label,
		phase: step.phase,
		position: step.placement,
		completion_mode: step.completion_mode,
		owner_role: "partner",
		track: "main",
		subtasks: [],
		coaching: [],
		resources: [],
		notes: null,
		conditional: step.templates.length === 0,
	};
}

function selectPlacements(
	db: Transaction<DB>,
	deal: string | null,
	land = false,
) {
	return db
		.selectFrom("playbook_step as s")
		.innerJoin("todo as t", "t.key", "s.todo_key")
		.select([
			"s.workflow_id",
			"s.version",
			"s.todo_key",
			"s.position",
			"s.label",
			"s.subtasks",
			"s.coaching",
			"s.notes",
			sql<PlaybookPhase>`s.phase`.as("phase"),
			sql<PlaybookRole>`s.owner_role`.as("owner_role"),
			sql<
				PlaybookPlacement["track"]
			>`case when s.track = 'conditional' then 'main' else s.track end`.as(
				"track",
			),
			sql<PlaybookResource[]>`s.resources`.as("resources"),
			sql<PlacementRow["completion_mode"]>`t.completion_mode`.as(
				"completion_mode",
			),
		])
		.select(sql<boolean>`s.track = 'conditional'`.as("conditional"))
		.where("t.completion_mode", "in", ["evidence", "partner_checked"])
		.where((eb) =>
			deal
				? eb.or([
						sql<boolean>`exists (select from workflow_steps_for_deal(${deal}::uuid) live
					where (live.workflow_id, live.version, live.todo_key) = (s.workflow_id, s.version, s.todo_key))`,
						eb.and([
							eb(
								"s.track",
								"in",
								land ? ["after_close", "conditional"] : ["after_close"],
							),
							eb("s.common", "=", true),
						]),
					])
				: eb("s.common", "=", true),
		);
}

async function dealFacts(db: Transaction<DB>, id: string) {
	return selectDealState(db)
		.select((eb) => [
			"d.name",
			"d.renews_lease_id",
			"p.phase as phase_from",
			sql<string>`knowledge_business_day()::text`.as("today"),
			sql<number>`(select coalesce(max(ch.id), 0)::float8 from change ch
				where ch.table_name = 'deal' and ch.record = jsonb_build_object('id', d.id))`.as(
				"seen",
			),
			sql<boolean>`d.parking_reason is not null`.as("parked"),
			jsonObjectFrom(currentLeaseOf(db, eb.ref("d.id"))).as("lease"),
			jsonArrayFrom(commissionsOf(db, eb.ref("d.id"))).as("commissions"),
			sql<string | null>`(select id from workflow_for_deal(d.id))`.as(
				"workflow_id",
			),
		])
		.where("d.id", "=", id)
		.executeTakeFirst();
}

async function readPlaybook(
	db: Transaction<DB>,
	dealId: string | null,
): Promise<DealPlaybook | Refusal> {
	const {
		rows: [viewer],
	} = await sql<{
		partner: string | null;
	}>`select knowledge_partner() as partner`.execute(db);
	if (!viewer?.partner) return new Refusal(403, "AUTHORIZATION_REFUSED");

	const facts = dealId ? await dealFacts(db, dealId) : undefined;
	if (dealId && !facts) return new Refusal(404, "not_found");

	const revisions = (
		await sql<Revision>`
		select w.id, ${branch} as kind, r.version,
			r.version is null and not exists (
				select from knowledge_revision prior where prior.item_id = w.id
					and prior.status in ('approved', 'retired') and prior.effective_on <= knowledge_business_day()
			) as baseline
		from workflow w join knowledge_item i on i.id = w.id and i.private_to_user_id is null
		left join lateral live_knowledge_revision(w.id) r on true
		order by ${branch}
	`.execute(db)
	).rows;
	const selected = revisions.find(({ id }) => id === facts?.workflow_id);
	const approved = revisions.filter(
		(revision): revision is Revision & { version: number } =>
			revision.version !== null,
	);
	const baseline = revisions.some((revision) => revision.baseline)
		? (await sql<Baseline>`select * from workflow_baseline()`.execute(db)).rows
		: [];
	const placements = approved.length
		? await selectPlacements(db, null)
				.where((eb) =>
					eb.or(
						approved.map(({ id, version }) =>
							eb.and({ "s.workflow_id": id, "s.version": version }),
						),
					),
				)
				.execute()
		: [];
	const gates = approved.length
		? (
				await sql<PlaybookGate>`
		select g.key, ${branch} as kind, g.target_phase, g.label, g.all_of, g.any_of
		from workflow w join knowledge_item i on i.id = w.id and i.private_to_user_id is null
		cross join lateral live_knowledge_revision(w.id) r
		cross join lateral jsonb_to_recordset(r.playbook_gates) g(key text, target_phase text, label text, all_of jsonb, any_of jsonb)
		order by g.key, ${branch}
	`.execute(db)
			).rows
		: [];
	const templates = await db
		.selectFrom("company_document_template")
		.select(["key", "name", "todo_key", "deal_kind"])
		.where("retired_on", "is", null)
		.orderBy("name")
		.orderBy("key")
		.execute();
	const templateKeys = new Set(templates.map(({ key }) => key));
	const graph = new Map<string, PlaybookStep>();

	function add(row: PlacementRow, kind: PlaybookKind) {
		const {
			todo_key,
			completion_mode,
			conditional,
			resources,
			phase,
			position,
			label,
			owner_role,
			track,
			subtasks,
			coaching,
			notes,
		} = row;
		const links = new Set(resources.map(({ template_key }) => template_key));
		const info: PlaybookPlacement = {
			kind: conditional ? "conditional" : kind,
			phase,
			position,
			label,
			owner_role,
			track,
			subtasks,
			coaching,
			notes,
			resources: [
				...resources.map(({ template_key, ...resource }) =>
					template_key && templateKeys.has(template_key)
						? { ...resource, template_key }
						: resource,
				),
				...templates
					.filter(
						(template) =>
							template.todo_key === todo_key &&
							!links.has(template.key) &&
							(!template.deal_kind ||
								template.deal_kind === (kind === "renewal" ? "lease" : kind)),
					)
					.map(({ key, name }) => ({ title: name, template_key: key })),
			],
		};
		const step = graph.get(todo_key) ?? {
			todo_key,
			completion_mode,
			placements: [],
		};
		if (!step.placements.some((placement) => placement.kind === info.kind))
			step.placements.push(info);
		graph.set(todo_key, step);
		return info;
	}

	for (const revision of revisions) {
		for (const row of placements.filter((p) => p.workflow_id === revision.id))
			add(row, revision.kind);
		if (!revision.baseline) continue;
		for (const row of baseline.filter(
			(step) =>
				step.templates.includes(revision.kind) ||
				(revision.kind === "fallback" && !step.templates.length),
		)) {
			add(baselinePlacement(row), revision.kind);
		}
	}

	let deal: PlaybookDeal | null = null;
	if (facts) {
		const live = selected?.version
			? await selectPlacements(db, facts.id, facts.kind === "land")
					.where("s.workflow_id", "=", selected.id)
					.where("s.version", "=", selected.version)
					.execute()
			: baseline
					.filter(
						(step) =>
							selected?.baseline &&
							(step.templates.includes(selected.kind) ||
								(!step.templates.length && facts.kind === "land")),
					)
					.map(baselinePlacement);
		const progress = await db
			.selectFrom("deal_todo_progress")
			.select([
				"todo_key",
				"skip_reason",
				sql<
					string | null
				>`(completed_at at time zone 'America/Chicago')::date::text`.as(
					"finished_on",
				),
			])
			.where("deal_id", "=", facts.id)
			.execute();
		const saved = new Map(progress.map((p) => [p.todo_key, p]));
		const workflow: WorkflowPlan | null = selected
			? {
					id: selected.id,
					selector:
						selected.kind === "renewal" || selected.kind === "fallback"
							? selected.kind
							: "standard",
					deal_kind:
						selected.kind === "renewal"
							? "lease"
							: selected.kind === "fallback"
								? "other"
								: selected.kind,
					state: "current",
					version: selected.version ?? 0,
					steps: live
						.filter(({ track }) => track !== "after_close")
						.map((step) => ({
							...step,
							skipped: Boolean(saved.get(step.todo_key)?.skip_reason),
							skip_reason: saved.get(step.todo_key)?.skip_reason ?? null,
							finished_on: saved.get(step.todo_key)?.finished_on ?? null,
							settled: false,
						})),
				}
			: null;
		const checklist = checklistOf({
			deal: { ...facts, type: checklistType(facts) },
			lease: facts.lease,
			commissions: facts.commissions,
			criticalDates: [],
			requests: [],
			today: facts.today,
			templateCurrent: true,
			workflow,
		});
		const items = new Map(
			checklist.phases.flatMap(({ items }) =>
				items.map((item) => [item.id, item] as const),
			),
		);
		const kind = selected?.kind ?? "fallback";
		const statuses: PlaybookDeal["progress"] = Object.fromEntries(
			live.map((row) => {
				const { todo_key, completion_mode } = row;
				const placement = add(row, kind);
				const item = items.get(todo_key);
				const finished =
					item?.status === "complete" || item?.status === "received";
				const status: PlaybookStatus = finished
					? completion_mode
					: item?.status === "skipped"
						? "skipped"
						: "open";
				return [
					todo_key,
					{
						placement,
						status,
						finished_on: item?.finished_on ?? null,
						evidence: item?.evidence_ref ?? null,
						skip_reason: item?.skip_reason ?? null,
					},
				];
			}),
		);
		const phase =
			facts.outcome === "won" || ENDED_PHASES.includes(facts.phase ?? "")
				? "closed"
				: (playbookPhases.find(({ id }) => id === facts.phase)?.id ??
					(facts.phase === null ? "pending" : null));
		const active =
			!facts.outcome &&
			!facts.parked &&
			!facts.invoiced_on &&
			!ENDED_PHASES.includes(facts.phase ?? "");
		deal = {
			id: facts.id,
			name: facts.name,
			owner: facts.owner,
			kind,
			deal_kind: facts.kind,
			phase,
			workflow: selected?.version
				? { id: selected.id, version: selected.version }
				: null,
			progress: statuses,
			move: active
				? {
						from: facts.phase_from,
						seen_change_id: facts.seen,
						today: facts.today,
					}
				: null,
			advisories: warnings(
				gates.filter(
					(gate) =>
						gate.kind === kind &&
						(phaseIndex.get(gate.target_phase) ?? 0) >
							(phaseIndex.get(phase ?? "") ?? -1),
				),
				statuses,
			),
		};
	}

	return {
		schema_version: "deal-workflow-playbook.v1",
		phases: playbookPhases,
		steps: [...graph.values()],
		gates,
		deal,
	};
}

export const workflowPlaybook = new Hono<DatabaseEnv & AttachmentEnv>()
	.get("/knowledge/workflow-playbook", (c) =>
		answerNextRead(c, "read-deal-workflow-playbook", (db) =>
			readPlaybook(db, null),
		),
	)
	.get("/deals/:deal/workflow-playbook", async (c) => {
		const deal = c.req.param("deal");
		return isUuid(deal)
			? answerNextRead(c, "read-deal-workflow-playbook", (db) =>
					readPlaybook(db, deal),
				)
			: refuse(c, new Refusal(404, "not_found"));
	})
	.get("/knowledge/workflow-playbook/templates/:key", async (c) => {
		const key = c.req.param("key");
		if (!/^[a-z][a-z0-9_]*$/.test(key))
			return refuse(c, new Refusal(404, "not_found"));
		const { DATABASE: database, DEAL_DOCUMENTS: bucket } = c.env;
		if (!database || !bucket)
			return refuse(c, new Refusal(503, "database_unavailable"));
		const template = await nextPartnerRead(
			database.connectionString,
			c.get("partner").slug,
			(db) =>
				db
					.selectFrom("company_document_template")
					.select(["r2_key", "sha256", "bytes", "file_name", "format"])
					.where("key", "=", key)
					.where("retired_on", "is", null)
					.executeTakeFirst(),
		);
		if (!template) return refuse(c, new Refusal(404, "not_found"));
		const file = await bucket.get(template.r2_key);
		if (!file) return refuse(c, new Refusal(404, "not_found"));
		const bytes = await new Response(file.body).arrayBuffer();
		const format = z.enum(["docx", "xlsx"]).parse(template.format);
		if (
			bytes.byteLength !== template.bytes ||
			docFileBytes(new Uint8Array(bytes)).sha256 !== template.sha256
		)
			return refuse(c, new Refusal(409, "target_changed"));
		return new Response(bytes, {
			headers: {
				"Content-Type": templateMime[format],
				"Content-Disposition": documentDisposition(template.file_name),
				"X-Content-Type-Options": "nosniff",
				"Cache-Control": "private, no-store",
			},
		});
	});
