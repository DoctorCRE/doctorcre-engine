import { sql, type Transaction } from "kysely";
import { failureKind } from "../../failure.ts";
import { nextTransaction } from "../../next-connection.ts";
import type { DB } from "../../next-database.d.ts";
import { admitPhonePush } from "../../phone-push/outbox.ts";
import type { InquiryInput } from "./input.ts";

export type InquiryRecord = InquiryInput & {
	submission_id: string;
	code: string;
};
export type RecordOutcome = "recorded" | "replayed" | "gone" | "failed";
type OfferLink = { post_id: string; offer: string; label: string };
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
	record: InquiryRecord,
	push: InquiryPush | null,
): Promise<RecordOutcome> {
	try {
		return await nextTransaction(connectionString, "save", (tx) =>
			saveInquiry(tx, record, push),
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
	record: InquiryRecord,
	push: InquiryPush | null,
) {
	await sql`select set_config('engine.job', 'marketing_inquiry', true)`.execute(
		tx,
	);
	if (await isRecorded(tx, record.submission_id)) return "replayed";
	const link = await readOfferLink(tx, record.code);
	if (!link) return "gone";
	await lockContacts(tx, record);
	// A twin submit of this form may have committed while this one waited.
	if (await isRecorded(tx, record.submission_id)) return "replayed";
	const matches = await matchingParties(tx, record);
	const party_id = await partyFor(tx, record, link, matches);
	await tx
		.insertInto("marketing_inquiry")
		.values({
			id: record.submission_id,
			link_code: record.code,
			post_id: link.post_id,
			offer: link.offer,
			name: record.name,
			email: record.email ?? null,
			phone: record.phone ?? null,
			practice_name: record.practice_name ?? null,
			city: record.city ?? null,
			timing: record.timing ?? null,
			note: record.note ?? null,
			heard_about: record.heard_about ?? null,
			sms_opt_in: record.sms_opt_in !== undefined,
			sms_opt_in_at: record.sms_opt_in ? stamped : null,
			sms_opt_in_route: record.sms_opt_in ? `/inquire/${record.code}` : null,
			sms_consent_version: record.sms_opt_in ?? null,
			outcome: outcomeOf(matches.length),
			party_id,
		})
		.execute();
	if (push) await alertPartners(tx, record.submission_id, link.post_id, push);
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
		.select(["l.post_id", "o.slug as offer", "o.label"])
		.where("l.code", "=", code)
		.where("o.active", "=", true)
		.executeTakeFirst();
}

// The email key is the one email lead promotion takes, so the two wait for each other.
async function lockContacts(tx: Transaction<DB>, record: InquiryRecord) {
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

async function matchingParties(tx: Transaction<DB>, record: InquiryRecord) {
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
