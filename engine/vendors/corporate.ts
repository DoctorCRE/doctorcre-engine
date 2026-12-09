import { Hono } from "hono";
import { type RawBuilder, sql, type Transaction } from "kysely";
import { answerNextRead, checkFields, Refusal, refuse } from "../answer.ts";
import type { JsonObject } from "../database.d.ts";
import {
	VENDOR_RELATIONSHIPS,
	type VendorRelationship,
	vendorRelationship,
} from "../leads/follow-up-reads.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { ACTING_USER } from "../next-save.ts";
import type { DatabaseEnv } from "../reader.ts";
import { fit, isUuid, optional } from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import { nextTerritory } from "./read.ts";

type VendorFilters = {
	q: string | null;
	category: string | null;
	vertical: string | null;
	geography: string | null;
	mvp: boolean;
};

type Category = { slug: string; label: string };
export type VendorSource = {
	ref: { kind: "vendor" | "corporate_vendor"; id: string };
	label: string;
	href: string;
};
type PromotedVendor = { party_id: string; name: string };
type CorporateVendor = {
	id: string;
	slug: string;
	name: string;
	mvp: boolean;
	tier: string | null;
	source: string | null;
	categories: Category[];
	raw_industries: string[];
	verticals: string[];
	geography: string[];
	relationship_manager: string | null;
	company_contacts: string | null;
	website: string | null;
	documents: string | null;
	profile: string | null;
	promoted_vendor: PromotedVendor | null;
};
type LocalVendor = {
	id: string;
	name: string;
	relationship: VendorRelationship;
	categories: Category[];
	verticals: string[];
	territory: string | null;
	email: string | null;
	phone: string | null;
};

const containing = (q: string | null) =>
	q === null ? null : `%${q.replace(/([\\%_])/g, "\\$1")}%`;

const categoriesOf = (
	table: "corporate_vendor_category" | "party_role",
	key: "corporate_vendor_id" | "party_id",
	id: ReturnType<typeof sql.ref>,
) => sql<
	Category[]
>`(select coalesce(jsonb_agg(jsonb_build_object('slug', r.slug, 'label', r.label)
	order by r.label, r.slug), '[]') from ${sql.table(table)} c
	join role r on r.slug = c.${sql.ref(table === "party_role" ? "role" : "category")}
	where c.${sql.ref(key)} = ${id} and r.category_of = 'vendor')`;

// A firm's own address or number comes before one of its current people's; a do-not-contact hold on the firm hides both.
const contactOf = (
	table: "party_email" | "party_phone",
	value: RawBuilder<string>,
) =>
	sql<string | null>`(select ${value}
		from (select p.id as party_id, 0 as rank
			union all
			select pc.person_id, 1 from party_company pc
				join party person on person.id = pc.person_id and btrim(person.name) <> ''
				where pc.company_id = p.id
				and (pc.started_on is null or pc.started_on <= current_date)
				and (pc.ended_on is null or pc.ended_on > current_date)
				and not exists (select from active_do_not_contact h where h.party_id = pc.person_id)) member
		join ${sql.table(table)} c on c.party_id = member.party_id
		where not exists (select from active_do_not_contact h where h.party_id = p.id)
		order by member.rank, c.is_primary desc, c.created_at, c.id
		limit 1)`;

// A nationwide firm serves every place.
function searchCorporateVendors(
	db: Transaction<DB>,
	{ q, category, vertical, geography, mvp }: VendorFilters,
	limit: number | null = null,
) {
	const term = containing(q);
	return sql<CorporateVendor>`
		select v.id, v.slug, v.name, v.mvp, v.tier, v.source,
			${categoriesOf("corporate_vendor_category", "corporate_vendor_id", sql.ref("v.id"))} as categories,
			v.raw_industries, v.verticals, v.geography, v.relationship_manager, v.company_contacts,
			v.website, v.documents, v.profile,
			case when p.id is not null then jsonb_build_object('party_id', p.id, 'name', p.name) end as promoted_vendor
		from corporate_vendor v left join party p on p.id = v.promoted_party_id
		where (${term}::text is null or v.name ilike ${term} or v.profile ilike ${term}
				or exists (select from unnest(v.raw_industries) i where i ilike ${term}))
			and (${category}::text is null or exists (select from corporate_vendor_category c
				where c.corporate_vendor_id = v.id and c.category = ${category}))
			and (${vertical}::text is null or exists (select from unnest(v.verticals) x where lower(x) = lower(${vertical})))
			and (${geography}::text is null or exists (select from unnest(v.geography) g
				where lower(g) in (lower(${geography}), 'nationwide')))
			and (not ${mvp} or v.mvp)
		order by v.mvp desc, lower(v.name), v.id
		limit ${limit}`
		.execute(db)
		.then(({ rows }) => rows);
}

function searchLocalVendors(
	db: Transaction<DB>,
	{ q, category, vertical, geography }: VendorFilters,
	limit: number,
) {
	const term = containing(q);
	const place = containing(geography);
	const relationship = vendorRelationship("pr");
	return sql<LocalVendor>`
		select p.id, p.name, ${relationship} as relationship,
			${categoriesOf("party_role", "party_id", sql.ref("p.id"))} as categories,
			array(select vv.vertical from vendor_vertical vv where vv.party_id = p.id order by vv.vertical) as verticals,
			${nextTerritory} as territory,
			${contactOf("party_email", sql`c.address`)} as email,
			${contactOf("party_phone", sql`c.number || coalesce(' x' || c.extension, '')`)} as phone
		from party_role pr join party p on p.id = pr.party_id
		where pr.role = 'vendor'
			and (${term}::text is null or p.name ilike ${term})
			and (${category}::text is null or exists (select from party_role cr
				join role r on r.slug = cr.role and r.category_of = 'vendor'
				where cr.party_id = p.id and cr.role = ${category}))
			and (${vertical}::text is null or exists (select from vendor_vertical vv
				where vv.party_id = p.id and lower(vv.vertical) = lower(${vertical})))
			and (${place}::text is null or ${nextTerritory} ilike ${place})
		order by array_position(array[${sql.join(VENDOR_RELATIONSHIPS.map((r) => sql`${r.word}`))}]::text[], ${relationship}),
			lower(p.name), p.id
		limit ${limit}`
		.execute(db)
		.then(({ rows }) => rows);
}

// The partners' own network always comes first; the corporate directory only suggests firms to meet (docs/decisions.md).
export async function findVendorsForDoc(
	db: Transaction<DB>,
	filters: VendorFilters,
) {
	const local = await searchLocalVendors(db, filters, 10);
	const corporate = await searchCorporateVendors(db, filters, 10);
	return [
		...local.map(({ id, name, ...facts }) => ({
			network: "local" as const,
			citation: {
				ref: { kind: "vendor", id },
				label: name,
				href: `/vendors?record=${id}`,
			} satisfies VendorSource,
			...facts,
		})),
		...corporate.map(({ id, name, source: _origin, ...facts }) => ({
			network: "corporate_directory" as const,
			citation: {
				ref: { kind: "corporate_vendor", id },
				label: `${name} (corporate directory)`,
				href: `/vendors?corporate=${id}`,
			} satisfies VendorSource,
			...facts,
		})),
	];
}

const FILTERS = ["q", "category", "vertical", "geography", "mvp"] as const;

export const corporateVendorReads = new Hono<DatabaseEnv>().get(
	"/vendors/corporate",
	async (c) => {
		const params = new URL(c.req.url).searchParams;
		const refused = checkFields(params, FILTERS, {
			vocabularies: { mvp: ["true", "false"] },
		});
		if (refused) return refuse(c, refused);
		const given = (field: string) => params.get(field)?.trim() || null;
		const filters: VendorFilters = {
			q: given("q"),
			category: given("category"),
			vertical: given("vertical"),
			geography: given("geography"),
			mvp: params.get("mvp") === "true",
		};
		return answerNextRead(c, "read-corporate-vendors", async (db) => {
			const rows = await searchCorporateVendors(db, filters);
			return { rows, total: rows.length };
		});
	},
);

type Promotion = { idempotency_key: string; id: string; party_id?: string };

// PostgreSQL answers UUIDs in lower case, so the request's are compared that way.
function parsePromotion(id: string, body: JsonObject) {
	const promotion = fit(
		{ ...body, id },
		{ idempotency_key: isUuid, id: isUuid, party_id: optional(isUuid) },
		["idempotency_key", "id"],
	);
	if (promotion instanceof Refusal) return promotion;
	const { party_id } = promotion;
	return {
		...promotion,
		id: promotion.id.toLowerCase(),
		...(party_id !== undefined && { party_id: party_id.toLowerCase() }),
	};
}

async function vendorParty(
	tx: Transaction<DB>,
	name: string,
	partyId?: string,
) {
	if (partyId === undefined) {
		const party = await tx
			.insertInto("party")
			.values({ kind: "company", name, changed_at: sql<string>`now()` })
			.returning("id")
			.executeTakeFirstOrThrow();
		return party.id;
	}
	const party = await tx
		.selectFrom("party")
		.select("id")
		.where("id", "=", partyId)
		.forUpdate()
		.executeTakeFirst();
	if (!party)
		throw new SaveRefusal(new Refusal(404, "not_found", { party_id: partyId }));
	return party.id;
}

// A partner's explicit choice makes the firm a local vendor, new or existing; the import never does.
async function promoteCorporateVendor(
	tx: Transaction<DB>,
	{ id, party_id }: Promotion,
) {
	const entry = await tx
		.selectFrom("corporate_vendor")
		.select(["id", "name", "promoted_party_id"])
		.where("id", "=", id)
		.forUpdate()
		.executeTakeFirst();
	if (!entry) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (entry.promoted_party_id !== null) {
		if (party_id !== undefined && party_id !== entry.promoted_party_id)
			throw new SaveRefusal(
				new Refusal(409, "already_promoted", {
					party_id: entry.promoted_party_id,
				}),
			);
		return { id, party_id: entry.promoted_party_id, existing: true };
	}
	const partyId = await vendorParty(tx, entry.name, party_id);
	// Prospective is the stored meaning of a firm worth knowing with no two-way contact yet.
	await tx
		.insertInto("party_role")
		.values({
			party_id: partyId,
			role: "vendor",
			relationship_level: 0,
			owner_user_id: ACTING_USER,
			changed_at: sql<string>`now()`,
		})
		.onConflict((conflict) =>
			conflict.columns(["party_id", "role"]).doNothing(),
		)
		.execute();
	await tx
		.insertInto("party_role")
		.columns(["party_id", "role", "changed_at"])
		.expression((eb) =>
			eb
				.selectFrom("corporate_vendor_category")
				.select([
					sql<string>`${partyId}::uuid`.as("party_id"),
					"category as role",
					sql<string>`now()`.as("changed_at"),
				])
				.where("corporate_vendor_id", "=", id),
		)
		.onConflict((conflict) =>
			conflict.columns(["party_id", "role"]).doNothing(),
		)
		.execute();
	await tx
		.updateTable("corporate_vendor")
		.set({ promoted_party_id: partyId })
		.where("id", "=", id)
		.execute();
	return { id, party_id: partyId, existing: false };
}

export const corporateVendorPromotion = new Hono<NextSaveEnv>().post(
	"/vendors/corporate/:id/promote",
	(c) =>
		answerNextSave(
			c,
			"promote-corporate-vendor",
			(body) => parsePromotion(c.req.param("id"), body),
			promoteCorporateVendor,
			(result) => (result.existing ? 200 : 201),
		),
);
