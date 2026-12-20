import { type Expression, type RawBuilder, sql } from "kysely";
import { publishLiveNotices } from "../live/publish.ts";
import type { LiveChannelBinding } from "../live/session.ts";
import { changeNotices, type LiveChange } from "../live/topics.ts";
import { nextTransaction } from "../next-connection.ts";
import { otherPartnerEmail } from "../partner-email.ts";
import { admitPhonePush } from "../phone-push/outbox.ts";
import {
	type PushConfigBindings,
	phonePushConfig,
} from "../phone-push/web-push.ts";
import {
	type PortalMailSenderBindings,
	portalMailSender,
	portalSenderName,
} from "./mail.ts";

export type NoticeBindings = PushConfigBindings &
	PortalMailSenderBindings & {
		DATABASE_WRITER?: { connectionString: string };
		LIVE_CHANNEL?: LiveChannelBinding;
		PORTAL_MAIL?: Pick<SendEmail, "send">;
		CLIENT_PORTAL_ORIGIN?: string;
	};

/**
 * MS-4. Runs only after the client's transaction commits: tells the owning partners' tabs and
 * admits a phone push for each Home update it wrote. The push drain holds it through quiet hours
 * and shows the update's generic wording.
 */
export async function announcePortalActivity(
	env: NoticeBindings,
	activityId: string,
	now = new Date(),
) {
	const writer = env.DATABASE_WRITER?.connectionString;
	if (!writer) return;
	const push = await phonePushConfig(env).catch(() => null);
	const changes = await nextTransaction(writer, "save", async (tx) => {
		const { rows } = await sql<LiveChange & { action: string }>`
			select c.id, c.table_name, c.record, c.action,
				case when c.table_name = 'home_update' then c.new_value ->> 'user_id' end as user_id,
				false as is_meeting, false as is_reply_approval, null::float8 as reply_ready_at
			from change c
			where c.saved_in = (
				select saved_in from change
				where table_name = 'activity' and action = 'insert'
					and record = jsonb_build_object('id', ${activityId}::uuid)
			)
			order by c.id`.execute(tx);
		const updates = rows.filter(
			(row): row is typeof row & { user_id: string } =>
				row.table_name === "home_update" &&
				row.action === "insert" &&
				row.user_id !== null,
		);
		if (push && updates.length) {
			await sql`select set_config('engine.job', 'client_portal', true)`.execute(
				tx,
			);
			for (const { record, user_id } of updates) {
				const updateId = String(record.id);
				await admitPhonePush(
					tx,
					{ id: updateId, userId: user_id, targetRef: null, updateId },
					push.origin,
					push.keyVersion,
					now,
				);
			}
		}
		return rows;
	});
	await publishLiveNotices(
		env,
		changes.flatMap(changeNotices),
		undefined,
		push ? now.getTime() : undefined,
	);
}

type Recipient = {
	address: string;
	partner: string;
	reply_to: string | null;
	cc: string | null;
};

function mailer(env: NoticeBindings) {
	const writer = env.DATABASE_WRITER?.connectionString;
	const mail = env.PORTAL_MAIL;
	const origin = env.CLIENT_PORTAL_ORIGIN;
	if (!writer || !mail || !origin) throw new Error("Portal mail unavailable");
	return { writer, origin, mail, sender: portalMailSender(env) };
}

function send(
	{ mail, sender }: Pick<ReturnType<typeof mailer>, "mail" | "sender">,
	{ address, partner, reply_to, cc }: Recipient,
	subject: string,
	text: string,
) {
	return mail.send({
		from: { name: partner, email: sender },
		to: address,
		...(cc && { cc }),
		...(reply_to && { replyTo: reply_to }),
		subject,
		text,
	});
}

const ownerAddress = sql<string | null>`(
	select e.address from party_email e where e.party_id = d.owner_user_id
	order by e.is_primary desc, e.created_at, e.id limit 1
)`;

const partnerName = (partner: Expression<string>) => sql<string>`coalesce(
	(select nullif(btrim(p.name), '') from party p where p.id = ${partner}),
	(select nullif(btrim(p.name), '') from party p where p.id = d.owner_user_id),
	${portalSenderName}
)`;

/**
 * MS-6. One generic email per enrolled contact per partner message. The notice row is claimed
 * before sending, so a repeat call never mails the same contact twice.
 */
export async function sendMessageNotices(
	env: NoticeBindings,
	messageId: string,
) {
	const { writer, origin, ...outbound } = mailer(env);
	const recipients = await nextTransaction(writer, "save", async (tx) => {
		const { rows } = await sql<Recipient>`
			with recipient as (
				select e.party_id, p.address, ${ownerAddress} as reply_to,
					${partnerName(sql.ref("m.author_user_id"))} as partner,
					${otherPartnerEmail(sql.ref("m.author_user_id"))} as cc
				from portal_message m
				join deal d on d.id = m.deal_id
				join portal_enrollment e on e.deal_id = m.deal_id and e.revoked_at is null
				join portal_contact c on c.party_id = e.party_id and c.revoked_at is null
				join party_email p on p.id = c.email_id
				where m.id = ${messageId} and m.author_user_id is not null
			), claimed as (
				insert into portal_message_notice (message_id, party_id)
				select ${messageId}, party_id from recipient
				on conflict do nothing returning party_id
			)
			select r.address, r.partner, r.reply_to, r.cc from recipient r join claimed using (party_id)
			order by r.address`.execute(tx);
		return rows;
	});
	for (const recipient of recipients)
		await send(
			outbound,
			recipient,
			`New message from ${recipient.partner}`,
			`${recipient.partner} sent you a new message in your client portal.\n\n${origin}/m/${messageId}\n\nSign in with this email address to read it.`,
		);
}

type ClaimableRecipient = Recipient & { receipt: string };

/** Claims each recipient's save receipt first, so a repeated or concurrent call mails nobody twice. */
function claimRecipients(
	writer: string,
	verb: string,
	recipients: RawBuilder<ClaimableRecipient>,
) {
	return nextTransaction(writer, "save", async (tx) => {
		const { rows } = await sql<Recipient>`
			with recipient as (${recipients}), keyed as (
				select r.*, encode(sha256(convert_to(${verb}::text || ':' || r.receipt, 'UTF8')), 'hex') as hash
				from recipient r
			), claimed as (
				insert into save_receipt (idempotency_key, verb, request_hash, answer)
				select left(hash, 32)::uuid, ${verb}, hash, '{}'::jsonb from keyed
				on conflict do nothing returning idempotency_key
			)
			select k.address, k.partner, k.reply_to, k.cc from keyed k
			join claimed c on c.idempotency_key = left(k.hash, 32)::uuid
			order by k.address`.execute(tx);
		return rows;
	});
}

/** Each active contact enrolled on the deal and admitted by `scope`, once per subject. */
function enrolledContacts(
	deal: string,
	subject: string,
	sender: Expression<string>,
	scope: RawBuilder<unknown>,
) {
	return sql<ClaimableRecipient>`
		select p.address, ${ownerAddress} as reply_to, ${partnerName(sender)} as partner,
			${otherPartnerEmail(sender)} as cc, ${subject}::text || ':' || e.party_id::text as receipt
		from portal_enrollment e
		join deal d on d.id = e.deal_id
		join portal_contact c on c.party_id = e.party_id and c.revoked_at is null
		join party_email p on p.id = c.email_id
		${scope}
		where e.deal_id = ${deal} and e.revoked_at is null`;
}

type Update = {
	verb: string;
	path: "website" | "tours" | "documents";
	subject: (partner: string) => string;
	text: (partner: string) => string;
};

const updates = {
	website: {
		verb: "portal-website-notice",
		path: "website",
		subject: (partner) => `${partner} updated your property website`,
		text: (partner) =>
			`${partner} published an update to your property website in your client portal.`,
	},
	tour: {
		verb: "portal-tour-notice",
		path: "tours",
		subject: (partner) => `${partner} shared a tour plan`,
		text: (partner) =>
			`${partner} shared an updated tour plan in your client portal.`,
	},
	fileRequest: {
		verb: "portal-file-request-notice",
		path: "documents",
		subject: (partner) => `${partner} requested a document`,
		text: (partner) =>
			`${partner} asked you for a document in your client portal.`,
	},
	fileReupload: {
		verb: "portal-file-reupload-notice",
		path: "documents",
		subject: (partner) => `${partner} needs another copy of a document`,
		text: (partner) =>
			`${partner} reviewed a document you uploaded and asked for a new copy.`,
	},
} satisfies Record<string, Update>;

async function sendUpdate(
	env: NoticeBindings,
	deal: string,
	{ verb, path, subject, text }: Update,
	recipients: RawBuilder<ClaimableRecipient>,
) {
	const { writer, origin, ...outbound } = mailer(env);
	const claimed = await claimRecipients(writer, verb, recipients);
	const sent = await Promise.allSettled(
		claimed.map((recipient) =>
			send(
				outbound,
				recipient,
				subject(recipient.partner),
				`${text(recipient.partner)}\n\n${origin}/deals/${deal}/${path}\n\nSign in with this email address to see it.`,
			),
		),
	);
	if (sent.some(({ status }) => status === "rejected"))
		throw new Error("Portal notice unavailable");
}

/** WS-1. The partner who released a website revision tells every enrolled contact, once each. */
export function sendWebsitePublishedNotices(
	env: NoticeBindings,
	deal: string,
	release: string,
) {
	return sendUpdate(
		env,
		deal,
		updates.website,
		enrolledContacts(
			deal,
			release,
			sql.ref("r.released_by"),
			sql`join portal_release r on r.deal_id = e.deal_id and r.id = ${release}
				and r.kind = 'website_revision' and r.withdrawn_at is null`,
		),
	);
}

/** TR-3. The partner who released a tour revision tells every enrolled contact, once each per revision. */
export function sendTourPublishedNotices(
	env: NoticeBindings,
	deal: string,
	tourRevision: string,
) {
	return sendUpdate(
		env,
		deal,
		updates.tour,
		enrolledContacts(
			deal,
			tourRevision,
			sql.ref("r.released_by"),
			sql`join portal_release r on r.deal_id = e.deal_id and r.subject_id = ${tourRevision}
				and r.kind = 'tour_revision' and r.withdrawn_at is null`,
		),
	);
}

/** DC-1. The requesting partner asks the contact for a file, once per request. */
export function sendFileRequestNotice(
	env: NoticeBindings,
	deal: string,
	request: string,
) {
	return sendUpdate(
		env,
		deal,
		updates.fileRequest,
		enrolledContacts(
			deal,
			request,
			sql.ref("q.requested_by"),
			sql`join portal_document_request q on (q.deal_id, q.party_id) = (e.deal_id, e.party_id)
				and q.id = ${request}`,
		),
	);
}

/** DC-6. The reviewing partner asks the contact to upload a returned file again, once per upload. */
export function sendFileReuploadNotice(
	env: NoticeBindings,
	deal: string,
	upload: string,
	sender: string,
) {
	return sendUpdate(
		env,
		deal,
		updates.fileReupload,
		enrolledContacts(
			deal,
			upload,
			sql.val(sender),
			sql`join portal_document_request q on (q.deal_id, q.party_id) = (e.deal_id, e.party_id)
				join portal_upload u on u.request_id = q.id and u.id = ${upload} and u.state = 'needs_reupload'`,
		),
	);
}

export type PortalNotice = (env: NoticeBindings) => Promise<void>;
export type NoticedSave = { response: Response; notice?: PortalNotice };

/** Sends a notice after the save that earned it has committed, never failing that save. */
export function noticeAfterCommit(
	c: { env: NoticeBindings; executionCtx: Pick<ExecutionContext, "waitUntil"> },
	notice: PortalNotice | undefined,
) {
	if (!notice) return;
	c.executionCtx.waitUntil(
		notice(c.env).catch(() => {
			console.warn("Portal notice unavailable");
		}),
	);
}

/** SH-1. The optional invite after enrollment carries no credential, only the sign-in page. */
export async function sendPortalInvite(
	env: NoticeBindings,
	deal: string,
	party: string,
	sender: string,
) {
	const { writer, origin, ...outbound } = mailer(env);
	const [recipient] = await claimRecipients(
		writer,
		"portal-invite",
		sql<ClaimableRecipient>`
			select p.address, ${ownerAddress} as reply_to,
				${partnerName(sql.val(sender))} as partner,
				${otherPartnerEmail(sql.val(sender))} as cc, e.id::text as receipt
			from portal_enrollment e
			join deal d on d.id = e.deal_id
			join portal_contact c on c.party_id = e.party_id and c.revoked_at is null
			join party_email p on p.id = c.email_id
			where (e.deal_id, e.party_id) = (${deal}, ${party}) and e.revoked_at is null`,
	);
	if (!recipient) return;
	await send(
		outbound,
		recipient,
		`${recipient.partner} shared your client portal`,
		`${recipient.partner} invited you to your client portal.\n\n${origin}/sign-in\n\nSign in with this email address. We'll email you a one-time sign-in link.`,
	);
}
