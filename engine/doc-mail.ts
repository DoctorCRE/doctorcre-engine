import { type RawBuilder, sql, type Transaction } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import { z } from "zod";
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
import { isUuid } from "./uuid.ts";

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

async function readMailReviewLinks(
	db: Transaction<DB>,
	userId: string,
	activityIds: string[],
) {
	const links = new Map<string, string>();
	if (!activityIds.length) return links;
	const { rows } = await sql<HomeReviewLink & { activity_id: string }>`
		select email_activity_id as activity_id, 'reply_draft' as kind, id,
			status = 'pending' as pending_draft, null::date as due_on
		from reply_draft where email_activity_id = any(${activityIds}::uuid[])
		union all
		select activity_id, 'suggestion', id, false, due_on
		from proposal where activity_id = any(${activityIds}::uuid[])
		order by activity_id, pending_draft desc, due_on nulls last, id
	`.execute(db);
	for (const { activity_id, ...link } of rows) {
		if (links.has(activity_id)) continue;
		const [card] = await readHomeReviewCards(db, userId, null, true, link);
		// The grouped card can have a different ID from the requested review.
		if (card) links.set(activity_id, `${link.kind}:${link.id}`);
	}
	return links;
}

async function readMailReviewLink(
	db: Transaction<DB>,
	userId: string,
	activityId: string,
) {
	return (await readMailReviewLinks(db, userId, [activityId])).get(activityId);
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

const quoteId = z
	.string()
	.refine(isUuid)
	.transform((id) => id.toLowerCase());

export const emailQuoteContext = z.strictObject({
	kind: z.literal("email"),
	id: quoteId,
	quote: z
		.string()
		.refine(
			(value) =>
				value.trim().length > 0 &&
				[...value].length <= 4000 &&
				!value.includes("\0") &&
				value.isWellFormed(),
		),
	deal_id: quoteId.optional(),
});

export type EmailQuoteContext = z.infer<typeof emailQuoteContext>;

type EmailQuoteSource = MailSource & {
	sender: string;
	happened_at: string;
};

type ProjectedEmailQuoteContext =
	| (EmailQuoteContext & { source: EmailQuoteSource })
	| { kind: "email"; unavailable: true };

type EmailQuoteRow = {
	activity_id: string;
	owner_user_id: string;
	sender: string;
	subject: string;
	happened_at: string;
	body: string;
	authored: string | null;
	history: string | null;
	deal_ids: string[];
};

async function readEmailQuoteRows(
	db: Transaction<DB>,
	userId: string | RawBuilder<string>,
	activityIds: string[],
) {
	if (!activityIds.length) return new Map<string, EmailQuoteRow>();
	const { rows } = await sql<EmailQuoteRow>`
		select e.activity_id,
			mailbox.user_id as owner_user_id,
			${senderLabel("e")} as sender,
			coalesce(nullif(btrim(e.subject), ''), 'No subject') as subject,
			${isoMillis(sql.ref("a.happened_at"))} as happened_at,
			e.body, e.authored, e.history,
			coalesce((
				select array_agg(about.deal_id::text)
				from activity_about about
				where about.activity_id = e.activity_id and about.deal_id is not null
			), '{}'::text[]) as deal_ids
		from email e
		join email_mailbox mailbox on mailbox.activity_id = e.activity_id
		join activity a on a.id = e.activity_id
		where mailbox.user_id = ${userId}::uuid
			and e.activity_id = any(${activityIds}::uuid[])
	`.execute(db);
	return new Map(rows.map((row) => [row.activity_id, row]));
}

function matchesEmailQuote(
	email: Pick<EmailQuoteRow, "body" | "authored" | "history">,
	quote: string,
) {
	const parts = [email.body, email.authored, email.history].filter(
		(part): part is string => part !== null,
	);
	return parts.some(
		(part) =>
			part.includes(quote) ||
			(!quote.includes("\r") && part.replaceAll("\r\n", "\n").includes(quote)),
	);
}

export async function validateEmailQuoteContext(
	db: Transaction<DB>,
	userId: string | RawBuilder<string>,
	context: EmailQuoteContext,
): Promise<"ok" | "not_found" | "span_mismatch"> {
	const row = (await readEmailQuoteRows(db, userId, [context.id])).get(
		context.id,
	);
	if (!row || (context.deal_id && !row.deal_ids.includes(context.deal_id)))
		return "not_found";
	return matchesEmailQuote(row, context.quote) ? "ok" : "span_mismatch";
}

export async function projectEmailQuoteContexts(
	db: Transaction<DB>,
	userId: string | RawBuilder<string>,
	contexts: EmailQuoteContext[],
	{ includeHref = true } = {},
): Promise<ProjectedEmailQuoteContext[]> {
	if (!contexts.length) return [];
	const ids = [...new Set(contexts.map((context) => context.id))];
	const rows = await readEmailQuoteRows(db, userId, ids);
	const matched = contexts.map((context) => {
		const row = rows.get(context.id);
		if (!row || !matchesEmailQuote(row, context.quote)) return null;
		const dealLinked = Boolean(
			context.deal_id && row.deal_ids.includes(context.deal_id),
		);
		const resolvedDeal = dealLinked
			? context.deal_id
			: row.deal_ids.length === 1
				? (row.deal_ids[0] ?? null)
				: null;
		return { context, row, dealLinked, resolvedDeal };
	});
	const reviewTargets = includeHref
		? [
				...new Set(
					matched
						.filter(
							(item): item is NonNullable<typeof item> =>
								item !== null && !item.resolvedDeal,
						)
						.map(({ context }) => context.id),
				),
			]
		: [];
	const ownerUserId = matched.find((item) => item !== null)?.row.owner_user_id;
	const reviewLinks =
		reviewTargets.length && ownerUserId
			? await readMailReviewLinks(db, ownerUserId, reviewTargets)
			: new Map<string, string>();
	return matched.map((item) => {
		if (!item) return { kind: "email", unavailable: true };
		const { context, row, dealLinked, resolvedDeal } = item;
		const itemId = reviewLinks.get(context.id);
		const href = !includeHref
			? ""
			: resolvedDeal
				? `/deals?deal=${resolvedDeal}&email=${context.id}`
				: itemId
					? `/inbox/card/${encodeURIComponent(itemId)}`
					: "";
		return {
			kind: "email",
			id: context.id,
			quote: context.quote,
			...(dealLinked && context.deal_id && { deal_id: context.deal_id }),
			source: {
				ref: { kind: "email", id: context.id },
				label: row.subject,
				href,
				sender: row.sender,
				happened_at: row.happened_at,
			},
		};
	});
}

export async function projectEmailQuoteContext(
	db: Transaction<DB>,
	userId: string | RawBuilder<string>,
	context: EmailQuoteContext,
	options?: { includeHref?: boolean },
): Promise<ProjectedEmailQuoteContext> {
	const [projected] = await projectEmailQuoteContexts(
		db,
		userId,
		[context],
		options,
	);
	return projected ?? { kind: "email", unavailable: true };
}

export async function readCanonicalDocMail(
	db: Transaction<DB>,
	owner: string,
	id: string,
) {
	const mail = await readDocMail(db, owner, id, false);
	if (!mail) return;
	const { sourceActivity } = await readHomeEmailThread(db, owner, id);
	if (sourceActivity?.id === id) return mail.record;
}
