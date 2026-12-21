import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import {
	type CreateExclusionRuleRequest,
	type DocExclusionRule,
	type DocExclusionRules,
	type DocExclusionScope,
	type DocExclusionTarget,
	docExclusionScopes,
	docExclusionWorkKinds,
	type RevokeExclusionRuleRequest,
} from "../shared/doc-exclusion-rules.ts";
import type { DocEventKind } from "../shared/doc-work.ts";
import { isoMillis, Refusal, refuse } from "./answer.ts";
import type { DB } from "./next-database.d.ts";
import {
	answerNextSave,
	answerStampedRead,
	type NextSaveEnv,
} from "./next-door.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";
import {
	fit,
	fitting,
	isOneOf,
	isStoredText,
	isUuid,
	optional,
} from "./request-shape.ts";
import { SaveRefusal } from "./save.ts";
import { UUID } from "./uuid.ts";

type Tx = Transaction<DB>;

export const NOT_MINE = "Not mine";
const isLabel = (value: unknown): value is string =>
	isStoredText(value) && value.trim().length <= 200;
const isReason = (value: unknown): value is string =>
	isStoredText(value) && value.trim().length <= 500;
const isScope = (value: unknown): value is DocExclusionScope =>
	isOneOf(docExclusionScopes, value);

true satisfies keyof typeof docExclusionWorkKinds extends DocEventKind
	? true
	: false;
const workKindLabels = new Map<string, string>(
	Object.entries(docExclusionWorkKinds),
);

const target = {
	scope: isScope,
	match_value: isStoredText,
	label: optional(isLabel),
};
export const isExclusionTarget = fitting(target);

const normalized: Record<
	DocExclusionScope,
	(value: string) => string | undefined
> = {
	sender_email: (value) =>
		value.length <= 320 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)
			? value
			: undefined,
	sender_domain: (value) => {
		const domain = value.replace(/^@/, "");
		return domain.length <= 253 && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)
			? domain
			: undefined;
	},
	deal: (value) => (UUID.test(value) ? value : undefined),
	work_kind: (value) => (workKindLabels.has(value) ? value : undefined),
};

const ruleColumns = sql`r.id, r.scope, r.match_value, r.label, r.reason, r.hit_count,
	${isoMillis(sql.ref("r.last_matched_at"))} as last_matched_at,
	${isoMillis(sql.ref("r.created_at"))} as created_at`;

async function ruleLabel(
	tx: Tx,
	scope: DocExclusionScope,
	value: string,
	given: string | undefined,
) {
	if (scope === "work_kind") return workKindLabels.get(value);
	if (scope !== "deal") return given?.trim() || value;
	const deal = await tx
		.selectFrom("deal")
		.select("name")
		.where("id", "=", value)
		.executeTakeFirst();
	return deal?.name;
}

// One active rule per partner, scope and value: saving it again returns the rule already in force.
export async function saveExclusionRule(
	tx: Tx,
	request: DocExclusionTarget,
	{
		field,
		reason,
		source_card_id = null,
	}: { field: string; reason: string; source_card_id?: string | null },
) {
	const { scope } = request;
	const value = normalized[scope](request.match_value.trim().toLowerCase());
	const label = value && (await ruleLabel(tx, scope, value, request.label));
	if (!value || !label)
		throw new SaveRefusal(
			new Refusal(400, "invalid_field_value", { fields: [field] }),
		);
	const {
		rows: [rule],
	} = await sql<DocExclusionRule>`
		with added as (
			insert into doc_exclusion_rule (scope, match_value, label, reason, source_card_id)
			values (${scope}, ${value}, ${label}, ${reason}, ${source_card_id})
			on conflict (owner_user_id, scope, match_value) where revoked_at is null do nothing
			returning *
		)
		select ${ruleColumns} from (
			select * from added
			union all
			select * from doc_exclusion_rule
			where owner_user_id = next.knowledge_partner() and revoked_at is null
				and (scope, match_value) = (${scope}, ${value})
		) r limit 1
	`.execute(tx);
	if (!rule) throw new SaveRefusal(new Refusal(409, "version_conflict"));
	return rule;
}

async function readRules(tx: Tx) {
	const { rows } = await sql<DocExclusionRule>`
		select ${ruleColumns} from doc_exclusion_rule r
		where r.owner_user_id = next.knowledge_partner() and r.revoked_at is null
		order by r.created_at desc, r.id desc
	`.execute(tx);
	return rows;
}

function parseCreate(body: Parameters<typeof fit>[0]) {
	return fit(
		body,
		{ ...target, idempotency_key: isUuid, reason: optional(isReason) },
		["idempotency_key", "scope", "match_value"],
	) satisfies Refusal | CreateExclusionRuleRequest;
}

async function revoke(tx: Tx, id: string) {
	const {
		rows: [revoked],
	} = await sql<{ id: string }>`
		update doc_exclusion_rule set revoked_at = coalesce(revoked_at, now())
		where id = ${id} and owner_user_id = next.knowledge_partner()
		returning id
	`.execute(tx);
	if (!revoked) throw new SaveRefusal(new Refusal(404, "not_found"));
	return { ok: true as const, id: revoked.id };
}

export const docExclusionRuleRoutes = new Hono<
	NextSaveEnv & { Variables: Partial<PartnerSessionEnv["Variables"]> }
>()
	.get("/exclusion-rules", (c) =>
		answerStampedRead(
			c,
			async (tx): Promise<DocExclusionRules> => ({
				rules: await readRules(tx),
				can_undo:
					!c.get("partnerSession")?.readOnly &&
					!c.get("stamp").job &&
					!c.req.queries("cover"),
			}),
		),
	)
	.post("/exclusion-rules", (c) =>
		answerNextSave(
			c,
			"save-doc-exclusion-rule",
			parseCreate,
			async (tx, request) => ({
				rule: await saveExclusionRule(tx, request, {
					field: "match_value",
					reason: request.reason?.trim() ?? NOT_MINE,
				}),
			}),
			200,
			undefined,
			{ partnerReceipt: true },
		),
	)
	.post("/exclusion-rules/:id/revoke", async (c) => {
		const id = c.req.param("id");
		if (!isUuid(id)) return refuse(c, new Refusal(404, "not_found"));
		return answerNextSave(
			c,
			"revoke-doc-exclusion-rule",
			(body) => {
				const request = fit(body, { idempotency_key: isUuid }, [
					"idempotency_key",
				]) satisfies Refusal | RevokeExclusionRuleRequest;
				return request instanceof Refusal
					? request
					: { ...request, id: id.toLowerCase() };
			},
			(tx, request) => revoke(tx, request.id),
			200,
			undefined,
			{ partnerReceipt: true },
		);
	});
