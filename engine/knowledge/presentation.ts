import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	type PresentationGuidanceReader,
	presentationGuidanceSchema,
} from "../../shared/presentation-guidance.ts";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";

export type PresentationGuidance = z.infer<typeof presentationGuidanceSchema>;
type GuidanceRef = Pick<PresentationGuidance, "itemId" | "version">;
type Status = "draft" | "proposed" | "approved" | "declined" | "retired";

const refs = { itemId: true, version: true } as const;
const [aliasSchema, copySchema] = presentationGuidanceSchema.options;
const aliasBodySchema = aliasSchema.omit(refs);
type Alias = z.infer<typeof aliasBodySchema>;

// An alias can only name a unit its field already accepts.
const fieldUnits: Record<Alias["field"], readonly Alias["unit"][]> = {
	buildingArea: ["sq_ft", "acre"],
	offeredArea: ["sq_ft", "acre"],
	leasedArea: ["sq_ft", "acre"],
	landArea: ["sq_ft", "acre"],
	salePrice: ["USD"],
	leaseRate: ["USD_per_sq_ft", "USD"],
	operatingExpenses: ["USD_per_sq_ft", "USD"],
	tenantAllowance: ["USD", "USD_per_sq_ft"],
	yearBuilt: ["year"],
	use: ["text"],
	parking: ["text"],
	availability: ["text"],
	parcelId: ["text"],
	ownerOfRecord: ["text"],
	assessedValue: ["USD"],
	marketValue: ["USD"],
	taxableValue: ["USD"],
	landUse: ["text"],
	zoning: ["text"],
};

export const fits = ({ field, unit }: Pick<Alias, "field" | "unit">) =>
	fieldUnits[field].includes(unit);

export const guidanceBodySchema = z.discriminatedUnion("kind", [
	aliasBodySchema.refine(fits, { path: ["unit"] }),
	copySchema.omit(refs),
]);
export type GuidanceBody = z.infer<typeof guidanceBodySchema>;

// Presentation guidance is Doc guidance whose notes hold exactly one typed body.
const kind = "doctrine";
const topic = "doc_behavior";
const sharedLocator = "Accepted presentation corrections";

const notesOf = (body: GuidanceBody) =>
	JSON.stringify(guidanceBodySchema.parse(body));

const bodyOf = (body: unknown) =>
	guidanceBodySchema.safeParse(body).data ?? null;
const typedNotes = sql`case when notes is json object then notes::jsonb end`;

function titleOf(body: GuidanceBody) {
	return body.kind === "heading_alias"
		? `Presentation heading alias: ${body.heading} (${body.provider})`.slice(
				0,
				300,
			)
		: `Presentation copy: ${body.text}`.slice(0, 300);
}

const guidanceTopic = sql`exists (
	select from knowledge_revision_topic t
	where (t.item_id, t.version, t.topic) = (r.item_id, r.version, ${topic})
)`;
const latestGuidance = sql`
	select r.item_id, i.private_to_user_id, r.version, r.status, r.notes, r.body
	from knowledge_item i
	cross join lateral (
		select item_id, version, status, notes, ${typedNotes} as body from knowledge_revision where item_id = i.id
		order by version desc limit 1
	) r
	where i.kind = ${kind} and ${guidanceTopic}`;

export type GuidanceReview = GuidanceRef & {
	status: Status;
	scope: "personal" | "shared";
	body: GuidanceBody;
};

export async function presentationGuidanceReviews(
	tx: Transaction<DB>,
): Promise<GuidanceReview[]> {
	const { rows } = await sql<{
		itemId: string;
		version: number;
		status: Status;
		personal: boolean;
		body: unknown;
	}>`
		select item_id as "itemId", version, status, private_to_user_id is not null as personal, body
		from (${latestGuidance}) latest
		order by item_id limit 200
	`.execute(tx);
	return rows.flatMap(({ body, personal, ...row }) => {
		const parsed = bodyOf(body);
		return parsed
			? [{ ...row, scope: personal ? "personal" : "shared", body: parsed }]
			: [];
	});
}

type Stage =
	| { body: GuidanceBody; scope: "shared" }
	| { body: GuidanceBody; scope: "personal"; dealId: string };

// Shared rules cite a fixed sanitized locator so no deal's evidence is shared.
export async function stagePresentationGuidance(
	tx: Transaction<DB>,
	stage: Stage,
) {
	const notes = notesOf(stage.body);
	const personal = stage.scope === "personal";
	await sql`select pg_advisory_xact_lock(hashtextextended(
		'presentation guidance ' || ${notes} || ${personal ? sql`knowledge_partner()::text` : ""}, 0))`.execute(
		tx,
	);
	const {
		rows: [existing],
	} = await sql<GuidanceRef>`
		select item_id as "itemId", version from (${latestGuidance}) latest
		where notes = ${notes} and status in ('draft', 'proposed', 'approved')
			and private_to_user_id is not distinct from ${personal ? sql`knowledge_partner()` : null}
		order by item_id limit 1
	`.execute(tx);
	if (existing) return { ...existing, staged: false };

	const {
		rows: [item],
	} = await sql<{ id: string }>`
		insert into knowledge_item (kind, private_to_user_id)
		values (${kind}, ${personal ? sql`knowledge_partner()` : null}) returning id
	`.execute(tx);
	if (!item) throw new Error("Presentation guidance item was not saved");
	const {
		rows: [revision],
	} = await sql<{ version: number }>`
		insert into knowledge_revision (item_id, title, notes)
		values (${item.id}::uuid, ${titleOf(stage.body)}, ${notes}) returning version
	`.execute(tx);
	if (!revision)
		throw new Error("Presentation guidance revision was not saved");
	const key = { itemId: item.id, version: revision.version };
	await sql`insert into knowledge_revision_topic (item_id, version, topic)
		values (${key.itemId}::uuid, ${key.version}, ${topic})`.execute(tx);
	await sql`insert into knowledge_source (item_id, version, locator, deal_id, observed_on)
		values (${key.itemId}::uuid, ${key.version}, ${personal ? null : sharedLocator},
			${stage.scope === "personal" ? stage.dealId : null}::uuid, knowledge_business_day())`.execute(
		tx,
	);
	await sql`select decide_knowledge_revision(${key.itemId}::uuid, ${key.version}, 'draft', 'proposed')`.execute(
		tx,
	);
	return { ...key, staged: true };
}

// Doc reads only approved, effective, unexpired guidance. Row security shows a
// personal rule only to the partner stamped on the transaction.
export async function readLivePresentationGuidance(
	tx: Transaction<DB>,
	{ dealId, partnerId, effectiveOn }: Parameters<PresentationGuidanceReader>[0],
): Promise<PresentationGuidance[]> {
	await sql`select set_config('engine.user_id', id::text, true)
		from app_user where id = ${partnerId}::uuid and is_account_partner`.execute(
		tx,
	);
	const { rows } = await sql<GuidanceRef & { body: unknown }>`
		select r.item_id as "itemId", r.version, ${typedNotes} as body
		from knowledge_item i
		cross join lateral live_knowledge_revision(i.id, ${effectiveOn}::date) r
		where i.kind = ${kind} and ${guidanceTopic}
			and r.last_checked_on + 365 > ${effectiveOn}::date
			and exists (select from deal where id = ${dealId}::uuid)
		order by r.item_id
	`.execute(tx);
	return rows.flatMap(({ body, ...ref }) => {
		const parsed = bodyOf(body);
		return parsed ? [{ ...parsed, ...ref }] : [];
	});
}

export function presentationGuidanceReader(
	database: string,
): PresentationGuidanceReader {
	return (scope) =>
		nextTransaction(database, "job", (tx) =>
			readLivePresentationGuidance(tx, scope),
		);
}
