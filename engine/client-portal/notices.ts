import { type Expression, type RawBuilder, sql } from "kysely";
import { publishLiveNotices } from "../live/publish.ts";
import type { LiveChannelBinding } from "../live/session.ts";
import {
	changeDealId,
	changeNotices,
	type LiveChange,
} from "../live/topics.ts";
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
import { settlePortalMail } from "./mail-delivery.ts";

export type NoticeBindings = PushConfigBindings &
	PortalMailSenderBindings & {
		DATABASE_WRITER?: { connectionString: string };
		LIVE_CHANNEL?: LiveChannelBinding;
		PORTAL_MAIL?: Pick<SendEmail, "send">;
		CLIENT_PORTAL_ORIGIN?: string;
	};

/**
 * MS-4. Runs only after the client's transaction commits: tells the recipients' tabs and
 * optionally admits a phone push for each Home update it wrote. The push drain holds it through
 * quiet hours and sends a notice kind for fixed lock-screen copy.
 */
export async function announcePortalActivity(
	env: NoticeBindings,
	activityId: string,
	{
		now = new Date(),
		phonePush = true,
	}: { now?: Date; phonePush?: boolean } = {},
) {
	const writer = env.DATABASE_WRITER?.connectionString;
	if (!writer) return;
	const push = phonePush ? await phonePushConfig(env).catch(() => null) : null;
	const changes = await nextTransaction(writer, "save", async (tx) => {
		const { rows } = await sql<LiveChange & { action: string }>`
			select c.id, c.table_name, c.record, c.action, ${changeDealId} as deal_id,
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

function message(
	sender: string,
	{ address, partner, reply_to, cc }: Recipient,
	subject: string,
	text: string,
) {
	return {
		from: { name: partner, email: sender },
		to: address,
		...(cc && { cc }),
		...(reply_to && { replyTo: reply_to }),
		subject,
		text,
	};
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

type NoticeTarget = {
	deal_id: string;
	party_id: string;
	email_address: string;
	subject_ref: string;
	sender_user_id: string;
	retry_of: string | null;
};

type Update = {
	path: (deal: string, subject: string) => string;
	legacyVerb?: string;
	subject: (partner: string) => string;
	text: (partner: string, link: string) => string;
};

const portalUpdate = (line: string, link: string) =>
	`${line}\n\n${link}\n\nSign in with this email address to see it.`;

const updates = {
	message: {
		path: (_deal, subject) => `/m/${subject}`,
		subject: (partner) => `New message from ${partner}`,
		text: (partner, link) =>
			`${partner} sent you a new message in your client portal.\n\n${link}\n\nSign in with this email address to read it.`,
	},
	invite: {
		path: () => "/sign-in",
		legacyVerb: "portal-invite",
		subject: (partner) => `${partner} shared your client portal`,
		text: (partner, link) =>
			`${partner} invited you to your client portal.\n\n${link}\n\nSign in with this email address. We'll email you a one-time sign-in link.`,
	},
	website: {
		path: (deal) => `/deals/${deal}/website`,
		legacyVerb: "portal-website-notice",
		subject: (partner) => `${partner} updated your property website`,
		text: (partner, link) =>
			portalUpdate(
				`${partner} published an update to your property website in your client portal.`,
				link,
			),
	},
	tour: {
		path: (deal) => `/deals/${deal}/tours`,
		legacyVerb: "portal-tour-notice",
		subject: (partner) => `${partner} shared a tour plan`,
		text: (partner, link) =>
			portalUpdate(
				`${partner} shared an updated tour plan in your client portal.`,
				link,
			),
	},
	file_request: {
		path: (deal) => `/deals/${deal}/documents`,
		legacyVerb: "portal-file-request-notice",
		subject: (partner) => `${partner} requested a document`,
		text: (partner, link) =>
			portalUpdate(
				`${partner} asked you for a document in your client portal.`,
				link,
			),
	},
	file_reupload: {
		path: (deal) => `/deals/${deal}/documents`,
		legacyVerb: "portal-file-reupload-notice",
		subject: (partner) => `${partner} needs another copy of a document`,
		text: (partner, link) =>
			portalUpdate(
				`${partner} reviewed a document you uploaded and asked for a new copy.`,
				link,
			),
	},
} satisfies Record<string, Update>;

type NoticeKind = keyof typeof updates;
type NoticeClaim =
	| { targets: RawBuilder<NoticeTarget>; kind: NoticeKind; legacy?: true }
	| {
			targets: RawBuilder<NoticeTarget & { kind: NoticeKind }>;
			kind?: never;
			legacy?: never;
	  };

async function sendClaimed(
	env: NoticeBindings,
	{ targets, kind, legacy }: NoticeClaim,
) {
	const { writer, origin, mail, sender } = mailer(env);
	const admitted = legacy
		? claimLegacyKey(kind)
		: sql`admitted as (select * from target)`;
	const mailKind = kind ? sql`${kind}::text` : sql.ref("admitted.kind");
	const claimed = await nextTransaction(writer, "save", async (tx) => {
		const { rows } = await sql<
			Recipient & {
				id: string;
				deal_id: string;
				subject_ref: string;
				kind: NoticeKind;
			}
		>`
			with target as (${targets}), ${admitted}, claimed as (
				insert into portal_mail_delivery (deal_id, party_id, email_address, kind, subject_ref, sender_user_id, retry_of)
				select deal_id, party_id, email_address, ${mailKind}, subject_ref, sender_user_id, retry_of from admitted
				order by party_id
				on conflict do nothing
				returning id, deal_id, email_address, subject_ref, sender_user_id, kind
			)
			select a.id, a.deal_id, a.subject_ref, a.kind, a.email_address as address, ${ownerAddress} as reply_to,
				${partnerName(sql.ref("a.sender_user_id"))} as partner,
				${otherPartnerEmail(sql.ref("a.sender_user_id"))} as cc
			from claimed a join deal d on d.id = a.deal_id
			order by a.email_address`.execute(tx);
		return rows;
	});
	if (claimed.length === 0) return [];
	const sends: ReturnType<typeof settlePortalMail>[] = [];
	for (const recipient of claimed) {
		const update: Update = updates[recipient.kind];
		const letter = message(
			sender,
			recipient,
			update.subject(recipient.partner),
			update.text(
				recipient.partner,
				`${origin}${update.path(recipient.deal_id, recipient.subject_ref)}`,
			),
		);
		let attempt: Promise<unknown>;
		try {
			attempt = mail.send(letter);
		} catch (error) {
			attempt = Promise.reject(error);
		}
		sends.push(settlePortalMail(writer, recipient.id, attempt));
	}
	return Promise.all(sends);
}

// Both Engine versions must claim the same key during rollout and rollback.
function claimLegacyKey(kind: NoticeKind) {
	const { legacyVerb }: Update = updates[kind];
	if (kind === "message")
		return sql<NoticeTarget>`
			legacy as (
				insert into portal_message_notice (message_id, party_id)
				select subject_ref, party_id from target order by party_id
				on conflict do nothing returning message_id, party_id
			), admitted as (
				select target.* from target join legacy on (legacy.message_id, legacy.party_id) = (target.subject_ref, target.party_id)
			)`;
	const receipt =
		kind === "invite"
			? sql`target.subject_ref::text`
			: sql`target.subject_ref::text || ':' || target.party_id::text`;
	return sql<NoticeTarget>`
		keyed as (
			select target.*, encode(sha256(convert_to(${legacyVerb}::text || ':' || ${receipt}, 'UTF8')), 'hex') as hash
			from target
		), legacy as (
			insert into save_receipt (idempotency_key, verb, request_hash, answer)
			select left(hash, 32)::uuid, ${legacyVerb}, hash, '{}'::jsonb from keyed order by party_id
			on conflict do nothing returning idempotency_key
		), admitted as (
			select keyed.* from keyed join legacy on legacy.idempotency_key = left(keyed.hash, 32)::uuid
		)`;
}

async function sendUpdate(
	env: NoticeBindings,
	kind: NoticeKind,
	targets: RawBuilder<NoticeTarget>,
) {
	const result = await sendClaimed(env, { targets, kind, legacy: true });
	if (result.some(({ status }) => status === "failed"))
		throw new Error("Portal notice unavailable");
}

const activeContacts = sql`
	from portal_enrollment e
	join portal_contact c on c.party_id = e.party_id and c.revoked_at is null
	join party_email p on p.id = c.email_id`;

function enrolledContacts(
	deal: string,
	subject: Expression<string>,
	sender: Expression<string>,
	scope: RawBuilder<unknown>,
	party?: string,
) {
	return sql<NoticeTarget>`
		select e.deal_id, e.party_id, p.address as email_address, ${subject}::uuid as subject_ref,
			${sender}::uuid as sender_user_id, null::uuid as retry_of
		${activeContacts}
		${scope}
		where e.deal_id = ${deal} and e.revoked_at is null
			${party ? sql`and e.party_id = ${party}` : sql``}`;
}

export function sendMessageNotices(env: NoticeBindings, messageId: string) {
	return sendUpdate(
		env,
		"message",
		sql<NoticeTarget>`
		select e.deal_id, e.party_id, p.address as email_address, m.id as subject_ref,
			m.author_user_id as sender_user_id, null::uuid as retry_of
		${activeContacts}
		join portal_message m on m.deal_id = e.deal_id
		where m.id = ${messageId} and m.author_user_id is not null and e.revoked_at is null`,
	);
}

export function sendWebsitePublishedNotices(
	env: NoticeBindings,
	deal: string,
	release: string,
) {
	return sendUpdate(
		env,
		"website",
		enrolledContacts(
			deal,
			sql.val(release),
			sql.ref("r.released_by"),
			sql`join portal_release r on r.deal_id = e.deal_id and r.id = ${release}
			and r.kind = 'website_revision' and r.withdrawn_at is null`,
		),
	);
}

export function sendTourPublishedNotices(
	env: NoticeBindings,
	deal: string,
	tourRevision: string,
) {
	return sendUpdate(
		env,
		"tour",
		enrolledContacts(
			deal,
			sql.val(tourRevision),
			sql.ref("r.released_by"),
			sql`join portal_release r on r.deal_id = e.deal_id and r.subject_id = ${tourRevision}
			and r.kind = 'tour_revision' and r.withdrawn_at is null`,
		),
	);
}

export function sendFileRequestNotice(
	env: NoticeBindings,
	deal: string,
	request: string,
) {
	return sendUpdate(
		env,
		"file_request",
		enrolledContacts(
			deal,
			sql.val(request),
			sql.ref("q.requested_by"),
			sql`join portal_document_request q on (q.deal_id, q.party_id) = (e.deal_id, e.party_id)
			and q.id = ${request}`,
		),
	);
}

export function sendFileReuploadNotice(
	env: NoticeBindings,
	deal: string,
	upload: string,
	sender: string,
) {
	return sendUpdate(
		env,
		"file_reupload",
		enrolledContacts(
			deal,
			sql.val(upload),
			sql.val(sender),
			sql`join portal_upload u on (u.deal_id, u.uploaded_by) = (e.deal_id, e.party_id)
			and u.id = ${upload} and u.state = 'needs_reupload'`,
		),
	);
}

export function sendPortalInvite(
	env: NoticeBindings,
	deal: string,
	party: string,
	sender: string,
) {
	return sendUpdate(
		env,
		"invite",
		enrolledContacts(deal, sql.ref("e.id"), sql.val(sender), sql``, party),
	);
}

export async function resendPortalInvite(
	env: NoticeBindings,
	deal: string,
	party: string,
	sender: string,
) {
	const [delivery] = await sendClaimed(env, {
		kind: "invite",
		targets: enrolledContacts(
			deal,
			sql`gen_random_uuid()`,
			sql.val(sender),
			sql``,
			party,
		),
	});
	return delivery;
}

export const retryableNotice = sql`
	delivery.status = 'failed'
	and not exists (select from portal_mail_delivery retry where retry.retry_of = delivery.id)
	and case delivery.kind
		when 'message' then exists (select from portal_message m
			where (m.id, m.deal_id) = (delivery.subject_ref, delivery.deal_id) and m.author_user_id is not null)
		when 'website' then exists (select from portal_release r
			where (r.id, r.deal_id) = (delivery.subject_ref, delivery.deal_id)
				and r.kind = 'website_revision' and r.withdrawn_at is null)
		when 'tour' then exists (select from portal_release r
			where (r.subject_id, r.deal_id) = (delivery.subject_ref, delivery.deal_id)
				and r.kind = 'tour_revision' and r.withdrawn_at is null)
		when 'file_request' then exists (select from portal_document_request q
			where (q.id, q.deal_id, q.party_id) = (delivery.subject_ref, delivery.deal_id, delivery.party_id)
				and q.state = 'requested')
		when 'file_reupload' then exists (select from portal_upload u join portal_document_request q on q.id = u.request_id
			where (u.id, u.deal_id, u.uploaded_by) = (delivery.subject_ref, delivery.deal_id, delivery.party_id)
				and u.state = 'needs_reupload' and q.state = 'requested')
		else false
	end`;

export async function retryPortalNotice(
	env: NoticeBindings,
	deal: string,
	party: string,
	id: string,
) {
	const [delivery] = await sendClaimed(env, {
		targets: sql<NoticeTarget & { kind: NoticeKind }>`
		select e.deal_id, e.party_id, p.address as email_address, delivery.subject_ref,
			delivery.sender_user_id, delivery.id as retry_of, delivery.kind
		${activeContacts}
		join portal_mail_delivery delivery on (delivery.deal_id, delivery.party_id) = (e.deal_id, e.party_id)
		where (e.deal_id, e.party_id, delivery.id) = (${deal}, ${party}, ${id}) and e.revoked_at is null
			and ${retryableNotice}`,
	});
	return delivery;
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
