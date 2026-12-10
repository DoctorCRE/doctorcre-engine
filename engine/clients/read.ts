import { type Kysely, type RawBuilder, sql, type Transaction } from "kysely";
import { jsonArrayFrom, jsonObjectFrom } from "kysely/helpers/postgres";
import {
	type ClientDirectoryRecord,
	type ClientDirectoryRow,
	type ClientQuery,
	type ClientTileGroup,
	type Contract,
	type Dataset,
	DIRECTORY_CONTRACTS,
	type DirectoryIdentity,
	type DirectoryList,
	type DirectoryPartial,
	type DirectoryQuery,
	type DirectoryRecord,
	type DirectorySource,
	NO_DEAL_YET,
	PAGE_SIZE,
	PARTNERS,
} from "../../shared/directory.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../database.d.ts";
import {
	selectDealClosedOn,
	selectOpenClientDeals,
} from "../deals/next-read.ts";
import { failureKind } from "../failure.ts";
import type { DB as NextDB } from "../next-database.d.ts";
import {
	nameOldRecords,
	readOldRecordNames,
	recordLinks,
} from "../old-record-names.ts";
import { asText } from "../reader.ts";
import { UUID } from "../uuid.ts";

export { type ClientQuery, PAGE_SIZE, PARTNERS };
export type Stamp = { observedAt: Date; correlationId: string };

const STATUS = {
	QUERY_INVALID: 400,
	AUTHORIZATION_REFUSED: 403,
	RECORD_NOT_FOUND: 404,
	VIEWER_OWNER_UNKNOWN: 409,
	INTERNAL_ERROR: 500,
	DEPENDENCY_UNAVAILABLE: 503,
	DEPENDENCY_NOT_PROVISIONED: 503,
} as const;
type Dependency = "read_access" | "read_source" | "read_credential";
type RefusalBody = {
	error: keyof typeof STATUS;
	detail?: { parameter: string; reason?: string; limit?: number };
	dependency?: Dependency;
};

export class BusinessRefusal {
	readonly body: RefusalBody;
	readonly status: (typeof STATUS)[keyof typeof STATUS];
	constructor(body: RefusalBody) {
		this.body = body;
		this.status = STATUS[body.error];
	}
}

export const invalid = (detail: NonNullable<RefusalBody["detail"]>) =>
	new BusinessRefusal({ error: "QUERY_INVALID", detail });

// The old reader's SQLSTATE and driver codes for a read it could not run.
const UNPROVISIONED = new Map<string, Dependency>([
	["42501", "read_access"],
	["42P01", "read_source"],
	["42703", "read_source"],
	["3F000", "read_source"],
	["3D000", "read_source"],
	["28000", "read_credential"],
	["28P01", "read_credential"],
]);
const UNAVAILABLE = new Set([
	"ECONNRESET",
	"ECONNREFUSED",
	"ETIMEDOUT",
	"ENOTFOUND",
	"08000",
	"57P01",
]);

export function refusalOf(error: unknown) {
	if (error instanceof BusinessRefusal) return error;
	const code =
		typeof error === "object" && error !== null && "code" in error
			? String(error.code)
			: "";
	const dependency = UNPROVISIONED.get(code);
	if (dependency)
		return new BusinessRefusal({
			error: "DEPENDENCY_NOT_PROVISIONED",
			dependency,
		});
	if (UNAVAILABLE.has(code))
		return new BusinessRefusal({ error: "DEPENDENCY_UNAVAILABLE" });
	console.warn("read failed:", failureKind(error));
	return new BusinessRefusal({ error: "INTERNAL_ERROR" });
}

const DATASETS = {
	clients: {
		source: "client",
		source_ref: "client+party+client_status+client_type",
		note: "Status and ETL are what someone entered on this record. They are shown as entered, and they are not proof that an agreement was signed or that anyone was put on the work.",
	},
	vendors: {
		source: "vendor",
		source_ref: "vendor+party+vendor_category+vendor_stage+vendor_disposition",
		note: "Stage, disposition and relationship level are what someone entered on this record. They are shown as entered, and they are not proof of a commitment either way.",
	},
};
const FRESH_FOR_MS = 60_000;
const NOT_IN_THIS_READ = [
	"assignments",
	"negotiations",
	"deals",
	"email",
	"documents",
	"history",
];

type Column = RawBuilder<unknown>;
type ActiveDeal = DirectoryIdentity;

const oldActiveDeals = sql<ActiveDeal[]>`coalesce((
	select jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name) order by d.name, d.id)
	from deal d where d.client_id = c.id and d.outcome is null
		and d.closed_on is null and d.invoiced_on is null
		and d.phase not in ('closed', 'invoiced', 'dead')
), '[]'::jsonb)`;

const openDealsByClient = (
	db: Transaction<NextDB>,
	deals = selectOpenClientDeals(db),
) =>
	db
		.selectFrom(deals.as("open_deal"))
		.groupBy("client_id")
		.select([
			"client_id",
			sql<
				ActiveDeal[]
			>`jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name, id)`.as(
				"deals",
			),
		]);

const openDealsForClient = (db: Transaction<NextDB>) => {
	const dealIds = db
		.selectFrom("deal_party")
		.select("deal_id")
		.where("role", "=", "client")
		.whereRef("party_id", "=", sql.ref("client.party_id"));
	// Restrict deal IDs before lateral phase lookups can visit unrelated deals.
	return openDealsByClient(
		db,
		selectOpenClientDeals(db)
			.where(sql<boolean>`state.deal_id = any(array(${dealIds}))`)
			.whereRef("c.party_id", "=", sql.ref("client.party_id")),
	);
};

const clientLastDealAt = (db: Transaction<NextDB>) =>
	sql<string | null>`(select max(closed_on) from ${selectDealClosedOn(db)
		.where("c.party_id", "=", sql.ref<string>("client.party_id"))
		.as("deals")})`;

// A list read names its clients through a CTE the main database type cannot see.
type ClientIds = RawBuilder<string>;
const idsOf = (cte: "candidates" | "matching" | "page") =>
	sql<string>`(select id from ${sql.table(cte)})`;

const lastDealsOf = (db: Transaction<NextDB>, clientIds: ClientIds) =>
	db
		.selectFrom(
			selectDealClosedOn(db).where("c.party_id", "in", clientIds).as("deals"),
		)
		.groupBy("client_id")
		.select([
			"client_id",
			sql<string | null>`max(closed_on)`.as("last_deal_at"),
		]);

const nextActiveDeals = sql<
	ActiveDeal[]
>`coalesce(open_deals.deals, '[]'::jsonb)`;

const lastDealAt = sql<
	string | null
>`(select max(d.closed_on) from deal d where d.client_id = c.id)`;
const ORDER = {
	name: sql`lower(p.name) asc, c.id asc`,
	recent: sql`c.updated_at desc, c.id asc`,
	vertical: sql`lower(c.vertical) asc nulls last, lower(p.name), c.id`,
	deal_type: sql`lower(c.deal_type_label) asc nulls last, lower(p.name), c.id`,
	last_deal_desc: sql`${lastDealAt} desc nulls last, lower(p.name), c.id`,
	last_deal_asc: sql`${lastDealAt} asc nulls last, lower(p.name), c.id`,
	status: sql`cs.sort, lower(p.name), c.id`,
	owner: sql`lower(c.owner_label) nulls last, lower(p.name), c.id`,
	territory: sql`lower(p.city) nulls last, lower(p.name), c.id`,
};

const nextClientDataset = {
	...DATASETS.clients,
	source_ref: "client+party+deal+deal_party+deal_phase_change+client_type",
	note: "Status reflects the client's deals and their recorded relationship status.",
};

const source = (
	dataset: (typeof DATASETS)[Dataset],
	{ observedAt, correlationId }: Stamp,
): DirectorySource => ({
	source: dataset.source,
	source_ref: dataset.source_ref,
	observed_at: observedAt.toISOString(),
	valid_until: new Date(observedAt.valueOf() + FRESH_FOR_MS).toISOString(),
	freshness: "fresh",
	correlation_id: correlationId,
	safe_explanation:
		"Fresh because this is a no-store request-time canonical database read of live business records; valid for 60 seconds.",
});

// The old list envelope, with the rows, facets and partial signal in between.
export function listAnswer<
	Body extends Pick<DirectoryList, "rows" | "facets" | "partial">,
>(
	viewer: string,
	query: DirectoryQuery<Dataset, string>,
	total: number,
	body: Body,
	stamp: Stamp,
	dataset = DATASETS[query.dataset],
	page_size: number = PAGE_SIZE,
) {
	const page_count = Math.max(1, Math.ceil(total / page_size));
	return {
		viewer,
		dataset: query.dataset,
		query,
		total,
		page: query.page,
		page_size,
		page_count,
		out_of_range: query.page > page_count,
		...body,
		recorded_field_note: dataset.note,
		source: source(dataset, stamp),
	} satisfies DirectoryList;
}

// The old single-record envelope.
export const recordAnswer = <Row extends DirectoryRecord["record"]>(
	dataset: Dataset,
	viewer: string,
	record: Row,
	partial: DirectoryPartial,
	stamp: Stamp,
	metadata = DATASETS[dataset],
): DirectoryRecord<Row> => ({
	viewer,
	dataset,
	record,
	partial,
	not_in_this_read: NOT_IN_THIS_READ,
	recorded_field_note: metadata.note,
	source: source(metadata, stamp),
});

const PIPELINE = { active: true, other: false, unknown: null } as const;

const liveClients = (db: Kysely<DB>) =>
	db
		.selectFrom("client as c")
		.innerJoin("party as p", "p.id", "c.party_id")
		.leftJoin("client_status as cs", "cs.slug", "c.status")
		.leftJoin("client_type as ct", "ct.slug", "c.client_type")
		.where("c.merged_into", "is", null)
		.where("p.merged_into", "is", null)
		.where("p.deleted_at", "is", null);
export const partnerId = (db: Kysely<DB>, slug: string) =>
	db.selectFrom("actor").select("id").where("slug", "=", slug);

// Null, not false, when the record has an owner and the viewer has no actor row.
export const ownedByViewer = (owner: Column, viewerId: string | null) =>
	sql<boolean | null>`(${owner} is not null and ${owner} = ${viewerId}::uuid)`;

// The searcher's %, _ and \ match themselves.
const directoryTerm = (q: string) => `%${q.replace(/([\\%_])/g, "\\$1")}%`;

export function searched(q: string, ref: Column) {
	const term = directoryTerm(q);
	return sql<boolean>`(p.name ilike ${term} escape '\\' or ${ref} ilike ${term} escape '\\' or p.ref ilike ${term} escape '\\')`;
}

// The legacy shape, for a caller that names no contract.
const shaped = <Row extends { last_deal_at: unknown; deal_type: unknown }>(
	row: Row,
	contract: Contract | null | undefined,
) => {
	if (contract) return row;
	const { last_deal_at: _, deal_type: __, ...legacy } = row;
	return legacy;
};

export const viewerIdOf = async (db: Kysely<DB>, viewer: string) =>
	(await partnerId(db, viewer).executeTakeFirst())?.id ?? null;

function matchingClients(db: Kysely<DB>, query: ClientQuery, viewer: string) {
	const { q, owner, status, type, pipeline } = query;
	let clients = liveClients(db);
	if (query.scope === "mine")
		clients = clients.where("c.owner_id", "=", partnerId(db, viewer));
	if (owner !== "all")
		clients = clients.where("c.owner_id", "=", partnerId(db, owner));
	if (q !== null) clients = clients.where(searched(q, sql.ref("c.roster_ref")));
	if (status !== null) clients = clients.where("c.status", "=", status);
	if (type !== null) clients = clients.where("c.client_type", "=", type);
	if (pipeline !== "any")
		clients = clients.where("cs.is_active_pipeline", "is", PIPELINE[pipeline]);
	return clients;
}

export async function readClientList(
	db: Kysely<DB>,
	viewer: string,
	query: ClientQuery,
	stamp: Stamp,
) {
	const ownerId = await viewerIdOf(db, viewer);
	const matching = matchingClients(db, query, viewer);
	const { total } = await matching
		.select(sql<number>`count(*)::int`.as("total"))
		.executeTakeFirstOrThrow();
	const rows = await matching
		.select((eb) => [
			"c.id",
			"c.roster_ref as ref",
			"p.name",
			"p.kind as party_kind",
			"p.city",
			"p.state",
			"c.status as recorded_status",
			"cs.label as recorded_status_label",
			"cs.is_active_pipeline as recorded_status_active_pipeline",
			"c.etl_status as recorded_etl_status",
			"c.client_type as recorded_client_type",
			"ct.label as recorded_client_type_label",
			"c.vertical",
			lastDealAt.as("last_deal_at"),
			"c.deal_type_label as deal_type",
			"c.owner_label",
			ownedByViewer(sql.ref("c.owner_id"), ownerId).as("owned_by_viewer"),
			asText(eb.ref("c.updated_at")).as("updated_at"),
		])
		.$if(query.contract === DIRECTORY_CONTRACTS[1], (q) =>
			q.select(oldActiveDeals.as("active_deals")),
		)
		.orderBy(ORDER[query.sort])
		.limit(PAGE_SIZE)
		.offset((query.page - 1) * PAGE_SIZE)
		.execute();
	const statuses = await db
		.selectFrom("client_status")
		.select(["slug", "label", "is_active_pipeline"])
		.orderBy("sort")
		.orderBy("slug")
		.execute();
	const types = await db
		.selectFrom("client_type")
		.select(["slug", "label"])
		.orderBy("label")
		.orderBy("slug")
		.execute();
	if (query.scope === "mine" && ownerId === null)
		throw new BusinessRefusal({ error: "VIEWER_OWNER_UNKNOWN" });
	return listAnswer(
		viewer,
		query,
		total,
		{
			rows: rows.map(
				(row) => shaped(row, query.contract) satisfies ClientDirectoryRow,
			),
			facets: { statuses, types },
			// The status and type foreign keys always find a label, so the old
			// signal for an unlabelled code is always null.
			partial: null,
		},
		stamp,
	);
}

export async function readClient(
	db: Kysely<DB>,
	viewer: string,
	id: string,
	contract: Contract | null,
	stamp: Stamp,
) {
	const ownerId = await viewerIdOf(db, viewer);
	const record = await liveClients(db)
		.where("c.id", "=", id)
		.select((eb) => [
			"c.id",
			"c.roster_ref as ref",
			"p.name",
			"p.kind as party_kind",
			"p.city",
			"p.state",
			"p.county",
			"p.title",
			"p.specialty",
			"p.npi",
			"p.phone",
			"p.cell",
			"p.email",
			"p.contact_state",
			"p.contact_state_reason",
			"p.contact_state_until",
			"p.contact_state_cadence",
			"c.status as recorded_status",
			"cs.label as recorded_status_label",
			"cs.is_active_pipeline as recorded_status_active_pipeline",
			"cs.note as recorded_status_note",
			"c.etl_status as recorded_etl_status",
			"c.client_type as recorded_client_type",
			"ct.label as recorded_client_type_label",
			"c.vertical",
			lastDealAt.as("last_deal_at"),
			"c.deal_type_label as deal_type",
			"c.subtype",
			"c.acquisition_source",
			"c.acquisition_detail",
			"c.contact_label",
			"c.deal_type_label",
			"c.specialty_type_label",
			"c.possible_duplicate_label",
			"c.notes",
			"c.owner_label",
			ownedByViewer(sql.ref("c.owner_id"), ownerId).as("owned_by_viewer"),
			"c.version as record_version",
			asText(eb.ref("c.created_at")).as("created_at"),
			asText(eb.ref("c.updated_at")).as("updated_at"),
		])
		.$if(contract === DIRECTORY_CONTRACTS[1], (q) =>
			q.select(oldActiveDeals.as("active_deals")),
		)
		.executeTakeFirst();
	if (!record) throw new BusinessRefusal({ error: "RECORD_NOT_FOUND" });
	return recordAnswer(
		"clients",
		viewer,
		shaped(record, contract) satisfies ClientDirectoryRecord,
		null,
		stamp,
	);
}

const nextStatuses = [
	{ slug: "roster", label: "Roster", is_active_pipeline: false },
	{ slug: "cold", label: "Cold", is_active_pipeline: false },
	{ slug: "engaged", label: "Engaged", is_active_pipeline: true },
	{ slug: "active_deal", label: "Active deal", is_active_pipeline: true },
	{ slug: "paused", label: "Paused", is_active_pipeline: false },
	{ slug: "past_client", label: "Past client", is_active_pipeline: false },
];

const activeStatuses = nextStatuses
	.filter((status) => status.is_active_pipeline)
	.map((status) => status.slug);
const pipelineOf = (status: Column) =>
	sql<boolean>`${status} in (${sql.join(activeStatuses)})`;
const nextPipeline = pipelineOf(sql.ref("cs.status"));
const nextClientType = sql<
	string | null
>`coalesce(account.role, client.client_type)`;
const clientRefFor = (partyId: Column) => sql<string>`coalesce((
	select min(value) from outside_id where party_id = ${partyId}
		and source = 'old_system_ref' and value like 'C-%' having count(*) = 1
), ${partyId}::text)`;
const clientRef = clientRefFor(sql.ref("client.party_id"));

// The same unique old-system ref as clientRefFor, for many clients in one pass.
const clientRefsOf = (db: Transaction<NextDB>, clientIds: ClientIds) =>
	db
		.selectFrom("outside_id")
		.select(["party_id", sql<string>`min(value)`.as("ref")])
		.where("source", "=", "old_system_ref")
		.where("value", "like", "C-%")
		.where("party_id", "in", clientIds)
		.groupBy("party_id")
		.having(sql<boolean>`count(*) = 1`);

const specialtiesOf = (db: Transaction<NextDB>, clientIds: ClientIds) =>
	db
		.selectFrom("party_specialty as ps")
		.innerJoin("specialty as s", "s.slug", "ps.specialty")
		.select([
			"ps.person_id",
			sql<string>`string_agg(s.label, ', ' order by s.label)`.as("specialty"),
		])
		.where("ps.person_id", "in", clientIds)
		.groupBy("ps.person_id");

// Null, not false, when the record has an owner and the viewer has no app_user row.
const nextOwnedByViewer = (owner: Column, viewer: string) =>
	sql<
		boolean | null
	>`(${owner} is not null and ${owner} = (select id from app_user where slug = ${viewer}))`;

const listOrder = {
	name: sql`lower(m.name), m.id`,
	recent: sql`m.changed_at desc, m.id`,
	vertical: sql`lower(m.vertical) nulls last, lower(m.name), m.id`,
	deal_type: sql`lower(m.name), m.id`,
	last_deal_desc: sql`last_deal_at desc nulls last, lower(m.name), m.id`,
	last_deal_asc: sql`last_deal_at asc nulls last, lower(m.name), m.id`,
	// The tile chips' order: Open deal, Past client, then the rest.
	status: sql`array_position(array['active_deal', 'past_client', 'engaged', 'roster', 'cold', 'paused'], m.status), lower(m.name), m.id`,
	owner: sql`lower(m.owner_label) nulls last, lower(m.name), m.id`,
	territory: sql`lower(m.city) nulls last, lower(m.name), m.id`,
};

const clientStatusOf = (
	hasClosedDeal: Column,
	manualStatus: Column,
) => sql<string>`case
		when open_deals.client_id is not null then 'active_deal'
		when ${hasClosedDeal} then 'past_client'
		else ${manualStatus}
	end`;

const closedDealClients = (db: Transaction<NextDB>) =>
	db
		.selectFrom("deal_party as dp")
		.innerJoin("deal_phase_change as pc", "pc.deal_id", "dp.deal_id")
		.where("dp.role", "=", "client")
		.where("pc.phase", "=", "closed");

const nextClientStatus = (db: Transaction<NextDB>) =>
	clientStatusOf(
		sql`exists (${closedDealClients(db).whereRef(
			"dp.party_id",
			"=",
			sql.ref("client.party_id"),
		)})`,
		sql.ref("client.status"),
	);

const nextClientBase = (db: Transaction<NextDB>) =>
	db
		.selectFrom("client")
		.innerJoin("party as p", "p.id", "client.party_id")
		.innerJoin("party_role as client_role", (join) =>
			join
				.onRef("client_role.party_id", "=", "client.party_id")
				.on("client_role.role", "=", "client"),
		)
		.leftJoin("client_type as ct", "ct.slug", "client.client_type")
		.leftJoin("party_role as account", (join) =>
			join
				.onRef("account.party_id", "=", "client.party_id")
				.on("account.role", "=", "national_account"),
		)
		.leftJoin("role as account_type", "account_type.slug", "account.role")
		.leftJoin("client_vertical as v", "v.party_id", "client.party_id")
		.leftJoin("practice_type as pt", "pt.label", "v.vertical")
		.leftJoin("party as owner", "owner.id", "client.owner_user_id");

const nextClients = (
	db: Transaction<NextDB>,
	openDeals = openDealsByClient(db),
) =>
	nextClientBase(db)
		.leftJoinLateral(openDeals.as("open_deals"), (join) =>
			join.onRef("open_deals.client_id", "=", "client.party_id"),
		)
		.innerJoinLateral(
			db.selectNoFrom(nextClientStatus(db).as("status")).as("cs"),
			(join) => join.onTrue(),
		);

type NextClients = ReturnType<typeof nextClients>;
type NextClientBase = ReturnType<typeof nextClientBase>;
const practiceTypeTile = sql<
	string | null
>`case when pt.healthcare is false then 'Other' else pt.label end`;

const nextClientRows = (
	db: Transaction<NextDB>,
	clients: NextClients,
	viewer: string,
) =>
	clients.select((eb) => [
		"client.party_id as id",
		clientRef.as("ref"),
		"p.name",
		sql<string>`case p.kind when 'company' then 'org' else p.kind end`.as(
			"party_kind",
		),
		"p.city",
		sql<null>`null`.as("state"),
		"cs.status as recorded_status",
		sql<string>`upper(left(cs.status, 1)) || replace(substr(cs.status, 2), '_', ' ')`.as(
			"recorded_status_label",
		),
		nextPipeline.as("recorded_status_active_pipeline"),
		sql<null>`null`.as("recorded_etl_status"),
		nextClientType.as("recorded_client_type"),
		eb.fn
			.coalesce("account_type.label", "ct.label")
			.as("recorded_client_type_label"),
		"v.vertical",
		eb("client.party_id", "in", nationalAccountParties(db))
			.$castTo<boolean>()
			.as("is_national_account"),
		clientLastDealAt(db).as("last_deal_at"),
		sql<null>`null`.as("deal_type"),
		"owner.name as owner_label",
		nextOwnedByViewer(sql.ref("client.owner_user_id"), viewer).as(
			"owned_by_viewer",
		),
		asText(eb.ref("client.changed_at")).as("updated_at"),
	]);

const nextPartnerId = (db: Transaction<NextDB>, slug: string) =>
	db.selectFrom("app_user").select("id").where("slug", "=", slug);

const chicagoToday = sql`(now() at time zone 'America/Chicago')::date`;

const currentAccountLocations = (db: Transaction<NextDB>) =>
	db
		.selectFrom("client_brand as b")
		.innerJoin("national_account as na", "na.party_id", "b.brand_id")
		.select(["b.location_id", "b.brand_id"])
		.where(
			sql<boolean>`daterange(b.started_on, b.ended_on) @> ${chicagoToday}`,
		);

const nationalAccountParties = (db: Transaction<NextDB>) =>
	db
		.selectFrom("party_role")
		.select("party_id")
		.where("role", "=", "national_account")
		.union(
			currentAccountLocations(db)
				.clearSelect()
				.select("b.location_id as party_id"),
		);

// Checked in order, so a pediatric dentist is dental and functional medicine is wellness.
const TILE_GROUPS: [ClientTileGroup, RegExp][] = [
	["chiropractic", /\bchiro/],
	["dental", /\bdent|orthodont|endodont|periodont|prosthodont|oral surgery/],
	["veterinary", /\bvet/],
	["optometry", /\boptometr|\boptical/],
	[
		"wellness",
		/wellness|med ?spa|aesthetic|longevity|functional|iv therapy|fitness/,
	],
	[
		"medical",
		/medic|health|clinic|physician|dermatolog|primary care|therapy|wound|urgent care|cardiolog|orthop|podiatr|\bent\b|pediatric|ob\/?gyn|ophthalmolog|nephrolog/,
	],
];

export function clientTileGroupOf(
	isNationalAccount: boolean,
	vertical: string | null,
	specialty: string | null,
): ClientTileGroup | null {
	if (isNationalAccount) return "national";
	const practice = (vertical?.trim() || specialty?.trim() || "").toLowerCase();
	return TILE_GROUPS.find(([, pattern]) => pattern.test(practice))?.[0] ?? null;
}

const withTileGroup = <
	Row extends { is_national_account: boolean; vertical: string | null },
>(
	row: Row,
	specialty: string | null,
) => ({
	...row,
	client_tile_group: clientTileGroupOf(
		row.is_national_account,
		row.vertical,
		specialty,
	),
});

type ClientFilters = Pick<
	ClientQuery,
	"scope" | "q" | "owner" | "status" | "type" | "pipeline" | "practice_type"
>;

function filterClientBase<Q extends NextClientBase | NextClients>(
	db: Transaction<NextDB>,
	query: ClientFilters & Pick<ClientQuery, "national_account">,
	viewer: string,
	base: Q,
): Q {
	const { q, owner, type, practice_type, national_account } = query;
	let clients = base as NextClientBase;
	if (query.scope === "mine")
		clients = clients.where(
			"client.owner_user_id",
			"=",
			nextPartnerId(db, viewer),
		);
	if (owner !== "all")
		clients = clients.where(
			"client.owner_user_id",
			"=",
			nextPartnerId(db, owner),
		);
	if (q !== null) {
		const term = directoryTerm(q);
		clients = clients.where((eb) =>
			eb.or([eb("p.name", "ilike", term), eb(clientRef, "ilike", term)]),
		);
	}
	if (type !== null) clients = clients.where(nextClientType, "=", type);
	if (practice_type === "") clients = clients.where("pt.label", "is", null);
	else if (practice_type !== undefined)
		clients = clients.where(
			sql`lower(${practiceTypeTile})`,
			"=",
			practice_type.toLowerCase(),
		);
	if (national_account !== undefined)
		clients = clients.where(({ exists }) =>
			exists(
				currentAccountLocations(db)
					.whereRef("b.location_id", "=", sql.ref("client.party_id"))
					.$if(national_account !== "any", (q) =>
						q.where("b.brand_id", "=", national_account),
					),
			),
		);
	return clients as Q;
}

function matchingNextClients(
	db: Transaction<NextDB>,
	query: ClientFilters & Pick<ClientQuery, "national_account">,
	viewer: string,
	clients = nextClients(db),
) {
	let filtered = filterClientBase(db, query, viewer, clients);
	const { status, pipeline } = query;
	if (status === NO_DEAL_YET)
		filtered = filtered.where("cs.status", "not in", [
			"active_deal",
			"past_client",
		]);
	else if (status !== null) filtered = filtered.where("cs.status", "=", status);
	if (pipeline !== "any")
		filtered = filtered.where(nextPipeline, "is", PIPELINE[pipeline]);
	return filtered;
}

// The three small counts under a tile; the rest of a tile's clients have no deal yet.
const mixOf = (status: Column) => [
	sql<number>`count(*)::int`.as("total"),
	sql<number>`(count(*) filter (where ${status} = 'active_deal'))::int`.as(
		"open_deal",
	),
	sql<number>`(count(*) filter (where ${status} = 'past_client'))::int`.as(
		"past_client",
	),
];
const mix = mixOf(sql.ref("cs.status"));
type Mix = { total: number; open_deal: number; past_client: number };
const NONE: Mix = { total: 0, open_deal: 0, past_client: 0 };
const tile = ({ total, open_deal, past_client }: Mix) => ({
	total,
	open_deal,
	past_client,
	no_deal_yet: total - open_deal - past_client,
});

function buildTiles(
	types: (Mix & { practice_type: string | null })[],
	accounts: (Mix & { accounts: number }) | null,
) {
	const accountMix = accounts ?? { accounts: 0, ...NONE };
	const all = types.reduce(
		(sum, row) => ({
			total: sum.total + row.total,
			open_deal: sum.open_deal + row.open_deal,
			past_client: sum.past_client + row.past_client,
		}),
		NONE,
	);
	return {
		all: tile(all),
		national_accounts: { accounts: accountMix.accounts, ...tile(accountMix) },
		practice_types: types.flatMap(({ practice_type, ...counts }) =>
			practice_type === null ? [] : [{ practice_type, ...tile(counts) }],
		),
		not_set: tile(types.find((row) => row.practice_type === null) ?? NONE),
	};
}

const listedPracticeType = (db: Transaction<NextDB>, label: string) =>
	db
		.selectFrom("practice_type")
		.select("slug")
		.where(sql`lower(label)`, "=", label.toLowerCase());
const unlistedPracticeType = () =>
	new Refusal(400, "invalid_field_value", { fields: ["practice_type"] });

export async function readNextAccountCounts(
	db: Transaction<NextDB>,
	viewer: string,
	filters: ClientFilters,
	viewerId: string | undefined,
) {
	if (filters.scope === "mine" && viewerId === undefined)
		throw new BusinessRefusal({ error: "VIEWER_OWNER_UNKNOWN" });

	const counts = matchingNextClients(
		db,
		filters,
		viewer,
		nextClients(db, openDealsForClient(db)),
	)
		.innerJoin(
			currentAccountLocations(db).as("a"),
			"a.location_id",
			"client.party_id",
		)
		.select(["a.brand_id", ...mix])
		.groupBy("a.brand_id");
	const accounts = db
		.selectFrom("national_account as na")
		.innerJoin("party as p", "p.id", "na.party_id")
		.leftJoin("national_account_owner as o", (join) =>
			join
				.onRef("o.account_id", "=", "na.party_id")
				.on(
					sql<boolean>`daterange(o.started_on, o.ended_on) @> ${chicagoToday}`,
				),
		)
		.leftJoin("app_user as u", "u.id", "o.owner_id")
		.leftJoin(counts.as("counts"), "counts.brand_id", "na.party_id")
		.select((eb) => [
			"na.party_id as account_client_id",
			"p.name as account_name",
			"u.slug as account_owner",
			eb.fn.coalesce("counts.total", eb.lit(0)).as("total"),
			eb.fn.coalesce("counts.open_deal", eb.lit(0)).as("open_deal"),
			eb.fn.coalesce("counts.past_client", eb.lit(0)).as("past_client"),
		])
		.orderBy("p.name")
		.orderBy("na.party_id");
	const label = filters.practice_type;
	const result = await db
		.selectNoFrom((eb) => [
			jsonArrayFrom(accounts).as("accounts"),
			(label ? eb.exists(listedPracticeType(db, label)) : eb.lit(true)).as(
				"practice_type_valid",
			),
		])
		.executeTakeFirstOrThrow();
	if (!result.practice_type_valid) return unlistedPracticeType();
	return {
		accounts: result.accounts.map(
			({ total, open_deal, past_client, ...account }) => ({
				...account,
				counts: {
					accounts: Number(total > 0),
					...tile({ total, open_deal, past_client }),
				},
			}),
		),
	};
}

export async function readPracticeTypes(db: Transaction<NextDB>) {
	const [practice_types, practice_stages] = await Promise.all([
		db
			.selectFrom("practice_type")
			.select(["slug", "label", "healthcare"])
			.orderBy("label")
			.execute(),
		db
			.selectFrom("practice_stage")
			.select(["slug", "label"])
			.orderBy("label")
			.execute(),
	]);
	return { practice_types, practice_stages };
}

export async function readNextClientList(
	db: Transaction<NextDB>,
	viewer: string,
	query: ClientQuery,
	stamp: Stamp,
) {
	const needsLastDeal =
		query.sort === "last_deal_desc" ||
		query.sort === "last_deal_asc" ||
		Boolean(query.contract);
	const needsActiveDeals = query.contract === DIRECTORY_CONTRACTS[1];
	const label = query.practice_type;

	const withMatching = db
		.with("candidates", () =>
			filterClientBase(db, query, viewer, nextClientBase(db)).select((eb) => [
				"client.party_id as id",
				"client.status as manual_status",
				"client.owner_user_id",
				"client.changed_at",
				"p.name",
				"p.kind",
				"p.city",
				nextClientType.as("recorded_client_type"),
				eb.fn
					.coalesce("account_type.label", "ct.label")
					.as("recorded_client_type_label"),
				"v.vertical",
				practiceTypeTile.as("practice_type_tile"),
				"owner.name as owner_label",
			]),
		)
		.with("open_deals", () =>
			openDealsByClient(
				db,
				selectOpenClientDeals(db).where(
					sql<boolean>`d.id = any(array(
						select dp.deal_id from deal_party dp
						join candidates cand on cand.id = dp.party_id
						where dp.role = 'client'
					))`,
				),
			),
		)
		.with("closed_clients", () =>
			closedDealClients(db)
				.where("dp.party_id", "in", idsOf("candidates"))
				.select("dp.party_id")
				.distinct(),
		)
		.with("matching", (qb) => {
			let rows = qb
				.selectFrom("candidates as client")
				.leftJoin("open_deals", "open_deals.client_id", "client.id")
				.leftJoin("closed_clients", "closed_clients.party_id", "client.id")
				.innerJoinLateral(
					db
						.selectNoFrom(
							clientStatusOf(
								sql`closed_clients.party_id is not null`,
								sql.ref("client.manual_status"),
							).as("status"),
						)
						.as("cs"),
					(join) => join.onTrue(),
				)
				.select([
					"client.id",
					"client.owner_user_id",
					"client.changed_at",
					"client.name",
					"client.kind",
					"client.city",
					"client.recorded_client_type",
					"client.recorded_client_type_label",
					"client.vertical",
					"client.practice_type_tile",
					"client.owner_label",
					"cs.status",
					nextActiveDeals.as("active_deals"),
				]);
			if (query.status === NO_DEAL_YET)
				rows = rows.where("cs.status", "not in", [
					"active_deal",
					"past_client",
				]);
			else if (query.status !== null)
				rows = rows.where("cs.status", "=", query.status);
			if (query.pipeline !== "any")
				rows = rows.where(nextPipeline, "is", PIPELINE[query.pipeline]);
			return rows;
		})
		.with("page", (qb) =>
			qb
				.selectFrom("matching as m")
				.$if(needsLastDeal, (q) =>
					q.leftJoin(
						lastDealsOf(db, idsOf("matching")).as("last_deal"),
						"last_deal.client_id",
						"m.id",
					),
				)
				.selectAll("m")
				.select(
					(needsLastDeal
						? sql<string | null>`last_deal.last_deal_at`
						: sql<null>`null`
					).as("last_deal_at"),
				)
				.orderBy(listOrder[query.sort])
				.limit(PAGE_SIZE)
				.offset((query.page - 1) * PAGE_SIZE),
		);

	const clientTypes = db
		.selectFrom("client_type")
		.select(["slug", "label"])
		.unionAll(
			db
				.selectFrom("role")
				.select(["slug", "label"])
				.where("slug", "=", "national_account"),
		)
		.orderBy("label")
		.orderBy("slug");

	const result = await withMatching
		.selectNoFrom((eb) => {
			const pageRows = eb
				.selectFrom("page as m")
				.leftJoin(
					clientRefsOf(db, idsOf("page")).as("old_ref"),
					"old_ref.party_id",
					"m.id",
				)
				.leftJoin(
					specialtiesOf(db, idsOf("page")).as("specialties"),
					"specialties.person_id",
					"m.id",
				)
				.select((rowEb) => [
					"m.id",
					rowEb.fn.coalesce("old_ref.ref", sql<string>`m.id::text`).as("ref"),
					"m.name",
					sql<string>`case m.kind when 'company' then 'org' else m.kind end`.as(
						"party_kind",
					),
					"m.city",
					sql<null>`null`.as("state"),
					"m.status as recorded_status",
					sql<string>`upper(left(m.status, 1)) || replace(substr(m.status, 2), '_', ' ')`.as(
						"recorded_status_label",
					),
					pipelineOf(sql.ref("m.status")).as("recorded_status_active_pipeline"),
					sql<null>`null`.as("recorded_etl_status"),
					"m.recorded_client_type",
					"m.recorded_client_type_label",
					"m.vertical",
					"specialties.specialty",
					rowEb("m.id", "in", nationalAccountParties(db))
						.$castTo<boolean>()
						.as("is_national_account"),
					"m.last_deal_at",
					sql<null>`null`.as("deal_type"),
					"m.owner_label",
					nextOwnedByViewer(sql.ref("m.owner_user_id"), viewer).as(
						"owned_by_viewer",
					),
					asText(rowEb.ref("m.changed_at")).as("updated_at"),
				])
				.$if(needsActiveDeals, (q) => q.select("m.active_deals"))
				.orderBy(listOrder[query.sort]);

			const tileTypes = eb
				.selectFrom("matching as m")
				.select([
					"m.practice_type_tile as practice_type",
					...mixOf(sql.ref("m.status")),
				])
				.groupBy("m.practice_type_tile")
				.orderBy(sql`(m.practice_type_tile = 'Other') asc nulls first`)
				.orderBy("total", "desc")
				.orderBy(sql`lower(m.practice_type_tile)`);

			const tileAccounts = eb
				.selectFrom("matching as m")
				.innerJoin(currentAccountLocations(db).as("a"), "a.location_id", "m.id")
				.select([
					sql<number>`count(distinct a.brand_id)::int`.as("accounts"),
					...mixOf(sql.ref("m.status")),
				]);

			return [
				(label ? eb.exists(listedPracticeType(db, label)) : eb.lit(true)).as(
					"practice_type_valid",
				),
				sql<string | null>`(select id from app_user where slug = ${viewer})`.as(
					"viewer_id",
				),
				sql<number>`(select count(*)::int from matching)`.as("total"),
				jsonArrayFrom(pageRows).as("rows"),
				jsonArrayFrom(clientTypes).as("types"),
				...(query.tiles
					? [
							jsonArrayFrom(tileTypes).as("tile_types"),
							jsonObjectFrom(tileAccounts).as("tile_accounts"),
						]
					: []),
			];
		})
		.executeTakeFirstOrThrow();

	if (!result.practice_type_valid) return unlistedPracticeType();
	if (query.scope === "mine" && result.viewer_id === null)
		throw new BusinessRefusal({ error: "VIEWER_OWNER_UNKNOWN" });
	return listAnswer(
		viewer,
		query,
		result.total,
		{
			rows: result.rows.map(
				({ specialty, ...row }) =>
					shaped(
						withTileGroup(row, specialty),
						query.contract,
					) satisfies ClientDirectoryRow,
			),
			facets: { statuses: nextStatuses, types: result.types },
			...("tile_types" in result &&
				"tile_accounts" in result && {
					tiles: buildTiles(result.tile_types, result.tile_accounts),
				}),
			partial: null,
		},
		stamp,
		nextClientDataset,
	);
}

export async function readNextClient(
	db: Transaction<NextDB>,
	viewer: string,
	id: string,
	contract: Contract | null,
	stamp: Stamp,
) {
	const requestedUuid = UUID.test(id) ? id : null;
	const alias = db
		.selectFrom("outside_id")
		.select("party_id")
		.where("source", "=", requestedUuid ? "old_system" : "old_system_ref")
		.where("value", "=", requestedUuid?.toLowerCase() ?? id);
	const record = await nextClientRows(
		db,
		nextClients(db, openDealsForClient(db)),
		viewer,
	)
		.where((eb) =>
			eb.or([
				eb("client.party_id", "=", requestedUuid),
				eb("client.party_id", "=", alias),
			]),
		)
		.$if(contract === DIRECTORY_CONTRACTS[1], (q) =>
			q.select(nextActiveDeals.as("active_deals")),
		)
		.orderBy(sql`client.party_id = ${requestedUuid}::uuid`, "desc")
		.leftJoin("active_do_not_contact as dnc", "dnc.party_id", "client.party_id")
		.select((eb) => [
			sql<null>`null`.as("county"),
			sql<
				string | null
			>`(select min(title) from party_company where person_id = p.id
				and (started_on is null or started_on <= current_date)
				and (ended_on is null or ended_on > current_date) having count(distinct title) = 1)`.as(
				"title",
			),
			sql<string | null>`(select string_agg(s.label, ', ' order by s.label)
				from party_specialty ps join specialty s on s.slug = ps.specialty where ps.person_id = p.id)`.as(
				"specialty",
			),
			"p.npi",
			sql<
				string | null
			>`(select concat(number, ' x' || extension) from party_phone where party_id = p.id and label = 'work'
				order by is_primary desc, created_at, id limit 1)`.as("phone"),
			sql<
				string | null
			>`(select concat(number, ' x' || extension) from party_phone where party_id = p.id and label = 'mobile'
				order by is_primary desc, created_at, id limit 1)`.as("cell"),
			sql<string | null>`(select address from party_email where party_id = p.id
				order by is_primary desc, created_at, id limit 1)`.as("email"),
			sql<
				string | null
			>`case when dnc.party_id is not null then 'do_not_contact' end`.as(
				"contact_state",
			),
			"dnc.reason as contact_state_reason",
			asText(eb.ref("dnc.until_date")).as("contact_state_until"),
			sql<null>`null`.as("contact_state_cadence"),
			sql<null>`null`.as("recorded_status_note"),
			"v.subtype",
			"pt.slug as practice_type",
			"client_role.practice_stage",
			"p.how_found as acquisition_source",
			"p.how_found_detail as acquisition_detail",
			sql<null>`null`.as("contact_label"),
			sql<null>`null`.as("deal_type_label"),
			sql<null>`null`.as("specialty_type_label"),
			sql<null>`null`.as("possible_duplicate_label"),
			sql<
				string | null
			>`(select string_agg(a.summary, E'\n\n' order by a.happened_at, a.id)
				from outside_id o join activity a on a.id = md5('old_system:client:' || o.value || ':notes')::uuid
				where o.source = 'old_system' and o.party_id = p.id)`.as("notes"),
			sql<null>`null`.as("record_version"),
			asText(eb.ref("client.created_at")).as("created_at"),
		])
		.executeTakeFirst();
	if (!record) throw new BusinessRefusal({ error: "RECORD_NOT_FOUND" });
	const names = await readOldRecordNames(db, [record.notes]);
	return recordAnswer(
		"clients",
		viewer,
		shaped(
			{
				...withTileGroup(record, record.specialty),
				id: requestedUuid ?? record.id,
				party_id: record.id,
				notes: record.notes && nameOldRecords(record.notes, names),
				record_links: recordLinks(names),
			},
			contract,
		) satisfies ClientDirectoryRecord,
		null,
		stamp,
		nextClientDataset,
	);
}
