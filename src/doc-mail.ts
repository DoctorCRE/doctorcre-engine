import { sql, type Transaction } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import {
	filingChoices,
	filingReviewEvidence,
	filingScope,
} from "./activity/filing-evidence.ts";
import { isoMillis } from "./answer.ts";
import type { Source } from "./doc-reads.ts";
import { readHomeEmailThread, senderLabel } from "./home-email-thread.ts";
import {
	type HomeReviewLink,
	mailFilingKinds,
	readDocPriorityReviews,
	readHomeReviewCards,
	readProposal,
	visibleSuggestion,
} from "./home-inbox-review.ts";
import type { DB } from "./next-database.d.ts";
import { isArguments } from "./save-door.ts";

export function hideMailReviewLink<T>(source: T): T {
	return isArguments(source) &&
		isArguments(source.ref) &&
		source.ref.kind === "email" &&
		typeof source.href === "string" &&
		source.href !== ""
		? { ...source, href: "" }
		: source;
}

export function hideMailAnswerReviewLinks<
	T extends { sources?: unknown; proposal?: unknown },
>(answer: T): T {
	const { sources, proposal } = answer;
	return {
		...answer,
		...(Array.isArray(sources) && {
			sources: sources.map(hideMailReviewLink),
		}),
		...(isArguments(proposal) &&
			"target" in proposal && {
				proposal: { ...proposal, target: hideMailReviewLink(proposal.target) },
			}),
	};
}

type FiledState = "no_pending_review" | "dismissed" | "accepted" | "superseded";
export type MailSource = Source<"email"> & {
	happened_at?: string;
	filing_state?: FiledState;
};
export type FilingSource = Omit<Source, "ref"> & {
	ref: { kind: "filing_review"; id: string };
	activity_id: string;
};

function mailSource(id: string, subject: string, itemId?: string): MailSource {
	return {
		ref: { kind: "email", id },
		label: subject,
		href: itemId ? `/inbox/card/${encodeURIComponent(itemId)}` : "",
	};
}

export async function readDocMailPriorities(
	db: Transaction<DB>,
	userId: string,
) {
	const items = await readDocPriorityReviews(db, userId);
	return items.map(
		({
			item_id,
			review_activity_id,
			review_happened_at,
			sender,
			subject,
			suggestion,
			due_on,
		}) => ({
			record: mailSource(review_activity_id, subject, item_id),
			sender,
			subject,
			happened_at: new Date(review_happened_at).toISOString(),
			suggestion,
			due_on,
		}),
	);
}

function exactEmail(db: Transaction<DB>, userId: string, activityId: string) {
	return db
		.selectFrom("email as e")
		.innerJoin(
			"email_mailbox as mailbox",
			"mailbox.activity_id",
			"e.activity_id",
		)
		.innerJoin("activity as a", "a.id", "e.activity_id")
		.where("mailbox.user_id", "=", userId)
		.where("e.activity_id", "=", activityId)
		.select([
			senderLabel("e").as("sender"),
			sql<string>`coalesce(nullif(btrim(e.subject), ''), 'No subject')`.as(
				"subject",
			),
			isoMillis(sql.ref("a.happened_at")).as("happened_at"),
			sql<string>`left(e.body, 2000)`.as("body"),
		]);
}

async function readMailReviewLink(
	db: Transaction<DB>,
	userId: string,
	activityId: string,
) {
	const { rows } = await sql<HomeReviewLink>`
		select 'reply_draft' as kind, id, status = 'pending' as pending_draft, null::date as due_on
		from reply_draft where email_activity_id = ${activityId}::uuid
		union all
		select 'suggestion', id, false, due_on from proposal where activity_id = ${activityId}::uuid
		order by pending_draft desc, due_on nulls last, id
	`.execute(db);
	for (const link of rows) {
		const [card] = await readHomeReviewCards(db, userId, null, true, link);
		// The grouped card can have a different ID from the requested review.
		if (card) return `${link.kind}:${link.id}`;
	}
}

export async function readDocMail(
	db: Transaction<DB>,
	userId: string,
	activityId: string,
	showThread: boolean,
) {
	const facts = await exactEmail(db, userId, activityId)
		.select(
			sql<string | null>`(
				select (array_agg(d.id))[1]
				from activity_about about join deal d on d.id = about.deal_id
				where about.activity_id = e.activity_id
				having count(*) = 1
			)`.as("deal_id"),
		)
		.executeTakeFirst();
	if (!facts) return null;
	const itemId = await readMailReviewLink(db, userId, activityId);
	if (!itemId) return null;
	const related = showThread
		? await readHomeEmailThread(db, userId, activityId)
		: null;
	const otherMessages = related?.thread
		.filter(({ activity_id }) => activity_id !== related.sourceActivity?.id)
		.slice(-10)
		.map(({ activity_id, sender_name, happened_at }) => ({
			activity_id,
			sender_name,
			happened_at,
		}));
	return {
		record: mailSource(activityId, facts.subject, itemId),
		...facts,
		...(otherMessages?.length && { other_messages: otherMessages }),
	};
}

const filingSource = (
	id: string,
	activity_id: string,
	targetName?: string | null,
): FilingSource => ({
	ref: { kind: "filing_review", id },
	activity_id,
	label: targetName ? `File email to ${targetName}` : "Open filing review",
	href: `/inbox/card/${encodeURIComponent(`suggestion:${id}`)}`,
});

export async function readDocFiling(
	db: Transaction<DB>,
	userId: string,
	activityId: string,
	proposalId: string | undefined,
	dealId: string | undefined,
) {
	if (dealId) {
		if (!proposalId) return null;
		const preview = await readProposal(
			db,
			userId,
			proposalId,
			dealId,
			activityId,
		);
		if (!("reason_required" in preview)) return null;
		return {
			kind: "preview" as const,
			record: filingSource(proposalId, activityId),
			proposal_id: proposalId,
			deal_id: dealId,
			...preview,
		};
	}
	const facts = await exactEmail(db, userId, activityId)
		.select((eb) =>
			jsonArrayFrom(
				eb
					.selectFrom("proposal as p")
					.leftJoin("deal as d", "d.id", "p.deal_id")
					.whereRef("p.activity_id", "=", "a.id")
					.where("p.activity_kind", "=", "email")
					.where("p.kind", "in", mailFilingKinds)
					.where((where) =>
						proposalId ? where("p.id", "=", proposalId) : where.and([]),
					)
					.where(visibleSuggestion(userId))
					.select([
						"p.id as proposal_id",
						"p.status",
						"p.kind",
						"p.deal_id",
						"p.evidence",
						"d.name as target_name",
						filingScope("p").as("scope"),
					])
					.orderBy(sql`coalesce(p.decided_at, p.created_at)`, "desc")
					.orderBy("p.id"),
			).as("filings"),
		)
		.executeTakeFirst();
	if (!facts) return null;
	const { filings, body, ...message } = facts;
	const reviews = filings
		.filter(({ status }) => status === "pending")
		.map(({ status, scope, evidence, ...review }) => ({
			...review,
			evidence: evidence === filingReviewEvidence ? null : evidence,
			filing_choices: filingChoices(scope ?? "deal"),
			record: filingSource(review.proposal_id, activityId, review.target_name),
		}));
	if (proposalId && !reviews.length) return null;
	const latest = filings.find(({ status }) => status !== "pending")?.status;
	const settled: FiledState =
		latest === "dismissed" || latest === "accepted" || latest === "superseded"
			? latest
			: "no_pending_review";
	const itemId = reviews.length
		? undefined
		: await readMailReviewLink(db, userId, activityId);
	const record: MailSource = {
		...mailSource(activityId, message.subject, itemId),
		...(!reviews.length && {
			happened_at: message.happened_at,
			filing_state: settled,
		}),
	};
	return {
		kind: "email" as const,
		record,
		status: reviews.length ? "pending" : settled,
		...message,
		...(reviews.length && { excerpt: body }),
		reviews,
	};
}
