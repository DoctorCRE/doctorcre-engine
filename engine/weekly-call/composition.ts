import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { DraftText } from "../../shared/doc.ts";
import type {
	ComposeClaim,
	Facts,
	WeeklyCompose,
} from "../../shared/doc-writing.ts";
import { Refusal } from "../answer.ts";
import { emailRecord } from "../doc-email-draft.ts";
import { checkMandatoryActionRules } from "../doc-knowledge-gates.ts";
import { rewriteText } from "../doc-rewrite-prompt.ts";
import { claimGuidance } from "../doc-task-guidance.ts";
import { draftLength, styleFor } from "../doc-writing.ts";
import type { DB } from "../next-database.d.ts";
import { sortedHash } from "../save.ts";
import { type CopyUnits, checkWeeklyCopy, copyUnits } from "./copy.ts";
import { checkPreparedCopy } from "./prepare.ts";
import { weeklyFact } from "./projection.ts";

type Tx = Transaction<DB>;
const missing = new Refusal(404, "not_found");
const changed = new Refusal(409, "draft_changed");
const unsafe = new Refusal(422, "invalid_field_value");

// The only steering a weekly copy accepts. Each reaches the writer as is, so a
// partner's own words never become model input.
const STEERING = [
	"Write this week's update.",
	"Shorter",
	"Warmer",
	"More direct",
] as const;
const steering = z.enum(STEERING);

const reference = {
	id: z.guid().lowercase(),
	revision: z.int().positive(),
	// The owner's confirmed selections, valid only while they reproduce the prepared basis.
	facts: z.array(weeklyFact).max(64),
};
export const weeklyCompose = z.strictObject({
	idempotency_key: z.guid().lowercase(),
	target: z.strictObject({
		kind: z.literal("weekly_update"),
		...reference,
		facts: reference.facts.default([]),
	}),
	instruction: steering,
}) satisfies z.ZodType<WeeklyCompose>;
export type WeeklyComposition = z.infer<typeof weeklyCompose>;
type Reference = Omit<WeeklyComposition["target"], "kind">;

// Stored on the turn, so every later step rediscovers the copy from the turn itself.
export const weeklyContext = z.strictObject({
	kind: z.literal("weekly_update"),
	id: reference.id,
	email_workbench: z.strictObject({
		basis: z.string(),
		revision: reference.revision,
		facts: reference.facts,
	}),
});
export type WeeklyContext = z.infer<typeof weeklyContext>;

export const isWeeklyInstruction = (instruction: string) =>
	steering.safeParse(instruction).success;

function allowedUnits(units: CopyUnits) {
	return [
		...units.subjects.map((text) => `subject option: ${text}`),
		...units.greetings.map((text) => `greeting option: ${text}`),
		...units.transitions.map((text) => `transition option: ${text}`),
		...units.facts.flatMap(({ sentences }, index) =>
			sentences.map((text) => `fact ${index + 1} option: ${text}`),
		),
		...units.closings.map((text) => `closing option: ${text}`),
	];
}

// The copy's writing input, built only from its verified packet and the house voice.
export async function weeklyWriting(
	tx: Tx,
	owner: string,
	{ id, revision, facts }: Reference,
	instruction: string,
	claim = false,
) {
	if (!isWeeklyInstruction(instruction)) return unsafe;
	const prepared = await checkPreparedCopy(tx, id, facts);
	if (prepared.state !== "current") return changed;
	const copy = await tx
		.selectFrom("weekly_update as u")
		.innerJoin("weekly_call as c", "c.id", "u.call_id")
		.innerJoin("party as p", "p.id", "u.owner_user_id")
		.select([
			"u.deal_id",
			"u.revision",
			"p.name as sender",
			sql<string>`c.week_of::text`.as("week_of"),
		])
		.where("u.id", "=", id)
		.where("u.owner_user_id", "=", owner)
		.executeTakeFirst();
	if (!copy) return missing;
	if (copy.revision !== revision) return changed;
	const { reader, packet } = prepared;
	const ref = { kind: "deal" as const, id: copy.deal_id };
	const record = await emailRecord(tx, owner, ref);
	if (!record) return missing;
	const units = copyUnits(packet, {
		reader_name: reader.name,
		sender_name: copy.sender,
		week_of: copy.week_of,
	});
	// Later checks read guidance from the stored turn, whose context names only the copy.
	const guidance = await claimGuidance(tx, { kind: "weekly_update", id });
	const rules = await checkMandatoryActionRules(
		tx,
		{ kind: "new_email", target: { ref } },
		{ ...ref, email_workbench: { recipient: reader.address } },
		{},
	);
	const { ids, style } = await styleFor(tx, owner, null, claim);
	const length = await draftLength(tx);
	const writingFacts: Facts = {
		sender: copy.sender,
		readers: [{ name: reader.name, role: reader.audience }],
		thread: [],
		incomplete: false,
		allowed: allowedUnits(units),
		required: units.facts.flatMap(({ required, sentences: [first] }) =>
			required && first ? [first] : [],
		),
		attachments: [],
		signoff: units.signature,
	};
	const writing: ComposeClaim["writing"] = {
		mode: "new",
		current: null,
		instruction,
		draft_length: length,
		facts: writingFacts,
		style,
	};
	return {
		deal_id: copy.deal_id,
		recipient: reader.address,
		source: record.source,
		guidance,
		units,
		writing,
		basis: sortedHash({
			packet: packet.basis,
			revision,
			units,
			guidance: guidance.digest,
			rules,
			length,
			styleIds: ids,
		}),
		clarify:
			rules.length > 0 ||
			["review", "ambiguous", "stale", "narrow"].includes(
				guidance.packet.task_guidance?.status ?? "",
			),
	};
}

// The turn's copy as it stands now. Any change since reservation makes it stale.
export async function currentWeekly(
	tx: Tx,
	owner: string,
	{ id, email_workbench: { basis, revision, facts } }: WeeklyContext,
	instruction: string,
	claim = false,
) {
	const current = await weeklyWriting(
		tx,
		owner,
		{ id, revision, facts },
		instruction,
		claim,
	);
	if (current instanceof Refusal) return current;
	return current.clarify || current.basis !== basis ? changed : current;
}

// The same check runs on the model's answer, a rewrite and any saved copy.
export function checkWeeklyText(units: CopyUnits, value: unknown) {
	const copy = rewriteText.safeParse(value).data;
	return copy && checkWeeklyCopy(units, copy).state === "current"
		? copy
		: undefined;
}

// Locks the copy and returns the turn already drafting it, if any.
export async function lockWeeklyCopy(tx: Tx, owner: string, id: string) {
	return tx
		.selectFrom("weekly_update")
		.select(["turn_id"])
		.where("id", "=", id)
		.where("owner_user_id", "=", owner)
		.where("retired_at", "is", null)
		.forUpdate()
		.executeTakeFirst();
}

export function bindWeeklyTurn(tx: Tx, id: string, turn_id: string) {
	return tx
		.updateTable("weekly_update")
		.set({ turn_id })
		.where("id", "=", id)
		.where("turn_id", "is", null)
		.execute();
}

// A weekly draft, by its shared turn ID, with the context that scoped it.
export async function weeklyDraft(tx: Tx, draft_id: string) {
	const row = await tx
		.selectFrom("doc_turn")
		.select("context")
		.where("id", "=", draft_id)
		.where("owner_user_id", "=", sql<string>`knowledge_partner()`)
		.where(({ exists, selectFrom }) =>
			exists(
				selectFrom("weekly_update")
					.select("id")
					.whereRef("turn_id", "=", "doc_turn.id"),
			),
		)
		.executeTakeFirst();
	return row && weeklyContext.parse(row.context);
}

// A rewrite sees only the copy's own units, and only a copy that already parses into them.
export async function weeklyRewrite(
	tx: Tx,
	owner: string,
	target: { draft_id: string; version: number },
	{ instruction, ...copy }: DraftText & { instruction: string },
	claim = false,
) {
	const context = await weeklyDraft(tx, target.draft_id);
	if (!context) return;
	const current = await currentWeekly(tx, owner, context, instruction, claim);
	if (current instanceof Refusal) return current;
	if (!checkWeeklyText(current.units, copy)) return unsafe;
	return {
		writing: { ...current.writing, mode: "rewrite" as const, current: copy },
		ref: { kind: "deal" as const, id: current.deal_id },
		sourceId: undefined,
		clarify: false,
		units: current.units,
		stamp: {
			scope: "saved",
			basis: sortedHash({ target, basis: current.basis, copy }),
		},
	};
}

type WeeklyRewrite = Exclude<
	Awaited<ReturnType<typeof weeklyRewrite>>,
	Refusal | undefined
>;
// Only a weekly rewrite carries the units its result must parse into.
export const isWeeklyRewrite = (current: object): current is WeeklyRewrite =>
	"units" in current;

// Any conversation holding a weekly turn stays out of chat, sharing and second opinions.
export async function isWeeklyConversation(tx: Tx, conversation_id: string) {
	const { rows } = await sql`
		select from doc_turn t
		where t.conversation_id = ${conversation_id} and t.context ->> 'kind' = 'weekly_update'
		limit 1`.execute(tx);
	return rows.length > 0;
}
