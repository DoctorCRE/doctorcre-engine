import type { Context } from "hono";
import { sql, type Transaction } from "kysely";
import type { DealDecisions } from "../shared/doc-deal-decisions.ts";
import type {
	HomeCardDropReceipt,
	HomeCardDropRequest,
} from "../shared/home-triage.ts";
import { lockEmail } from "./activity/next-record.ts";
import { checkFields, Refusal, refuse } from "./answer.ts";
import { attentionReleaseAllows } from "./attention-sweeps.ts";
import type { JsonObject } from "./database.d.ts";
import {
	isExclusionTarget,
	NOT_MINE,
	saveExclusionRule,
} from "./doc-exclusion-rules.ts";
import { recordSignal, replyDrop } from "./doc-preference-learning.ts";
import { readyWorkSql } from "./doc-rank.ts";
import { reasonlessDrop } from "./home-drop-reasons.ts";
import {
	decisionKey,
	decisionSource,
	sourceInMailbox,
} from "./home-email-thread.ts";
import { readHomeDealDecisions } from "./home-inbox-priorities.ts";
import {
	authorizedProposalRoutes,
	type HomeReviewLink,
	readHomeReviewCards,
	readProposal,
	visibleProposalDetail,
} from "./home-inbox-review.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import { ACTING_USER } from "./next-save.ts";
import { changePendingDraft, lockDraftConversation } from "./reply-drafts.ts";
import {
	fit,
	fitting,
	isStoredText,
	isUuid,
	optional,
	orNull,
} from "./request-shape.ts";
import { SaveRefusal } from "./save.ts";
import { isArguments } from "./save-door.ts";

type Tx = Transaction<DB>;
type Card = Awaited<ReturnType<typeof readHomeReviewCards>>[number];
type Member = HomeCardDropRequest["proposals"][number];
type Covered = DealDecisions["decisions"][number]["covered"][number];
type Review = {
	card: Card;
	draft: HomeCardDropRequest["draft"];
	proposals: Member[];
	coveredProposalIds: string[];
};

const fail = (refusal: Refusal): never => {
	throw new SaveRefusal(refusal);
};
const conflict = () => fail(new Refusal(409, "version_conflict"));
const decimal = (value: unknown): value is string =>
	typeof value === "string" && /^\d+$/.test(value);
const positive = (value: unknown): value is number =>
	typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const proposal = fitting({
	id: isUuid,
	activity_id: orNull(isUuid),
	routing_revision: decimal,
});
const reason = (value: unknown): value is string =>
	isStoredText(value) && value.trim().length <= 500;
const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);

function itemAnchor(value: string): HomeReviewLink | undefined {
	const [kind, id, extra] = value.split(":");
	if (
		(kind === "reply_draft" || kind === "suggestion") &&
		isUuid(id) &&
		extra === undefined
	)
		return { kind, id: id.toLowerCase() };
}

function cardId(value: unknown): value is string {
	if (typeof value !== "string") return false;
	const [kind, id, extra] = value.split(":");
	return (
		extra === undefined &&
		((kind === "email" &&
			typeof id === "string" &&
			/^[a-f0-9]{32}$/.test(id)) ||
			((kind === "reply_draft" ||
				kind === "email" ||
				kind === "call" ||
				kind === "meeting") &&
				isUuid(id)))
	);
}

function parse(body: JsonObject): HomeCardDropRequest | Refusal {
	const request = fit(
		body,
		{
			idempotency_key: isUuid,
			card_id: cardId,
			item_id: (value): value is string =>
				typeof value === "string" && !!itemAnchor(value),
			base_version: (value): value is string =>
				typeof value === "string" && /^\d+:\d+:(inbox|snoozed)$/.test(value),
			draft: orNull(fitting({ id: isUuid, version: positive })),
			proposals: (value): value is Member[] =>
				Array.isArray(value) && value.every(proposal),
			reason: optional(reason),
			remember: optional(orNull(isExclusionTarget)),
		},
		[
			"idempotency_key",
			"card_id",
			"item_id",
			"base_version",
			"draft",
			"proposals",
		],
	);
	if (request instanceof Refusal) return request;
	const ids = new Set(request.proposals.map(({ id }) => id.toLowerCase()));
	if (ids.size !== request.proposals.length || (!ids.size && !request.draft))
		return new Refusal(400, "invalid_field_value", {
			fields: ["proposals", "draft"],
		});
	return request;
}

async function anchorScope(tx: Tx, user: string, anchor: HomeReviewLink) {
	if (anchor.kind === "reply_draft") {
		const draft = await tx
			.selectFrom("reply_draft")
			.select("email_activity_id")
			.where("id", "=", anchor.id)
			.where("owner_user_id", "=", user)
			.where(
				sourceInMailbox(sql.ref("email_activity_id"), user, {
					requireMailbox: true,
				}),
			)
			.executeTakeFirst();
		if (draft)
			return {
				kind: "email_sources" as const,
				activityIds: [draft.email_activity_id],
			};
	} else {
		const accessible =
			await sql`select from proposal p where p.id = ${anchor.id}::uuid
			and p.kind <> 'email_lead' and proposal_partner_can_route(p, ${user}::uuid)
			and (p.activity_kind <> 'email' or ${sourceInMailbox(sql.ref("p.activity_id"), user, { requireMailbox: true })})
			and (${user}::uuid in (p.ball_user_id, p.decided_by_user_id) or exists (
				select from change where table_name = 'proposal' and record = jsonb_build_object('id', p.id)
					and old_value->>'ball_user_id' = ${user})
			)`.execute(tx);
		if (accessible.rows.length) return anchor;
	}
	return fail(new Refusal(404, "not_found"));
}

function coverageKey(kind: string, id: string) {
	return `${kind}:${id}`;
}

function coverage(
	decisions: DealDecisions,
	versions: Map<string, string | null>,
) {
	const excluded = new Set<string>();
	const cover = ({ kind, id, version }: Covered) => {
		const key = coverageKey(kind, id);
		if (versions.has(key) && versions.get(key) !== String(version)) conflict();
		excluded.add(key);
	};
	for (const decision of new Map(
		decisions.decisions.map((decision) => [decision.key, decision]),
	).values())
		for (const member of decision.covered) cover(member);
	for (const draft of decisions.withdrawn)
		if (draft.kind === "reply")
			cover({ kind: "reply", id: draft.id, version: draft.revision });
	return excluded;
}

function displayVersion(row: object) {
	if (
		"version" in row &&
		(typeof row.version === "string" || typeof row.version === "number")
	)
		return String(row.version);
	return null;
}

function reviewDraft(card: Card) {
	if ("reply_draft_id" in card)
		return {
			id: card.reply_draft_id,
			version: card.source_version,
			status: card.reply_draft_status,
		};
	return card.fallback_reply_draft;
}

function projectedReview(
	card: Card,
	decisions: DealDecisions,
	askedByWork: string[],
): Review | undefined {
	const suggestions = card.suggestions ?? [];
	const filings = card.filing_members ?? [];
	const shownDraft = reviewDraft(card);
	const versions = new Map<string, string | null>();
	if (shownDraft)
		versions.set(coverageKey("reply", shownDraft.id), shownDraft.version);
	for (const row of suggestions)
		versions.set(coverageKey("proposal", row.id), displayVersion(row));
	for (const row of filings) {
		const key = coverageKey("proposal", row.proposal_id);
		versions.set(key, displayVersion(row) ?? versions.get(key) ?? null);
	}
	const covered = coverage(decisions, versions);
	for (const id of askedByWork) covered.add(coverageKey("proposal", id));
	const pendingDraft =
		shownDraft?.status === "pending"
			? { id: shownDraft.id, version: Number(shownDraft.version) }
			: null;
	const draft =
		pendingDraft && !covered.has(coverageKey("reply", pendingDraft.id))
			? pendingDraft
			: null;
	const activeSuggestions = suggestions.filter(
		({ id }) => !covered.has(coverageKey("proposal", id)),
	);
	const activeFilings = filings.filter(
		({ proposal_id }) => !covered.has(coverageKey("proposal", proposal_id)),
	);
	const proposals = new Map(
		activeSuggestions.map(({ id, activity_id, routing_revision }) => [
			id,
			{ id, activity_id, routing_revision },
		]),
	);
	for (const {
		proposal_id: id,
		activity_id,
		routing_revision,
	} of activeFilings)
		proposals.set(id, { id, activity_id, routing_revision });
	if (!draft && !proposals.size) return;
	const trimmed =
		covered.size > 0 &&
		(draft !== pendingDraft ||
			activeSuggestions.length !== suggestions.length ||
			activeFilings.length !== filings.length);
	const first = activeFilings[0]?.proposal_id ?? activeSuggestions[0]?.id;
	const item_id =
		trimmed && first && (!draft || card.item_id.startsWith("suggestion:"))
			? `suggestion:${first}`
			: card.item_id;
	return {
		card: { ...card, item_id },
		draft,
		proposals: [...proposals.values()].sort(byId),
		coveredProposalIds: [...covered]
			.filter((key) => key.startsWith("proposal:"))
			.map((key) => key.slice("proposal:".length)),
	};
}

function matches(
	review: Review,
	itemId: string,
	request: HomeCardDropRequest,
	requested: Member[],
) {
	// A trimmed card keeps its own name while the member it names is still there.
	const anchors = [review.card.item_id];
	if (review.proposals.some(({ id }) => itemId === `suggestion:${id}`))
		anchors.push(itemId);
	return (
		anchors.includes(request.item_id) &&
		(review.draft?.id ?? null) === (request.draft?.id.toLowerCase() ?? null) &&
		review.draft?.version === request.draft?.version &&
		review.proposals.length === requested.length &&
		review.proposals.every(
			(p, i) =>
				p.id === requested[i]?.id &&
				p.activity_id === requested[i]?.activity_id &&
				p.routing_revision === requested[i]?.routing_revision,
		)
	);
}

async function currentReview(
	tx: Tx,
	user: string,
	request: HomeCardDropRequest,
	scope: HomeReviewLink | { kind: "email_sources"; activityIds: string[] },
	now: string,
) {
	const cards = await readHomeReviewCards(
		tx,
		user,
		null,
		true,
		scope,
		now,
		undefined,
		true,
	);
	const decisions = await readHomeDealDecisions(tx, user, now);
	const { rows: work } = await readyWorkSql(ACTING_USER).execute(tx);
	const askedByWork = work.flatMap((item) => item.suggestion_ids);
	const requested = request.proposals
		.map((p) => ({
			...p,
			id: p.id.toLowerCase(),
			activity_id: p.activity_id?.toLowerCase() ?? null,
		}))
		.sort(byId);
	for (const card of cards) {
		if (
			card.card_id !== request.card_id ||
			card.base_version !== request.base_version ||
			card.disposition !== "inbox" ||
			card.waiting_reason
		)
			continue;
		// Home leaves out the steps ready Doc work asks; Inbox, which has no Doc work, shows the whole card.
		for (const asked of [askedByWork, []]) {
			const review = projectedReview(card, decisions, asked);
			if (review && matches(review, card.item_id, request, requested))
				return review;
		}
	}
	return conflict();
}

const usableProposal = (user: string, now: string) => sql<boolean>`
	${visibleProposalDetail(user)} and p.kind <> 'email_lead'
	and (p.activity_kind <> 'email' or ${sourceInMailbox(sql.ref("p.activity_id"), user, { requireMailbox: true })})
	and ${attentionReleaseAllows(user, "proposal", sql.ref("p.id"), now)}
	and not exists (select from home_mark m where m.user_id = ${user} and m.proposal_id = p.id
		and (m.disposition = 'dropped' or m.snoozed_until > ${now}::timestamptz or m.waiting_on_party_id is not null))
`;

function pendingMembers(tx: Tx, user: string, review: Review, now: string) {
	const ids = review.proposals.map(({ id }) => id);
	return sql<Member & { message_id: string | null; activity_kind: string }>`
		select p.id, p.activity_id, p.activity_kind, route.routing_revision,
			coalesce(e.message_id, e.activity_id::text) as message_id
		from proposal p
		left join activity a on a.id = p.activity_id
		left join next_step step on step.id = p.next_step_id
		left join email e on e.activity_id = p.activity_id
		join ${authorizedProposalRoutes} route on route.proposal_id = p.id and route.ball_user_id = ${user}::uuid
		where ${usableProposal(user, now)} and p.id <> all(${review.coveredProposalIds}::uuid[]) and (
			p.id = any(${ids}::uuid[]) or (p.kind = 'next_step' and exists (
				select from proposal displayed where displayed.id = any(${ids}::uuid[])
					and displayed.kind = 'next_step' and ${decisionSource("displayed")} = ${decisionSource("p")}
					and ${decisionKey("displayed")} = ${decisionKey("p")}
			)))
		order by p.id
	`
		.execute(tx)
		.then(({ rows }) => rows);
}

async function lockReview(
	tx: Tx,
	user: string,
	review: Review,
	members: Awaited<ReturnType<typeof pendingMembers>>,
) {
	const source = review.card.source_activity;
	const draftId = reviewDraft(review.card)?.id;
	const draft = draftId
		? await tx
				.selectFrom("reply_draft")
				.select(["id", "email_activity_id"])
				.where("id", "=", draftId)
				.where("owner_user_id", "=", user)
				.executeTakeFirst()
		: undefined;
	const activityIds = [
		draft?.email_activity_id,
		source?.kind === "email" ? source.id : null,
	].filter(isUuid);
	const mailRows = await tx
		.selectFrom("email")
		.select(sql<string>`coalesce(message_id, activity_id::text)`.as("key"))
		.where(sql<boolean>`activity_id = any(${activityIds}::uuid[])`)
		.limit(activityIds.length)
		.execute();
	const keys = new Set([
		...mailRows.map(({ key }) => key),
		...members.flatMap(({ message_id }) => (message_id ? [message_id] : [])),
	]);
	for (const key of [...keys].sort()) await lockEmail(tx, key);
	if (draft)
		await lockDraftConversation(tx, {
			activity_id: draft.email_activity_id,
			owner_user_id: user,
		});
	const lockedDraft =
		draft &&
		(await tx
			.selectFrom("reply_draft")
			.select(["id", "owner_user_id", "revision", "status"])
			.where("id", "=", draft.id)
			.where("owner_user_id", "=", user)
			.forUpdate()
			.executeTakeFirst());
	if (draftId && !lockedDraft) return conflict();
	await tx
		.selectFrom("proposal")
		.select("id")
		.where(sql<boolean>`id = any(${members.map(({ id }) => id)}::uuid[])`)
		.orderBy("id")
		.limit(members.length)
		.forUpdate()
		.execute();
	return lockedDraft;
}

async function verifyMembers(
	tx: Tx,
	user: string,
	review: Review,
	now: string,
	locked: Awaited<ReturnType<typeof pendingMembers>>,
) {
	const members = await pendingMembers(tx, user, review, now);
	if (
		members.length !== locked.length ||
		members.some(
			(p, i) =>
				p.id !== locked[i]?.id ||
				p.routing_revision !== locked[i]?.routing_revision ||
				p.activity_id !== locked[i]?.activity_id ||
				p.message_id !== locked[i]?.message_id,
		)
	)
		return conflict();
	const ids = new Set(members.map(({ id }) => id));
	if (review.proposals.some(({ id }) => !ids.has(id))) return conflict();
	for (const { id, activity_id, activity_kind } of members) {
		const detail = await readProposal(
			tx,
			user,
			id,
			undefined,
			activity_kind === "email" ? (activity_id ?? undefined) : undefined,
		);
		if (
			detail instanceof Refusal ||
			(activity_kind === "email" &&
				(!("source_activity" in detail) ||
					!isArguments(detail.source_activity) ||
					detail.source_activity.id !== activity_id))
		)
			return conflict();
	}
	return [...ids];
}

async function dismissProposals(
	tx: Tx,
	user: string,
	ids: string[],
	reason: string | undefined,
	now: string,
) {
	if (!ids.length) return;
	await sql`select set_config('engine.attention_holder_settlement', 'selected_only', true)`.execute(
		tx,
	);
	const { rows } = await sql<{ id: string }>`
		update proposal p set status = 'dismissed', dismiss_reason = ${reason ?? null}
		where p.id = any(${ids}::uuid[]) and p.status = 'pending'
			and p.ball_user_id = ${user}::uuid and proposal_partner_can_route(p, ${user}::uuid)
			and ${attentionReleaseAllows(user, "proposal", sql.ref("p.id"), now)}
		returning p.id
	`.execute(tx);
	if (rows.length !== ids.length) conflict();
}

async function saveDrop(tx: Tx, request: HomeCardDropRequest) {
	const { user } = await tx
		.selectNoFrom(ACTING_USER.as("user"))
		.executeTakeFirstOrThrow();
	const anchor = itemAnchor(request.item_id);
	if (!anchor) return conflict();
	const scope = await anchorScope(tx, user, anchor);
	const now = new Date().toISOString();
	const initial = await currentReview(tx, user, request, scope, now);
	const members = await pendingMembers(tx, user, initial, now);
	const lockedDraft = await lockReview(tx, user, initial, members);
	const review = await currentReview(tx, user, request, scope, now);
	const ids = await verifyMembers(tx, user, review, now, members);
	const reason = request.reason?.trim();
	const learn = reason && reason.toLowerCase() !== reasonlessDrop.toLowerCase();
	if (review.draft) {
		if (
			lockedDraft?.status !== "pending" ||
			lockedDraft.id !== review.draft.id ||
			lockedDraft.revision !== review.draft.version
		)
			return conflict();
		const saved = await changePendingDraft(tx, lockedDraft, {
			version: review.draft.version,
			reason: reason ?? reasonlessDrop,
		});
		if (learn)
			await recordSignal(
				tx,
				replyDrop(reason),
				`drop_reply/${lockedDraft.id}/${saved.version}`,
			);
	}
	await dismissProposals(tx, user, ids, reason, now);
	if (learn)
		for (const { id } of review.proposals)
			await recordSignal(tx, "drop_proposal", `drop_proposal/${id}`);
	const rule =
		request.remember &&
		(await saveExclusionRule(tx, request.remember, {
			field: "remember",
			reason: learn ? reason : NOT_MINE,
			source_card_id: request.card_id,
		}));
	return {
		ok: true,
		card_id: request.card_id,
		item_id: request.item_id,
		dropped: { draft_id: review.draft?.id ?? null, proposal_ids: ids },
		...(rule && { exclusion_rule_id: rule.id }),
	} satisfies HomeCardDropReceipt;
}

export async function homeCardDrop(c: Context<NextSaveEnv>) {
	const params = new URL(c.req.url).searchParams;
	if (params.has("cover"))
		return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
	const invalid = checkFields(params, []);
	if (invalid) return refuse(c, invalid);
	return answerNextSave(
		c,
		"drop-home-card",
		parse,
		saveDrop,
		200,
		(request) => request,
		{ partnerReceipt: true },
	);
}
