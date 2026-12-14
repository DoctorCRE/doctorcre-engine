import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import type { Transaction } from "kysely";
import type { WorkflowTodo } from "../../shared/knowledge.ts";
import { Refusal, refuse } from "../answer.ts";
import { isCalendarDate } from "../calendar-date.ts";
import type { JsonObject } from "../database.d.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import {
	clearable,
	type Fitted,
	fit,
	isAmount,
	isBoolean,
	isStoredText,
	isUuid,
	optional,
	type Shape,
} from "../request-shape.ts";
import {
	completeTodo,
	reopenTodo,
	skipTodo,
	writeAutoTodoResult,
	writeOverride,
	writeTodoResult,
} from "./workflow.ts";

const directPartner = createMiddleware<NextSaveEnv>(async (c, next) => {
	if (!c.get("stamp")?.user)
		return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
	await next();
});

const isVersion = (value: unknown): value is number =>
	typeof value === "number" &&
	Number.isInteger(value) &&
	value > 0 &&
	value <= 2147483647;

async function todoSave<S extends Shape>(
	c: Context<NextSaveEnv>,
	verb: string,
	shape: S,
	required: readonly (keyof S & string)[],
	change: (
		tx: Transaction<DB>,
		request: Fitted<S> & WorkflowTodo,
	) => Promise<JsonObject & WorkflowTodo>,
	oneOf?: readonly (keyof S & string)[],
): Promise<Response> {
	const deal_id = c.req.param("deal");
	if (!isUuid(deal_id)) return refuse(c, new Refusal(404, "not_found"));
	const todo_key = c.req.param("todo");
	if (!isStoredText(todo_key))
		return refuse(
			c,
			new Refusal(400, "invalid_field_value", { fields: ["todo_key"] }),
		);
	return answerNextSave(
		c,
		verb,
		(body) => {
			const parsed = fit(body, shape, required, oneOf);
			return parsed instanceof Refusal
				? parsed
				: { ...parsed, deal_id, todo_key };
		},
		change,
	);
}

const todoPath = "/deals/:deal/workflow/todos/:todo";

const resultText =
	(limit: number) =>
	(value: unknown): value is string =>
		isStoredText(value) &&
		value.length <= limit * 2 &&
		[...value].length <= limit;

export const workflowJobSaves = new Hono<NextSaveEnv>().post(
	`${todoPath}/result`,
	async (c): Promise<Response> => {
		if (c.get("stamp").job !== "mail_capture")
			return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
		// A shared result can replay across mailboxes for the same source email.
		c.set("stamp", { job: "mail_capture" });
		return todoSave(
			c,
			"write-auto-deal-todo-result",
			{
				idempotency_key: isUuid,
				activity_id: isUuid,
				workflow_id: isUuid,
				version: isVersion,
				evidence: (value): value is string =>
					resultText(2000)(value) && value.trim().length >= 10,
				result_summary: resultText(300),
				result_detail: resultText(2000),
				completed: optional(isBoolean),
				completed_on: optional(
					(value): value is string =>
						isCalendarDate(value) && !value.startsWith("0000-"),
				),
			},
			[
				"idempotency_key",
				"result_summary",
				"result_detail",
				"activity_id",
				"workflow_id",
				"version",
				"evidence",
			],
			(tx, request) => writeAutoTodoResult(tx, request),
		);
	},
);

export const workflowSaves = new Hono<NextSaveEnv>()
	.post(`${todoPath}/skip`, directPartner, (c) =>
		todoSave(
			c,
			"skip-deal-todo",
			{ idempotency_key: isUuid, reason: isStoredText },
			["idempotency_key", "reason"],
			skipTodo,
		),
	)
	.post(`${todoPath}/result`, directPartner, (c) =>
		todoSave(
			c,
			"write-deal-todo-result",
			{
				idempotency_key: isUuid,
				result_summary: clearable(isStoredText),
				result_detail: clearable(isStoredText),
			},
			["idempotency_key"],
			writeTodoResult,
			["result_summary", "result_detail"],
		),
	)
	.post(`${todoPath}/complete`, directPartner, (c) =>
		todoSave(
			c,
			"complete-deal-todo",
			{
				idempotency_key: isUuid,
				workflow_id: isUuid,
				version: isVersion,
				result_summary: optional(isStoredText),
				result_detail: optional(isStoredText),
			},
			["idempotency_key", "workflow_id", "version"],
			(tx, request) => completeTodo(tx, request),
		),
	)
	.post(`${todoPath}/reopen`, directPartner, (c) =>
		todoSave(
			c,
			"reopen-deal-todo",
			{ idempotency_key: isUuid },
			["idempotency_key"],
			reopenTodo,
		),
	)
	.post("/knowledge/workflow-overrides", directPartner, (c) =>
		answerNextSave(
			c,
			"write-playbook-override",
			(body) => {
				const parsed = fit(
					body,
					{
						idempotency_key: isUuid,
						deal_id: optional(isUuid),
						client_party_id: optional(isUuid),
						todo_key: isStoredText,
						item_id: isUuid,
						version: isVersion,
						amount: isAmount,
						upper_amount: clearable(isAmount),
						reason: isStoredText,
					},
					[
						"idempotency_key",
						"todo_key",
						"item_id",
						"version",
						"amount",
						"reason",
					],
					["deal_id", "client_party_id"],
				);
				if (parsed instanceof Refusal) return parsed;
				const { deal_id, client_party_id, ...values } = parsed;
				if (deal_id && !client_party_id)
					return { ...values, target: { deal_id } };
				if (client_party_id && !deal_id)
					return { ...values, target: { client_party_id } };
				return new Refusal(400, "invalid_field_value", {
					fields: ["deal_id", "client_party_id"],
				});
			},
			writeOverride,
		),
	);
