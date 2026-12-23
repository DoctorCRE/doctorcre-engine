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
import { containing, docText } from "./doc-text.ts";
import { readHomeEmailThread, senderLabel } from "./home-email-thread.ts";
import { readDocPriorityReviews } from "./home-inbox-priorities.ts";
import {
	type HomeReviewLink,
	mailFilingKinds,
	readHomeReviewCards,
	readProposal,
	visibleSuggestion,
} from "./home-inbox-review.ts";
import type { DB } from "./next-database.d.ts";
import { isArguments } from "./save-door.ts";
import { isUuid, UUID } from "./uuid.ts";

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
	const items: Omit<
		Awaited<ReturnType<typeof readDocPriorityReviews>>[number],
		"home_group"
	>[] = await readDocPriorityReviews(db, userId);
	// Only authorized, unfiled or ambiguous mail lacks a deal Home reminder.
	// Recheck the mailbox at read time and stop after a partner prepares a reply.
	if (items.length < 10) {
		const { rows } = await sql<{
			review_activity_id: string;
			review_happened_at: string;
			subject: string;
			sender: string;
		}>`
			select e.activity_id as review_activity_id, a.happened_at as review_happened_at,
				coalesce(nullif(btrim(e.subject), ''), 'No subject') as subject, ${senderLabel("e")} as sender
			from email_mailbox mailbox join email e using (activity_id)
			join activity a on a.id = e.activity_id
			where mailbox.user_id = ${userId}::uuid and mailbox.user_id = knowledge_partner()
				and exists (
					select from save_receipt r where r.verb in ('reply-draft', 'proposal-store')
						and r.created_at >= now() - interval '7 days'
						and r.answer ->> 'status' = 'review_in_doc'
						and r.answer ->> 'review_owner' = mailbox.user_id::text
						and r.answer ->> 'review_email' = mailbox.activity_id::text
				) and not exists (select from reply_draft d
					where d.email_activity_id = e.activity_id and d.owner_user_id = mailbox.user_id)
			order by a.happened_at desc, e.activity_id limit 10
		`.execute(db);
		for (const row of rows) {
			if (items.length >= 10) break;
			if (
				!items.some(
					(item) => item.review_activity_id === row.review_activity_id,
				)
			)
				items.push({
					...row,
					item_id: "",
					suggestion: "Review email with Doc",
					due_on: null,
				});
		}
	}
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

const docMailDefaultLimit = 2000;
export const docMailMaxLimit = 16_000;

export type DocMailExcerpt = { body: string; body_truncated?: true };
export const docMailExcerpt = sql<DocMailExcerpt>`jsonb_strip_nulls(jsonb_build_object(
	'body', left(e.body, 2000),
	'body_truncated', case when char_length(e.body) > 2000 then true end
))`;

type DocMailPage = {
	body: string;
	body_offset: number;
	body_length: number;
	body_truncated: boolean;
	next_body_offset: number | null;
};

type DocMailBodyPageOptions = {
	bodyOffset?: number | undefined;
	bodyLimit?: number | undefined;
};

function docMailPage(offset = 0, limit = docMailDefaultLimit) {
	return sql<DocMailPage>`jsonb_build_object(
		'body', substring(e.body from ${offset + 1}::int for ${limit}::int),
		'body_offset', ${offset}::int,
		'body_length', char_length(e.body)::int,
		'body_truncated', char_length(e.body) > ${offset + limit}::int,
		'next_body_offset', case when char_length(e.body) > ${offset + limit}::int then ${offset + limit}::int else null end
	)`;
}

function exactEmail(
	db: Transaction<DB>,
	userId: string,
	activityId: string,
	page?: DocMailBodyPageOptions,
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
			docMailPage(page?.bodyOffset, page?.bodyLimit).as("excerpt"),
		]);
}

export const mailSearchInput = z
	.strictObject({
		query: docText.optional(),
		sender: docText.optional(),
		deal_id: z
			.string()
			.regex(UUID)
			.transform((id) => id.toLowerCase())
			.optional(),
		limit: z.int().min(1).max(15).default(10),
	})
	.refine(({ query, sender, deal_id }) => Boolean(query || sender || deal_id), {
		message: "Give a query, sender, or deal_id",
	});

// Only the partner's own mailbox, the same scope as read_mail.
export async function searchDocMail(
	db: Transaction<DB>,
	userId: string,
	{ query, sender, deal_id, limit }: z.infer<typeof mailSearchInput>,
) {
	const rows = await db
		.selectFrom("email as e")
		.innerJoin(
			"email_mailbox as mailbox",
			"mailbox.activity_id",
			"e.activity_id",
		)
		.innerJoin("activity as a", "a.id", "e.activity_id")
		.leftJoinLateral(
			(eb) =>
				eb
					.selectFrom("activity_about as about")
					.innerJoin("deal as d", "d.id", "about.deal_id")
					.whereRef("about.activity_id", "=", "e.activity_id")
					.select([
						sql<string>`(array_agg(d.id))[1]`.as("id"),
						sql<string>`(array_agg(d.name))[1]`.as("name"),
					])
					.having((eb) => eb.fn.countAll(), "=", 1)
					.as("filed"),
			(join) => join.onTrue(),
		)
		.where((eb) => {
			const matches = (
				columns: readonly (
					| "e.subject"
					| "e.body"
					| "e.sender"
					| "e.sender_name"
				)[],
				value: string,
			) =>
				eb.or(columns.map((column) => eb(column, "ilike", containing(value))));
			return eb.and([
				eb("mailbox.user_id", "=", userId),
				...(query
					? [
							matches(
								["e.subject", "e.body", "e.sender", "e.sender_name"],
								query,
							),
						]
					: []),
				...(sender ? [matches(["e.sender", "e.sender_name"], sender)] : []),
				...(deal_id
					? [
							eb.exists(
								eb
									.selectFrom("activity_about as about")
									.whereRef("about.activity_id", "=", "e.activity_id")
									.where("about.deal_id", "=", deal_id),
							),
						]
					: []),
			]);
		})
		.select([
			"e.activity_id",
			sql<string>`coalesce(nullif(btrim(e.subject), ''), 'No subject')`.as(
				"subject",
			),
			"e.sender",
			senderLabel("e", false).as("sender_name"),
			isoMillis(sql.ref("a.happened_at")).as("happened_at"),
			sql<string>`left(regexp_replace(btrim(e.body), '\\s+', ' ', 'g'), 240)`.as(
				"snippet",
			),
			"filed.id as deal_id",
			"filed.name as deal_name",
		])
		.orderBy("a.happened_at", "desc")
		.orderBy("e.activity_id", "desc")
		.limit(limit)
		.execute();
	return rows.map((row) => ({
		record: mailSource(row.activity_id, row.subject),
		...row,
	}));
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
	{
		showThread,
		searched,
		bodyOffset,
		bodyLimit,
	}: { showThread: boolean; searched: boolean } & DocMailBodyPageOptions,
) {
	const facts = await exactEmail(db, userId, activityId, {
		bodyOffset,
		bodyLimit,
	})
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
	if (!itemId && !searched) return null;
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
	const { excerpt, ...message } = facts;
	return {
		record: mailSource(activityId, facts.subject, itemId),
		...message,
		...excerpt,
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
	page?: DocMailBodyPageOptions,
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
	const facts = await exactEmail(db, userId, activityId, page)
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
	const { filings, excerpt, ...message } = facts;
	const { body, ...truncation } = excerpt;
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
		...(reviews.length && { excerpt: body, ...truncation }),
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
	const mail = await readDocMail(db, owner, id, {
		showThread: false,
		searched: false,
	});
	if (!mail) return;
	const { sourceActivity } = await readHomeEmailThread(db, owner, id);
	if (sourceActivity?.id === id) return mail.record;
}
