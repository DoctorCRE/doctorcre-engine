import { sql, type Transaction } from "kysely";
import type { JsonObject } from "./database.d.ts";
import { searchDocKnowledge } from "./doc-knowledge.ts";
import { checkMandatoryActionRules } from "./doc-knowledge-gates.ts";
import { checkMandatoryEmailTemplate } from "./email-templates/draft.ts";
import { nextTransaction, setNextReadViewer } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";

type MailAction = {
	activity_id: string;
	owner_user_id: string;
	deal_id?: string | undefined;
	kind: "reply_draft" | "next_step";
	follow_up?: boolean;
};

// Background workers cannot consume partner Knowledge. Only the routing
// decision leaves this mailbox owner's protected, read-only transaction.
export async function needsDocReview(
	reader: string | undefined,
	action: MailAction,
) {
	if (!reader) return true;
	const { owner_user_id, activity_id, deal_id, kind, follow_up } = action;
	return nextTransaction(reader, "read", async (db) => {
		await setNextReadViewer(db, owner_user_id);
		const {
			rows: [source],
		} = await sql<{
			partner: boolean;
			email: boolean;
			accessible: boolean;
			deals: string[];
		}>`
			select knowledge_partner() is not null as partner,
				exists (select from activity where id = ${activity_id} and kind = 'email') as email,
				exists (select from email_mailbox where activity_id = ${activity_id} and user_id = ${owner_user_id}) as accessible,
				array(select distinct deal_id from activity_about where activity_id = ${activity_id} and deal_id is not null) as deals
		`.execute(db);
		if (!source) return true;
		if (!source.email) return kind === "reply_draft";
		if (!source.partner) return true;
		const [filed, other] = source.deals;
		const deal = filed ?? (kind === "next_step" ? deal_id : undefined);
		if (
			!source.accessible ||
			other ||
			(follow_up && !filed) ||
			(deal_id && deal_id !== deal)
		)
			return true;
		return hasTaskGuidance(db, action, deal);
	});
}

async function hasTaskGuidance(
	db: Transaction<DB>,
	{ activity_id, kind, deal_id, follow_up }: MailAction,
	deal: string | undefined,
) {
	const reply = kind === "reply_draft";
	const target = { kind: "email", id: activity_id } as const;
	const ref = reply ? target : { kind: "deal", id: deal };
	const required = await checkMandatoryActionRules(
		db,
		{ kind, target: { ref } },
		null,
		{},
	);
	if (required.length) return true;
	if (
		reply &&
		(await checkMandatoryEmailTemplate(db, {
			kind,
			target,
			deal_id: deal,
			content: { subject: "", body: "" },
		}))
	)
		return true;
	const topics = reply ? ["email_reply"] : ["deal_follow_up"];
	if (reply && (deal_id || follow_up)) topics.push("deal_follow_up");
	for (const topic of topics) {
		const guidance = await searchDocKnowledge(db, {
			...(deal && { deal_id: deal }),
			topic,
			include_lessons: false,
		});
		if (guidance.total_matches !== 0) return true;
	}
	return false;
}

// One reminder per partner and exact email, even if a reply and a step
// both need review. Never put mail text or Knowledge in notifications.
export const mailReviewId = sql`md5('mail-review:' || m.user_id::text || ':' || m.activity_id::text)::uuid`;

export const reviewEmail = "Review this email with Doc";
export const reviewStep = "Review the next step with Doc";

export async function routeMailReview(
	tx: Transaction<DB>,
	activity: string,
	kind: MailAction["kind"],
): Promise<JsonObject> {
	const {
		rows: [source],
	} = await sql<{ user_id: string; deal_id: string | null }>`
		with source as (
			select m.user_id, ${mailReviewId} as id, case when count(distinct a.deal_id) = 1
				then min(a.deal_id::text)::uuid end as deal_id
			from email_mailbox m join app_user u on u.id = m.user_id and u.is_account_partner
			left join activity_about a on a.activity_id = m.activity_id
			where m.activity_id = ${activity} and m.user_id = nullif(current_setting('engine.user_id', true), '')::uuid
			group by m.user_id, m.activity_id
		), reminder as (
			insert into home_update (id, user_id, deal_id, what)
			select id, user_id, deal_id, ${kind === "reply_draft" ? reviewEmail : reviewStep} from source where deal_id is not null
			on conflict (id) do nothing
		) select user_id, deal_id from source
	`.execute(tx);
	// Without a single deal there is no safe Home update target. The ordinary
	// save result lets the partner's Doc mail priorities find the exact email.
	return source && !source.deal_id
		? {
				status: "review_in_doc",
				review_owner: source.user_id,
				review_email: activity,
			}
		: { status: "review_in_doc" };
}

export async function projectMailReview(
	_tx: Transaction<DB>,
	_request: JsonObject,
	result: JsonObject,
) {
	const { review_owner: _owner, review_email: _email, ...answer } = result;
	return answer;
}
