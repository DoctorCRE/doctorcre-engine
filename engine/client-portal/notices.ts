import { type Expression, sql } from "kysely";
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

/** SH-1. The optional invite after enrollment carries no credential, only the sign-in page. */
export async function sendPortalInvite(
	env: NoticeBindings,
	deal: string,
	party: string,
	sender: string,
) {
	const { writer, origin, ...outbound } = mailer(env);
	const recipient = await nextTransaction(writer, "save", async (tx) => {
		const { rows } = await sql<Recipient>`
			with recipient as (
				select p.address, ${ownerAddress} as reply_to,
					${partnerName(sql.val(sender))} as partner,
					${otherPartnerEmail(sql.val(sender))} as cc,
					encode(sha256(convert_to('portal-invite:' || e.id::text, 'UTF8')), 'hex') as invite_hash
				from portal_enrollment e
				join deal d on d.id = e.deal_id
				join portal_contact c on c.party_id = e.party_id and c.revoked_at is null
				join party_email p on p.id = c.email_id
				where (e.deal_id, e.party_id) = (${deal}, ${party}) and e.revoked_at is null
			), claimed as (
				insert into save_receipt (idempotency_key, verb, request_hash, answer)
				select left(invite_hash, 32)::uuid, 'portal-invite', invite_hash, '{}'::jsonb from recipient
				on conflict do nothing returning idempotency_key
			)
			select r.address, r.partner, r.reply_to, r.cc from recipient r
			join claimed c on c.idempotency_key = left(r.invite_hash, 32)::uuid`.execute(
			tx,
		);
		return rows[0];
	});
	if (!recipient) return;
	await send(
		outbound,
		recipient,
		`${recipient.partner} shared your client portal`,
		`${recipient.partner} invited you to your client portal.\n\n${origin}/sign-in\n\nSign in with this email address. We'll email you a one-time sign-in link.`,
	);
}
