import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { JsonObject } from "../database.d.ts";
import { sqlState } from "../failure.ts";
import type { DB } from "../next-database.d.ts";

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
	unit: string | null;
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
		selector: JsonObject;
	}[];
	metric?: Definition & { version: 1 | 2 };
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
			coalesce(rel.read_key, metric.read_key) as read_key, metric.unit,
			rel.direction, rel.source_key, rel.target_key, rel.minimum, rel.maximum, rel.selector
		from ontology_release p join ontology_release_revision m on m.release_key = p.key
		join ontology_revision r on (r.kind, r.key, r.version) = (m.kind, m.key, m.version)
		left join ontology_relationship rel on (rel.kind, rel.key, rel.version) = (m.kind, m.key, m.version)
		left join ontology_metric metric on (metric.kind, metric.key, metric.version) = (m.kind, m.key, m.version)
		where p.active and ${effective}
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
						selector: row.selector,
					},
				]
			: [];
	});
	const metric = rows.find((row) => row.kind === "metric");
	return {
		release_key,
		paths,
		...(metric &&
			metric.read_key === "open_deals.v1" &&
			metric.unit === "deals" &&
			(metric.version === 1 || metric.version === 2) && {
				metric: { ...definitionOf(metric), version: metric.version },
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
