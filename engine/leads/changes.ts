import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import pg from "pg";
import {
	LEAD_CHANGE_ACTIONS,
	type LeadChangeReceipt,
	type LeadChangeRequest,
	type LeadSelectionReceipt,
} from "../../shared/leads.ts";
import { Refusal, refuse } from "../answer.ts";
import { PARTNERS } from "../clients/read.ts";
import { heldParties } from "../contact-holds.ts";
import type { JsonObject } from "../database.d.ts";
import type { NoticeInput } from "../live/core.ts";
import { type LivePublishEnv, publishLiveNotices } from "../live/publish.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { ACTING_USER } from "../next-save.ts";
import {
	parseSelection,
	selectionChanged,
	selectionRefused,
	selectionSaveReceipt,
} from "../parties/roles.ts";
import { lockLead } from "../prospects/membership.ts";
import {
	type Check,
	fit,
	fitting,
	isChangeId,
	isOneOf,
	isStoredText,
	isText,
	isUuid,
	optional,
} from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import { STAGE_ORDER } from "./board.ts";
import { leadVersions } from "./versions.ts";

const SHAPE = {
	idempotency_key: isUuid,
	base_version: isChangeId,
	expected_actor: isText,
	action: (value: unknown): value is LeadChangeRequest["action"] =>
		isOneOf(LEAD_CHANGE_ACTIONS, value),
	stage: optional(isText),
	reason: optional(isStoredText),
	client_id: optional(isUuid),
	confirmed: optional((value): value is true => value === true),
} satisfies {
	[Field in keyof LeadChangeRequest]-?: Check<LeadChangeRequest[Field]>;
};

function parseLeadChange(
	body: JsonObject,
	lead_id: string,
	actor: string | undefined,
) {
	if (!isUuid(lead_id)) return new Refusal(404, "not_found");
	const args = fit(body, SHAPE, [
		"idempotency_key",
		"base_version",
		"expected_actor",
		"action",
	]);
	if (args instanceof Refusal) return args;
	const { action, stage, reason, client_id, confirmed, ...common } = args;
	if (common.expected_actor !== actor)
		return new Refusal(409, "account_changed");
	const base = { ...common, lead_id };
	if (action === "claim") return { ...base, action };
	if (action === "acknowledge_email") return { ...base, action };
	if (action === "link") {
		if (!client_id || !confirmed)
			return new Refusal(400, "missing_required", {
				fields: ["client_id", "confirmed"],
			});
		return { ...base, action, client_id };
	}
	const target = stage === "nurture_drip" ? "nurture" : stage;
	if (!target || !STAGE_ORDER.includes(target))
		return new Refusal(400, "unknown_stage");
	if (target === "archived" && !reason)
		return new Refusal(400, "missing_required", { fields: ["reason"] });
	return { ...base, action, stage: target, reason: reason?.trim() ?? null };
}

type LeadChange = Exclude<ReturnType<typeof parseLeadChange>, Refusal>;

async function leadParty(tx: Transaction<DB>, leadId: string) {
	const normalized = leadId.toLowerCase();
	const imported = await tx
		.selectFrom("outside_id")
		.select("party_id")
		.where("source", "=", "old_system_lead")
		.where("value", "=", normalized)
		.executeTakeFirst();
	return imported?.party_id ?? normalized;
}

async function leadRevision(tx: Transaction<DB>, partyId: string) {
	const {
		rows: [version],
	} = await sql<{ revision: string }>`
		select base_version::text as revision from (${leadVersions()}) versions where party_id = ${partyId}`.execute(
		tx,
	);
	return version?.revision ?? null;
}

async function leadExcluded(tx: Transaction<DB>, partyId: string) {
	const {
		rows: [eligibility],
	} = await sql<{ excluded: boolean }>`
		select exists (select from (${heldParties}) dnc where party_id = ${partyId})
			or exists (select from party_role where party_id = ${partyId} and role = 'client')
			or exists (select from deal_party where party_id = ${partyId}
				and role in ('client', 'client_contact')) as excluded`.execute(tx);
	return eligibility?.excluded;
}

const pendingLeadEmail = (tx: Transaction<DB>, partyId: string) =>
	tx
		.selectFrom("lead_email_attention")
		.select("party_id")
		.where("party_id", "=", partyId)
		.where("acknowledged_at", "is", null)
		.executeTakeFirst();

const changeLead = (tx: Transaction<DB>, partyId: string) =>
	tx
		.updateTable("party_role")
		.where("party_id", "=", partyId)
		.where("role", "=", "lead");

async function acknowledgeLeadEmail(tx: Transaction<DB>, partyId: string) {
	return tx
		.updateTable("lead_email_attention")
		.set({
			acknowledged_by_user_id: ACTING_USER,
			acknowledged_at: sql<string>`now()`,
		})
		.where("party_id", "=", partyId)
		.where("acknowledged_at", "is", null)
		.returning("party_id")
		.executeTakeFirst();
}

async function saveLeadChange(
	tx: Transaction<DB>,
	change: LeadChange,
	notices: NoticeInput[],
) {
	const { lead_id, base_version } = change;
	const party_id = await leadParty(tx, lead_id);
	const lead = await lockLead(
		tx,
		party_id,
		change.action === "link" ? change.client_id : undefined,
	);
	if (!lead || lead.stage === null)
		throw new SaveRefusal(new Refusal(404, "not_found"));
	const answer = { ok: true, lead_id } satisfies LeadChangeReceipt;
	if (change.action === "acknowledge_email") {
		const acknowledged = await acknowledgeLeadEmail(tx, party_id);
		if (acknowledged) {
			notices.push({
				topic: "lead",
				id: acknowledged.party_id,
				version: null,
				audience: { kind: "tabs" },
			});
		}
		return answer;
	}
	const revision = await leadRevision(tx, party_id);
	const current_version = revision === null ? null : Number(revision);
	if (base_version !== current_version)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { current_version }),
		);

	const role = changeLead(tx, party_id);
	if (change.action === "stage") {
		if (change.stage === lead.stage) return answer;
		if (change.stage === "archived") {
			await tx
				.insertInto("lead_stage_move")
				.values({
					party_id,
					from_stage: lead.stage,
					to_stage: "archived",
					strength: "weak",
					reason: change.reason,
					changed_at: sql<string>`now()`,
				})
				.execute();
		} else {
			await role.set({ stage: change.stage }).execute();
		}
		return answer;
	}

	const unavailable =
		(await leadExcluded(tx, party_id)) || lead.lead_client_id !== null;
	if (change.action === "claim") {
		if (unavailable || lead.stage === "archived" || lead.owner_user_id !== null)
			throw new SaveRefusal(new Refusal(409, "lead_not_claimable"));
		await role.set({ owner_user_id: ACTING_USER }).execute();
		if (await pendingLeadEmail(tx, party_id))
			await acknowledgeLeadEmail(tx, party_id);
	} else {
		if (unavailable)
			throw new SaveRefusal(new Refusal(409, "lead_not_linkable"));
		const target = await tx
			.selectFrom("client")
			.select("party_id")
			.where("party_id", "=", change.client_id)
			.executeTakeFirst();
		if (!target || target.party_id === party_id)
			throw new SaveRefusal(new Refusal(404, "client_not_found"));
		try {
			await role.set({ lead_client_id: target.party_id }).execute();
		} catch (error) {
			if (
				error instanceof pg.DatabaseError &&
				error.constraint === "lead_client_link_suggested"
			) {
				throw new SaveRefusal(new Refusal(409, "client_not_suggested"));
			}
			throw error;
		}
	}
	return answer;
}

const LEAD_SELECTION = "lead-selection";
const claimAction = fitting({
	kind: (value): value is "claim" => value === "claim",
});
const parseLeadSelection = (body: JsonObject) =>
	parseSelection(body, claimAction);
type LeadSelection = Exclude<ReturnType<typeof parseLeadSelection>, Refusal>;

async function saveLeadSelection(tx: Transaction<DB>, intent: LeadSelection) {
	const { id, revision, kind } = intent;
	const party_id = await leadParty(tx, id);
	const lead = await lockLead(tx, party_id);
	if (!lead || lead.stage === null)
		return selectionRefused("This lead is no longer available.");
	if (kind === "undo") {
		const receipt = await selectionSaveReceipt(tx, LEAD_SELECTION, intent);
		if (receipt?.party_id !== party_id)
			return selectionRefused("There is no claim you can undo for this lead.");
		if (receipt.revision !== revision) return selectionChanged;
	}
	if ((await leadRevision(tx, party_id)) !== revision) return selectionChanged;
	if (
		lead.stage === "archived" ||
		lead.lead_client_id !== null ||
		(await leadExcluded(tx, party_id))
	)
		return selectionRefused("This lead is no longer eligible.");

	const role = changeLead(tx, party_id);
	if (kind === "save") {
		if (lead.owner_user_id !== null)
			return selectionRefused("This lead is already claimed.");
		if (await pendingLeadEmail(tx, party_id))
			return selectionRefused(
				"Open the lead to claim it and clear New from email.",
			);
		await role.set({ owner_user_id: ACTING_USER }).execute();
	} else {
		const restored = await role
			.set({ owner_user_id: null })
			.where("owner_user_id", "=", ACTING_USER)
			.executeTakeFirst();
		if (!restored.numUpdatedRows)
			return selectionRefused(
				"Only the partner who claimed this lead can undo the claim.",
			);
	}

	return {
		status: "saved",
		id,
		revision: await leadRevision(tx, party_id),
		undoable: kind === "save",
		...(kind === "save" && { party_id }),
	} satisfies LeadSelectionReceipt;
}

export const leadChanges = new Hono<
	NextSaveEnv & { Bindings: LivePublishEnv & { LEADS_READ_SCHEMA?: string } }
>()
	.post("/leads/selection", async (c) => {
		if (c.env.LEADS_READ_SCHEMA !== "next")
			return refuse(c, new Refusal(404, "not_found"));
		const { user } = c.get("stamp");
		if (!PARTNERS.some((partner) => partner === user))
			return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
		return answerNextSave(
			c,
			LEAD_SELECTION,
			parseLeadSelection,
			saveLeadSelection,
			200,
			undefined,
			{ partnerReceipt: true },
		);
	})
	.post("/leads/:lead_id/changes", async (c) => {
		if (c.env.LEADS_READ_SCHEMA !== "next")
			return refuse(c, new Refusal(404, "not_found"));
		const { user } = c.get("stamp");
		if (!PARTNERS.some((partner) => partner === user))
			return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
		const notices: NoticeInput[] = [];
		const response = await answerNextSave(
			c,
			"change-lead",
			(body) => parseLeadChange(body, c.req.param("lead_id"), user),
			(tx, change) => saveLeadChange(tx, change, notices),
		);
		if (response.ok) await publishLiveNotices(c.env, notices);
		return response;
	});
