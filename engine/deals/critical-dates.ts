import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	CRITICAL_DATE_KINDS,
	CRITICAL_DATE_RESOLUTIONS,
	CRITICAL_DATE_SAVED_STATUSES,
	type CriticalDateAddRequest,
	type CriticalDateConfirmRequest,
	type CriticalDateReceipt,
	type CriticalDateResolveRequest,
} from "../../shared/deals.ts";
import { Refusal } from "../answer.ts";
import { isCalendarDate } from "../calendar-date.ts";
import type { JsonObject } from "../database.d.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import {
	clearable,
	fit,
	isBoolean,
	isOneOf,
	isText,
	isUuid,
	optional,
} from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import { checkDateProposal } from "./date-review.ts";

type Resolution = CriticalDateResolveRequest["resolution"];
const savedStatus = z.enum(CRITICAL_DATE_SAVED_STATUSES);
const isResolution = (value: unknown) =>
	isOneOf(CRITICAL_DATE_RESOLUTIONS, value);
const isDueDate = (value: unknown): value is string =>
	isCalendarDate(value) && !value.startsWith("0000-");

function parseDate(
	deal_id: string,
	body: JsonObject,
): Refusal | (CriticalDateAddRequest & { deal_id: string }) {
	if (!isUuid(deal_id)) return new Refusal(404, "not_found");
	const args = fit(
		body,
		{
			idempotency_key: isUuid,
			kind: (value: unknown) => isOneOf(CRITICAL_DATE_KINDS, value),
			due_on: isDueDate,
			source: isText,
			note: clearable(isText),
		},
		["idempotency_key", "kind", "due_on", "source"],
	);
	return args instanceof Refusal ? args : { ...args, deal_id };
}

export async function decideDate(
	tx: Transaction<DB>,
	id: string,
	decision: { status: "open" } | { status: Resolution; reason: string },
	expectedStatus?: CriticalDateResolveRequest["expected_status"],
): Promise<CriticalDateReceipt> {
	const { status } = decision;
	const saved = await tx
		.updateTable("critical_date")
		.set({
			status,
			resolution_reason: "reason" in decision ? decision.reason : null,
		})
		.where("id", "=", id)
		.where("status", "!=", status)
		.$if(expectedStatus !== undefined, (query) =>
			query.where("status", "=", expectedStatus ?? status),
		)
		.returning(["id as critical_date_id", "status"])
		.executeTakeFirst();
	if (saved) return { ...saved, status: savedStatus.parse(saved.status) };
	const current = await tx
		.selectFrom("critical_date")
		.select("status")
		.where("id", "=", id)
		.executeTakeFirst();
	if (!current) throw new SaveRefusal(new Refusal(404, "not_found"));
	throw new SaveRefusal(new Refusal(409, "version_conflict", current));
}

export async function addCriticalDate(
	tx: Transaction<DB>,
	date: Omit<CriticalDateAddRequest, "idempotency_key" | "note"> & {
		deal_id: string;
		note?: CriticalDateAddRequest["note"];
	},
) {
	const { id } = await tx
		.insertInto("critical_date")
		.values({ ...date, changed_at: sql<string>`now()` })
		.returning("id")
		.executeTakeFirstOrThrow();
	return decideDate(tx, id, { status: "open" });
}

export const criticalDates = new Hono<NextSaveEnv>()
	.post("/deals/:deal/critical-dates", (c) =>
		answerNextSave(
			c,
			"add_critical_date",
			(body) => parseDate(c.req.param("deal"), body),
			(tx, { idempotency_key: _key, ...date }) => addCriticalDate(tx, date),
			201,
		),
	)
	.post("/critical-dates/:id/confirm", (c) =>
		answerNextSave(
			c,
			"confirm_critical_date",
			(body) => {
				const critical_date_id = c.req.param("id");
				if (!isUuid(critical_date_id)) return new Refusal(404, "not_found");
				const args: CriticalDateConfirmRequest | Refusal = fit(
					body,
					{ idempotency_key: isUuid, replace_prior: optional(isBoolean) },
					["idempotency_key"],
				);
				return args instanceof Refusal ? args : { ...args, critical_date_id };
			},
			async (tx, { critical_date_id, replace_prior }) => {
				const prior = await checkDateProposal(
					tx,
					critical_date_id,
					replace_prior,
				);
				for (const { id } of prior) {
					await decideDate(
						tx,
						id,
						{ status: "dropped", reason: "Replaced by a newer critical date" },
						"open",
					);
				}
				return decideDate(tx, critical_date_id, { status: "open" });
			},
		),
	)
	.post("/critical-dates/:id/resolve", (c) =>
		answerNextSave(
			c,
			"resolve_critical_date",
			(body) => {
				const critical_date_id = c.req.param("id");
				if (!isUuid(critical_date_id)) return new Refusal(404, "not_found");
				const args: CriticalDateResolveRequest | Refusal = fit(
					body,
					{
						idempotency_key: isUuid,
						resolution: isResolution,
						reason: isText,
						expected_status: optional(
							(value: unknown): value is "proposed" | "open" =>
								value === "proposed" || value === "open",
						),
					},
					["idempotency_key", "resolution", "reason"],
				);
				return args instanceof Refusal ? args : { ...args, critical_date_id };
			},
			(tx, { critical_date_id, resolution, reason, expected_status }) =>
				decideDate(
					tx,
					critical_date_id,
					{ status: resolution, reason },
					expected_status,
				),
		),
	);
