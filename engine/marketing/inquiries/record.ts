import { sql, type Transaction } from "kysely";
import type { z } from "zod";
import { failureKind } from "../../failure.ts";
import { nextTransaction } from "../../next-connection.ts";
import type { DB } from "../../next-database.d.ts";
import { admitPhonePush } from "../../phone-push/outbox.ts";
import { type InquiryInput, inquiryInput, isChecklist } from "./input.ts";
import type { InquiryOffer } from "./page.ts";

type Submission = {
	submission_id: string;
	code: string;
	input: unknown;
};
type InquiryRecord = InquiryInput & { code: string };
type RecordOutcome =
	| "recorded"
	| "replayed"
	| "gone"
	| "failed"
	| { offer: InquiryOffer; error: z.ZodError };
type OfferLink = InquiryOffer & { post_id: string };
export type InquiryPush = { origin: string; keyVersion: string; now: Date };

const constraintName = (error: unknown) =>
	typeof error === "object" &&
	error !== null &&
	"constraint" in error &&
	typeof error.constraint === "string" &&
	/^[a-z0-9_]{1,63}$/.test(error.constraint)
		? error.constraint
		: undefined;

// Turnstile and every other network call finish before this transaction starts.
export async function recordInquiry(
	connectionString: string,
	submission: Submission,
	push: InquiryPush | null,
): Promise<RecordOutcome> {
	try {
		return await nextTransaction(connectionString, "save", (tx) =>
			saveInquiry(tx, submission, push),
		);
	} catch (error) {
		const constraint = constraintName(error);
		if (constraint === "marketing_inquiry_pkey") return "replayed";
		console.warn(
			"Marketing inquiry not saved:",
			failureKind(error),
			...(constraint ? [constraint] : []),
		);
		return "failed";
	}
}

async function saveInquiry(
	tx: Transaction<DB>,
	{ submission_id, code, input }: Submission,
	push: InquiryPush | null,
) {
	if (await isRecorded(tx, submission_id)) return "replayed";
	const link = await readOfferLink(tx, code);
	if (!link) return "gone";
	const parsed = inquiryInput(link.slug).safeParse(input);
	if (!parsed.success) return { offer: link, error: parsed.error };
	const record = parsed.data;
	await sql`select set_config('engine.job', 'marketing_inquiry', true)`.execute(
		tx,
	);
	await lockContacts(tx, record);
	// A twin submit of this form may have committed while this one waited.
	if (await isRecorded(tx, submission_id)) return "replayed";
	const matches = await matchingParties(tx, record);
	const party_id = await partyFor(tx, { ...record, code }, link, matches);
	await tx
		.insertInto("marketing_inquiry")
		.values({
			id: submission_id,
			link_code: code,
			post_id: link.post_id,
			offer: link.slug,
			name: record.name,
			email: record.email ?? null,
			phone: record.phone ?? null,
			practice_name: record.practice_name ?? null,
			practice_type: record.practice_type ?? null,
			city: record.city ?? null,
			timing: record.timing ?? null,
			note: record.note ?? null,
			heard_about: record.heard_about ?? null,
			brief_opt_in: isChecklist(link.slug) && record.brief_opt_in !== undefined,
			sms_opt_in: record.sms_opt_in !== undefined,
			sms_opt_in_at: record.sms_opt_in ? stamped : null,
			sms_opt_in_route: record.sms_opt_in ? `/inquire/${code}` : null,
			sms_consent_version: record.sms_opt_in ?? null,
			outcome: outcomeOf(matches.length),
			party_id,
		})
		.execute();
	if (push) await alertPartners(tx, submission_id, link.post_id, push);
	return "recorded";
}

// The push carries no target and only a fixed notice kind, so a lock screen shows nothing of the prospect.
async function alertPartners(
	tx: Transaction<DB>,
	inquiryId: string,
	postId: string,
	{ origin, keyVersion, now }: InquiryPush,
) {
	for (const { id } of await inquiryPartners(tx, postId))
		await admitPhonePush(
			tx,
			{ id: inquiryId, userId: id, targetRef: null },
			origin,
			keyVersion,
			now,
		);
}

// The partner whose account carried the post; a company account alerts every partner.
async function inquiryPartners(tx: Transaction<DB>, postId: string) {
	const { rows } = await sql<{ id: string }>`
		with owner as (
			select u.id from post p
			join social_account a on a.id = p.social_account_id
			join app_user u on u.id = a.owner_party_id and u.is_account_partner
			where p.id = ${postId}
		)
		select id from owner
		union all
		select id from app_user where is_account_partner and not exists (select from owner)
		order by id
		limit 10`.execute(tx);
	return rows;
}

// Exact email or phone only: names never match.
async function partyFor(
	tx: Transaction<DB>,
	record: InquiryRecord,
	link: OfferLink,
	matches: string[],
) {
	if (!matches.length) return addLead(tx, record, link);
	return matches.length === 1 ? (matches[0] ?? null) : null;
}

const outcomeOf = (matches: number) =>
	matches === 0 ? "new_lead" : matches === 1 ? "known_contact" : "needs_review";

async function isRecorded(tx: Transaction<DB>, id: string) {
	const row = await tx
		.selectFrom("marketing_inquiry")
		.select("id")
		.where("id", "=", id)
		.executeTakeFirst();
	return row !== undefined;
}

// The inquiry's foreign key to its link takes the row's key-share lock at insert;
// the writer holds no update grant on tracked_link, which FOR SHARE would need.
function readOfferLink(
	tx: Transaction<DB>,
	code: string,
): Promise<OfferLink | undefined> {
	return tx
		.selectFrom("tracked_link as l")
		.innerJoin("inquiry_offer as o", "o.slug", "l.offer")
		.select(["l.post_id", "o.slug", "o.label", "o.ask"])
		.where("l.code", "=", code)
		.where("o.active", "=", true)
		.executeTakeFirst();
}

// The email key is the one email lead promotion takes, so the two wait for each other.
async function lockContacts(tx: Transaction<DB>, record: InquiryInput) {
	const keys = [record.email, record.phone]
		.filter((key) => key !== undefined)
		.sort();
	if (!keys.length) return;
	await sql`
		select pg_advisory_xact_lock(hashtextextended(contact_key, 0))
		from unnest(${keys}::text[]) with ordinality as u(contact_key, ord)
		order by ord
		limit 2`.execute(tx);
}

async function matchingParties(tx: Transaction<DB>, record: InquiryInput) {
	const { rows } = await sql<{ party_id: string }>`
		select party_id from party_email where address = ${record.email ?? null}
		union
		select party_id from party_phone where number = ${record.phone ?? null}
		order by party_id
		limit 2`.execute(tx);
	return rows.map(({ party_id }) => party_id);
}

// The audit trigger sets the change time; the generated row type still names it.
const stamped = sql<string>`now()`;

async function addLead(
	tx: Transaction<DB>,
	record: InquiryRecord,
	link: OfferLink,
) {
	const { id } = await tx
		.insertInto("party")
		.values({
			kind: "person",
			name: record.name,
			city: record.city ?? null,
			how_found: "marketing_post",
			how_found_detail: link.label,
			changed_at: stamped,
		})
		.returning("id")
		.executeTakeFirstOrThrow();
	const contact = {
		party_id: id,
		label: "work",
		is_primary: true,
		changed_at: stamped,
	} as const;
	if (record.email)
		await tx
			.insertInto("party_email")
			.values({ ...contact, address: record.email })
			.execute();
	if (record.phone)
		await tx
			.insertInto("party_phone")
			.values({ ...contact, number: record.phone })
			.execute();
	await tx
		.insertInto("party_role")
		.values({
			party_id: id,
			role: "lead",
			stage: "new",
			owner_user_id: null,
			changed_at: stamped,
		})
		.execute();
	await tx
		.insertInto("marketing_attribution")
		.values({
			party_id: id,
			post_id: link.post_id,
			how: "tracked_link",
			link_code: record.code,
		})
		.execute();
	return id;
}
