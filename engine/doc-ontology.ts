import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { readClientDeals } from "./clients/deals.ts";
import { nextDealDetailQuery } from "./deals/next-detail.ts";
import { planChecklist, workflowSettlementsOf } from "./deals/plan-read.ts";
import { matchingDealScope, phaseOfDeal } from "./doc-knowledge.ts";
import { readDocRecordPick } from "./doc-reads.ts";
import { checkInWording } from "./home-steps.ts";
import { dealKnowledgeTraits } from "./knowledge/market.ts";
import type { DB } from "./next-database.d.ts";
import { readOldRecordNames } from "./old-record-names.ts";
import {
	type DefinitionIdentity,
	type DocPublication,
	definitionIdentity,
	pathIncludesDefinition,
	pathKey,
	readPublishedDefinition,
} from "./ontology/connections.ts";
import {
	canReadOpenDealsScope,
	openDealsScope,
	readOpenDeals,
	readOpenDealsDay,
} from "./ontology/open-deals.ts";

const uuid = z.guid();
const pathBinding = z.object({
	kind: z.literal("path"),
	path: pathKey,
	start: uuid,
	start_label: z.string().optional(),
	targets: z.array(
		z.object({
			id: uuid,
			label: z.string().optional(),
			version: z.int().positive().optional(),
			client_id: uuid.optional(),
		}),
	),
});
type PathBinding = z.infer<typeof pathBinding>;

const metricBinding = z.object({
	kind: z.literal("metric"),
	scope: openDealsScope,
	business_day: z.iso.date(),
	count: z.int().nonnegative(),
	parked_count: z.int().nonnegative(),
});
const accessBinding = z.discriminatedUnion("kind", [
	pathBinding,
	metricBinding,
	z.object({ kind: z.literal("definition") }),
]);
const observation = z
	.object({
		definition: definitionIdentity,
		binding: accessBinding,
	})
	.refine(({ definition, binding }) => {
		switch (binding.kind) {
			case "path":
				return pathIncludesDefinition(binding.path, definition);
			case "metric":
				return definition.kind === "metric" && definition.key === "open_deals";
			case "definition":
				return true;
		}
	});
export const ontologyObservations = z.array(observation);
export type OntologyObservation = z.infer<typeof observation>;
type Member = DocPublication["paths"][number];
type Definition = Member["relationship"];

export const ontologyKey = ({
	release_key,
	kind,
	key,
	version,
}: DefinitionIdentity) => `${release_key}/${kind}/${key}/${version}`;

const definitionHref = (id: string, pin: DefinitionIdentity) =>
	`/api/engine/doc/turns/${id}/ontology/${[pin.release_key, pin.kind, pin.key, pin.version].map(encodeURIComponent).join("/")}`;

function publishedIdentity({
	release_key,
	kind,
	key,
	version,
}: DefinitionIdentity): DefinitionIdentity {
	return { release_key, kind, key, version };
}

export function definitionChip(turn: string, definition: Definition) {
	return {
		definition: publishedIdentity(definition),
		ref: { kind: "ontology" as const, id: ontologyKey(definition) },
		label: definition.label,
		href: definitionHref(turn, definition),
	};
}

export function definitionOnlyEvidence(
	publication: DocPublication | undefined,
	text: string,
) {
	if (!publication) return [];
	const { paths, metric } = publication;
	return [
		...paths.flatMap(({ relationship, concepts }) => [
			relationship,
			...concepts,
		]),
		...(metric ? [metric] : []),
	]
		.filter(({ definition, kind, label }) => {
			const statement = text.trim();
			return (
				statement === definition.trim() ||
				(kind === "metric" &&
					statement === `${label} is the published headline definition.`)
			);
		})
		.map((definition) => ({
			definition,
			observation: {
				definition: publishedIdentity(definition),
				binding: { kind: "definition" as const },
			},
		}));
}
export async function readDocMetric(
	db: Transaction<DB>,
	member: DocPublication["metric"],
	key: string,
	scope: z.infer<typeof openDealsScope>,
) {
	if (key !== member?.key || !(await canReadOpenDealsScope(db, scope))) return;
	const metric = await readOpenDeals(
		db,
		scope,
		{ revision: member.version, unit: "deals" },
		await readOpenDealsDay(db),
	);
	const definition_pin = publishedIdentity(member);
	const evidence = {
		definition: definition_pin,
		binding: {
			kind: "metric",
			scope,
			business_day: metric.business_day,
			count: metric.count,
			parked_count: metric.parked_count,
		},
	} satisfies OntologyObservation;
	return { metric: { ...metric, definition_pin }, evidence };
}

function memberEvidence(member: Member, binding: PathBinding) {
	return [member.relationship, ...member.concepts].map((definition) => ({
		definition: publishedIdentity(definition),
		binding,
	}));
}

export function knowledgePath(
	publication: DocPublication | undefined,
	key: "deal_follow_up_playbook" | "deal_follow_up_guidance",
	deal: string | undefined,
	topic: string | undefined,
	items: { item_id: string; version: number; sources: { id: string }[] }[],
) {
	const member = publication?.paths.find((member) => member.key === key);
	if (!member || !deal || topic !== "deal_follow_up" || !items.length)
		return [];
	return memberEvidence(member, {
		kind: "path",
		path: key,
		start: deal,
		targets: items.flatMap(({ item_id: id, version, sources }) => [
			{ id, version },
			...sources.map(({ id }) => ({ id })),
		]),
	});
}

export async function readDocPaths(
	db: Transaction<DB>,
	kind: string,
	id: string,
	startLabel: string,
	members: Member[],
) {
	if (kind === "client") {
		const result = await readClientDeals(db, id);
		if (!("deals" in result)) return;
		const deals = result.deals.map(({ id, client_id, name, phase, owner }) => ({
			id,
			client_id,
			name,
			phase,
			owner,
		}));
		return {
			facts: { deals },
			evidence: members.flatMap((member) =>
				memberEvidence(member, {
					kind: "path",
					path: member.key,
					start: id,
					targets: deals.map(({ id, client_id }) => ({ id, client_id })),
				}),
			),
		};
	}
	const deal = await db
		.selectFrom(nextDealDetailQuery(db, id).as("detail"))
		.select([
			"client_id",
			"client_name",
			"participants",
			"properties",
			"phase",
			"owner",
			"outcome",
			"closed_on",
			"invoiced_on",
			"id",
			"kind",
			"reason",
			"type",
			"renewal_lease_unrecorded",
			"workflow",
			"step_evidence",
			"critical_dates",
			"today",
		])
		.executeTakeFirst();
	if (!deal) return;
	const owner = await db
		.selectFrom("deal")
		.select("owner_user_id")
		.where("id", "=", id)
		.executeTakeFirst();
	if (!owner) return;
	const client =
		deal.client_id &&
		(await readDocRecordPick(db, { kind: "client", id: deal.client_id }));
	if (
		deal.client_id &&
		!client &&
		members.some(({ key }) => key === "deal_client")
	)
		return;
	const listingAgents = deal.participants
		.filter(({ role }) => role === "listing_agent")
		.map(({ party_id: id, name: label }) => ({ id, label }));
	const steps = members.some(({ key }) => key === "deal_open_steps")
		? await db
				.selectFrom("next_step as step")
				.leftJoin("party as owner", "owner.id", "step.owner_party_id")
				.select(["step.id", "step.what", "step.due_on", "owner.name as owner"])
				.where("deal_id", "=", id)
				.where("status", "=", "open")
				.orderBy("due_on")
				.orderBy("step.id")
				.execute()
		: [];
	const activity = members.some(({ key }) => key === "deal_recent_activity")
		? await db
				.selectFrom("activity_about as link")
				.innerJoin("activity as a", "a.id", "link.activity_id")
				.select(["a.id", "a.kind", "a.happened_at", "a.summary"])
				.where("link.deal_id", "=", id)
				.where("a.kind", "!=", "email")
				.where("a.summary", "is not", null)
				.orderBy("a.happened_at", "desc")
				.orderBy("a.id", "desc")
				.limit(5)
				.execute()
		: [];

	const stepNames = steps.length
		? await readOldRecordNames(
				db,
				steps.map(({ what }) => what),
			)
		: undefined;
	const selected = {
		deal_owner: {
			targets: [{ id: owner.owner_user_id }],
			facts: {
				owner: deal.owner,
				phase: deal.phase,
				outcome: deal.outcome,
				closed_on: deal.closed_on,
				invoiced_on: deal.invoiced_on,
			},
		},
		deal_client: {
			targets: client ? [{ id: client.ref.id, label: client.label }] : [],
			facts: {
				client: client
					? { id: client.ref.id, label: client.label, name: client.label }
					: null,
			},
		},
		deal_listing_agents: {
			targets: listingAgents,
			facts: {
				listing_agents: listingAgents.map((agent) => ({
					...agent,
					name: agent.label,
				})),
			},
		},
		deal_open_steps: {
			targets: steps,
			facts: {
				workflow_steps: workflowSettlementsOf(planChecklist(deal)),
				next_steps: steps.map((step) => ({
					...step,
					what: stepNames ? checkInWording(step.what, stepNames) : step.what,
				})),
			},
		},
		deal_recent_activity: { targets: activity, facts: { activity } },
		deal_properties: {
			targets: deal.properties,
			facts: { properties: deal.properties },
		},
		deal_follow_up_playbook: undefined,
		deal_follow_up_guidance: undefined,
		client_linked_deals: undefined,
	};
	const facts = Object.fromEntries(
		members.flatMap(({ key }) => Object.entries(selected[key]?.facts ?? {})),
	);
	const evidence = members.flatMap((member) => {
		const result = selected[member.key];
		return result
			? memberEvidence(member, {
					kind: "path",
					path: member.key,
					start: id,
					start_label: startLabel,
					targets: result.targets.map((target) => ({
						id: target.id,
						...("label" in target &&
							typeof target.label === "string" && { label: target.label }),
					})),
				})
			: [];
	});
	return { facts, evidence };
}

async function canReadPath(
	db: Transaction<DB>,
	{ path, start, targets }: PathBinding,
) {
	const clientStart = path === "client_linked_deals";
	if (
		!(await readDocRecordPick(db, {
			kind: clientStart ? "client" : "deal",
			id: start,
		}))
	)
		return false;
	if (clientStart) {
		const result = await readClientDeals(db, start);
		return (
			"deals" in result &&
			targets.every((target) =>
				result.deals.some(
					({ id, client_id }) =>
						id === target.id && client_id === target.client_id,
				),
			)
		);
	}
	if (
		(path === "deal_client" || path === "deal_listing_agents") &&
		targets.length === 0
	) {
		const row = await db
			.selectFrom("deal_party")
			.select("party_id")
			.where("deal_id", "=", start)
			.where("role", "=", path === "deal_client" ? "client" : "listing_agent")
			.executeTakeFirst();
		return !row;
	}
	if (
		(path === "deal_follow_up_playbook" ||
			path === "deal_follow_up_guidance") &&
		targets.every(({ version }) => version !== undefined)
	)
		return false;
	const lookup = (id: string, version: number | undefined) => {
		switch (path) {
			case "deal_owner":
				return sql`select from deal d join app_user u on u.id = d.owner_user_id where d.id = ${start} and u.id = ${id}`;
			case "deal_client":
				return sql`select from deal_party d join client c on c.party_id = d.party_id join party p on p.id = c.party_id
					where d.deal_id = ${start} and c.party_id = ${id} and d.role = 'client'`;
			case "deal_listing_agents":
				return sql`select from deal_party d join party p on p.id = d.party_id
					where d.deal_id = ${start} and p.id = ${id} and d.role = 'listing_agent'`;
			case "deal_open_steps":
				return sql`select from next_step where deal_id = ${start} and id = ${id} and status = 'open'`;
			case "deal_recent_activity":
				return sql`select from activity_about link join activity a on a.id = link.activity_id
					where link.deal_id = ${start} and a.id = ${id} and a.kind <> 'email'`;
			case "deal_properties":
				return sql`select from deal_property d join property p on p.id = d.property_id
					where d.deal_id = ${start} and p.id = ${id}`;
			case "deal_follow_up_playbook":
			case "deal_follow_up_guidance": {
				const sourceAccessible = sql`knowledge_source_accessible(s.activity_id, s.document_id)
					and (s.deal_id is null or exists (select from deal d where d.id = s.deal_id))`;
				// RLS can hide a revoked source, so look up each recorded source ID directly.
				if (version === undefined)
					return sql`select from knowledge_source s where s.id = ${id}
						and ${sourceAccessible}`;
				return sql`select from knowledge_revision r join knowledge_item i on i.id = r.item_id
					cross join (${dealKnowledgeTraits(sql.val(start))}) traits
					where (r.item_id, r.version) = (${id}, ${version}) and r.status in ('approved', 'reference')
					and exists (select from knowledge_revision_topic t where (t.item_id, t.version) = (r.item_id, r.version)
						and t.topic = 'deal_follow_up')
					and (not exists (select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version))
						or exists (select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version)
							and ${matchingDealScope} and (s.phase is null or s.phase = (${phaseOfDeal}))
							and (s.concept is null or exists (
								select from deal_active_concepts(traits.deal_id) active where active.concept = s.concept))))
					and exists (select from knowledge_source s where (s.item_id, s.version) = (r.item_id, r.version))
					and not exists (select from knowledge_source s where (s.item_id, s.version) = (r.item_id, r.version)
						and not (${sourceAccessible}))`;
			}
		}
	};
	if (targets.length === 0) return true;
	const checks = [];
	for (const { id, version } of targets) {
		const query = lookup(id, version);
		if (!query) return false;
		checks.push(sql`exists (${query})`);
	}
	const {
		rows: [row],
	} = await sql<{ allowed: boolean }>`
		select (${sql.join(checks, sql` and `)}) as allowed
	`.execute(db);
	return row?.allowed === true;
}

export function canReadOntologyBinding(
	db: Transaction<DB>,
	binding: OntologyObservation["binding"],
) {
	switch (binding.kind) {
		case "definition":
			return Promise.resolve(true);
		case "metric":
			return canReadOpenDealsScope(db, binding.scope);
		case "path":
			return canReadPath(db, binding);
	}
}

export async function deniedOntologyDefinitions(
	db: Transaction<DB>,
	observed: OntologyObservation[],
) {
	// The relationship and both endpoints share a read. Recheck it once per request.
	const checks = new Map<string, boolean>();
	const denied = new Set<string>();
	for (const { definition, binding } of observed) {
		const key = JSON.stringify(binding);
		const allowed =
			checks.get(key) ?? (await canReadOntologyBinding(db, binding));
		checks.set(key, allowed);
		if (!allowed) denied.add(ontologyKey(definition));
	}
	return denied;
}

export async function readDocOntologyPin(
	tx: Transaction<DB>,
	reader: Transaction<DB>,
	turn: string,
	pin: DefinitionIdentity,
) {
	const {
		rows: [row],
	} = await sql<{ access_binding: unknown }>`
		select access_binding from doc_ontology_revision where turn_id = ${turn}
		and (release_key, kind, key, version) = (${pin.release_key}, ${pin.kind}, ${pin.key}, ${pin.version})
	`.execute(tx);
	if (!Array.isArray(row?.access_binding)) return;
	const observed = ontologyObservations.safeParse(
		row.access_binding.map((binding) => ({ definition: pin, binding })),
	).data;
	if (
		!observed?.length ||
		(await deniedOntologyDefinitions(reader, observed)).size
	)
		return;
	return readPublishedDefinition(tx, pin);
}

export function saveDocOntologyPins(
	tx: Transaction<DB>,
	turn: string,
	pins: OntologyObservation[],
) {
	return sql`
		insert into doc_ontology_revision (turn_id, release_key, kind, key, version, access_binding)
		select ${turn}::uuid, d.release_key, d.kind, d.key, d.version, jsonb_agg(pin->'binding')
		from jsonb_array_elements(${JSON.stringify(pins)}::jsonb) pin
		cross join lateral jsonb_to_record(pin->'definition') d(release_key text, kind text, key text, version int)
		group by d.release_key, d.kind, d.key, d.version
	`.execute(tx);
}
