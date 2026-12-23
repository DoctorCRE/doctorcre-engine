import type { Context, Env } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { Refusal, unregisteredFields } from "./answer.ts";
import type { StagedQuestionFiles } from "./doc-attachments.ts";
import { conversationTitleLength } from "./doc-chat-list.ts";
import { playbookChoiceField } from "./doc-playbook-choice.ts";
import {
	catchUpContext,
	readDocRecordPick,
	readSavedDealTour,
} from "./doc-reads.ts";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER } from "./next-save.ts";
import { idempotencyKey, SaveRefusal } from "./save.ts";
import { isArguments } from "./save-door.ts";
import { isUuid } from "./uuid.ts";
import {
	checkVendorOutreachRecipient,
	readVendorOutreach,
	vendorOutreachReadiness,
	vendorOutreachSession,
	vendorOutreachSource,
} from "./vendors/read.ts";

type DocTransaction = Transaction<DB>;

const contextId = z
	.string()
	.refine(isUuid)
	.transform((id) => id.toLowerCase());

export const dealDocumentSkill = z.strictObject({
	kind: z.literal("deal"),
	id: contextId,
	skill: z.enum([
		"client_website",
		"requirement_email",
		"compare_lois",
		"presentation",
	]),
	...playbookChoiceField,
});
export const leadDocumentSkill = z.strictObject({
	kind: z.literal("lead"),
	id: contextId,
	skill: z.literal("lead_outreach"),
	...playbookChoiceField,
});
export const docSkillContext = z.union([
	catchUpContext,
	dealDocumentSkill,
	leadDocumentSkill,
	z.strictObject({
		kind: z.literal("vendor"),
		id: contextId,
		skill: z.literal("vendor_outreach"),
		...playbookChoiceField,
	}),
]);
export type DocSkillContext = z.infer<typeof docSkillContext>;

export const skillTitles = {
	catch_me_up: "Catch me up",
	client_website: "Build client website",
	requirement_email: "Draft requirement email",
	compare_lois: "Compare LOIs",
	presentation: "Edit presentation",
	lead_outreach: "Reach out",
	vendor_outreach: "Draft email",
} satisfies Record<DocSkillContext["skill"], string>;

type SkillStatus = {
	conversation_id: string | null;
	state: "not_started" | "working" | "waiting_on_you" | "done";
	completed_at: string | null;
};

type SkillComposerRequest = {
	key: string;
	args: {
		question: string;
		conversation_id?: string;
		context?: unknown;
	};
};

type SkillLaunchRequest = {
	key: string;
	args: {
		question: string;
		conversation_id: string;
		context: DocSkillContext;
	};
};

type ComposerRequestWithChat<Request extends SkillComposerRequest> = Omit<
	Request,
	"args"
> & {
	args: Request["args"] & { conversation_id: string };
};

type SkillLaunchReserve = (
	tx: DocTransaction,
	request: SkillLaunchRequest,
	options: { skillLaunch: "button" },
) => Promise<unknown>;

export type DocSkillSessionPorts<
	E extends Env,
	Request extends SkillComposerRequest,
	Reserved,
> = {
	reject: (
		status: Refusal["status"],
		error: Refusal["error"],
		fields?: string[],
	) => never;
	transact: <T>(
		c: Context<E>,
		action: (tx: DocTransaction) => Promise<T>,
	) => Promise<T>;
	transactWithExpiry: <T>(
		c: Context<E>,
		action: (tx: DocTransaction) => Promise<T>,
	) => Promise<T>;
	reserve: (
		tx: DocTransaction,
		request: Request | ComposerRequestWithChat<Request> | SkillLaunchRequest,
		options?: {
			skillLaunch?: "button" | "composer";
			staged?: StagedQuestionFiles | undefined;
		},
	) => Promise<Reserved>;
};

export async function skillSessionStatus(
	tx: DocTransaction,
	context: DocSkillContext,
) {
	if (context.kind === "vendor") return vendorOutreachSession(tx, context.id);
	const {
		rows: [row],
	} = await sql<SkillStatus>`
		select s.conversation_id,
			case when t.state in ('queued', 'working', 'waiting') then 'working'
				when t.state = 'answered' and completed.at is not null then 'done'
				when t.answer ->> 'kind' = 'clarification'
					or (t.confirmation_key is null and jsonb_typeof(t.answer -> 'proposal') = 'object')
				then 'waiting_on_you'
				else 'not_started'
			end as state,
			case when t.state = 'answered' then completed.at end as completed_at
		from doc_skill_session s
		join lateral (
			select t.state, t.position, t.answer, t.confirmation_key
			from doc_turn t where t.conversation_id = s.conversation_id
				and t.owner_user_id = s.owner_user_id and not t.cancelled_while_waiting
				and not coalesce(t.context ? 'second_opinion_of', false)
				and not coalesce(t.context @> '{"standing_job":true}'::jsonb, false)
			order by t.position desc limit 1
		) t on true
		cross join lateral (select coalesce(
			t.answer ->> 'tour_saved_at',
			t.answer ->> 'skill_preview_saved_at',
			case when t.position = s.completed_position then to_jsonb(s.completed_at) #>> '{}' end
		) as at) completed
		where s.owner_user_id = ${ACTING_USER} and s.skill = ${context.skill}
			and ${sql.ref(context.kind === "deal" ? "s.deal_id" : "s.lead_id")} = ${context.id}
	`.execute(tx);
	return (
		row ?? { conversation_id: null, state: "not_started", completed_at: null }
	);
}

export function lockSkillSession(
	tx: DocTransaction,
	{ skill, id }: DocSkillContext,
) {
	return sql`select pg_advisory_xact_lock(hashtextextended(
		'doc-skill:' || ${ACTING_USER}::text || ':' || ${skill} || ':' || ${id}, 0))`.execute(
		tx,
	);
}

export async function createSkillConversation(
	tx: DocTransaction,
	{ kind, id, skill }: DocSkillContext,
) {
	const { id: conversation } = await tx
		.insertInto("doc_conversation")
		.values({ owner_user_id: ACTING_USER })
		.returning("id")
		.executeTakeFirstOrThrow();
	await sql`insert into doc_skill_session (conversation_id, owner_user_id, skill, deal_id, lead_id, vendor_id)
		values (${conversation}, ${ACTING_USER}, ${skill},
			${kind === "deal" ? id : null}, ${kind === "lead" ? id : null},
			${kind === "vendor" ? id : null})`.execute(tx);
	return conversation;
}

export async function launchSkill(
	reserve: SkillLaunchReserve,
	tx: DocTransaction,
	context: DocSkillContext,
	launch: { key: string; rerun: boolean; question?: string },
) {
	const current = await skillSessionStatus(tx, context);
	if (current.conversation_id && !launch.rerun) return current;
	const conversation_id =
		current.conversation_id ?? (await createSkillConversation(tx, context));
	const question =
		launch.question ?? `${skillTitles[context.skill]} for this ${context.kind}`;
	await reserve(
		tx,
		{ key: launch.key, args: { question, conversation_id, context } },
		{ skillLaunch: "button" },
	);
	return skillSessionStatus(tx, context);
}

const vendorRecipient = z.strictObject({
	contact_id: contextId,
	email: z.string().trim().toLowerCase().min(1).max(320),
});

export function createDocSkillSessionHandlers<
	E extends Env,
	Request extends SkillComposerRequest,
	Reserved,
>({
	reject,
	transact,
	transactWithExpiry,
	reserve,
}: DocSkillSessionPorts<E, Request, Reserved>) {
	async function reserveComposerTurn(
		tx: DocTransaction,
		request: Request,
		staged?: StagedQuestionFiles,
	) {
		const skill =
			!request.args.conversation_id &&
			docSkillContext.safeParse(request.args.context).data;
		if (!skill) return reserve(tx, request, { staged });

		await lockSkillSession(tx, skill);
		if (skill.kind === "vendor") {
			const vendor = await readVendorOutreach(tx, skill.id);
			if (!vendor) return reject(404, "not_found");
			const { readiness, hold_reason } = vendorOutreachReadiness(vendor);
			if (readiness !== "ready")
				throw new SaveRefusal(
					new Refusal(409, "target_changed", { readiness, hold_reason }),
				);
		} else if (!(await readDocRecordPick(tx, skill))) {
			return reject(404, "not_found");
		}
		const current = await skillSessionStatus(tx, skill);
		const conversation_id =
			current.conversation_id ?? (await createSkillConversation(tx, skill));
		return reserve(
			tx,
			{ ...request, args: { ...request.args, conversation_id } },
			{ staged, skillLaunch: "composer" },
		);
	}

	async function skillSession(c: Context<E>, start: boolean) {
		const parsed = docSkillContext.safeParse(c.req.param());
		if (!parsed.success)
			return reject(400, "invalid_field_value", ["skill", "kind", "id"]);
		const context = parsed.data;
		let launch: { key: string; rerun: boolean } | undefined;
		if (start) {
			const body: unknown = await c.req.json().catch(() => null);
			if (!isArguments(body)) return reject(400, "invalid_json");
			const extra = unregisteredFields(Object.keys(body), [
				"idempotency_key",
				"rerun",
			]);
			if (extra) throw new SaveRefusal(extra);
			if (body.rerun !== undefined && typeof body.rerun !== "boolean")
				return reject(400, "invalid_field_value", ["rerun"]);
			launch = {
				key: idempotencyKey(body).toLowerCase(),
				rerun: body.rerun === true,
			};
		}
		return c.json(
			await transactWithExpiry(c, async (tx) => {
				if (launch) await lockSkillSession(tx, context);
				if (context.kind === "vendor") {
					const vendor = await readVendorOutreach(tx, context.id);
					if (!vendor) return reject(404, "not_found");
					const { readiness, hold_reason, eligible_contacts } =
						vendorOutreachReadiness(vendor);
					if (launch && readiness !== "ready")
						throw new SaveRefusal(
							new Refusal(409, "target_changed", { readiness, hold_reason }),
						);
					const title = [...`Email to ${vendor.name}`]
						.slice(0, conversationTitleLength)
						.join("");
					return {
						skill: context.skill,
						title,
						record: vendorOutreachSource(vendor),
						readiness,
						hold_reason,
						eligible_contacts,
						...(launch
							? await launchSkill(reserve, tx, context, {
									...launch,
									question: title,
								})
							: await vendorOutreachSession(tx, context.id)),
					};
				}
				const record = await readDocRecordPick(tx, context);
				if (!record) return reject(404, "not_found");
				const status = launch
					? await launchSkill(reserve, tx, context, launch)
					: await skillSessionStatus(tx, context);
				return {
					skill: context.skill,
					title: `${skillTitles[context.skill]} for ${record.label}`,
					record,
					...status,
					...(context.skill === "catch_me_up" && {
						tour: await readSavedDealTour(tx, context.id),
					}),
				};
			}),
		);
	}

	async function recheckVendorRecipient(c: Context<E>, id: string) {
		const vendor = contextId.safeParse(id);
		if (!vendor.success) return reject(404, "not_found");
		const parsed = vendorRecipient.safeParse(
			await c.req.json().catch(() => null),
		);
		if (!parsed.success)
			return reject(400, "invalid_field_value", ["contact_id", "email"]);
		const result = await transact(c, (tx) =>
			checkVendorOutreachRecipient(tx, vendor.data, parsed.data),
		);
		if (result === "vendor_not_found") return reject(404, "not_found");
		if (result === "ineligible")
			return reject(400, "invalid_field_value", ["contact_id", "email"]);
		if (result.readiness === "blocked")
			throw new SaveRefusal(new Refusal(409, "target_changed", result));
		return c.json(result);
	}

	return {
		reserveComposerTurn,
		skillSession,
		recheckVendorRecipient,
	};
}
