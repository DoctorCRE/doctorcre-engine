import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { JsonObject } from "../database.d.ts";
import { sqlState } from "../failure.ts";
import type { DB } from "../next-database.d.ts";
import { openDealsDefinition } from "./open-deals.ts";

export const selectDealPathState = (db: Transaction<DB>) =>
	db
		.selectFrom("deal_state as state")
		.select([
			"state.deal_id",
			"state.phase",
			"state.outcome",
			sql<string | null>`state.closed_on::text`.as("closed_on"),
			sql<string | null>`state.invoiced_on::text`.as("invoiced_on"),
		]);

type ConnectionInventory = {
	release: string;
	relationships: Record<string, unknown>[];
};

export async function readConnections(
	db: Transaction<DB>,
	release?: string,
): Promise<ConnectionInventory | null> {
	try {
		const {
			rows: [inventory],
		} = await sql<ConnectionInventory>`
			select release, relationships from next_partner.ontology_connections
			where ${release === undefined ? sql`active` : sql`release = ${release}`}
		`.execute(db);
		return inventory ?? null;
	} catch (error) {
		if (sqlState(error) === "42P01") return null;
		throw error;
	}
}

export const definitionIdentity = z.strictObject({
	release_key: z.string().min(1),
	kind: z.enum(["concept", "relationship", "metric"]),
	key: z.string().min(1),
	version: z.int().positive().max(2147483647),
});

export type DefinitionIdentity = z.infer<typeof definitionIdentity>;

export const pathKey = z.enum([
	"deal_owner",
	"deal_client",
	"deal_listing_agents",
	"deal_open_steps",
	"deal_recent_activity",
	"client_linked_deals",
	"deal_properties",
	"deal_follow_up_playbook",
	"deal_follow_up_guidance",
]);

type PathKey = z.infer<typeof pathKey>;

const pathDefinitions = {
	deal_owner: ["read", "deal", "app_user", 1, 1],
	deal_client: ["read", "deal", "client", 0, 1],
	deal_listing_agents: ["read", "deal", "listing_agent", 0, null],
	deal_open_steps: ["read", "deal", "next_step", 0, null],
	deal_recent_activity: ["read", "deal", "activity", 0, null],
	client_linked_deals: ["read", "client", "deal", 0, null],
	deal_properties: ["read", "deal", "property", 0, null],
	deal_follow_up_playbook: ["read_playbook", "deal", "knowledge_item", 0, 1],
	deal_follow_up_guidance: ["read_guidance", "deal", "knowledge_item", 0, null],
} as const satisfies Record<
	PathKey,
	readonly [string, string, string, number, number | null]
>;

export function pathIncludesDefinition(
	path: PathKey,
	definition: DefinitionIdentity,
) {
	const [, source, target] = pathDefinitions[path];
	return definition.kind === "relationship"
		? definition.key === path
		: definition.kind === "concept" &&
				(definition.key === source || definition.key === target);
}

const selectors: Record<PathKey, JsonObject> = {
	deal_owner: { field: "owner_user_id" },
	deal_client: { role: "client" },
	deal_listing_agents: { role: "listing_agent" },
	deal_open_steps: { status: "open" },
	deal_recent_activity: { exclude_kind: "email", limit: 5 },
	client_linked_deals: { role: "client", links: "current" },
	deal_properties: {},
	deal_follow_up_playbook: { topic: "deal_follow_up" },
	deal_follow_up_guidance: { topic: "deal_follow_up" },
};
type Definition = DefinitionIdentity & { label: string; definition: string };
type Member = Definition & {
	read_key: string | null;
	metric: unknown;
	direction: string | null;
	source_key: string | null;
	target_key: string | null;
	minimum: number | null;
	maximum: number | null;
	selector: JsonObject | null;
};

export type DocPublication = {
	release_key: string;
	paths: {
		key: PathKey;
		relationship: Definition;
		concepts: Definition[];
		read_key: string;
		source: string;
		target: string;
		minimum: number;
		maximum: number | null;
		selector: JsonObject;
	}[];
	metric?: Definition & { version: 1 | 2 } & Pick<
			z.infer<typeof openDealsDefinition>,
			"grain_key" | "date_basis" | "unit" | "scope_definitions" | "empty_result"
		>;
};

const definitionOf = ({
	release_key,
	kind,
	key,
	version,
	label,
	definition,
}: Member): Definition => ({
	release_key,
	kind,
	key,
	version,
	label,
	definition,
});

const effective = sql`p.published_at is not null
	and p.effective_on <= (now() at time zone 'America/Chicago')::date`;

export async function readDocPublication(
	db: Transaction<DB>,
): Promise<DocPublication | undefined> {
	const concepts = [
		...new Set(
			Object.values(pathDefinitions).flatMap(([, from, to]) => [from, to]),
		),
	];
	const { rows } = await sql<Member>`
		select m.release_key, m.kind, m.key, m.version, r.label, r.definition,
			rel.read_key, case when m.kind = 'metric' then to_jsonb(metric) || jsonb_build_object(
				'release', m.release_key, 'revision', m.version, 'effective_on', r.effective_on,
				'label', r.label, 'definition', r.definition,
				'sources', (select jsonb_agg(jsonb_build_object('kind', s.source_kind, 'reference', s.reference))
					from ontology_source s where (s.kind, s.key, s.version) = (m.kind, m.key, m.version))
			) end as metric,
			rel.direction, rel.source_key, rel.target_key, rel.minimum, rel.maximum, rel.selector
		from ontology_release p join ontology_release_revision m on m.release_key = p.key
		join ontology_revision r on (r.kind, r.key, r.version) = (m.kind, m.key, m.version)
		left join ontology_relationship rel on (rel.kind, rel.key, rel.version) = (m.kind, m.key, m.version)
		left join ontology_metric metric on (metric.kind, metric.key, metric.version) = (m.kind, m.key, m.version)
		where p.active and ${effective}
			and not exists (select from ontology_revision retired
				where (retired.kind, retired.key) = (m.kind, m.key) and retired.version > m.version
					and retired.status = 'retired' and retired.effective_on <= (now() at time zone 'America/Chicago')::date)
			and (rel.rule_key is null or exists (
				select from ontology_release_revision required
				where required.release_key = p.key and required.kind = 'rule' and required.key = rel.rule_key
					and not exists (select from ontology_revision retired
						where retired.kind = 'rule' and retired.key = required.key and retired.version > required.version
							and retired.status = 'retired' and retired.effective_on <= (now() at time zone 'America/Chicago')::date)
			))
			and (m.kind <> 'relationship' or exists (select from ontology_source s
				where (s.kind, s.key, s.version) = (m.kind, m.key, m.version)
					and s.source_kind = 'read' and s.reference = rel.read_key))
			-- These fixed reads implement the original concept identities and role selectors.
			and (m.kind <> 'concept' or m.version = 1 or (
				select jsonb_agg(jsonb_build_array(c.visibility, to_jsonb(s) - 'version') order by s.storage_object, s.role_filter)
				from ontology_storage s join ontology_concept c using (key, version) where s.key = m.key and s.version = m.version
			) = (
				select jsonb_agg(jsonb_build_array(c.visibility, to_jsonb(s) - 'version') order by s.storage_object, s.role_filter)
				from ontology_storage s join ontology_concept c using (key, version) where s.key = m.key and s.version = 1
			))
			and ((m.kind = 'concept' and m.key = any(${concepts}::text[]))
				or (m.kind = 'relationship' and m.key = any(${pathKey.options}::text[]))
				or (m.kind = 'metric' and m.key = 'open_deals'))
		order by m.kind, m.key
	`.execute(db);
	const release_key = rows[0]?.release_key;
	if (!release_key) return;
	const paths = rows.flatMap((row) => {
		const key = row.kind === "relationship" && pathKey.safeParse(row.key).data;
		if (!key) return [];
		const [read_key, source, target, minimum, maximum] = pathDefinitions[key];
		if (
			row.read_key !== read_key ||
			row.direction !== "forward" ||
			row.source_key !== source ||
			row.target_key !== target ||
			row.minimum !== minimum ||
			row.maximum !== maximum ||
			!row.selector ||
			Object.keys(row.selector).length !== Object.keys(selectors[key]).length ||
			Object.entries(selectors[key]).some(
				([field, value]) => row.selector?.[field] !== value,
			)
		)
			return [];
		const endpoints = [source, target].flatMap((key) =>
			rows
				.filter((row) => row.kind === "concept" && row.key === key)
				.map(definitionOf),
		);
		return endpoints.length === 2
			? [
					{
						key,
						relationship: definitionOf(row),
						concepts: endpoints,
						read_key,
						source,
						target,
						minimum,
						maximum,
						selector: row.selector,
					},
				]
			: [];
	});
	const member = rows.find((row) => row.kind === "metric");
	const metric = openDealsDefinition.safeParse(member?.metric).data;
	return {
		release_key,
		paths,
		...(member &&
			metric &&
			rows.some(
				(row) => row.kind === "concept" && row.key === metric.grain_key,
			) && {
				metric: {
					...definitionOf(member),
					version: metric.revision,
					grain_key: metric.grain_key,
					unit: metric.unit,
					date_basis: metric.date_basis,
					scope_definitions: metric.scope_definitions,
					empty_result: metric.empty_result,
				},
			}),
	};
}

export async function readPublishedDefinition(
	db: Transaction<DB>,
	pin: DefinitionIdentity,
) {
	const {
		rows: [definition],
	} = await sql<Definition>`
		select m.release_key, m.kind, m.key, m.version, r.label, r.definition
		from ontology_release p join ontology_release_revision m on m.release_key = p.key
		join ontology_revision r on (r.kind, r.key, r.version) = (m.kind, m.key, m.version)
		where ${effective} and (m.release_key, m.kind, m.key, m.version) =
			(${pin.release_key}, ${pin.kind}, ${pin.key}, ${pin.version})
	`.execute(db);
	return definition;
}
