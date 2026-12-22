import { type Expression, sql, type Transaction } from "kysely";
import { Refusal } from "../answer.ts";
import { isCalendarDate } from "../calendar-date.ts";
import { verifyEvidenceSpan } from "../deals/evidence-grounding.ts";
import type { DB } from "../next-database.d.ts";
import type { Stamp } from "../next-save.ts";
import { isOpenOrdinaryStep } from "../ordinary-step.ts";
import {
	type Check,
	type Fitted,
	fitting,
	isBoolean,
	isOneOf,
	isStoredText,
	orNull,
} from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import { storedSelfNote } from "./filing-evidence.ts";
import { lockEmail } from "./next-record.ts";

export type Range = { start: number; end: number };
type Span = Range & { quote: string };

const isOffset: Check<number> = (v): v is number =>
	Number.isSafeInteger(v) && Number(v) >= 0;
const isSpan = fitting({ start: isOffset, end: isOffset, quote: isStoredText });
const only =
	<T extends string>(...allowed: readonly T[]): Check<T> =>
	(v): v is T =>
		isOneOf(allowed, v);
const isNull: Check<null> = (v): v is null => v === null;

type MailResponse =
	| { event: "human"; intent: "interested" | "decline" | "other"; proof: Span }
	| {
			event: "automatic" | "bounce" | "complaint" | "opt_out";
			intent: null;
			proof: Span;
	  }
	| { event: "unknown" | "sent"; intent: null; proof: null };
const isResponse: Check<MailResponse> = (v): v is MailResponse =>
	fitting({
		event: only("human"),
		intent: only("interested", "decline", "other"),
		proof: isSpan,
	})(v) ||
	fitting({
		event: only("automatic", "bounce", "complaint", "opt_out"),
		intent: isNull,
		proof: isSpan,
	})(v) ||
	fitting({ event: only("unknown", "sent"), intent: isNull, proof: isNull })(v);

const DUTY = {
	act: only("request", "promise"),
	speaker: only("sender"),
	obligor: only("sender", "to"),
	beneficiary: only("sender", "to"),
	polarity: only("affirmed", "negated", "unclear"),
	condition: only("unconditional", "conditional", "reported", "unclear"),
	statement: isSpan,
	object: isSpan,
	date: orNull(isSpan),
	draft_intent: orNull(only("answer", "chase")),
};
const TYPED_MAIL = {
	revision: (v: unknown): v is string =>
		typeof v === "string" && /^[0-9a-f]{64}$/.test(v),
	truncated: isBoolean,
	response: isResponse,
	duty: fitting(DUTY),
};
export const isTypedMail = fitting(TYPED_MAIL);
export type TypedMail = Fitted<typeof TYPED_MAIL>;

// The model reads only this many code points of a body.
const MODEL_TEXT_LIMIT = 12_000;

/** One digest of everything a mailbox's typed mail request depends on. */
export const mailRevision = (
	activity: Expression<string>,
	user: Expression<string>,
) => sql<string>`(
	select encode(sha256(convert_to(jsonb_build_array(source_a.id, source_m.user_id, source_e.message_id,
		source_e.conversation_id, (extract(epoch from source_a.happened_at) * 1000000)::bigint, source_e.sender,
		coalesce((select jsonb_agg(jsonb_build_array(r.position, r.kind, r.address) order by r.position)
			from email_recipient r where r.activity_id = source_a.id), '[]'::jsonb),
		source_e.subject, source_e.body, source_e.authored, source_e.history)::text, 'UTF8')), 'hex')
	from activity source_a join email source_e on source_e.activity_id = source_a.id
	join email_mailbox source_m on source_m.activity_id = source_a.id and source_m.user_id = ${user}
	where source_a.id = ${activity})`;

const gapsMatch = (body: string, ranges: Range[], history: string) => {
	const gaps: string[] = [];
	let at = 0;
	for (const { start, end } of ranges) {
		gaps.push(body.slice(at, start));
		at = end;
	}
	gaps.push(body.slice(at));
	return (
		gaps
			.map((gap) => gap.trim())
			.filter(Boolean)
			.join("\n\n") === history
	);
};

function placeInOrder(body: string, pieces: string[]) {
	const earliest: Range[] = [];
	let at = 0;
	for (const piece of pieces) {
		const start = body.indexOf(piece, at);
		if (!piece || start < 0) return null;
		earliest.push({ start, end: start + piece.length });
		at = start + piece.length;
	}
	let limit = body.length;
	for (let i = pieces.length - 1; i >= 0; i--) {
		const piece = pieces[i] ?? "";
		const start = body.lastIndexOf(piece, limit - piece.length);
		if (start !== earliest[i]?.start) return null;
		limit = start;
	}
	return earliest;
}

/** The authored split's exact places in the stored body, or null when they cannot be proven. */
export function authoredRanges(
	body: string,
	authored: string | null,
	history: string | null,
): Range[] | null {
	if (authored === null || history === null) return null;
	const block = body.indexOf(authored);
	const ranges =
		authored === ""
			? []
			: block >= 0 && block === body.lastIndexOf(authored)
				? [{ start: block, end: block + authored.length }]
				: placeInOrder(body, authored.split("\n\n"));
	return ranges && gapsMatch(body, ranges, history) ? ranges : null;
}

const modelTextTruncated = (body: string) =>
	[...body].length > MODEL_TEXT_LIMIT;

const EVENTS = {
	inbound: { request: "inbound_request", promise: "inbound_promise" },
	sent: { request: "sent_request", promise: "sent_promise" },
} as const;
type MailEvent =
	(typeof EVENTS)[keyof typeof EVENTS][keyof (typeof EVENTS)["sent"]];
const FOLLOW_UPS: readonly MailEvent[] = ["inbound_promise", "sent_request"];

const chicagoDay = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Chicago",
});
const nextDay = (day: string) =>
	new Date(Date.parse(`${day}T00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** A stated date, or today or tomorrow on the message's Central calendar day. */
export function mailDue(date: Span | null, happenedAt: string) {
	const token = date?.quote.trim().toLowerCase();
	const sent = chicagoDay.format(new Date(happenedAt));
	if (token && /^\d{4}-\d{2}-\d{2}$/.test(token) && isCalendarDate(token))
		return { due_on: token, due_source: "stated" as const };
	if (token === "today") return { due_on: sent, due_source: null };
	if (token === "tomorrow") return { due_on: nextDay(sent), due_source: null };
	return { due_on: null, due_source: null };
}

type MailSource = {
	body: string;
	authored: string | null;
	history: string | null;
	happened_at: string;
	revision: string;
	self_note: boolean;
	sender: Actor;
	direct: Actor[];
};
// Whose address: only this partner's, shared with another party, or someone else's.
type Actor = "mine" | "shared" | "other";

const refuse = (status: 400 | 404 | 409, error: Refusal["error"]): never => {
	throw new SaveRefusal(
		new Refusal(status, error, status === 400 ? { fields: ["mail"] } : {}),
	);
};

const actor = (address: Expression<string>, user_id: string) =>
	sql<Actor>`case when not exists (select from party_email pe where pe.party_id = ${user_id}::uuid and pe.address = ${address}) then 'other'
		when exists (select from party_email pe where pe.party_id <> ${user_id}::uuid and pe.address = ${address}) then 'shared'
		else 'mine' end`;

/** Locks the email row in a mailbox the partner holds, then reads the source a typed request was made from. */
async function lockMailSource(
	tx: Transaction<DB>,
	activity_id: string,
	user_id: string,
) {
	const stored = await tx
		.selectFrom("email")
		.select("message_id")
		.where("activity_id", "=", activity_id)
		.executeTakeFirst();
	if (!stored) return refuse(404, "not_found");
	await lockEmail(tx, stored.message_id ?? activity_id.toLowerCase());
	const held = await sql`
		select from email e join email_mailbox m on m.activity_id = e.activity_id and m.user_id = ${user_id}::uuid
		where e.activity_id = ${activity_id}::uuid for share of e
	`.execute(tx);
	if (!held.rows.length) return refuse(404, "not_found");
	// Read in a new statement so a split committed while this waited is part of the revision.
	const {
		rows: [source],
	} = await sql<MailSource>`
		select e.body, e.authored, e.history, to_json(a.happened_at) #>> '{}' as happened_at,
			${mailRevision(sql.val(activity_id), sql.val(user_id))} as revision,
			${storedSelfNote(sql.ref("e.activity_id"), sql.val(user_id))} as self_note,
			${actor(sql.ref("e.sender"), user_id)} as sender,
			coalesce((select jsonb_agg(${actor(sql.ref("r.address"), user_id)} order by r.position)
				from email_recipient r where r.activity_id = e.activity_id and r.kind = 'to'), '[]') as direct
		from email e join activity a on a.id = e.activity_id
		where e.activity_id = ${activity_id}::uuid
	`.execute(tx);
	return source ?? refuse(404, "not_found");
}

const within = (outer: Range, inner: Range) =>
	outer.start <= inner.start && inner.end <= outer.end;

function occurrences(text: string, quote: string) {
	let count = 0;
	for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1))
		count++;
	return count;
}

// One exact span inside one authored block whose words occur nowhere else in the authored text.
function groundedOnce(body: string, ranges: Range[], span: Span) {
	if (verifyEvidenceSpan(body, span, span.quote).status !== "extracted")
		return false;
	const total = ranges.reduce(
		(sum, range) =>
			sum + occurrences(body.slice(range.start, range.end), span.quote),
		0,
	);
	return total === 1 && ranges.some((range) => within(range, span));
}

/** The mailbox's direction and the sole direct recipient decide who spoke and who owes. */
function direction({ self_note, sender, direct: [to, ...others] }: MailSource) {
	if (self_note) return "sent";
	if (!to || others.length) return null;
	if (sender === "mine" && to === "other") return "sent";
	if (sender === "other" && to === "mine") return "inbound";
	return null;
}

export type CheckedMail = {
	mail_event: MailEvent;
	due_on: string | null;
	due_source: "stated" | null;
};

/** Verifies a typed request against the locked source: the same revision, a grounded duty and its direction. */
export async function checkTypedMail(
	tx: Transaction<DB>,
	request: {
		activity_id: string;
		user_id: string;
		evidence: string;
		mail: TypedMail;
		kind: "next_step" | "reply_draft";
	},
): Promise<CheckedMail> {
	const { mail, evidence, kind } = request;
	const source = await lockMailSource(tx, request.activity_id, request.user_id);
	if (source.revision !== mail.revision) return refuse(409, "target_changed");
	const ranges = authoredRanges(source.body, source.authored, source.history);
	const way = direction(source);
	const { duty, response } = mail;
	const statementLength = [...duty.statement.quote].length;
	const event = way && EVENTS[way][duty.act];
	const proofHeld =
		way === "sent"
			? response.event === "sent"
			: response.event === "human" &&
				response.intent !== "decline" &&
				response.proof !== null;
	const expectedIntent =
		kind === "reply_draft"
			? "answer"
			: event && FOLLOW_UPS.includes(event)
				? "chase"
				: null;
	if (
		!ranges ||
		!event ||
		(source.self_note && event !== "sent_promise") ||
		!proofHeld ||
		mail.truncated !== modelTextTruncated(source.body) ||
		mail.truncated ||
		(kind === "reply_draft" && event !== "inbound_request") ||
		duty.draft_intent !== expectedIntent ||
		duty.polarity !== "affirmed" ||
		duty.condition !== "unconditional" ||
		(duty.act === "request") !== (duty.obligor === "to") ||
		duty.obligor === duty.beneficiary ||
		evidence !== duty.statement.quote ||
		statementLength < 10 ||
		statementLength > 2000 ||
		!groundedOnce(source.body, ranges, duty.statement) ||
		(response.proof && !groundedOnce(source.body, ranges, response.proof)) ||
		![duty.object, duty.date].every(
			(part) =>
				part === null ||
				(within(duty.statement, part) &&
					verifyEvidenceSpan(source.body, part, part.quote).status ===
						"extracted"),
		)
	)
		return refuse(400, "invalid_field_value");
	return { mail_event: event, ...mailDue(duty.date, source.happened_at) };
}

export type MailTarget = { kind: "deal" | "party"; id: string };

export const mailTaskLink = (activity: Expression<string>) => sql`
	select (array_agg(aa.deal_id))[1] as deal_id, (array_agg(aa.party_id))[1] as party_id
	from activity_about aa
	where aa.activity_id = ${activity} and (
		aa.deal_id is not null or (
			aa.party_id is not null and not exists (select from app_user u where u.id = aa.party_id)
			and not exists (select from activity_about d where d.activity_id = aa.activity_id and d.deal_id is not null)
			and not exists (select from proposal p where p.activity_id = aa.activity_id and p.status = 'pending'
				and p.kind in ('file_to_deal', 'possible_new_deal'))
		)
	) having count(*) = 1`;

/** The email's only deal, or with no deal and no filing pending, its only outside party; a step the partner already has there occupies it. */
export async function mailTargetEligible(
	tx: Transaction<DB>,
	request: {
		activity_id: string;
		user_id: string;
		target: MailTarget;
		mail_event: string;
		open_work: boolean;
	},
) {
	const { activity_id, user_id, target, open_work } = request;
	const inbound = request.mail_event.startsWith("inbound_");
	const { rows } = await sql<{ eligible: boolean }>`
		select (case when ${target.kind} = 'deal' then
			l.deal_id = ${target.id}::uuid and exists (select from deal d where d.id = l.deal_id and d.parked_at is null
				and (d.owner_user_id = ${user_id}::uuid or ${inbound})
				and coalesce((select phase from deal_phase_change where deal_id = d.id order by happened_at desc limit 1), '')
					not in ('closed', 'dead'))
		else l.party_id = ${target.id}::uuid end) and not (${open_work} and exists (select from next_step s
			where s.owner_party_id = ${user_id}::uuid and ${isOpenOrdinaryStep("s")}
				and case when ${target.kind} = 'deal' then s.deal_id else s.party_id end = ${target.id}::uuid)) as eligible
		from (${mailTaskLink(sql.val(activity_id))}) l
	`.execute(tx);
	return rows[0]?.eligible === true;
}

/** On acceptance the stored statement must still sit once in the current authored text of the same mailbox, said the same way about the same record. */
export async function mailStatementCurrent(
	tx: Transaction<DB>,
	request: {
		activity_id: string;
		user_id: string;
		evidence: string;
		mail_event: string;
		target: MailTarget;
	},
) {
	const source = await lockMailSource(
		tx,
		request.activity_id,
		request.user_id,
	).catch((error: unknown) => {
		if (error instanceof SaveRefusal) return null;
		throw error;
	});
	const ranges =
		source && authoredRanges(source.body, source.authored, source.history);
	const way = source && direction(source);
	if (
		!source ||
		!ranges ||
		!way ||
		!request.mail_event.startsWith(`${way}_`) ||
		(source.self_note &&
			(request.mail_event !== "sent_promise" ||
				modelTextTruncated(source.body)))
	)
		return false;
	return (
		ranges.reduce(
			(sum, { start, end }) =>
				sum + occurrences(source.body.slice(start, end), request.evidence),
			0,
		) === 1 && (await mailTargetEligible(tx, { ...request, open_work: false }))
	);
}

/** A typed mail request works only for the mail job on behalf of a provisioned partner. */
export async function mailPartner(tx: Transaction<DB>, stamp: Stamp) {
	if (stamp.job !== "mail_capture")
		throw new SaveRefusal(new Refusal(403, "unknown_job"));
	const partner = stamp.for_user
		? await tx
				.selectFrom("app_user")
				.select("id")
				.where("slug", "=", stamp.for_user)
				.where("is_account_partner", "=", true)
				.executeTakeFirst()
		: undefined;
	if (!partner)
		throw new SaveRefusal(new Refusal(422, "actor_not_provisioned"));
	return partner.id;
}

/** A replayed receipt answers only while the partner can still read the email. */
export async function mailStillReadable(
	tx: Transaction<DB>,
	stamp: Stamp,
	activity_id: string,
) {
	const user_id = await mailPartner(tx, stamp);
	const linked = await tx
		.selectFrom("email_mailbox")
		.select("activity_id")
		.where("activity_id", "=", activity_id)
		.where("user_id", "=", user_id)
		.executeTakeFirst();
	if (!linked) throw new SaveRefusal(new Refusal(404, "not_found"));
}
