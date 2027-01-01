import { createHash } from "node:crypto";
import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import type { ProposalDecisionReceipt } from "../shared/home.ts";
import {
	decideAutomaticFiling,
	filedDealRequest,
	filingReviewNeeded,
	filingScope,
	storedSelfNote,
} from "./activity/filing-evidence.ts";
import {
	type CheckedMail,
	checkTypedMail,
	isTypedMail,
	mailPartner,
	mailStatementCurrent,
	mailStillReadable,
	mailTargetEligible,
} from "./activity/mail-task.ts";
import { linkActivity, lockEmail } from "./activity/next-record.ts";
import { answerNextRead, Refusal, refuse } from "./answer.ts";
import { assignProposalRelease } from "./attention-sweeps.ts";
import { isCalendarDate } from "./calendar-date.ts";
import type { JsonObject } from "./database.d.ts";
import {
	copiedCallStep,
	decidableCallProposal,
	lockOpenDealStep,
} from "./deals/call-review.ts";
import { emailConfirmsRecordedEvent } from "./deals/confirmed-event-mail.ts";
import { readWorkflowSuggestionStep } from "./deals/workflow-suggestion-read.ts";
import { recordSignal } from "./doc-preference-learning.ts";
import {
	decisionKey,
	decisionSource,
	sourceInMailbox,
} from "./home-email-thread.ts";
import {
	eligibleFilingParty,
	homeFilingQuestions,
} from "./home-filing-options.ts";
import { readProposal, replacedStepReason } from "./home-inbox-review.ts";
import { stagePartnerPing } from "./live/partner-ping.ts";
import {
	needsDocReview,
	projectMailReview,
	routeMailReview,
} from "./mail-guidance.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import { ACTING_USER, type Stamp, userId } from "./next-save.ts";
import {
	cancelCurrentStep,
	lockOrdinaryLeadStep,
	lockSubject,
	repeatSuccessor,
	resolveStepOwner,
	sameLeadFollowUp,
} from "./next-steps.ts";
import { saveOpenStep } from "./open-step.ts";
import { lockAddress } from "./parties/contact.ts";
import { emailLeadSender } from "./proposal-review-eligibility.ts";
import {
	clearable,
	type Fitted,
	fit,
	fitting,
	isAmount,
	isChangeId,
	isInstant,
	isStoredText,
	isText,
	isUuid,
	optional,
	orNull,
} from "./request-shape.ts";
import { SaveRefusal } from "./save.ts";
import { latestChange } from "./seen-change.ts";

const kinds = [
	"next_step",
	"next_step_done",
	"phase_move",
	"new_lead",
	"lead_stage_move",
	"file_to_deal",
	"possible_new_deal",
	"log_call",
] as const;
const shape = {
	idempotency_key: isUuid,
	kind: (v: unknown): v is (typeof kinds)[number] => kinds.some((k) => k === v),
	activity_id: isUuid,
	evidence: isText,
	deal_id: optional(isUuid),
	next_step_id: optional(isUuid),
	party_id: optional(isUuid),
	property_id: optional(isUuid),
	what: optional(isText),
	owner_party_id: optional(isUuid),
	owner: optional(isText),
	to: optional(isText),
	on: optional(isCalendarDate),
	due_on: optional(isCalendarDate),
	how_found: optional(isText),
	from_stage: optional(isText),
	to_stage: optional(isText),
	strength: optional(
		(v: unknown): v is "strong" | "weak" => v === "strong" || v === "weak",
	),
	reason: optional(isText),
	mail: optional(isTypedMail),
};
const textWithin =
	(max: number, min = 1) =>
	(v: unknown): v is string =>
		typeof v === "string" &&
		(min === 0 || isText(v)) &&
		v.length >= min &&
		v.length <= max;
const emailLead = {
	idempotency_key: isUuid,
	address: textWithin(320),
	display_name: optional(orNull(textWithin(200, 0))),
	summary: textWithin(300),
	first_seen_at: isInstant,
	message_ref: textWithin(100),
	message_id: optional(
		(v): v is string => isStoredText(v) && v === v.trim() && !/[<>]/.test(v),
	),
	conversation_id: optional(isStoredText),
	applies_to: (v: unknown): v is "new_matter" => v === "new_matter",
	confidence: (v: unknown): v is number => isAmount(v) && v >= 0 && v <= 1,
	evidence_quote: optional(textWithin(500, 10)),
};
const edits = {
	what: optional(isText),
	owner_party_id: clearable(
		(value): value is string =>
			isUuid(value) || (typeof value === "string" && value.trim() === ""),
	),
	due_on: clearable(isCalendarDate),
};
const decision = {
	expected_version: optional(isText),
	activity_id: optional(isUuid),
	idempotency_key: isUuid,
	decision: (v: unknown): v is "accept" | "dismiss" =>
		v === "accept" || v === "dismiss",
	edits: optional(fitting(edits)),
	seen_current_step: clearable(
		fitting({ next_step_id: isUuid, change_id: isChangeId }),
	),
	deal_id: optional(isUuid),
	vendor_id: optional(isUuid),
	client_id: optional(isUuid),
	lead_id: optional(isUuid),
	reason: optional(isText),
};
const handoff = {
	idempotency_key: isUuid,
	proposal_id: isUuid,
	expected_ball_user_id: isUuid,
	expected_routing_revision: (v: unknown): v is string =>
		typeof v === "string" &&
		/^(?:0|[1-9][0-9]{0,18})$/.test(v) &&
		BigInt(v) <= 9223372036854775807n,
	recipient_id: isUuid,
};
const fail = (
	status: 400 | 404 | 409 | 422,
	error: Refusal["error"],
	extra: JsonObject = {},
): never => {
	throw new SaveRefusal(new Refusal(status, error, extra));
};

// A quote advances only one milestone, using the deal's present phase and kind.
export function phaseMove(
	phase: string | null,
	kind: string | null,
	quote: string,
) {
	const loi = /\b(?:l\.?o\.?i\b\.?|letter of intent\b)/i.test(quote);
	const signed = /\b(signed|executed)\b/i.test(quote);
	if (
		phase === "research" &&
		/\btours?\b/i.test(quote) &&
		/\b(scheduled|confirmed|set)\b/i.test(quote)
	)
		return "site_selection";
	if (phase === "site_selection" && loi) return "negotiation";
	const psa =
		kind === "purchase" &&
		/\b(?:PSA|purchase (?:and sale )?agreement)\b/i.test(quote);
	const lease = kind === "lease" && !loi && /\blease\b/i.test(quote);
	if (
		phase === "negotiation" &&
		((loi && signed) ||
			((lease || psa) &&
				/\b(sent|issued|circulated|out for (legal )?review)\b/i.test(quote)))
	)
		return "legal";
	if (phase === "legal" && lease && signed) return "closing";
	if (phase === "legal" && psa && signed) return "due_diligence";
	if (
		phase === "due_diligence" &&
		/\bclosing\b/i.test(quote) &&
		/\b(scheduled|confirmed|set)\b/i.test(quote)
	)
		return "closing";
	return null;
}
export async function dealNow(tx: Transaction<DB>, id: string) {
	const deal = await tx
		.selectFrom("deal")
		.select("kind")
		.where("id", "=", id)
		.forUpdate()
		.executeTakeFirst();
	if (!deal) return fail(404, "not_found");
	const phase = await tx
		.selectFrom("deal_phase_change")
		.select([
			"phase",
			sql<string>`to_char(happened_at at time zone 'America/Chicago', 'YYYY-MM-DD')`.as(
				"started_on",
			),
		])
		.where("deal_id", "=", id)
		.orderBy("happened_at", "desc")
		.executeTakeFirst();
	return {
		kind: deal.kind,
		phase: phase?.phase ?? null,
		startedOn: phase?.started_on,
	};
}

async function statedTarget(
	tx: Transaction<DB>,
	{
		to,
		on,
		reason,
	}: Pick<Fitted<typeof shape>, "on" | "reason"> & { to: string },
	{ phase, startedOn }: Awaited<ReturnType<typeof dealNow>>,
) {
	if (
		to === phase ||
		(to === "dead" && !reason) ||
		(on && startedOn && on < startedOn)
	)
		return fail(422, "phase_not_eligible");
	const target = await tx
		.selectFrom("phase")
		.select("slug")
		.where("slug", "=", to)
		.executeTakeFirst();
	return target?.slug ?? fail(422, "phase_not_eligible");
}

export async function storeProposal(
	tx: Transaction<DB>,
	r: Omit<Fitted<typeof shape>, "idempotency_key">,
	mail?: CheckedMail,
) {
	const activity = await tx
		.selectFrom("activity")
		.leftJoin("email", "email.activity_id", "activity.id")
		.select(["activity.kind", "email.message_id"])
		.where("activity.id", "=", r.activity_id)
		.executeTakeFirst();
	if (!activity) return fail(404, "not_found", { activity_id: r.activity_id });
	// Queues behind a deal link for the same email, so a request it answers is saved settled.
	if (filingKinds.includes(r.kind) && activity.kind === "email")
		await lockEmail(tx, activity.message_id ?? r.activity_id.toLowerCase());
	const stated = r.to !== undefined;
	if (
		(stated &&
			(r.kind !== "phase_move" ||
				!["call", "meeting", "note"].includes(activity.kind))) ||
		(r.on && !stated)
	)
		return fail(400, "invalid_field_value", { fields: ["to", "on"] });
	if (r.owner !== undefined && r.kind !== "next_step")
		return fail(400, "invalid_field_value", { fields: ["owner"] });
	const owner = await resolveStepOwner(tx, r);
	let from: string | null = null,
		to: string | null = null;
	if (r.kind === "phase_move" && r.deal_id) {
		const d = await dealNow(tx, r.deal_id);
		from = d.phase;
		to =
			r.to === undefined
				? phaseMove(from, d.kind, r.evidence)
				: await statedTarget(tx, { ...r, to: r.to }, d);
		if (!to) return fail(422, "phase_not_eligible");
	}
	const toStage = r.kind === "new_lead" ? "new" : (r.to_stage ?? null);
	const { rows } = await sql<{
		id: string;
		status: string;
		ball_user_id: string | null;
		created_at: string;
	}>`
   insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, party_id, property_id,
    what, owner_party_id, due_on, from_phase, to_phase, phase_stated, phase_on, how_found, from_stage, to_stage, strength, reason, next_step_id,
    mail_event, due_source)
   values (${r.kind}, ${r.activity_id}::uuid, ${activity.kind}, ${r.evidence}, current_setting('engine.job'),
    ${r.deal_id ?? null}::uuid, ${r.party_id ?? null}::uuid, ${r.property_id ?? null}::uuid,
    ${r.what ?? null}, ${owner ?? null}::uuid, ${r.due_on ?? null}::date, ${from}, ${to}, ${stated}, ${r.on ?? null}::date,
    ${r.how_found ?? null}, ${r.from_stage ?? null}, ${toStage}, ${r.strength ?? null}, ${r.reason ?? null}, ${r.next_step_id ?? null}::uuid,
    ${mail?.mail_event ?? null}, ${mail?.due_source ?? null})
   on conflict do nothing returning id, status, ball_user_id, created_at`.execute(
		tx,
	);
	if (rows[0]) {
		await assignProposalRelease(tx, rows[0]);
		return { proposal_id: rows[0].id, status: rows[0].status };
	}
	const prior = await tx
		.selectFrom("proposal")
		.select(["id", "status"])
		.where("activity_id", "=", r.activity_id)
		.where("kind", "=", r.kind)
		.where(sql<boolean>`deal_id is not distinct from ${r.deal_id ?? null}::uuid and party_id is not distinct from ${r.party_id ?? null}::uuid
    and property_id is not distinct from ${r.property_id ?? null}::uuid and from_phase is not distinct from ${from} and to_phase is not distinct from ${to}
    and phase_stated = ${stated} and phase_on is not distinct from ${r.on ?? null}::date
    and next_step_id is not distinct from ${r.next_step_id ?? null}::uuid
    and what is not distinct from ${r.what ?? null} and owner_party_id is not distinct from ${owner ?? null}::uuid
    and due_on is not distinct from ${r.due_on ?? null}::date and how_found is not distinct from ${r.how_found ?? null}
    and from_stage is not distinct from ${r.from_stage ?? null} and to_stage is not distinct from ${toStage}`)
		.executeTakeFirst();
	if (!prior) return fail(409, "target_changed");
	return { proposal_id: prior.id, status: prior.status, existing: true };
}

export const proposalJobs = new Hono<NextSaveEnv>()
	.post("/proposals/email-lead", async (c) => {
		const stamp = c.get("stamp");
		if (stamp.job !== "mail_capture")
			return refuse(c, new Refusal(403, "unknown_job"));
		const owner = stamp.for_user;
		if (!owner) return refuse(c, new Refusal(422, "actor_not_provisioned"));
		return answerNextSave(
			c,
			"email-lead-proposal",
			(b) =>
				fit(b, emailLead, [
					"idempotency_key",
					"address",
					"summary",
					"first_seen_at",
					"message_ref",
					"applies_to",
					"confidence",
				]),
			async (tx, r) => {
				const address = r.address.trim().toLowerCase();
				const source = "outlook-intake";
				const sourceKey = `email-sha256:${owner}:${createHash("sha256").update(address).digest("hex")}`;
				const details = {
					message_ref: r.message_ref,
					message_id: r.message_id,
					conversation_id: r.conversation_id,
					first_seen_at: r.first_seen_at,
					reading: {
						applies_to: "new_matter",
						confidence: r.confidence,
						evidence_quote: r.evidence_quote ?? null,
					},
				};
				const {
					rows: [candidate],
				} = await sql<{ id: string }>`
					insert into candidate (source, source_key, source_row, name, qualification)
					select ${source}, ${sourceKey}, ${JSON.stringify(details)}::jsonb
						|| jsonb_build_object('address', ${address}::email_address),
						${r.display_name?.trim() || address}, ${r.summary}
					where not exists (select from party_email where address = ${address}::email_address)
					on conflict (source, source_key) do nothing returning id`.execute(tx);
				if (candidate) {
					const proposal = await tx
						.insertInto("proposal")
						.values({
							kind: "email_lead",
							candidate_id: candidate.id,
							proposed_by_job: "mail_capture",
							evidence: r.summary,
							changed_at: sql<string>`now()`,
						})
						.returning(["id", "status", "ball_user_id", "created_at"])
						.executeTakeFirstOrThrow();
					await assignProposalRelease(tx, proposal);
					return { proposal_id: proposal.id, status: proposal.status };
				}
				const prior = await tx
					.selectFrom("candidate")
					.leftJoin("proposal", "proposal.candidate_id", "candidate.id")
					.select([
						"candidate.id as candidate_id",
						"proposal.id as proposal_id",
						"proposal.status",
					])
					.where("candidate.source", "=", source)
					.where("candidate.source_key", "=", sourceKey)
					.executeTakeFirst();
				if (!prior) return { status: "known_party" };
				if (!prior.proposal_id)
					return { candidate_id: prior.candidate_id, status: "already_queued" };
				return {
					proposal_id: prior.proposal_id,
					status: prior.status,
					existing: true,
				};
			},
			(result) => (result.status === "pending" && !result.existing ? 201 : 200),
		);
	})
	.post("/proposals", async (c) => {
		return answerNextSave(
			c,
			"proposal-store",
			(b) =>
				fit(b, shape, ["idempotency_key", "kind", "activity_id", "evidence"]),
			async (tx, r) => {
				const stamp = c.get("stamp");
				const typed = await checkMailTask(tx, stamp, r);
				if (typed && "proposal_id" in typed) return typed;
				if (stamp.job === "mail_capture" && r.kind === "next_step") {
					if (
						!stamp.for_user ||
						(await needsDocReview(c.env.DATABASE?.connectionString, {
							owner_user_id: await userId(tx, stamp.for_user),
							activity_id: r.activity_id,
							deal_id: r.deal_id,
							kind: "next_step",
						}))
					)
						return routeMailReview(tx, r.activity_id, "next_step");
					if (
						r.deal_id &&
						r.what &&
						(await emailConfirmsRecordedEvent(tx, {
							activity_id: r.activity_id,
							deal_id: r.deal_id,
							what: r.what,
						}))
					)
						return { status: "already_confirmed" };
				}
				if (
					stamp.job === "mail_capture" &&
					r.kind === "file_to_deal" &&
					r.deal_id
				) {
					const receipt = await storeProposal(tx, r);
					if (receipt.status === "pending") {
						const decision = await decideAutomaticFiling(
							tx,
							r.activity_id,
							r.deal_id.toLowerCase(),
						);
						if (decision.outcome === "file")
							await linkActivity(
								tx,
								r.activity_id,
								[{ deal_id: decision.dealId }],
								"studio",
							);
					}
					return receipt;
				}
				return typed
					? storeProposal(
							tx,
							{
								...r,
								owner_party_id: typed.owner,
								...(typed.mail.due_on && { due_on: typed.mail.due_on }),
							},
							typed.mail,
						)
					: storeProposal(tx, r);
			},
			(result) => (result.proposal_id && !result.existing ? 201 : 200),
			undefined,
			undefined,
			async (tx, r, result) => {
				if (r.mail) await mailStillReadable(tx, c.get("stamp"), r.activity_id);
				return projectMailReview(tx, r, result);
			},
		);
	})
	.post("/proposals/:id/decision", (c) =>
		refuse(c, new Refusal(403, "user_decides")),
	);

async function isSelfNote(tx: Transaction<DB>, activity: string) {
	const { self_note } = await tx
		.selectNoFrom(storedSelfNote(sql.val(activity)).as("self_note"))
		.executeTakeFirstOrThrow();
	return self_note;
}

const MAIL_TASK_FIELDS = new Set([
	"idempotency_key",
	"kind",
	"activity_id",
	"evidence",
	"what",
	"deal_id",
	"party_id",
	"mail",
]);

// A typed mail task names one linked record; the Engine sets its owner and reuses the first task saved for that email.
async function checkMailTask(
	tx: Transaction<DB>,
	stamp: Stamp,
	r: Fitted<typeof shape>,
) {
	if (!r.mail) {
		if (r.kind === "next_step" && (await isSelfNote(tx, r.activity_id)))
			return fail(400, "invalid_field_value", { fields: ["mail"] });
		return null;
	}
	const owner = await mailPartner(tx, stamp);
	const extra = Object.keys(r).filter((field) => !MAIL_TASK_FIELDS.has(field));
	const target = r.deal_id
		? { kind: "deal" as const, id: r.deal_id }
		: r.party_id && { kind: "party" as const, id: r.party_id };
	if (
		r.kind !== "next_step" ||
		extra.length ||
		!r.what ||
		[...r.what].length > 500 ||
		!target ||
		(r.deal_id && r.party_id)
	)
		return fail(400, "invalid_field_value", { fields: [...extra, "mail"] });
	const mail = await checkTypedMail(tx, {
		...r,
		mail: r.mail,
		user_id: owner,
		kind: "next_step",
	});
	await lockSubject(tx, target);
	const prior = await tx
		.selectFrom("proposal")
		.select(["id", "status"])
		.where("kind", "=", "next_step")
		.where("proposed_by_job", "=", "mail_capture")
		.where("activity_id", "=", r.activity_id)
		// A decision restamps the row, so the partner may now be its decider or owner.
		.where(
			sql<boolean>`${owner}::uuid in (changed_for_user_id, decided_by_user_id, owner_party_id)`,
		)
		.where(sql<boolean>`deal_id is not distinct from ${r.deal_id ?? null}::uuid
			and party_id is not distinct from ${r.party_id ?? null}::uuid`)
		.orderBy("created_at")
		.orderBy("id")
		.executeTakeFirst();
	if (prior)
		return { proposal_id: prior.id, status: prior.status, existing: true };
	const eligible = await mailTargetEligible(tx, {
		activity_id: r.activity_id,
		user_id: owner,
		target,
		mail_event: mail.mail_event,
		open_work: true,
	});
	return eligible ? { owner, mail } : fail(409, "target_changed");
}

const filingKinds = ["file_to_deal", "possible_new_deal"];
const groupedDecisionKinds = [...filingKinds, "next_step"];
const opensStep = (kind: string) =>
	kind === "next_step" || kind === "workflow_step";

// A decision settles the pending siblings Home shows it in place of. Decisions and mail jobs take the same email locks first.
async function lockDecision(
	tx: Transaction<DB>,
	id: string,
	{
		grouped = false,
		exact = false,
		sourceUser = null,
	}: { grouped?: boolean; exact?: boolean; sourceUser?: string | null },
) {
	const { rows } = await sql<{ id: string; message_id: string | null }>`
		select sibling.id, coalesce(e.message_id, e.activity_id::text) as message_id
		from proposal clicked
		join proposal sibling on sibling.id = clicked.id or (${grouped} and sibling.status = 'pending'
			and ${decisionKey("sibling")} = ${decisionKey("clicked")}
			and ${decisionSource("sibling")} = ${decisionSource("clicked")}
			and ${sourceInMailbox(sql.ref("sibling.activity_id"), sql<string>`current_setting('engine.user_id')`)})
		left join candidate on candidate.id = sibling.candidate_id and sibling.kind = 'email_lead'
		left join email e on e.activity_id = sibling.activity_id
			or e.message_id = candidate.source_row->>'message_id'
		where clicked.id = ${id}::uuid
			and (${sourceUser}::uuid is null or proposal_partner_can_route(clicked, ${sourceUser}::uuid))
	`.execute(tx);
	for (const messageId of [
		...new Set(rows.map((row) => row.message_id)),
	].sort())
		if (messageId) await lockEmail(tx, messageId);
	if (exact) {
		const { rows: locked } = await sql<{
			id: string;
		}>`select sibling.id from proposal clicked
			join proposal sibling on sibling.activity_id = clicked.activity_id
			where clicked.id = ${id}::uuid and clicked.kind in ('file_to_deal', 'possible_new_deal')
				and sibling.kind in ('file_to_deal', 'possible_new_deal')
			order by sibling.id for update of sibling`.execute(tx);
		return locked
			.filter((row) => row.id === id.toLowerCase())
			.map((row) => row.id);
	}
	const { rows: locked } = await sql<{ id: string }>`
		select sibling.id from proposal sibling
		where sibling.id = any(${rows.map((row) => row.id)}::uuid[])
			and (sibling.id = ${id}::uuid or (sibling.status = 'pending' and not ${filedDealRequest("sibling")} and
				(sibling.kind <> 'file_to_deal' or
					${filingReviewNeeded(sql.ref("sibling.activity_id"), sql.ref("sibling.deal_id"))})))
		order by sibling.id for update
	`.execute(tx);
	const { rows: members } = await sql<{ id: string }>`
		select p.id from proposal p
		where p.id = any(${locked.map((row) => row.id)}::uuid[])
			and (p.id = ${id}::uuid or p.ball_user_id = knowledge_partner()
				and proposal_partner_can_route(p, knowledge_partner()))
	`.execute(tx);
	return members.map((row) => row.id);
}

// A card opened before the email was filed must not move it or create a second deal from a request the filing answered.
async function filedSinceShown(tx: Transaction<DB>, id: string) {
	const { rows } = await sql`
		select from proposal p where p.id = ${id}::uuid and ${filedDealRequest("p")}
	`.execute(tx);
	return rows.length > 0;
}

async function emailLeadSenderKnown(
	tx: Transaction<DB>,
	candidateId: string | null,
) {
	const candidate = await tx
		.selectFrom("candidate")
		.select(emailLeadSender(sql.ref("source_row")).as("address"))
		.where(sql<boolean>`id = ${candidateId}::uuid`)
		.forUpdate()
		.executeTakeFirst();
	if (!candidate?.address) return false;
	await lockAddress(tx, candidate.address);
	return !!(await tx
		.selectFrom("party_email")
		.select("id")
		.where("address", "=", candidate.address)
		.limit(1)
		.executeTakeFirst());
}

export const proposalHandoffs = new Hono<NextSaveEnv>().post(
	"/home/handoff",
	async (c): Promise<Response> => {
		if (!c.get("stamp")?.user)
			return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
		return answerNextSave(
			c,
			"proposal-handoff",
			(body) =>
				fit(body, handoff, [
					"idempotency_key",
					"proposal_id",
					"expected_ball_user_id",
					"expected_routing_revision",
					"recipient_id",
				]),
			async (tx, r) => {
				const {
					rows: [partner],
				} = await sql<{ id: string | null }>`
					select knowledge_partner() as id
				`.execute(tx);
				const actor = partner?.id;
				if (!actor)
					throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
				const recipient = r.recipient_id.toLowerCase();
				if (actor === recipient)
					return fail(400, "invalid_field_value", { fields: ["recipient_id"] });
				const locked = await lockDecision(tx, r.proposal_id, {
					sourceUser: actor,
				});
				if (!locked.length) return fail(404, "not_found");
				const {
					rows: [p],
				} = await sql<{
					status: string;
					holder: string | null;
					routing_revision: string;
					can_receive: boolean;
					target_kind: "deal" | "lead" | "vendor" | "proposal" | null;
					deal_id: string | null;
					party_id: string | null;
				}>`
					select p.status, p.ball_user_id as holder, p.routing_revision::text,
						proposal_partner_can_route(p, ${recipient}::uuid) as can_receive,
						case when p.deal_id is not null then 'deal'
							when p.party_id is null then 'proposal' else target.role end as target_kind,
						p.deal_id, case when p.deal_id is null then p.party_id end as party_id
					from proposal p
					left join lateral (
						select role from party_role where party_id = p.party_id and role in ('lead', 'vendor')
						order by role limit 1
					) target on true
					where p.id = ${r.proposal_id}::uuid and proposal_partner_can_route(p, ${actor}::uuid)
				`.execute(tx);
				if (!p) return fail(404, "not_found");
				if (
					p.status !== "pending" ||
					p.holder !== actor ||
					p.holder !== r.expected_ball_user_id.toLowerCase() ||
					p.routing_revision !== r.expected_routing_revision
				)
					return fail(409, "version_conflict", {
						error: "handoff_changed",
						hint: "Refresh the proposal before handing it off.",
					});
				if (!p.can_receive || !p.target_kind) return fail(404, "not_found");

				const updated = await tx
					.updateTable("proposal")
					.set({ ball_user_id: recipient })
					.where("id", "=", r.proposal_id)
					.returning([
						"id as proposal_id",
						sql<string>`routing_revision::text`.as("routing_revision"),
					])
					.executeTakeFirstOrThrow();
				const partner_ask_id = crypto.randomUUID();
				await tx
					.insertInto("partner_ask")
					.values({
						id: partner_ask_id,
						author_id: actor,
						recipient_id: recipient,
						target_kind: p.target_kind,
						deal_id: p.deal_id,
						party_id: p.party_id,
						proposal_id: updated.proposal_id,
					})
					.execute();
				await stagePartnerPing(tx, { id: partner_ask_id, recipient });
				return {
					ok: true,
					...updated,
					ball_user_id: recipient,
					partner_ask_id,
				};
			},
			(result) => {
				// The handoff contract returns the same body on a save-key replay.
				delete result.replayed;
				return 200;
			},
		);
	},
);

async function filingAlternatives(
	tx: Transaction<DB>,
	user: string,
	activity: string,
	selected: string,
	scope: "deal" | "vendor",
) {
	const questions = await homeFilingQuestions(tx, user, activity)
		.where(sql<boolean>`(p.id = ${selected}::uuid or not exists (
			select from partner_ask ask where ask.proposal_id = p.id and ask.resolved_at is null
		))`)
		.where(sql<boolean>`not exists (
			select from activity_about filed
			where ${scope} = 'deal' and filed.activity_id = p.activity_id and filed.deal_id is not null
				and filed.created_at <= p.created_at
				and p.created_at > (select created_at from proposal where id = ${selected}::uuid)
		)`)
		.execute();
	if (!questions.some((q) => q.id === selected)) return fail(404, "not_found");
	return questions
		.filter((q) => q.id !== selected && q.scope === scope)
		.map((q) => q.id);
}

type DecisionRequest = Fitted<typeof decision> & { proposal_id: string };

async function pendingDecision(
	tx: Transaction<DB>,
	r: DecisionRequest,
	group: boolean,
) {
	const clicked = await tx
		.selectFrom("proposal")
		.select("kind")
		.where("id", "=", r.proposal_id)
		.executeTakeFirst();
	const members = await lockDecision(tx, r.proposal_id, {
		exact: !!r.activity_id,
		grouped:
			group &&
			!(r.decision === "dismiss" && r.expected_version !== undefined) &&
			!r.activity_id &&
			!!clicked &&
			groupedDecisionKinds.includes(clicked.kind),
	});
	if (!members.includes(r.proposal_id.toLowerCase()))
		return fail(404, "not_found");
	const p = await tx
		.selectFrom("proposal as p")
		.leftJoin("activity as a", "a.id", "p.activity_id")
		.leftJoin("next_step as step", "step.id", "p.next_step_id")
		.selectAll("p")
		.select(ACTING_USER.as("actor"))
		.select(copiedCallStep.as("copied_call_step"))
		.select(
			sql<boolean>`exists (select from party_role r where r.party_id = p.party_id and r.role = 'lead')`.as(
				"lead_target",
			),
		)
		.where("p.id", "=", r.proposal_id)
		// A direct decision clears the mailbox stamp and records the owner as decider.
		.where(sql<boolean>`(p.kind <> 'email_lead' or
						coalesce(p.decided_by_user_id, p.changed_for_user_id) = ${ACTING_USER})`)
		.where(sql<boolean>`(${filingScope("p")} is null or
						${sourceInMailbox(sql.ref("p.activity_id"), ACTING_USER)})`)
		.where(
			sql<boolean>`(p.status = 'pending' or p.activity_kind is distinct from 'call'
							or ${decidableCallProposal(ACTING_USER)}
							or (p.kind = 'next_step' and p.owner_party_id = ${ACTING_USER})
							or (p.kind = 'next_step_done' and step.owner_party_id = ${ACTING_USER}
								and (p.status <> 'pending' or step.status = 'open')))`,
		)
		// A stale note or meeting hold can predate holder backfill.
		.where(
			sql<boolean>`(p.status <> 'pending' or case
							when ${r.decision} = 'accept' and p.kind = 'next_step_done'
								and p.activity_kind in ('note', 'meeting')
								and step.status <> 'open' and step.owner_party_id = knowledge_partner()
							then coalesce(p.ball_user_id, step.owner_party_id) = knowledge_partner()
								and proposal_partner_can_route(jsonb_populate_record(p, '{"status":"accepted"}'), knowledge_partner())
							else p.ball_user_id = knowledge_partner()
								and proposal_partner_can_route(p, knowledge_partner()) end)`,
		)
		.executeTakeFirst();
	if (!p) return fail(404, "not_found");
	if (r.expected_version !== undefined && p.changed_at !== r.expected_version)
		return fail(409, "version_conflict");
	if (
		r.activity_id &&
		(p.activity_kind !== "email" ||
			!filingKinds.includes(p.kind) ||
			p.activity_id !== r.activity_id.toLowerCase())
	)
		return fail(409, "version_conflict");
	if (p.status !== "pending")
		return fail(409, "already_decided", {
			status: p.status,
			decided_by: p.decided_by_user_id,
		});
	if (r.decision === "accept" && (await filedSinceShown(tx, p.id)))
		return fail(409, "version_conflict");
	if (p.kind === "workflow_step" && p.deal_id && p.todo_key) {
		await tx
			.selectFrom("deal")
			.select("id")
			.where("id", "=", p.deal_id)
			.forUpdate()
			.execute();
		if ((await readWorkflowSuggestionStep(tx, p.deal_id))?.todo !== p.todo_key)
			return fail(409, "version_conflict");
	}

	return { p, members };
}

async function writeDecision(
	tx: Transaction<DB>,
	r: DecisionRequest,
	members: string[],
	replaced: string[],
	filing: boolean,
	party: { role: "client" | "lead"; id: string } | null,
) {
	const accepts = r.decision === "accept";
	if (filing) {
		const settlement = r.activity_id ? "selected_only" : "on";
		await sql`select set_config('engine.attention_holder_settlement', ${settlement}, true)`.execute(
			tx,
		);
	}
	return sql<{
		id: string;
		status: string;
		decided_at: string;
		filed_deal_id: string | null;
		merged_step_id: string | null;
	}>`update proposal
   set status = case when id = any(${replaced}::uuid[]) then 'dismissed' else ${accepts ? "accepted" : "dismissed"} end,
    filed_deal_id = ${accepts ? (r.deal_id ?? null) : null}::uuid,
	${r.vendor_id ? sql`filed_vendor_id = ${r.vendor_id}::uuid,` : sql``}
	${party ? sql`filed_party_id = ${party.id}::uuid, filed_party_role = ${party.role},` : sql``}
    filing_reason = ${accepts ? (r.reason ?? null) : null},
    dismiss_reason = case when id = any(${replaced}::uuid[]) then ${replacedStepReason}
     else ${accepts ? null : (r.reason?.trim() ?? null)} end where id = any(${members}::uuid[])
   returning id, status, decided_at::text, filed_deal_id, merged_step_id`.execute(
		tx,
	);
}

export async function dismissHomeProposal(
	tx: Transaction<DB>,
	proposal_id: string,
	idempotency_key: string,
	activity_id?: string,
) {
	const request: DecisionRequest = {
		proposal_id,
		idempotency_key,
		decision: "dismiss",
		reason: "Not needed",
		...(activity_id && { activity_id }),
	};
	const { p, members } = await pendingDecision(tx, request, false);
	const filing = filingKinds.includes(p.kind);
	if (filing !== !!activity_id) return fail(409, "version_conflict");
	const {
		rows: [result],
	} = await writeDecision(tx, request, members, [], filing, null);
	if (!result) return fail(409, "version_conflict");
	await recordSignal(tx, "drop_proposal", `drop_proposal/${p.id}`);
	return result;
}

type PendingProposal = Awaited<ReturnType<typeof pendingDecision>>["p"];
type FilingParty = { role: "client" | "lead"; id: string };

async function checkAcceptanceEvidence(
	tx: Transaction<DB>,
	p: PendingProposal,
	reader: string | undefined,
) {
	// A handoff clears the mailbox stamp; a typed task keeps its mailbox partner as owner.
	const guidanceOwner = p.mail_event ? p.owner_party_id : p.changed_for_user_id;
	if (
		p.kind === "email_lead" &&
		(await emailLeadSenderKnown(tx, p.candidate_id))
	)
		return fail(409, "version_conflict", {
			rule: "email_lead_sender_known",
		});
	if (
		p.kind === "next_step" &&
		p.activity_kind === "email" &&
		p.proposed_by_job === "mail_capture" &&
		(!p.activity_id ||
			!guidanceOwner ||
			(await needsDocReview(reader, {
				owner_user_id: guidanceOwner,
				activity_id: p.activity_id,
				deal_id: p.deal_id ?? undefined,
				kind: "next_step",
			})))
	)
		return fail(409, "version_conflict", { reason: "review_in_doc" });
	if (
		p.kind === "next_step" &&
		p.activity_kind === "email" &&
		!p.mail_event &&
		p.activity_id &&
		(await isSelfNote(tx, p.activity_id))
	)
		return fail(409, "version_conflict", {
			reason: "mail_source_changed",
		});
	if (
		p.mail_event &&
		!(await mailStatementCurrent(tx, {
			activity_id: p.activity_id ?? "",
			user_id: p.owner_party_id ?? "",
			evidence: p.evidence,
			mail_event: p.mail_event,
			target: p.deal_id
				? { kind: "deal", id: p.deal_id }
				: { kind: "party", id: p.party_id ?? "" },
		}))
	)
		return fail(409, "version_conflict", {
			reason: "mail_source_changed",
		});
}

async function checkAcceptanceTarget(tx: Transaction<DB>, p: PendingProposal) {
	if (p.kind === "phase_move" && p.deal_id) {
		const d = await dealNow(tx, p.deal_id);
		if (
			d.phase !== p.from_phase ||
			(!p.phase_stated &&
				p.proposed_by_job !== "old_system" &&
				phaseMove(d.phase, d.kind, p.evidence) !== p.to_phase)
		)
			return fail(409, "version_conflict", { current_phase: d.phase });
	}
	if (p.kind === "lead_stage_move" && p.party_id) {
		const lead = await tx
			.selectFrom("party_role")
			.select("stage")
			.where("party_id", "=", p.party_id)
			.where("role", "=", "lead")
			.forUpdate()
			.executeTakeFirst();
		if (lead?.stage !== p.from_stage)
			return fail(409, "version_conflict", {
				current_stage: lead?.stage ?? null,
			});
	}
}

function checkFilingRequest(
	p: PendingProposal,
	r: DecisionRequest,
	filing: boolean,
	party: FilingParty | null,
) {
	const accepts = r.decision === "accept";
	const destinations = [r.deal_id, r.vendor_id, r.client_id, r.lead_id].filter(
		Boolean,
	).length;
	if (
		(r.edits && !opensStep(p.kind)) ||
		(destinations && (!accepts || !filing || destinations !== 1)) ||
		(accepts && r.activity_id && !destinations) ||
		(party && !r.activity_id) ||
		(r.vendor_id && (!p.filing_scope || p.filing_scope === "deal")) ||
		(accepts && p.filing_scope === "vendor" && !r.vendor_id) ||
		(r.reason && accepts && (!filing || party || r.vendor_id))
	)
		return fail(422, "invalid_field_value");
}

async function prepareFiling(
	tx: Transaction<DB>,
	p: PendingProposal,
	r: DecisionRequest,
	filing: boolean,
) {
	const accepts = r.decision === "accept";
	const party: { role: "client" | "lead"; id: string } | null = r.client_id
		? { role: "client", id: r.client_id }
		: r.lead_id
			? { role: "lead", id: r.lead_id }
			: null;
	checkFilingRequest(p, r, filing, party);
	const alternatives =
		accepts && r.activity_id
			? await filingAlternatives(
					tx,
					p.actor,
					r.activity_id,
					p.id,
					r.vendor_id ? "vendor" : "deal",
				)
			: [];
	if (party) {
		const { rows } =
			await sql`select from party_role r where r.party_id = ${party.id}::uuid
				and r.role = ${party.role} and ${eligibleFilingParty} for share`.execute(
				tx,
			);
		if (!rows.length) return fail(422, "invalid_field_value");
	}
	const filingDeal = party || r.vendor_id ? null : (r.deal_id ?? p.deal_id);
	if (r.decision === "accept" && filing && filingDeal) {
		await dealNow(tx, filingDeal);
	}

	return { party, alternatives };
}

async function settleFilingAlternatives(
	tx: Transaction<DB>,
	alternatives: string[],
	actor: string,
) {
	if (alternatives.length) {
		const settled = await tx
			.updateTable("proposal")
			.set({ status: "superseded" })
			.where("id", "in", alternatives)
			.where("status", "=", "pending")
			.where("ball_user_id", "=", actor)
			.executeTakeFirstOrThrow();
		if (settled.numUpdatedRows !== BigInt(alternatives.length))
			return fail(409, "version_conflict");
	}
}

const callStep = (p: PendingProposal) =>
	p.deal_id !== null && p.activity_kind === "call";
const leadStep = (p: PendingProposal) =>
	p.kind === "next_step" &&
	p.lead_target &&
	p.party_id !== null &&
	p.deal_id === null &&
	p.property_id === null;

async function prepareLeadStep(
	tx: Transaction<DB>,
	p: PendingProposal,
	r: DecisionRequest,
	party: string,
	owner: string | null,
) {
	const current = await lockOrdinaryLeadStep(tx, party, owner);
	const currentVersion = current
		? ((await latestChange(tx, "next_step", current.id)) ?? 0)
		: null;
	const seen = r.seen_current_step;
	if (
		seen !== undefined &&
		(seen?.next_step_id.toLowerCase() !== current?.id ||
			(seen && seen.change_id !== currentVersion))
	)
		return fail(409, "version_conflict", { current_version: currentVersion });
	if (current && sameLeadFollowUp(current.what, r.edits?.what ?? p.what))
		return { merge: current.id, replaced: false };
	if (current && seen === undefined)
		return fail(409, "open_step_exists", {
			next_step_id: current.id,
			current_version: currentVersion,
			current_step: {
				next_step_id: current.id,
				what: current.what,
				due_on: current.due_on,
				change_id: currentVersion,
			},
		});
	const due = r.edits?.due_on;
	if (!(due === undefined ? p.due_on : due))
		return fail(400, "missing_required", { fields: ["due_on"] });
	if (current) await cancelCurrentStep(tx, { kind: "party", id: party }, owner);
	return { merge: null, replaced: Boolean(current) };
}

async function prepareDealStep(
	tx: Transaction<DB>,
	p: PendingProposal,
	r: DecisionRequest,
	dealId: string,
	owner: string | null,
) {
	const callFollowUp = callStep(p);
	const wanted = { dealId, owner, what: r.edits?.what ?? p.what };
	const existing = await lockOpenDealStep(tx, { ...wanted, callFollowUp });
	const ordinary =
		callFollowUp && !existing
			? await lockOpenDealStep(tx, { ...wanted, callFollowUp: false })
			: undefined;
	const merged = existing?.matches
		? existing
		: ordinary?.matches
			? ordinary
			: undefined;
	const seen = r.seen_current_step;
	if (seen !== undefined) {
		const current_version = merged
			? ((await latestChange(tx, "next_step", merged.id)) ?? 0)
			: null;
		if (
			seen?.next_step_id.toLowerCase() !== merged?.id ||
			(seen && seen.change_id !== current_version)
		)
			return fail(409, "version_conflict", { current_version });
	}
	if (merged) return { merge: merged.id, replaced: false };
	if (existing && (callFollowUp || p.copied_call_step))
		return fail(409, "open_step_exists", { next_step_id: existing.id });
	if (existing)
		await cancelCurrentStep(tx, { kind: "deal", id: dealId }, owner);
	return { merge: null, replaced: Boolean(existing) };
}

async function saveProposedStep(
	tx: Transaction<DB>,
	p: PendingProposal,
	r: DecisionRequest,
	write: () => ReturnType<typeof writeDecision>,
) {
	const ownerEdit = r.edits?.owner_party_id;
	const owner = isUuid(ownerEdit) ? ownerEdit : p.owner_party_id;
	const callFollowUp = callStep(p);
	if (leadStep(p) && r.edits?.due_on === null)
		return fail(400, "missing_required", { fields: ["due_on"] });
	return saveOpenStep(
		tx,
		{
			...p,
			owner_party_id: owner,
			call_activity_id: callFollowUp ? p.activity_id : null,
		},
		async () => {
			const preparation =
				p.party_id && leadStep(p)
					? await prepareLeadStep(tx, p, r, p.party_id, owner)
					: p.deal_id && (callFollowUp || p.activity_kind === "meeting")
						? await prepareDealStep(tx, p, r, p.deal_id, owner)
						: { merge: null, replaced: false };
			if (preparation.merge)
				await sql`select set_config('engine.proposal_merged_step', ${preparation.merge}, true)`.execute(
					tx,
				);
			else if (isUuid(ownerEdit))
				await sql`select set_config('engine.proposal_step_owner', ${ownerEdit}, true)`.execute(
					tx,
				);
			const { rows } = await write();
			if (preparation.merge)
				await sql`select set_config('engine.proposal_merged_step', '', true)`.execute(
					tx,
				);
			return { rows, replaced: preparation.replaced };
		},
	);
}

type WrittenDecision = Awaited<
	ReturnType<typeof writeDecision>
>["rows"][number];

async function saveStepEdits(
	tx: Transaction<DB>,
	p: PendingProposal,
	r: DecisionRequest,
	decided: WrittenDecision | undefined,
	docWork: boolean,
) {
	const { what, due_on } = r.edits ?? {};
	let stepDue = due_on;
	if (decided?.merged_step_id && (!docWork || due_on === undefined)) {
		if (leadStep(p)) {
			if (!stepDue || stepDue === p.due_on) stepDue = undefined;
		} else if (p.due_source !== "stated") stepDue = undefined;
		else if (stepDue === undefined) stepDue = p.due_on;
	}
	if (what !== undefined || stepDue !== undefined)
		await tx
			.updateTable("next_step")
			.set({ what, due_on: stepDue })
			.where("id", "=", decided?.merged_step_id ?? p.id)
			.execute();
}

async function createdProposalRecord(
	tx: Transaction<DB>,
	p: PendingProposal,
	stepId: string,
) {
	if (p.kind === "next_step_done") return {};
	if (opensStep(p.kind)) return { next_step_id: stepId };
	if (p.kind === "phase_move") return { deal_id: p.deal_id };
	if (p.candidate_id) {
		const candidate = await tx
			.selectFrom("candidate")
			.select("promoted_party_id")
			.where("id", "=", p.candidate_id)
			.executeTakeFirstOrThrow();
		return { party_id: candidate.promoted_party_id };
	}
	if (p.kind === "log_call") {
		const note = await tx
			.selectFrom("activity")
			.select("id")
			.where("id", "=", p.id)
			.executeTakeFirst();
		return { activity_id: note?.id ?? p.activity_id };
	}
	return { activity_id: p.activity_id };
}

async function proposalReceipt(
	tx: Transaction<DB>,
	p: PendingProposal,
	r: DecisionRequest,
	decided: WrittenDecision | undefined,
) {
	const accepts = r.decision === "accept";
	const stepId = decided?.merged_step_id ?? p.id;
	const created = accepts ? await createdProposalRecord(tx, p, stepId) : {};
	return {
		proposal_id: p.id,
		status: decided?.status ?? null,
		decided_at: decided?.decided_at ?? null,
		created,
		...(p.next_step_id && { next_step_id: p.next_step_id }),
		...(accepts && p.kind === "next_step_done" && p.next_step_id
			? await repeatSuccessor(tx, p.next_step_id)
			: {}),
	} satisfies ProposalDecisionReceipt;
}

async function nextStepUndo(tx: Transaction<DB>, id: string) {
	const change_id = await latestChange(tx, "next_step", id);
	return change_id === null ? null : { next_step_id: id, change_id };
}

export async function decideProposal(
	tx: Transaction<DB>,
	r: DecisionRequest,
	{
		reader,
		docWork = false,
	}: { reader?: string | undefined; docWork?: boolean },
) {
	const { p, members } = await pendingDecision(tx, r, !docWork);
	const accepts = r.decision === "accept";
	if (accepts) await checkAcceptanceEvidence(tx, p, reader);
	if (
		r.seen_current_step !== undefined &&
		(!accepts || p.kind !== "next_step" || (!callStep(p) && !leadStep(p)))
	)
		return fail(400, "invalid_field_value", { fields: ["seen_current_step"] });
	const filing = filingKinds.includes(p.kind);
	const { party, alternatives } = await prepareFiling(tx, p, r, filing);
	if (accepts) await checkAcceptanceTarget(tx, p);
	// Accepting saves one step, so the person's other suggested steps on the thread are recorded as replaced.
	const siblings =
		accepts && p.kind === "next_step"
			? members.filter((id) => id !== p.id)
			: [];
	const write = () => writeDecision(tx, r, members, siblings, filing, party);
	const saved =
		accepts && opensStep(p.kind)
			? await saveProposedStep(tx, p, r, write)
			: await write();
	const decided = saved.rows.find((row) => row.id === p.id);
	if (!decided && (r.activity_id || docWork))
		return fail(409, "version_conflict");
	await settleFilingAlternatives(tx, alternatives, p.actor);
	if (accepts) await saveStepEdits(tx, p, r, decided, docWork);
	else if (r.reason?.trim())
		await recordSignal(tx, "drop_proposal", `drop_proposal/${p.id}`);
	const receipt = await proposalReceipt(tx, p, r, decided);
	const undo =
		docWork &&
		"replaced" in saved &&
		!saved.replaced &&
		!decided?.merged_step_id
			? await nextStepUndo(tx, p.id)
			: null;
	return { receipt, undo };
}

export const proposalDecisions = new Hono<NextSaveEnv>().post(
	"/proposals/:id/decision",
	(c) =>
		answerNextSave(
			c,
			"proposal-decide",
			(b) => {
				if (new URL(c.req.url).searchParams.has("cover"))
					return new Refusal(403, "AUTHORIZATION_REFUSED");
				const proposal_id = c.req.param("id");
				if (!isUuid(proposal_id)) return new Refusal(404, "not_found");
				const parsed = fit(b, decision, ["idempotency_key", "decision"]);
				return parsed instanceof Refusal ? parsed : { ...parsed, proposal_id };
			},
			async (tx, r) =>
				(
					await decideProposal(tx, r, {
						reader: c.env.DATABASE?.connectionString,
					})
				).receipt,
		),
);

proposalDecisions.get("/proposals/:id", async (c) => {
	const id = c.req.param("id");
	if (!isUuid(id)) return refuse(c, new Refusal(404, "not_found"));
	const dealId = c.req.query("deal_id");
	if (dealId !== undefined && !isUuid(dealId))
		return refuse(
			c,
			new Refusal(400, "invalid_field_value", { fields: ["deal_id"] }),
		);
	return answerNextRead(c, "read-proposal", (tx, userId) =>
		readProposal(tx, userId, id, dealId),
	);
});
