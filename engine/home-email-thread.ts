import { createHash } from "node:crypto";
import { type Expression, sql, type Transaction } from "kysely";
import { filingScope } from "./activity/filing-evidence.ts";
import { isoMillis } from "./answer.ts";
import type { DB } from "./next-database.d.ts";

export async function lockReplyReviewConversation(
	tx: Transaction<DB>,
	activityId: string,
) {
	await sql`select lock_reply_review_conversation(conversation_id) from email
		where activity_id = ${activityId}`.execute(tx);
}

export function senderLabel(
	email: "e" | "title_email",
	fallbackToAddress = true,
) {
	const sender = sql.ref(`${email}.sender`);
	const senderName = sql`nullif(btrim(${sql.ref(`${email}.sender_name`)}), '')`;
	const resolvedName = sql`coalesce(${senderName}, min(party.name))`;
	return sql<string | null>`coalesce((select case
			when lower(split_part(btrim(${resolvedName}), ' ', 1)) = min(partner.slug)
			then initcap(min(partner.slug)) else ${resolvedName} end
			from party_email
			join party on party.id = party_email.party_id
			left join app_user partner on partner.id = party_email.party_id
				and partner.is_account_partner and partner.slug in ('joe', 'dell')
			where party_email.address = ${sender}
			having count(*) = 1),
		${senderName}, ${fallbackToAddress ? sender : null}::text)`;
}

export function sourceInMailbox(
	source: Expression<string | null>,
	userId: string | Expression<string>,
	{
		requireMailbox = false,
	}: { requireMailbox?: boolean | Expression<boolean> } = {},
) {
	const user = sql`${userId}::uuid`;
	const inMine = sql<boolean>`exists (select from email_mailbox mine
		where mine.activity_id = ${source} and mine.user_id = ${user})`;
	// One NOT EXISTS, unlike an OR of two, lets PostgreSQL join instead of probing per row.
	const notOnlyOthers = sql<boolean>`not exists (select from email_mailbox other
		where other.activity_id = ${source} and other.user_id <> ${user}
			and not exists (select from email_mailbox mine
				where mine.activity_id = other.activity_id and mine.user_id = ${user}))`;
	if (requireMailbox === true) return inMine;
	if (requireMailbox === false) return notOnlyOthers;
	return sql<boolean>`(${inMine} or (not (${requireMailbox}) and ${notOnlyOthers}))`;
}

export const replyDraftNeedsMailbox = sql<boolean>`release.draft_id is not null or exists (
	select from attention_release_assignment a
	where (a.recipient_id, a.source_kind, a.source_id) = (r.owner_user_id, 'reply_draft', r.id)
) or exists (
	select from change
	where table_name = 'email_mailbox' and action = 'delete'
		and record @> jsonb_build_object('activity_id', r.email_activity_id)
)`;

// The owner answered a draft that can never send by replying to its recipient from Outlook; an unconfirmed one waits for the Sent check.
export const repliedFromOutlook = sql<boolean>`r.status = 'failed'
	and r.failure_reason !~ '^unconfirmed_after_[0-9]+$'
	and exists (
		select from email reply
		join activity sent on sent.id = reply.activity_id
		join email_mailbox m on (m.activity_id, m.user_id) = (reply.activity_id, r.owner_user_id)
		join party_email pe on (pe.party_id, pe.address) = (r.owner_user_id, reply.sender)
		join email_recipient er on (er.activity_id, er.address) = (reply.activity_id, r.to_address)
		where reply.conversation_id = (select conversation_id from email where activity_id = r.email_activity_id)
			and sent.happened_at > r.decided_at
	)`;

export type SendOutcome = {
	outcome: "pending" | "confirmed_sent" | "failed";
	draft_id: string;
	version: number;
	attempt_id: string | null;
	email_activity_id: string | null;
	failure_reason: string | null;
	retry_eligible: boolean;
};

export const sendOutcome = (
	draftId = sql.ref("release.draft_id"),
	version = sql.ref("release.approved_revision"),
) => sql<SendOutcome>`jsonb_build_object(
	'outcome', coalesce(release.outcome, 'pending'),
	'draft_id', ${draftId}, 'version', ${version},
	'attempt_id', release.attempt_id, 'email_activity_id', release.email_activity_id,
	'failure_reason', release.failure_reason,
	'retry_eligible', coalesce(release.outcome = 'failed', false))`;

export const draftSendOutcome = sql<SendOutcome | null>`case
	when release.review_required_at is not null then null
	when release.draft_id is not null
		or r.status = 'sent'
		or (r.status = 'failed' and r.failure_reason ~ '^unconfirmed_after_[0-9]+$')
	then ${sendOutcome(sql.ref("r.id"), sql.ref("r.revision"))}
end`;

export async function readFiledSendOutcomes(
	db: Transaction<DB>,
	activityIds: string[],
) {
	if (!activityIds.length) return new Map<string, SendOutcome>();
	const { rows } = await sql<{
		activity_id: string;
		send_outcome: SendOutcome;
	}>`
		select release.email_activity_id as activity_id, jsonb_agg(${sendOutcome()}) -> 0 as send_outcome
		from reply_draft_release release
		where release.mailbox_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
			and release.outcome = 'confirmed_sent'
			and release.email_activity_id = any(${activityIds}::uuid[])
		group by release.email_activity_id
		having count(*) = 1
	`.execute(db);
	return new Map(
		rows.map(({ activity_id, send_outcome }) => [activity_id, send_outcome]),
	);
}

export function displayedEarlierEmailText(history: Expression<string | null>) {
	// Preserve the filed thread's String.trim() whitespace rules in SQL.
	const whitespace =
		"\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
	return sql<string | null>`nullif(btrim(${history}, ${whitespace}), '')`;
}

export const mailGroup = sql<
	string | null
>`coalesce('conversation:' || e.conversation_id, 'email:' || e.activity_id)`;

// Suggestions share a source when they come from one email thread, else one call or meeting.
export function decisionSource(
	proposal: string,
	mail: Expression<string | null> = sql`(select ${mailGroup} from email e
		where e.activity_id = ${sql.ref(`${proposal}.activity_id`)})`,
) {
	const column = (name: string) => sql.ref(`${proposal}.${name}`);
	return sql<string>`coalesce(${mail}, ${column("activity_id")}::text, ${column("id")}::text)`;
}

const fillerWords =
	"a an and the this that our your s with on for to of about regarding".split(
		" ",
	);
const spacedWords = (text: Expression<string | null>) =>
	sql<string>`' ' || regexp_replace(lower(${text}), '[^[:alnum:]]+', ' ', 'g') || ' '`;

const contactStep =
	"^(?:[^:]*: *)?(?:review and )?(?:follow up|check in|circle back|touch base|reply|respond) (?:with|to) +(.+)$";
const afterPerson = String.raw`(['’(]|[.,;:]( |$)| (on|for|about|regarding|re|and|to)\M).*$`;

// Doc rewords a step each time it proposes it again. Contacting one person on a thread is one step whatever it asks;
// any other step, or one that also sends something, is named by its stemmed words in any order without the deal's name.
function stepIntent(
	what: Expression<string | null>,
	deal: Expression<string | null>,
) {
	const named = sql`(select ${spacedWords(sql.ref("named.name"))} from deal named where named.id = ${deal})`;
	const person = sql<
		string | null
	>`case when ${what} !~* '\\m(send|forward)\\M' then regexp_replace(substring(lower(${what}) from ${contactStep}), ${afterPerson}, '') end`;
	return sql<string | null>`(
		select string_agg(distinct coalesce((ts_lexize('english_stem', word))[1], word), ' ')
		from regexp_split_to_table(btrim(coalesce('contact' || ${spacedWords(person)},
			regexp_replace(replace(${spacedWords(what)}, ${named}, ' '), '\\m(check in|circle back|touch base)\\M', 'follow up', 'g'))), ' +') word
		where word <> all(${fillerWords}::text[])
	)`;
}

// Suggestions on one source are one decision when they file it the same way, set one person's next step for one owner,
// or repeat one Doc step on one deal.
export function decisionKey(proposal: string) {
	const column = (name: string) => sql.ref(`${proposal}.${name}`);
	return sql<string>`case
		when ${column("kind")} in ('file_to_deal', 'possible_new_deal') and ${filingScope(proposal)} is null
			then ${column("kind")} || ':' || coalesce(${column("deal_id")}::text, '')
		when ${column("kind")} = 'next_step' and ${column("party_id")} is not null
			then 'next_step:' || ${column("party_id")} || ':' || coalesce(${column("owner_party_id")}::text, '')
		when ${column("kind")} = 'next_step' and ${column("deal_id")} is not null and ${column("proposed_by_job")} = 'doc_work'
			then 'next_step:deal:' || ${column("deal_id")} || ':' || coalesce(${column("owner_party_id")}::text, '')
				|| ':' || coalesce(${stepIntent(sql.ref(`${proposal}.what`), sql.ref(`${proposal}.deal_id`))}, ${column("id")}::text)
		else ${column("id")}::text end`;
}

// Every screen shows a decision once, as its newest pending suggestion.
export function decisionPosition(
	proposal: string,
	source: Expression<string | null>,
) {
	const column = (name: string) => sql.ref(`${proposal}.${name}`);
	return sql<number>`row_number() over (
		partition by ${source}, ${decisionKey(proposal)}
		order by (${column("status")} = 'pending') desc, ${column("created_at")} desc, ${column("id")})`;
}

// A partner's own address always reads as "Joe" or "Dell", whatever display name the message carried.
const partnerName = sql<
	string | null
>`(select initcap(min(app_user.slug)) from party_email
	join app_user on app_user.id = party_email.party_id and app_user.is_account_partner
	where party_email.address = e.sender
	having count(*) = 1)`;

type ThreadIdentityRow = {
	activity_id: string;
	exact_happened_at: string;
} & Pick<
	DB["email"],
	"sender" | "message_id" | "subject" | "body" | "authored"
>;

type ThreadRow = ThreadIdentityRow & {
	sender_name: string | null;
	partner_name: string | null;
	happened_at: string;
	summary: DB["activity"]["summary"];
	folded: string | null;
};

function messageMatchKey(row: ThreadIdentityRow) {
	const normalized = row.body
		.replace(/\p{White_Space}+/gu, " ")
		.replace(/^ | $/g, "");
	if (!normalized) return null;
	return JSON.stringify([
		row.sender.toLowerCase(),
		row.exact_happened_at,
		row.subject,
		createHash("sha256").update(normalized).digest("hex"),
	]);
}

export function groupThreadRows<Row extends ThreadIdentityRow>(
	rows: Row[],
	hasSendOutcome: (row: Row) => boolean,
	sourceId?: string,
) {
	const uniqueIdsByMatch = new Map<string, string | null>();
	const matchedRows = rows.map((row) => {
		const match = messageMatchKey(row);
		const { message_id: id } = row;
		if (match !== null && id !== null) {
			const known = uniqueIdsByMatch.get(match);
			uniqueIdsByMatch.set(
				match,
				known === undefined || known === id ? id : null,
			);
		}
		return { row, match };
	});
	const groups = new Map<
		string,
		{ display: Row; order: number; split?: Row }
	>();
	let sourceKey: string | undefined;
	for (const [order, { row, match }] of matchedRows.entries()) {
		const id = row.message_id ?? (match ? uniqueIdsByMatch.get(match) : null);
		const key = id
			? `id:${id}`
			: match
				? `match:${match}`
				: `activity:${row.activity_id}`;
		if (sourceId !== undefined && row.activity_id === sourceId) sourceKey = key;
		const group = groups.get(key);
		if (!group) {
			groups.set(key, {
				display: row,
				order,
				...(row.authored !== null && { split: row }),
			});
			continue;
		}

		const filed = hasSendOutcome(row);
		const displayFiled = hasSendOutcome(group.display);
		const hasSplit = row.authored !== null;
		const displayHasSplit = group.display.authored !== null;
		if (hasSplit && (!group.split || row.activity_id < group.split.activity_id))
			group.split = row;
		if (
			filed !== displayFiled
				? filed
				: (hasSplit && !displayHasSplit) ||
					(hasSplit === displayHasSplit &&
						row.activity_id < group.display.activity_id)
		) {
			group.display = row;
			group.order = order;
		}
	}
	return {
		groups: [...groups.values()].sort((a, b) => a.order - b.order),
		source:
			sourceKey === undefined ? undefined : groups.get(sourceKey)?.display,
	};
}

export async function readHomeEmailThread(
	db: Transaction<DB>,
	userId: string,
	sourceId: string,
) {
	const { rows } = await sql<ThreadRow>`
		select e.activity_id, e.sender, ${senderLabel("e", false)} as sender_name, ${partnerName} as partner_name, a.summary,
			${isoMillis(sql.ref("a.happened_at"))} as happened_at,
			a.happened_at::text as exact_happened_at, e.message_id, e.subject, e.body, e.authored,
			${displayedEarlierEmailText(sql.ref("e.history"))} as folded
		from email source
		join email_mailbox source_mailbox on source_mailbox.activity_id = source.activity_id
			and source_mailbox.user_id = ${userId}::uuid
		join email e on e.activity_id = source.activity_id or e.conversation_id = source.conversation_id
		join email_mailbox m on m.activity_id = e.activity_id and m.user_id = source_mailbox.user_id
		join activity a on a.id = e.activity_id
		where source.activity_id = ${sourceId}::uuid
		order by a.happened_at, a.id
	`.execute(db);
	const outcomes = await readFiledSendOutcomes(
		db,
		rows.map((row) => row.activity_id),
	);
	const { groups, source } = groupThreadRows(
		rows,
		(row) => outcomes.has(row.activity_id),
		sourceId,
	);
	const thread = groups.map(({ display, split }) => {
		const send_outcome = outcomes.get(display.activity_id);
		const text = display.authored === null && split ? split : display;
		return {
			activity_id: display.activity_id,
			sender_name: display.partner_name ?? display.sender_name,
			happened_at: display.happened_at,
			...(display.summary && { summary: display.summary }),
			body: text.authored ?? text.body,
			folded: text.folded,
			...(send_outcome && { send_outcome }),
		};
	});
	const sourceActivity = source && {
		id: source.activity_id,
		kind: "email",
		sender: source.sender,
		sender_name: source.sender_name,
		subject: source.subject,
		body: source.body,
		happened_at: source.happened_at,
	};
	return { thread, sourceActivity, sourceSummary: source?.summary ?? null };
}
