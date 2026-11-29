import { sql, type Transaction } from "kysely";
import { filingReviewEvidence } from "./activity/filing-evidence.ts";
import { isoMillis } from "./answer.ts";
import type { Source } from "./doc-reads.ts";
import { readHomeEmailThread, senderLabel } from "./home-email-thread.ts";
import {
	findHomeEmailReviewItem,
	readHomeMailPriorities,
	readMailFilings,
	readProposal,
} from "./home-inbox-review.ts";
import type { DB } from "./next-database.d.ts";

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
	const { items } = await readHomeMailPriorities(db, userId, {
		limit: 10,
		requireMailbox: true,
	});
	return items.map(
		({ item_id, source_activity, sender, subject, suggestion, due_on }) => ({
			record: mailSource(source_activity.id, subject, item_id),
			sender,
			subject,
			happened_at: source_activity.happened_at,
			suggestion,
			due_on,
		}),
	);
}

function readEmailFacts(
	db: Transaction<DB>,
	userId: string,
	activityId: string,
) {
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
			sql<string | null>`(
				select (array_agg(d.id))[1]
				from activity_about about join deal d on d.id = about.deal_id
				where about.activity_id = e.activity_id
				having count(*) = 1
			)`.as("deal_id"),
		])
		.executeTakeFirst();
}

export async function readDocMail(
	db: Transaction<DB>,
	userId: string,
	activityId: string,
	showThread: boolean,
) {
	const facts = await readEmailFacts(db, userId, activityId);
	if (!facts) return null;
	const itemId = await findHomeEmailReviewItem(db, userId, activityId);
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
	label: string,
): FilingSource => ({
	ref: { kind: "filing_review", id },
	activity_id,
	label,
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
			record: filingSource(proposalId, activityId, "Open filing review"),
			proposal_id: proposalId,
			deal_id: dealId,
			...preview,
		};
	}
	const facts = await readEmailFacts(db, userId, activityId);
	if (!facts) return null;
	const filings = proposalId
		? []
		: await readMailFilings(db, userId, activityId);
	const ids = proposalId
		? [proposalId]
		: filings.filter(({ status }) => status === "pending").map(({ id }) => id);
	const details = await Promise.all(
		ids.map((id) => readProposal(db, userId, id, undefined, activityId)),
	);
	const reviews = details.flatMap((detail) => {
		if (!("proposal_id" in detail)) return [];
		const { proposal_id, deal_id, kind, target_name, evidence } = detail;
		return [
			{
				proposal_id,
				kind,
				deal_id,
				target_name,
				evidence: evidence === filingReviewEvidence ? null : evidence,
				filing_choices: "filing_choices" in detail ? detail.filing_choices : [],
				record: filingSource(
					proposal_id,
					activityId,
					target_name ? `File email to ${target_name}` : "Open filing review",
				),
			},
		];
	});
	if (proposalId && reviews.length === 0) return null;
	const latest = filings.find(({ status }) => status !== "pending")?.status;
	const settled: FiledState =
		latest === "dismissed" || latest === "accepted" || latest === "superseded"
			? latest
			: "no_pending_review";
	const existing = reviews.length
		? undefined
		: await findHomeEmailReviewItem(db, userId, activityId, true);
	const { subject, sender, happened_at } = facts;
	const record: MailSource = {
		...mailSource(activityId, subject, existing),
		...(!reviews.length && { happened_at, filing_state: settled }),
	};
	return {
		kind: "email" as const,
		record,
		status: reviews.length ? "pending" : settled,
		subject,
		sender,
		happened_at,
		...(reviews.length && { excerpt: facts.body }),
		reviews,
	};
}
