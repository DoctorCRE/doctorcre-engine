import { Hono } from "hono";
import { type RawBuilder, sql, type Transaction } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import type {
	ActivityLink as About,
	ActivityLinksReceipt,
	ActivityLinksRequest,
	CapturedActivityEmail,
	RecordActivityReceipt,
	RecordActivityRequest,
	SentActivityCapture,
} from "../../shared/deals.ts";
import type { HandledMail } from "../../shared/doc-handled.ts";
import { Refusal, unregisteredFields } from "../answer.ts";
import { assignProposalRelease } from "../attention-sweeps.ts";
import { isInstant } from "../calendar-date.ts";
import type { JsonObject, JsonValue } from "../database.d.ts";
import {
	dealNoteEvent,
	docEventChangeId,
	recordDocEvents,
} from "../doc-events.ts";
import { lockReplyReviewConversation } from "../home-email-thread.ts";
import {
	askRecord,
	isAskTarget,
	requireAskTarget,
	savePartnerAsk,
} from "../home-inbox-reviews-updates.ts";
import {
	collectingDocNotices,
	DocNotices,
	recordDocWorkReady,
} from "../live/doc-notices.ts";
import type { LiveChannelBinding } from "../live/session.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { ACTING_USER, type Stamp } from "../next-save.ts";
import { SaveRefusal } from "../save.ts";
import { isArguments } from "../save-door.ts";
import { isUuid } from "../uuid.ts";
import {
	decideAutomaticFiling,
	eligibleMailLinks,
	filingReviewEvidence,
	firstDeliveryVendor,
	linkFacts,
	mailFilingAllowed,
	reviewedDeal,
	selfNoteEnvelope,
	storedSelfNote,
} from "./filing-evidence.ts";
import { askWhereToFile } from "./filing-judgment.ts";
import { recordFirstTimeSender } from "./first-time-senders.ts";
import { introductionMail } from "./introduction-judgment.ts";
import {
	existingLink,
	type LinkFacts,
	type LinkResult,
	linkLadder,
} from "./link-ladder.ts";

type Email = Omit<
	CapturedActivityEmail,
	"sent_capture" | "authored" | "history" | "conversation_id" | "sender_name"
> &
	Required<Pick<CapturedActivityEmail, "conversation_id" | "sender_name">>;
type CapturedEmail = Email & {
	split?: { authored: string; history: string };
	sent_capture?: SentActivityCapture;
	bulk?: boolean;
};
type ActivityFields = Required<
	Pick<RecordActivityRequest, "kind" | "summary" | "from_party_id" | "reached">
> & {
	happened_at: string | RawBuilder<string>;
};
type NewActivity = Omit<
	RecordActivityRequest,
	"idempotency_key" | "about" | "email"
> &
	Omit<ActivityFields, "happened_at"> & {
		idempotency_key: JsonValue;
		about: About[];
		email: CapturedEmail | null;
	};

const optional = <T>(value: JsonValue, is: (value: unknown) => value is T) =>
	value === null || is(value) ? value : undefined;
const isText = (value: unknown): value is string => typeof value === "string";
const isBoolean = (value: unknown): value is boolean =>
	typeof value === "boolean";
// PostgreSQL rejects year zero and offsets larger than 15:59.
const isActivityInstant = (value: unknown): value is string =>
	isInstant(value) &&
	!value.startsWith("0000-") &&
	/(?:Z|[+-](?:0\d|1[0-5]):[0-5]\d)$/.test(value);
// A field only another kind takes is refused, not dropped.
const unused = (value: JsonValue) => (value === null ? null : undefined);
const address = (value: string) => value.trim().toLowerCase();
// stamp_change sets it; the generated type asks only because it has no default.
const STAMPED = { changed_at: sql<string>`now()` };

type Settled<T> = { [K in keyof T]: Exclude<T[K], undefined> };
const isSettled = <T extends object>(parsed: T): parsed is Settled<T> =>
	Object.values(parsed).every((value) => value !== undefined);

function settled<T extends object>(
	parsed: T,
	args: JsonObject,
): Settled<T> | Refusal {
	const stray = unregisteredFields(Object.keys(args), Object.keys(parsed));
	if (stray) return stray;
	if (isSettled(parsed)) return parsed;
	const fields = Object.entries(parsed).flatMap(([name, value]) =>
		value === undefined ? [name] : [],
	);
	const missing = fields.every((name) => args[name] === undefined);
	const error = missing ? "missing_required" : "invalid_field_value";
	return new Refusal(400, error, { fields });
}

function parseLink(link: JsonValue): About | undefined {
	if (!isArguments(link) || Object.keys(link).length !== 1) return undefined;
	const { deal_id, party_id, property_id } = link;
	if (isUuid(deal_id)) return { deal_id };
	if (isUuid(party_id)) return { party_id };
	if (isUuid(property_id)) return { property_id };
}

function parseAbout(value: unknown): About[] | undefined {
	const about = Array.isArray(value) ? value.map(parseLink) : [undefined];
	return about.every((link) => link !== undefined) ? about : undefined;
}
// A call, meeting, note or filing names at least one record.
const filed = (value: unknown) =>
	Array.isArray(value) && value.length ? parseAbout(value) : undefined;

function recipient(value: JsonValue): Email["recipients"][number] | undefined {
	if (!isArguments(value) || !isText(value.address)) return undefined;
	if (Object.keys(value).some((key) => key !== "address" && key !== "kind"))
		return undefined;
	const { kind } = value;
	return kind === "to" || kind === "cc"
		? { address: address(value.address), kind }
		: undefined;
}

function parseEmail(value: JsonObject): Email | undefined {
	const {
		message_id,
		conversation_id = null,
		sender,
		sender_name = null,
		recipients,
		subject,
		body,
		...rest
	} = value;
	const to = Array.isArray(recipients)
		? recipients.map(recipient)
		: [undefined];
	return !Object.keys(rest).length &&
		to.every((item) => item !== undefined) &&
		(conversation_id === null ||
			(isText(conversation_id) && conversation_id.trim() !== "")) &&
		(sender_name === null || isText(sender_name)) &&
		isText(message_id) &&
		isText(sender) &&
		isText(subject) &&
		isText(body)
		? {
				message_id,
				conversation_id,
				sender: address(sender),
				sender_name,
				recipients: to,
				subject,
				body,
			}
		: undefined;
}

const isSentId = (value: unknown): value is string =>
	isText(value) &&
	value !== "" &&
	value === value.trim() &&
	!value.includes("\0");

function parseSentCapture(value: unknown): SentActivityCapture | undefined {
	if (!isArguments(value)) return undefined;
	const { sent_item_id, binding_id, sent_at, ...rest } = value;
	if (
		!Object.keys(rest).length &&
		isSentId(sent_item_id) &&
		(binding_id === null || isSentId(binding_id)) &&
		(sent_at === null || isActivityInstant(sent_at))
	) {
		return { sent_item_id, binding_id, sent_at };
	}
}

export function parseCapturedEmail(
	value: unknown,
	allowSentCapture = false,
): CapturedEmail | undefined {
	if (!isArguments(value)) return undefined;
	const { authored, history, sent_capture, headers, ...fields } = value;
	const email: CapturedEmail | undefined = parseEmail(fields);
	if (!email) return undefined;
	if (headers !== undefined) {
		if (
			!allowSentCapture ||
			!isArguments(headers) ||
			!Object.values(headers).every(isText)
		)
			return undefined;
		email.bulk = Object.entries(headers).some(
			([name, value]) =>
				/^list-unsubscribe$/i.test(name) ||
				(/^precedence$/i.test(name) &&
					/^(bulk|list|junk)$/i.test(String(value).trim())),
		);
	}
	if (sent_capture !== undefined) {
		if (!allowSentCapture) return undefined;
		const capture = parseSentCapture(sent_capture);
		if (!capture) return undefined;
		email.sent_capture = capture;
	}
	if (authored === undefined && history === undefined) return email;
	if (
		isText(authored) &&
		isText(history) &&
		!authored.includes("\0") &&
		!history.includes("\0")
	) {
		return { ...email, split: { authored, history } };
	}
}

function parseActivity(args: JsonObject, stamp: Stamp): NewActivity | Refusal {
	const { idempotency_key, kind, happened_at, about = [], email = null } = args;
	const { summary = null, from_party_id = null, reached = null } = args;
	const { calendar_review_key, target, addressed_partner_id } = args;
	const aboutRecord = kind === "email" ? parseAbout(about) : filed(about);
	if (addressed_partner_id !== undefined && !stamp.user)
		return new Refusal(403, "AUTHORIZATION_REFUSED");
	if (target !== undefined || addressed_partner_id !== undefined) {
		if (kind !== "note" || !isAskTarget(target))
			return new Refusal(400, "invalid_field_value", { fields: ["target"] });
		if (addressed_partner_id !== undefined && !isUuid(addressed_partner_id))
			return new Refusal(400, "invalid_field_value", {
				fields: ["addressed_partner_id"],
			});
		const record = askRecord(target);
		const [link, extra] = aboutRecord ?? [];
		const linkId =
			link &&
			("deal_id" in record
				? "deal_id" in link && link.deal_id
				: "party_id" in link && link.party_id);
		if (
			args.about !== undefined &&
			(!linkId || extra || linkId.toLowerCase() !== target.id.toLowerCase())
		)
			return new Refusal(400, "invalid_field_value", { fields: ["about"] });
	}

	const allowSentCapture =
		stamp.job === "mail_capture" && stamp.for_user !== undefined;
	return settled(
		{
			idempotency_key,
			kind: isText(kind) ? kind : undefined,
			...((kind === "email" ||
				calendar_review_key !== undefined ||
				happened_at !== undefined) && {
				happened_at: isActivityInstant(happened_at) ? happened_at : undefined,
			}),
			about: isAskTarget(target) ? [askRecord(target)] : aboutRecord,
			...(isAskTarget(target) && { target }),
			...(isUuid(addressed_partner_id) && { addressed_partner_id }),
			summary: optional(summary, isText),
			from_party_id: optional(from_party_id, isUuid),
			reached: kind === "call" ? optional(reached, isBoolean) : unused(reached),
			email:
				kind === "email"
					? parseCapturedEmail(email, allowSentCapture)
					: unused(email),
			// Leave preexisting requests unchanged for receipt hashing.
			...("calendar_review_key" in args && {
				calendar_review_key:
					kind === "meeting" &&
					isText(calendar_review_key) &&
					/^[a-f0-9]{16}$/.test(calendar_review_key)
						? calendar_review_key
						: undefined,
			}),
		},
		args,
	);
}

function parseLinks(
	activity_id: string,
	args: JsonObject,
):
	| (Omit<ActivityLinksRequest, "idempotency_key"> & {
			idempotency_key: JsonValue;
			activity_id: string;
	  })
	| Refusal {
	if (!isUuid(activity_id)) return new Refusal(404, "not_found");
	const { idempotency_key, about } = args;
	return settled({ idempotency_key, activity_id, about: filed(about) }, args);
}

async function requireRecords(tx: Transaction<DB>, about: About[]) {
	const { rows } = await sql<{ link: About }>`
		select jsonb_strip_nulls(to_jsonb(l)) as link
		from jsonb_to_recordset(${JSON.stringify(about)}::jsonb) as l (deal_id uuid, party_id uuid, property_id uuid)
		where not exists (select from deal where id = l.deal_id)
			and not exists (select from party where id = l.party_id)
			and not exists (select from property where id = l.property_id)`.execute(
		tx,
	);
	if (rows.length)
		throw new SaveRefusal(
			new Refusal(404, "not_found", { about: rows.map((row) => row.link) }),
		);
}

async function recordHandledMail(
	tx: Transaction<DB>,
	activityId: string,
	deals: string[],
	reason: HandledMail["reason"],
) {
	// The history trigger runs after the insert, outside its RETURNING snapshot.
	await sql`
		insert into doc_handled_mail (change_id, owner_user_id, activity_id, reason)
		select c.id, c.changed_for_user_id, a.activity_id, ${reason}
		from activity_about a join change c on c.table_name = 'activity_about'
			and c.record = jsonb_build_object('activity_id', a.activity_id, 'deal_id', a.deal_id,
				'party_id', null, 'property_id', null, 'created_at', a.created_at)
		join email e on e.activity_id = a.activity_id
		where a.activity_id = ${activityId} and a.deal_id = any(${deals}::uuid[])
			and c.saved_in = pg_current_xact_id() and c.action = 'insert'
			and c.changed_by_job = 'mail_capture' and c.changed_for_user_id = ${ACTING_USER}
			and not exists (
				select from party_email p join app_user u on u.id = p.party_id
				where p.address = e.sender and u.is_account_partner
			)
		on conflict do nothing
	`.execute(tx);
}

export async function linkActivity(
	tx: Transaction<DB>,
	activity_id: string,
	about: About[],
	reason?: HandledMail["reason"],
) {
	if (about.length) {
		const insert = tx
			.insertInto("activity_about")
			.values(about.map((link) => ({ activity_id, ...link, ...STAMPED })))
			.onConflict((conflict) => conflict.doNothing());
		if (reason) {
			const inserted = await insert.returning("deal_id").execute();
			const deals = inserted.flatMap(({ deal_id }) =>
				deal_id ? [deal_id] : [],
			);
			if (deals.length) await recordHandledMail(tx, activity_id, deals, reason);
		} else await insert.execute();
	}
	const { rows } = await sql<{ link: About }>`
		select jsonb_strip_nulls(jsonb_build_object('deal_id', deal_id, 'party_id', party_id, 'property_id', property_id)) as link
		from activity_about where activity_id = ${activity_id}
		order by created_at, deal_id, party_id, property_id`.execute(tx);
	return rows.map((row) => row.link);
}

async function insertMeeting(
	tx: Transaction<DB>,
	activity: ActivityFields,
	calendar_review_key: string,
) {
	const saved = await tx
		.insertInto("activity")
		.values({
			...activity,
			...STAMPED,
			calendar_review_key,
			calendar_review_user_id: ACTING_USER,
		})
		.onConflict((conflict) =>
			conflict
				.columns(["calendar_review_user_id", "calendar_review_key"])
				.doNothing(),
		)
		.returning("id")
		.executeTakeFirst();
	if (saved) return { activity_id: saved.id, existing: false };
	const stored = await tx
		.selectFrom("activity")
		.select("id")
		.where("calendar_review_user_id", "=", ACTING_USER)
		.where("calendar_review_key", "=", calendar_review_key)
		.executeTakeFirstOrThrow();
	return { activity_id: stored.id, existing: true };
}

async function insertActivity(
	tx: Transaction<DB>,
	activity: ActivityFields,
	email?: Email,
) {
	const { id } = await tx
		.insertInto("activity")
		.values({ ...activity, ...STAMPED })
		.returning("id")
		.executeTakeFirstOrThrow();
	if (email) {
		const { recipients, ...stored } = email;
		await sql`insert into email (activity_id, message_id, conversation_id, sender, sender_name, subject, body)
	   values (${id}, ${stored.message_id}, ${stored.conversation_id}, ${stored.sender}, ${stored.sender_name}, ${stored.subject}, ${stored.body})`.execute(
			tx,
		);
		if (recipients.length)
			await tx
				.insertInto("email_recipient")
				.values(
					recipients.map((recipient, position) => ({
						activity_id: id,
						position,
						...recipient,
						...STAMPED,
					})),
				)
				.execute();
	}
	return id;
}

export async function requestDealFiling(
	tx: Transaction<DB>,
	source: string,
	deal: string,
	evidence: string,
) {
	const {
		rows: [proposal],
	} = await sql<{
		id: string;
		ball_user_id: string | null;
		created_at: string;
	}>`
		insert into proposal (kind, activity_id, activity_kind, deal_id, evidence, proposed_by_job)
		values ('file_to_deal', ${source}, 'email', ${deal}, ${evidence}, 'mail_capture')
		on conflict do nothing returning id, ball_user_id, created_at`.execute(tx);
	if (proposal) await assignProposalRelease(tx, proposal);
}

export async function lockEmail(tx: Transaction<DB>, messageId: string) {
	await sql`select pg_advisory_xact_lock(hashtextextended(${`email ${messageId}`}, 0))`.execute(
		tx,
	);
}

export async function recordEmailCapture(
	tx: Transaction<DB>,
	{
		activity_id,
		split,
		created = false,
	}: { activity_id: string; split: CapturedEmail["split"]; created?: boolean },
) {
	// A new email has already taken the conversation lock in its insert trigger.
	if (!created) await lockReplyReviewConversation(tx, activity_id);
	const mailbox = await sql`insert into email_mailbox (activity_id, user_id)
  select ${activity_id}, ${ACTING_USER} where ${ACTING_USER} is not null
  on conflict do nothing`.execute(tx);
	const mailboxAdded = mailbox.numAffectedRows === 1n;
	if (split && (created || mailboxAdded))
		await tx
			.updateTable("email")
			.set(split)
			.where("activity_id", "=", activity_id)
			.where("authored", "is", null)
			.execute();
	return mailboxAdded;
}

class UnfiledEmail extends SaveRefusal {
	readonly unmatched: string[];
	readonly link: LinkResult | undefined;

	constructor(unmatched: string[], link: LinkResult | undefined) {
		super(new Refusal(422, "about_nothing"));
		this.unmatched = unmatched;
		this.link = link;
	}
}

export async function recordEmail(
	tx: Transaction<DB>,
	activity: ActivityFields,
	records: About[],
	email: CapturedEmail,
	autoFile = false,
	queueFiling = false,
) {
	const { message_id, sender, recipients } = email;
	if (!message_id || message_id !== message_id.trim())
		throw new SaveRefusal(new Refusal(422, "message_id_invalid"));
	const addresses = [
		...new Set([sender, ...recipients.map((recipient) => recipient.address)]),
	];
	const owners = await tx
		.selectFrom("party_email")
		.leftJoin("app_user", "app_user.id", "party_email.party_id")
		.select(["address", "party_id", "app_user.id as user_id"])
		.where("address", "in", addresses)
		.execute();
	const unmatched = addresses.filter(
		(given) => !owners.some((owner) => owner.address === given),
	);
	const about: About[] = [
		...owners.flatMap(({ party_id, user_id }) =>
			user_id ? [] : [{ party_id }],
		),
		...records.filter((record) => !autoFile || !("deal_id" in record)),
	];
	// Queues the other mailbox's copy of this email behind this one.
	await lockEmail(tx, message_id);
	const existingSelfNote = storedSelfNote(
		sql.ref("email.activity_id"),
		ACTING_USER,
	);
	const stored = await tx
		.selectFrom("email")
		.select([
			"activity_id",
			"conversation_id",
			"sender",
			"subject",
			(autoFile ? existingSelfNote : sql<boolean>`false`).as("self_note"),
		])
		.where("email.message_id", "=", message_id)
		.executeTakeFirst();
	// A later copy can disagree with the stored email, whose time and recipients decide which drafts it answers.
	const sent = stored ?? email;
	const conversation = sent.conversation_id;
	const replier =
		conversation && !/^\s*fwd?\s*:/i.test(sent.subject)
			? await sendingPartner(tx, sent.sender)
			: undefined;
	// Deal decisions take the draft lock before the review lock that storing an email takes.
	if (conversation && replier) {
		// A static import closes a cycle that loads Doc email before its own rules.
		const { lockConversationDrafts } = await import("../reply-draft-store.ts");
		await lockConversationDrafts(tx, replier.id, conversation);
	}
	const selfNote =
		autoFile &&
		(stored?.self_note ??
			(!email.sent_capture?.binding_id && (await isNewSelfNote(tx, email))));
	let link: LinkResult | undefined;
	let withheld: string | undefined;
	let facts: LinkFacts | undefined;
	if (autoFile && !(stored && selfNote)) {
		const explicit = records.find((record) => "deal_id" in record);
		facts = await linkFacts(tx, {
			...email,
			authored: email.split?.authored ?? null,
			addresses,
			activity_id: stored?.activity_id ?? null,
			happened_at: activity.happened_at,
			explicit_deal_id: explicit?.deal_id.toLowerCase() ?? null,
			selfNote,
		});
		// The dispatched draft owns the destination of a bound Sent copy.
		link = email.sent_capture?.binding_id
			? existingLink(facts)
			: linkLadder(facts);
		if (selfNote && link.outcome === "linked" && link.rule === "conversation") {
			const { deal_id } = link;
			if (
				!facts.choices?.some(
					(choice) => choice.kind === "deal" && choice.id === deal_id,
				)
			)
				link = { outcome: "review", reason: "no_match" };
		}
		if (link.outcome === "linked") {
			if (
				!explicit &&
				link.rule !== "reviewed" &&
				!(await mailFilingAllowed(tx))
			) {
				withheld = link.deal_id;
				link = { outcome: "review", reason: "always_ask" };
			} else about.push({ deal_id: link.deal_id });
		} else if (
			!stored &&
			!facts.excluded &&
			link.outcome === "review" &&
			link.reason === "several_deals"
		) {
			const prior = existingLink(facts);
			if (prior.outcome === "linked") withheld = prior.deal_id;
		}
		if (
			!stored &&
			!facts.excluded &&
			!selfNote &&
			!explicit &&
			facts.conversation.length === 0
		) {
			const vendor = await firstDeliveryVendor(tx, sender);
			if (vendor) about.push(vendor);
		}
	}
	const rankedDeals =
		facts?.choices?.flatMap((c) => (c.kind === "deal" && c.id ? [c.id] : [])) ??
		[];
	const newSite = facts?.choices?.some((c) => c.kind === "new_engagement");
	let links = autoFile && stored ? [] : about;
	if (
		!stored &&
		!links.length &&
		!withheld &&
		!(await keepUnfiledDocSentCopy(tx, email)) &&
		!(await keepUnfiledTrustedAccountingMail(tx, sender))
	) {
		// A bound Sent observation without a record settles through its release.
		if (
			!autoFile ||
			email.sent_capture?.binding_id ||
			facts?.excluded ||
			(!selfNote &&
				!facts?.internal &&
				!rankedDeals.length &&
				!(await partnerConversation(tx, email.conversation_id)))
		)
			throw new UnfiledEmail(unmatched, link);
	}
	const [from, another] = owners.filter((owner) => owner.address === sender);
	const from_party_id =
		activity.from_party_id ?? (another ? null : (from?.party_id ?? null));
	const activity_id =
		stored?.activity_id ??
		(await insertActivity(tx, { ...activity, from_party_id }, email));
	const mailboxAdded = await recordEmailCapture(tx, {
		activity_id,
		split: email.split,
		created: !stored,
	});
	if (
		stored &&
		mailboxAdded &&
		link?.outcome === "linked" &&
		!email.sent_capture?.binding_id
	)
		links = await secondMailboxLinks(tx, activity_id, link.deal_id);
	const reason =
		!email.sent_capture &&
		link?.outcome === "linked" &&
		link.rule !== "explicit" &&
		link.rule !== "reviewed"
			? link.rule
			: undefined;
	const filedAbout = await linkActivity(tx, activity_id, links, reason);
	if (!stored && selfNote && !links.length)
		await askWhereToFile(tx, activity_id, "both");
	else if (!stored && withheld)
		await requestDealFiling(tx, activity_id, withheld, filingReviewEvidence);
	if (email.sent_capture)
		await recordSentCapture(tx, email, activity_id, stored !== undefined);
	if (conversation && replier && mailboxAdded) {
		const { dismissAnsweredDrafts } = await import("../reply-draft-store.ts");
		await dismissAnsweredDrafts(tx, replier.id, conversation, activity_id);
	}
	if (autoFile && mailboxAdded) {
		const {
			rows: [storage],
		} = await sql<{
			installed: boolean;
			split: boolean;
			introduction: boolean;
			filing: boolean;
			ranked: boolean;
		}>`
			select to_regclass('next.doc_judgment_job') is not null
				and to_regprocedure('next.queue_email_summary(uuid)') is not null as installed,
				to_regprocedure('next.queue_email_split(uuid)') is not null as split,
				to_regprocedure('next.queue_introduction(uuid)') is not null as introduction,
				to_regprocedure('next.queue_email_filing(uuid)') is not null as filing,
				to_regprocedure('next.queue_email_filing(uuid,uuid[])') is not null as ranked
		`.execute(tx);
		if (storage?.split)
			await sql`select queue_email_split(${activity_id})`.execute(tx);
		if (
			!selfNote &&
			storage?.introduction &&
			(await introductionMail(tx, activity_id))
		)
			await sql`select queue_introduction(${activity_id})`.execute(tx);
		if (
			!stored &&
			!selfNote &&
			!withheld &&
			!email.sent_capture?.binding_id &&
			link?.outcome === "review" &&
			(newSite || rankedDeals.length) &&
			(facts?.internal || !links.length || queueFiling) &&
			!(queueFiling && storage?.ranked && rankedDeals.length)
		)
			await askWhereToFile(tx, activity_id, "deal");
		if (queueFiling && !selfNote && !facts?.excluded) {
			if (storage?.ranked)
				await sql`select queue_email_filing(${activity_id}, ${rankedDeals}::uuid[])`.execute(
					tx,
				);
			else if (storage?.filing)
				await sql`select queue_email_filing(${activity_id})`.execute(tx);
		}
		if (storage?.installed) {
			// The summary door runs last so it can see all jobs for the new mailbox copy.
			const collect = collectingDocNotices(tx);
			if (collect)
				await sql`select set_config('engine.doc_mail_work_ready', '[]', true)`.execute(
					tx,
				);
			await sql`select queue_email_summary(${activity_id})`.execute(tx);
			if (collect) {
				const {
					rows: [ready],
				} = await sql<{ ids: string[] }>`
					select current_setting('engine.doc_mail_work_ready')::jsonb as ids
				`.execute(tx);
				for (const id of ready?.ids ?? []) recordDocWorkReady(tx, id, "mail");
			}
		}
	}
	return {
		activity_id,
		existing: stored !== undefined,
		about: filedAbout,
		unmatched,
		...(link && { link }),
	};
}

// Only a partner's own mailbox settles their drafts, so the other partner's copy names nobody.
function sendingPartner(tx: Transaction<DB>, sender: string) {
	return tx
		.selectFrom("app_user")
		.innerJoin("party_email", "party_email.party_id", "app_user.id")
		.select("app_user.id")
		.where("app_user.id", "=", ACTING_USER)
		.where("app_user.is_account_partner", "=", true)
		.where("party_email.address", "=", sender)
		.executeTakeFirst();
}

async function secondMailboxLinks(
	tx: Transaction<DB>,
	activity: string,
	deal_id: string,
) {
	// A generic question raised at capture can be answered by the other copy.
	const {
		rows: [initial],
	} = await sql<{ id: string }>`
		select p.id from proposal p join activity a on a.id=p.activity_id
		where p.activity_id=${activity} and p.kind='possible_new_deal' and p.status='pending'
			and p.proposed_by_job='mail_capture' and p.filing_scope='deal'
			and p.created_at=a.changed_at and p.routing_revision=0
			and p.ball_user_id=a.changed_for_user_id
	`.execute(tx);
	return eligibleMailLinks(tx, activity, [{ deal_id }], false, initial?.id);
}

async function partnerConversation(
	tx: Transaction<DB>,
	conversation: string | null,
) {
	if (!conversation) return false;
	return tx
		.selectFrom("email")
		.innerJoin("email_mailbox as m", "m.activity_id", "email.activity_id")
		.innerJoin("app_user as u", "u.id", "m.user_id")
		.where("u.is_account_partner", "=", true)
		.where("email.conversation_id", "=", conversation)
		.select("email.activity_id")
		.executeTakeFirst();
}

async function isNewSelfNote(
	tx: Transaction<DB>,
	{ sender, subject, recipients }: CapturedEmail,
) {
	if (
		recipients.length !== 1 ||
		recipients[0]?.kind !== "to" ||
		recipients[0].address !== sender
	)
		return false;
	return (
		await tx
			.selectNoFrom(
				selfNoteEnvelope(
					ACTING_USER,
					sql.val(sender),
					sql.val(subject),
					sql.val(recipients.map(({ kind, address }) => [kind, address])),
				).as("note"),
			)
			.executeTakeFirstOrThrow()
	).note;
}

function sentCaptureCandidates(
	tx: Transaction<DB>,
	binding: string,
	unboundMatch = sql<boolean>`true`,
) {
	return tx
		.selectFrom("reply_draft_release")
		.where("mailbox_user_id", "=", ACTING_USER)
		.where((eb) =>
			eb.or([
				eb("binding_id", "=", binding),
				eb.and([eb("binding_id", "is", null), unboundMatch]),
			]),
		);
}

function docSentCaptureCandidates(tx: Transaction<DB>, binding: string) {
	return sentCaptureCandidates(tx, binding)
		.where("doc_email_draft_id", "is not", null)
		.where("outcome", "=", "pending")
		.where("dispatched_at", "is not", null);
}

function matchesDocSentEnvelope({
	recipients,
	subject,
}: {
	recipients: { kind: string; address: string }[];
	subject: string;
}) {
	const to = recipients.find(({ kind }) => kind === "to");
	const cc = recipients.find(({ kind }) => kind === "cc");
	if (!to || recipients.length !== (cc ? 2 : 1)) return sql<boolean>`false`;
	return sql<boolean>`(manifest ->> 'subject' = ${subject}
		and manifest ->> 'to' = ${to.address}
		and manifest ->> 'cc' = ${cc?.address ?? ""}) is true`;
}

async function keepUnfiledDocSentCopy(
	tx: Transaction<DB>,
	email: CapturedEmail,
) {
	const binding = email.sent_capture?.binding_id;
	if (!binding) return false;
	await sql`select next.lock_reply_sent_mailbox(${ACTING_USER})`.execute(tx);
	const candidate = await docSentCaptureCandidates(tx, binding)
		.where(matchesDocSentEnvelope(email))
		.select("draft_id")
		.limit(1)
		.executeTakeFirst();
	return candidate !== undefined;
}

async function keepUnfiledTrustedAccountingMail(
	tx: Transaction<DB>,
	sender: string,
): Promise<boolean> {
	const { trusted } = await tx
		.selectNoFrom(({ exists, or, selectFrom }) =>
			or([
				exists(
					selectFrom("invoice_mailbox")
						.select("address")
						.where("address", "=", sender),
				),
				exists(
					selectFrom("payment_receipt_mailbox")
						.select("address")
						.where("address", "=", sender),
				),
			]).as("trusted"),
		)
		.executeTakeFirstOrThrow();
	return Boolean(trusted);
}

async function recordSentCapture(
	tx: Transaction<DB>,
	email: CapturedEmail,
	activity_id: string | null,
	existing = false,
) {
	const { sent_capture } = email;
	if (!sent_capture || sent_capture.binding_id === null) return false;
	const { sent_item_id, binding_id, sent_at } = sent_capture;
	if (existing || activity_id === null)
		await sql`select next.lock_reply_sent_mailbox(${ACTING_USER})`.execute(tx);
	if (activity_id === null) {
		const to = email.recipients
			.filter(({ kind }) => kind === "to")
			.map(({ address }) => address);
		const release = await sentCaptureCandidates(
			tx,
			binding_id,
			sql<boolean>`outcome = 'pending' and dispatched_at is not null
				and lower(manifest ->> 'to') = any(${to}::text[])`,
		)
			.select("draft_id")
			.limit(1)
			.executeTakeFirst();
		if (!release) return false;
	} else if (existing) {
		// A shared Message-ID can carry different envelopes in the two mailboxes.
		const stored = await tx
			.selectFrom("email")
			.where("email.activity_id", "=", activity_id)
			.select("email.subject")
			.select((eb) =>
				jsonArrayFrom(
					eb
						.selectFrom("email_recipient")
						.whereRef("email_recipient.activity_id", "=", "email.activity_id")
						.select(["kind", "address"]),
				).as("recipients"),
			)
			.executeTakeFirstOrThrow();
		const mismatch = await docSentCaptureCandidates(tx, binding_id)
			.where(matchesDocSentEnvelope(stored))
			.where((eb) => eb.not(matchesDocSentEnvelope(email)))
			.select("draft_id")
			.limit(1)
			.executeTakeFirst();
		if (mismatch) activity_id = null;
	}
	await sql`select next.record_reply_sent_capture(
		${ACTING_USER}, ${sent_item_id}, ${binding_id}, ${sent_at}, ${activity_id}
	)`.execute(tx);
	return true;
}

export async function recordActivity(
	tx: Transaction<DB>,
	{
		idempotency_key: _key,
		about,
		email,
		calendar_review_key,
		target,
		addressed_partner_id,
		happened_at,
		...fields
	}: NewActivity,
	autoFile = false,
	queueFiling = false,
): Promise<RecordActivityReceipt & { link?: LinkResult }> {
	if (addressed_partner_id) await requireAskRecipient(tx, addressed_partner_id);
	if (target) await requireAskTarget(tx, target);
	await requireRecords(tx, about);
	const activity = {
		...fields,
		happened_at: happened_at ?? sql<string>`now()`,
	};
	if (email)
		return recordEmail(tx, activity, about, email, autoFile, queueFiling);
	const { activity_id, existing } =
		calendar_review_key === undefined
			? { activity_id: await insertActivity(tx, activity), existing: false }
			: await insertMeeting(tx, activity, calendar_review_key);
	const links = await linkActivity(tx, activity_id, existing ? [] : about);
	const partner_ask_id =
		target && addressed_partner_id
			? await savePartnerAsk(tx, target, addressed_partner_id, {
					kind: "note",
					activity_id,
				})
			: undefined;
	return {
		activity_id,
		existing,
		about: links,
		unmatched: [],
		...(partner_ask_id && { partner_ask_id }),
	};
}

// Doc triages a partner's own note; a replayed save returns its receipt without running again.
export async function queueDealNoteTriage(
	tx: Transaction<DB>,
	activity_id: string,
	stamp: Stamp,
) {
	const byPartner =
		stamp.user !== undefined ||
		(stamp.job === "agent" && stamp.for_user !== undefined);
	if (!byPartner) return;
	const { rows } = await sql<Parameters<typeof dealNoteEvent>[0]>`
		select a.id as activity_id, link.deal_id, u.id as owner_user_id,
			coalesce(${docEventChangeId(sql`'activity'`, sql.ref("a.id"))}, a.id::text) as source_version
		from activity a join activity_about link on link.activity_id = a.id and link.deal_id is not null
		join app_user u on u.id = ${ACTING_USER} and u.is_account_partner
		where a.id = ${activity_id} and a.kind = 'note' and a.summary ~ '\\S'
		order by link.deal_id
	`.execute(tx);
	if (!rows.length) return;
	await sql`select set_config('engine.job', 'doc_work', true)`.execute(tx);
	const events = rows.map(dealNoteEvent);
	await recordDocEvents(tx, events, new Date());
	const { rows: queued } = await sql<{ job_id: string }>`
		select job_id from doc_event
		where occurrence_key = any(${events.map((event) => event.occurrence_key)}::text[]) and job_id is not null
		order by occurrence_key
	`.execute(tx);
	for (const { job_id } of queued) recordDocWorkReady(tx, job_id);
	await sql`select set_config('engine.job', ${stamp.job ?? ""}, true)`.execute(
		tx,
	);
}

async function requireAskRecipient(tx: Transaction<DB>, recipient: string) {
	const {
		rows: [partners],
	} = await sql<{ actor_id: string | null; recipient_ok: boolean }>`
		select knowledge_partner() as actor_id, exists (
			select from app_user where id = ${recipient} and is_account_partner
				and id <> ${ACTING_USER}
		) as recipient_ok
	`.execute(tx);
	if (!partners?.actor_id)
		throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
	if (!partners.recipient_ok)
		throw new SaveRefusal(
			new Refusal(400, "invalid_field_value", {
				fields: ["addressed_partner_id"],
			}),
		);
}

async function studioLinks(
	tx: Transaction<DB>,
	activity_id: string,
	about: About[],
) {
	const links = await eligibleMailLinks(tx, activity_id, about);
	if (!links.some((link) => "deal_id" in link)) return links;
	const existing = await tx
		.selectFrom("activity_about")
		.select("deal_id")
		.where("activity_id", "=", activity_id)
		.where("deal_id", "is not", null)
		.execute();
	const requested = links.flatMap((link) =>
		"deal_id" in link && !existing.some((row) => row.deal_id === link.deal_id)
			? [link.deal_id]
			: [],
	);
	const [target, ...others] = new Set(requested);
	if (
		target &&
		(others.length ||
			(await decideAutomaticFiling(tx, activity_id, target, "direct"))
				.outcome === "review")
	) {
		for (const id of [target, ...others])
			await requestDealFiling(tx, activity_id, id, filingReviewEvidence);
		return links.filter((link) => !("deal_id" in link));
	}
	return links;
}

async function addLinks(
	tx: Transaction<DB>,
	{ activity_id, about }: ActivityLinksReceipt,
	stamp: Stamp,
) {
	const stored = await tx
		.selectFrom("activity")
		.leftJoin("email", "email.activity_id", "activity.id")
		.select(["activity.kind", "email.message_id"])
		.where("id", "=", activity_id)
		.executeTakeFirst();
	if (!stored) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (stored.kind === "email")
		await lockEmail(tx, stored.message_id ?? activity_id.toLowerCase());
	if (stamp.job !== undefined && stored.kind === "email") {
		if (stamp.job !== "mail_capture")
			throw new SaveRefusal(new Refusal(403, "unknown_job"));
		if (stamp.for_user === undefined)
			throw new SaveRefusal(new Refusal(422, "actor_not_provisioned"));
		const mailbox = await tx
			.selectFrom("email_mailbox")
			.select("user_id")
			.where("activity_id", "=", activity_id)
			.where("user_id", "=", ACTING_USER)
			.executeTakeFirst();
		if (!mailbox) throw new SaveRefusal(new Refusal(409, "email_not_stored"));
		const reviewed_deal_id = await reviewedDeal(tx, activity_id);
		if (
			reviewed_deal_id &&
			about.some(
				(link) =>
					"deal_id" in link && link.deal_id.toLowerCase() !== reviewed_deal_id,
			)
		)
			throw new SaveRefusal(
				new Refusal(409, "link_conflict", { reviewed_deal_id }),
			);
	}
	await requireRecords(tx, about);
	const studio = stamp.job === "mail_capture" && stored.kind === "email";
	const links = studio ? await studioLinks(tx, activity_id, about) : about;
	const filed = await linkActivity(
		tx,
		activity_id,
		links,
		studio ? "studio" : undefined,
	);
	const deals = new Set(
		filed.flatMap((link) => ("deal_id" in link ? [link.deal_id] : [])),
	);
	const review =
		studio &&
		about.some(
			(link) => "deal_id" in link && !deals.has(link.deal_id.toLowerCase()),
		);
	return {
		activity_id,
		...(review && { link: { outcome: "review" as const } }),
		about: filed,
	};
}

export const activityDoor = new Hono<
	NextSaveEnv & {
		Bindings: {
			EMAIL_FILING_JUDGMENT?: string;
			LIVE_CHANNEL?: LiveChannelBinding;
		};
	}
>()
	.post("/activities", async (c) => {
		const live = new DocNotices(c.env.LIVE_CHANNEL);
		const response = await answerNextSave(
			c,
			"record-activity",
			(body) => {
				const stamp = c.get("stamp");
				if (
					body.kind === "email" &&
					stamp.job === "mail_capture" &&
					stamp.for_user === undefined
				)
					return new Refusal(422, "actor_not_provisioned");
				return parseActivity(body, stamp);
			},
			live.watch(async (tx, activity) => {
				const stamp = c.get("stamp");
				try {
					const receipt = await recordActivity(
						tx,
						activity,
						stamp.job === "mail_capture",
						c.env.EMAIL_FILING_JUDGMENT === "true",
					);
					await queueDealNoteTriage(tx, receipt.activity_id, stamp);
					return receipt;
				} catch (error) {
					const { email, happened_at } = activity;
					if (!(error instanceof UnfiledEmail) || !email) throw error;
					const firstTimeSender =
						stamp.job === "mail_capture" &&
						!email.sent_capture &&
						typeof happened_at === "string" &&
						error.unmatched.includes(email.sender);
					if (
						!(await recordSentCapture(tx, email, null)) &&
						!(
							firstTimeSender &&
							(await recordFirstTimeSender(tx, email, happened_at))
						)
					)
						throw error;
					return {
						activity_id: null,
						existing: false,
						about: [],
						unmatched: error.unmatched,
						...(error.link && { link: error.link }),
						...(firstTimeSender && { first_time_sender: true }),
					} satisfies RecordActivityReceipt<null> & {
						link?: LinkResult;
						first_time_sender?: true;
					};
				}
			}),
			201,
		);
		if (response.ok) await live.publish();
		return response;
	})
	.post("/activities/:activity_id/about", (c) =>
		answerNextSave(
			c,
			"add-activity-about",
			(body) => parseLinks(c.req.param("activity_id"), body),
			(tx, args) => addLinks(tx, args, c.get("stamp")),
		),
	);
