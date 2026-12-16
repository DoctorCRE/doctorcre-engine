import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import type { DealRequirements } from "../../shared/deals.ts";
import { Refusal, refuse } from "../answer.ts";
import { isCalendarDate } from "../calendar-date.ts";
import type { JsonObject } from "../database.d.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { fit, isStoredText, optional, orNull } from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import { isUuid } from "../uuid.ts";

const badField = (field: string) =>
	new Refusal(400, "invalid_field_value", { fields: [field] });

const decimal =
	(min: number, max: number, places: number) =>
	(value: unknown): value is number =>
		typeof value === "number" &&
		value >= min &&
		value <= max &&
		Number(value.toFixed(places)) === value;

const area = orNull(decimal(0.1, 999_999_999.9, 1));
const rate = orNull(decimal(0, 99_999_999.99, 2));
const day = (value: unknown): value is string =>
	isCalendarDate(value) && value >= "0001-01-01" && value < "9999-01-01";

const fields = {
	min_sf: area,
	max_sf: area,
	space_type: orNull(isStoredText),
	market_id: orNull(isUuid),
	max_rate_sf_yr: rate,
	must_haves: orNull(isStoredText),
} satisfies Record<
	keyof Omit<DealRequirements, "name" | "target_move_in_on">,
	unknown
>;

function parse(body: JsonObject, deal: string) {
	const request = fit(
		body,
		{
			...fields,
			name: optional(isStoredText),
			target_move_in_on: optional(orNull(day)),
			idempotency_key: isUuid,
		},
		[
			"idempotency_key",
			"min_sf",
			"max_sf",
			"space_type",
			"market_id",
			"max_rate_sf_yr",
			"must_haves",
		],
	);
	if (request instanceof Refusal) return request;
	const { min_sf, max_sf } = request;
	if (min_sf !== null && max_sf !== null && max_sf < min_sf)
		return badField("max_sf");
	return { ...request, deal_id: deal };
}

const clientNeedFirst = sql`(n.vendor_id is not null)`;
const newestNeedFirst = sql`n.created_at desc, n.id desc`;
export const spaceNeedOrder = sql`${clientNeedFirst}, ${newestNeedFirst}`;
export const spaceNeedSizeOrder = sql`${clientNeedFirst}, (n.min_sf is null and n.max_sf is null), ${newestNeedFirst}`;

async function saveRequirements(
	tx: Transaction<DB>,
	{
		deal_id,
		target_move_in_on,
		idempotency_key: _,
		name,
		...fields
	}: Exclude<ReturnType<typeof parse>, Refusal>,
) {
	// The deal also locks the first save, when there is no need row to lock.
	const deal = await tx
		.selectFrom("deal")
		.select("id")
		.where("id", "=", deal_id)
		.forUpdate()
		.executeTakeFirst();
	if (!deal) throw new SaveRefusal(new Refusal(404, "not_found"));

	if (
		fields.market_id &&
		!(await tx
			.selectFrom("market")
			.select("id")
			.where("id", "=", fields.market_id)
			.forKeyShare()
			.executeTakeFirst())
	)
		throw new SaveRefusal(badField("market_id"));

	const prior = await tx
		.selectFrom("space_need as n")
		.select(["n.id", "n.name"])
		.where("n.deal_id", "=", deal_id)
		.where("n.vendor_id", "is", null)
		.orderBy(spaceNeedOrder)
		.limit(1)
		.executeTakeFirst();
	const values = {
		...fields,
		space_type: fields.space_type?.trim() ?? null,
		must_haves: fields.must_haves?.trim() ?? null,
		name: name?.trim() ?? prior?.name ?? "Primary requirement",
	};

	const hasCriteria = Object.values(fields).some((value) => value !== null);
	if (prior && !hasCriteria) {
		await tx
			.deleteFrom("space_need")
			.where("id", "=", prior.id)
			.where("vendor_id", "is", null)
			.execute();
	} else if (prior) {
		await tx
			.updateTable("space_need")
			.set(values)
			.where("id", "=", prior.id)
			.execute();
	} else if (hasCriteria) {
		await tx
			.insertInto("space_need")
			.values({ deal_id, ...values, changed_at: sql<string>`now()` })
			.execute();
	}

	if (target_move_in_on !== undefined) {
		const date = await tx
			.selectFrom("deal_plan_date")
			.select("target_on")
			.where("deal_id", "=", deal_id)
			.where("todo", "=", "move_in")
			.executeTakeFirst();
		if (target_move_in_on !== (date?.target_on ?? null))
			await sql`select write_deal_plan_date(${deal_id}::uuid, 'move_in', ${target_move_in_on}::date)`.execute(
				tx,
			);
	}
	return { deal_id };
}

export const dealRequirements = new Hono<NextSaveEnv>().post(
	"/deals/:deal/requirements",
	async (c) => {
		const deal = c.req.param("deal");
		if (!isUuid(deal)) return refuse(c, new Refusal(404, "not_found"));
		return answerNextSave(
			c,
			"save-deal-requirements",
			(body) => parse(body, deal),
			saveRequirements,
		);
	},
);
