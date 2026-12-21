import { sql, type Transaction } from "kysely";
import {
	type PortalNoticeKind,
	portalNoticeBody,
} from "../../shared/client-portal-notices.ts";
import {
	attentionQuietAt,
	currentDocPushSource,
	lockAttentionPreferences,
	stageDocPushEvents,
} from "../attention-sweeps.ts";
import { nextTransaction, setNextReadViewer } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { scheduledPushSource, scheduledPushStillCurrent } from "./scheduled.ts";

type PushEvent = {
	id: string;
	userId: string;
	targetRef: string | null;
	updateId?: string;
};
type PushTarget = { origin: string; keyVersion: string };
type Due = number | null;
export type SchedulePush = (when: number) => Promise<void>;
export type PhoneDelivery = {
	id: string;
	device_id: string;
	user_id: string;
	generation: number;
	attempts: number;
	endpoint: string;
	p256dh: string;
	auth: string;
	target_ref: string | null;
	portal_notice?: PortalNoticeKind | null;
	marketing_inquiry?: boolean;
};
export type PushOutcome =
	| { kind: "accepted" | "failed" | "gone" | "unknown" }
	| { kind: "retry"; afterMs: number };

export function admitPhonePush(
	tx: Transaction<DB>,
	event: PushEvent,
	origin: string,
	keyVersion: string,
	now: Date,
) {
	return sql`
		with admitted as (
			insert into partner_push_event (id, user_id, target_ref, update_id)
			values (${event.id}::uuid, ${event.userId}::uuid, ${event.targetRef}, ${event.updateId ?? null}::uuid)
			on conflict do nothing returning id, user_id
		)
		insert into partner_push_delivery (event_id, user_id, device_id, generation, next_due_at)
		select e.id, e.user_id, d.id, d.generation, ${now.toISOString()}::timestamptz
		from admitted e join partner_push_device d using (user_id)
		join partner_push_session s using (session_id, user_id, origin)
		join user_preference p using (user_id)
		where d.state = 'active' and d.origin = ${origin} and d.key_version = ${keyVersion}
			and s.expires_at > ${now.toISOString()}::timestamptz and p.push_to_device
		on conflict do nothing
	`.execute(tx);
}

export async function commitWithPhonePushWake<T>(
	save: () => Promise<T>,
	ctx: { waitUntil(work: Promise<unknown>): void },
	wake: () => Promise<void>,
) {
	const answer = await save();
	ctx.waitUntil(Promise.resolve().then(wake));
	return answer;
}

export async function admitDocPhonePush(
	tx: Transaction<DB>,
	userId: string,
	target: PushTarget,
	now: Date,
	groupQuiet = false,
): Promise<Due> {
	await setNextReadViewer(tx, userId);
	await lockAttentionPreferences(tx, userId);
	if (groupQuiet) await stageDocPushEvents(tx, userId, now, { locked: true });
	const at = now.toISOString();
	const { rows } = await sql<{
		id: string;
		event_key: string;
		eligible: boolean;
	}>`
		with ready as (
			select e.user_id, e.event_key, u.id,
				u.read_at is null and ${currentDocPushSource(tx, at)} as eligible
			from doc_skill_push_event e join home_update u using (user_id, event_key)
			where e.user_id = ${userId}::uuid and e.reserved_at is null
				and (not ${groupQuiet} or (e.sweep_exempt and e.sweep_window_at is null))
				and greatest(u.created_at, e.sweep_deliver_after) <= ${at}::timestamptz
			order by u.created_at, e.event_key limit 100
			for update of e skip locked
		), reserved as (
			update doc_skill_push_event e set reserved_at = ${at}::timestamptz
			from ready r where (e.user_id, e.event_key) = (r.user_id, r.event_key)
			returning r.id, r.event_key, r.eligible
		)
		select * from reserved
	`.execute(tx);
	for (const { id, event_key, eligible } of rows) {
		if (!eligible) continue;
		const targetRef = `al1_${Buffer.from(`ds:${event_key}`).toString("base64url")}`;
		await admitPhonePush(
			tx,
			{ id: event_key, userId, targetRef, updateId: id },
			target.origin,
			target.keyVersion,
			now,
		);
	}
	const {
		rows: [remaining],
	} = await sql<{ due: number | null }>`
		select (extract(epoch from min(greatest(u.created_at, e.sweep_deliver_after))) * 1000)::float8 as due
		from doc_skill_push_event e join home_update u using (user_id, event_key)
		where e.user_id = ${userId}::uuid and e.reserved_at is null
			and (not ${groupQuiet} or (e.sweep_exempt and e.sweep_window_at is null))
	`.execute(tx);
	return remaining?.due ?? null;
}

const CLAIM_MS = 60_000;

function deliveryEligibility(target: PushTarget, at: string) {
	return sql`d.state = 'active' and d.generation = q.generation
		and d.origin = ${target.origin} and d.key_version = ${target.keyVersion}
		and p.push_to_device and s.expires_at > ${at}::timestamptz`;
}

async function claim(tx: Transaction<DB>, target: PushTarget, now: Date) {
	const at = now.toISOString();
	const local = sql`(${at}::timestamptz at time zone p.time_zone)`;
	const {
		rows: [job],
	} = await sql<PhoneDelivery & { state: string }>`
		with due as (
			select q.event_id, q.device_id, q.state, q.attempts,
				d.endpoint, d.p256dh, d.auth, e.target_ref,
				case
					when u.checklist_item_ref like 'client-portal:message:%' or u.what = ${portalNoticeBody.message} then 'message'
					when u.checklist_item_ref like 'client-portal:upload:%' or u.what = ${portalNoticeBody.upload} then 'upload'
				end as portal_notice,
				-- An inquiry alert reuses the inquiry's ID as its event ID.
				exists (select from marketing_inquiry m where m.id = e.id and e.update_id is null) as marketing_inquiry,
				case when q.state = 'sending' then 'unknown'
					when not coalesce(${deliveryEligibility(target, at)}, false) then 'skipped'
					when ${attentionQuietAt(sql`local.stamp::time`)} then 'pending'
					else 'sending' end as next_state,
				(local.stamp::date + (local.stamp::time >= p.quiet_until)::int + p.quiet_until)
					at time zone p.time_zone as quiet_end
			from partner_push_delivery q
			join partner_push_device d on d.id = q.device_id
			join partner_push_event e on (e.id,e.user_id) = (q.event_id,q.user_id)
			left join home_update u on (u.id,u.user_id) = (e.update_id,e.user_id)
			left join partner_push_session s on s.session_id = d.session_id
			left join user_preference p on p.user_id = q.user_id
			cross join lateral (select ${local} as stamp) local
			where q.next_due_at <= ${at}::timestamptz
			order by q.next_due_at, q.event_id, q.device_id
			limit 1 for update of q skip locked
		)
		update partner_push_delivery q set
			state = due.next_state,
			attempts = q.attempts + (due.next_state = 'sending')::int,
			next_due_at = case due.next_state
				when 'sending' then ${new Date(now.getTime() + CLAIM_MS).toISOString()}::timestamptz
				when 'pending' then greatest(due.quiet_end, ${at}::timestamptz + interval '1 minute')
			end
		from due where (q.event_id,q.device_id) = (due.event_id,due.device_id)
		returning q.event_id as id, q.device_id, q.user_id, q.generation, q.attempts, q.state,
			due.endpoint, due.p256dh, due.auth, due.target_ref, due.portal_notice, due.marketing_inquiry
	`.execute(tx);
	return job;
}

async function stillCurrent(
	tx: Transaction<DB>,
	job: PhoneDelivery,
	target: PushTarget,
	now: Date,
) {
	const at = now.toISOString();
	await setNextReadViewer(tx, job.user_id);
	const { rows } = await sql`
		select 1 from partner_push_delivery q
		join partner_push_device d on d.id = q.device_id
		join partner_push_session s on s.session_id = d.session_id
		join user_preference p on p.user_id = q.user_id
		join partner_push_event e on (e.id,e.user_id) = (q.event_id,q.user_id)
		left join home_update u on (u.id,u.user_id) = (e.update_id,e.user_id)
		where (q.event_id, q.device_id) = (${job.id}::uuid,${job.device_id}::uuid)
			and q.state = 'sending' and q.attempts = ${job.attempts}
			and ${deliveryEligibility(target, at)}
			and (e.update_id is null or (u.id is not null and u.read_at is null
				and (u.event_key is null or ${currentDocPushSource(tx, at)})))
	`.execute(tx);
	return rows.length > 0 && scheduledPushStillCurrent(tx, job, at);
}

async function settle(
	tx: Transaction<DB>,
	job: PhoneDelivery,
	outcome: PushOutcome | { kind: "skipped" },
	now: Date,
) {
	const retry = outcome.kind === "retry" && job.attempts < 5;
	const delay =
		outcome.kind === "retry"
			? Math.min(
					86_400_000,
					Math.max(outcome.afterMs, 30_000 * 2 ** (job.attempts - 1)),
				)
			: 0;
	const state = retry
		? "pending"
		: outcome.kind === "retry"
			? "failed"
			: outcome.kind;
	const due = retry ? new Date(now.getTime() + delay).toISOString() : null;
	await sql`
		with settled as (
			update partner_push_delivery set state = ${state}, next_due_at = ${due}::timestamptz
			where event_id = ${job.id}::uuid and device_id = ${job.device_id}::uuid
				and state = 'sending' and attempts = ${job.attempts}
			returning device_id, generation
		)
		update partner_push_device d set state = 'expired',
			endpoint = null, p256dh = null, auth = null, key_version = null
		from settled s where ${state} = 'gone' and d.state = 'active'
			and (d.id, d.generation) = (s.device_id, s.generation)
	`.execute(tx);
}

export async function drainPhonePush(
	options: PushTarget & {
		writer: string;
		now?: Date;
		send(job: PhoneDelivery): Promise<PushOutcome>;
		armEarlier?: SchedulePush;
	},
): Promise<Due> {
	const { writer, send, armEarlier } = options;
	const clock = () => options.now ?? new Date();
	for (let i = 0; i < 25; i++) {
		const now = clock();
		const job = await nextTransaction(writer, "save", (tx) =>
			claim(tx, options, now),
		);
		if (!job) break;
		if (job.state !== "sending") continue;
		await armEarlier?.(now.getTime() + CLAIM_MS);
		const allowed = await nextTransaction(writer, "save", (tx) =>
			stillCurrent(tx, job, options, clock()),
		);
		// A network error may follow provider acceptance, so only a definite refusal is retried.
		const outcome = allowed
			? await send({
					...job,
					target_ref: scheduledPushSource(job.target_ref)
						? null
						: job.target_ref,
				}).catch(() => ({ kind: "unknown" as const }))
			: { kind: "skipped" as const };
		await nextTransaction(writer, "save", (tx) =>
			settle(tx, job, outcome, clock()),
		);
	}
	return nextTransaction(writer, "save", async (tx) => {
		const {
			rows: [pending],
		} = await sql<{ due: number | null }>`
			select (extract(epoch from min(next_due_at)) * 1000)::float8 as due from partner_push_delivery
		`.execute(tx);
		return pending?.due ?? null;
	});
}
