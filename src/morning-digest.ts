import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { Refusal, refuse } from "./answer.ts";
import {
	type AttentionInterruptPush,
	dispatchAttentionInterrupts,
} from "./attention-interrupts.ts";
import {
	type AttentionSweepPush,
	lockAttentionDelivery,
	reserveDueAttentionSweep,
} from "./attention-sweeps.ts";
import { warningKindLabel } from "./deals/date-warnings.ts";
import { openDealExists } from "./deals/next-read.ts";
import { failureKind } from "./failure.ts";
import { readHomeInbox } from "./home-inbox.ts";
import { readHomeToday } from "./home-today.ts";
import { nextTransaction, setNextReadViewer } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import { stampNextSave } from "./next-save.ts";
import { fit, isUuid } from "./request-shape.ts";

export const DEFAULT_MORNING_DIGEST_DELIVERY_TIME = "07:30";
export const MORNING_DIGEST_CUTOFF_TIME = "12:00";

export function morningDigestDedupeKey(userId: string, summaryOn: string) {
	return `morning-digest:${userId}:${summaryOn}`;
}

export type MorningDigestWarningFact = {
	kind: string | null;
	deal_name: string;
	offset_days: number;
};

export function formatContractWarningLine(
	warnings: readonly MorningDigestWarningFact[],
): string | null {
	if (warnings.length === 0) return null;
	const [only] = warnings;
	if (warnings.length === 1 && only) {
		return `${warningKindLabel(only.kind)} for ${only.deal_name} is ${only.offset_days} ${only.offset_days === 1 ? "day" : "days"} away`;
	}
	return `${warnings.length} contract date warnings due today`;
}

type MorningDigestCounts = {
	meetings_today: number;
	late_steps: number;
	due_today_steps: number;
	waiting_replies: number;
	contract_warnings_due_today: number;
};

export type MorningDigestPushPayload = {
	dedupe_key: string;
	delivery_id: string;
	user_id: string;
	summary_on: string;
	scheduled_for: string;
	title: string;
	body: string;
	open_url: "/";
	counts: MorningDigestCounts;
	contract_warning_line: string | null;
	attention_sweep?: { scheduled_at: string; item_count: number };
};

type PushSendOutcome =
	| { status: "delivered"; receipt_id?: string }
	| { status: "pre_dispatch_refusal"; reason: string }
	| { status: "uncertain"; reason: string };

type PushReconcileOutcome =
	| { status: "delivered"; receipt_id?: string }
	| { status: "not_sent" }
	| { status: "unknown" };

export type MorningDigestPushSender = {
	deliver(
		payload: MorningDigestPushPayload,
	): Promise<PushSendOutcome | undefined>;
	reconcile?(dedupeKey: string): Promise<PushReconcileOutcome>;
};

export type MorningDigestBindings = {
	DATABASE?: { connectionString: string };
	DATABASE_WRITER?: { connectionString: string };
	MORNING_DIGEST_PUSH?: MorningDigestPushSender;
	ATTENTION_SWEEP_PUSH?: {
		deliver(payload: AttentionSweepPush): Promise<void>;
		deliverInterrupt?(payload: AttentionInterruptPush): Promise<void>;
		deliverSummary?: MorningDigestPushSender["deliver"];
	};
};

export type MorningDigestSweep = {
	created: number;
	existing: number;
};

export type MorningDigestPushSummary = {
	delivered: number;
	held_quiet: number;
	skipped_opted_out: number;
	skipped_expired: number;
	cancelled: number;
	held_uncertain: number;
	retry_ready: number;
	reconciled_delivered: number;
};

function plural(count: number, singular: string, pluralWord = `${singular}s`) {
	return `${count} ${count === 1 ? singular : pluralWord}`;
}

function formatDigestBody(
	counts: MorningDigestCounts,
	contractWarningLine: string | null,
) {
	const parts = [
		`${plural(counts.meetings_today, "meeting")} today`,
		plural(counts.late_steps, "late step"),
	];
	if (counts.due_today_steps > 0) {
		parts.push(`${plural(counts.due_today_steps, "step")} due today`);
	}
	if (counts.waiting_replies > 0) {
		parts.push(
			plural(counts.waiting_replies, "waiting reply", "waiting replies"),
		);
	}
	const summaryLine = `${parts.join(", ")}.`;
	return contractWarningLine
		? `${summaryLine}\n${contractWarningLine}`
		: summaryLine;
}

async function hasMorningDigestStorage(db: Transaction<DB>) {
	const {
		rows: [storage],
	} = await sql<{ installed: boolean }>`
		select to_regclass('next.morning_digest_delivery') is not null as installed
	`.execute(db);
	return Boolean(storage?.installed);
}

function digestJobTransaction<T>(
	writer: string,
	work: (tx: Transaction<DB>) => Promise<T>,
) {
	return nextTransaction(writer, "save", async (tx) => {
		await stampNextSave(tx, { job: "morning_digest" });
		return work(tx);
	});
}

type CandidateDigest = {
	user_id: string;
	summary_on: string;
	scheduled_for: string;
};

async function sweepMorningDigests(
	tx: Transaction<DB>,
	now = new Date(),
): Promise<MorningDigestSweep> {
	if (!(await hasMorningDigestStorage(tx))) return { created: 0, existing: 0 };
	const nowIso = now.toISOString();
	const { rows: candidates } = await sql<CandidateDigest>`
		with clock as (
			select (${nowIso}::timestamptz at time zone 'America/Chicago')::date as today
		), eligible as (
			select u.id as user_id, clock.today as summary_on,
				(clock.today + pref.delivery_time) at time zone 'America/Chicago' as scheduled_for,
				pref.effective_from
			from app_user u
			cross join clock
			join morning_digest_preference pref on pref.user_id = u.id
			where u.is_account_partner
				and pref.enabled
		)
		select e.user_id, e.summary_on::text, e.scheduled_for::text
		from eligible e
		where e.effective_from is null or e.scheduled_for >= e.effective_from
		order by e.user_id
	`.execute(tx);

	if (candidates.length === 0) return { created: 0, existing: 0 };

	const inserted = await sql<{ id: string }>`
		insert into morning_digest_delivery (
			user_id, summary_on, scheduled_for, dedupe_key
		)
		select user_id, summary_on, scheduled_for, dedupe_key
		from unnest(
			${candidates.map((row) => row.user_id)}::uuid[],
			${candidates.map((row) => row.summary_on)}::date[],
			${candidates.map((row) => row.scheduled_for)}::timestamptz[],
			${candidates.map((row) => morningDigestDedupeKey(row.user_id, row.summary_on))}::text[]
		) as rows(user_id, summary_on, scheduled_for, dedupe_key)
		on conflict (user_id, summary_on) do nothing
		returning id
	`.execute(tx);

	return {
		created: inserted.rows.length,
		existing: candidates.length - inserted.rows.length,
	};
}

async function readTodayContractWarnings(
	db: Transaction<DB>,
	userId: string,
	summaryOn: string,
): Promise<MorningDigestWarningFact[]> {
	const {
		rows: [storage],
	} = await sql<{ installed: boolean }>`
		select to_regclass('next.contract_date_warning') is not null as installed
	`.execute(db);
	if (!storage?.installed) return [];

	const { rows } = await sql<MorningDigestWarningFact>`
		select cd.kind, d.name as deal_name, w.offset_days::int as offset_days
		from contract_date_warning w
		join critical_date cd on cd.id = w.critical_date_id
		join deal d on d.id = cd.deal_id
		join app_user owner on owner.id = d.owner_user_id
		where w.owner_id = ${userId}::uuid
			and w.warning_on = ${summaryOn}::date
			and cd.status = 'open'
			and cd.due_on = w.applicable_due_on
			and d.owner_user_id = w.owner_id
			and owner.is_account_partner
			and ${openDealExists(db, sql.ref("d.id"), { activeOnly: true })}
			and not exists (
				select from home_update u
				where u.user_id = w.owner_id
					and u.deal_id = w.deal_id
					and u.checklist_item_ref = 'contract-date-warning:' || w.critical_date_id::text || ':' || w.offset_days::text
					and u.due_on = w.applicable_due_on
					and (
						u.read_at is not null
						or exists (
							select from home_mark m
							where (m.user_id, m.item_kind, m.item_id) = (u.user_id, 'home_update', u.id)
								and m.disposition = 'dropped'
						)
					)
			)
		order by cd.due_on, w.offset_days, d.name, w.id
	`.execute(db);
	return rows;
}

// Read each partner's same-day summary through the authorized engine_reader views.
async function readAuthorizedDigestFacts(
	reader: string,
	userId: string,
	userSlug: string,
	summaryOn: string,
	nowIso: string,
): Promise<{
	counts: MorningDigestCounts;
	contractWarningLine: string | null;
}> {
	return nextTransaction(reader, "read", async (tx) => {
		await setNextReadViewer(tx, userId);
		const todayView = await readHomeToday(tx, userId, userSlug, nowIso);
		if (todayView instanceof Refusal) {
			throw new Error("Morning summary recipient is not an authorized partner");
		}
		const homeInbox = await readHomeInbox(tx, userId, "home-inbox.v6", nowIso);
		const waitingReplies =
			"inbox" in homeInbox && homeInbox.inbox
				? homeInbox.inbox.items.filter((item) => "reply_draft_id" in item)
						.length
				: 0;
		const warnings = await readTodayContractWarnings(tx, userId, summaryOn);
		const counts: MorningDigestCounts = {
			meetings_today: todayView.meetings.items.length,
			late_steps: todayView.reminders.late.length,
			due_today_steps: todayView.reminders.upcoming.length,
			waiting_replies: waitingReplies,
			contract_warnings_due_today: warnings.length,
		};
		return {
			counts,
			contractWarningLine: formatContractWarningLine(warnings),
		};
	});
}

type ClaimedDigest =
	| { action: "none" }
	| { action: "skipped_expired" | "cancelled" | "skipped_opted_out" }
	| { action: "held_quiet"; id: string }
	| { action: "combined"; payload: MorningDigestPushPayload }
	| {
			action: "deliver";
			id: string;
			reservedAt: string;
			attemptCount: number;
			payload: MorningDigestPushPayload;
	  };

type DigestCandidateRow = {
	id: string;
	user_id: string;
	user_slug: string;
	summary_on: string;
	scheduled_for: string;
	dedupe_key: string;
	push_payload: MorningDigestPushPayload | null;
	missed_day: boolean;
	past_noon_cutoff: boolean;
	still_partner: boolean;
	passed_effective_from: boolean;
	opted_in: boolean;
	in_quiet_hours: boolean;
};

async function claimNextMorningDigestPush(
	tx: Transaction<DB>,
	reader: string,
	now: Date,
	heldQuietIds: string[],
	aggregateAvailable: boolean,
): Promise<ClaimedDigest> {
	await lockAttentionDelivery(tx);
	const nowIso = now.toISOString();
	const {
		rows: [row],
	} = await sql<DigestCandidateRow>`
		with clock as (
			select ${nowIso}::timestamptz as now_at,
				(${nowIso}::timestamptz at time zone 'America/Chicago')::date as today
		), next_row as (
			select d.*, schedule.effective_scheduled_for,
				(d.summary_on + time '12:00') at time zone 'America/Chicago' as cutoff_at
			from morning_digest_delivery d
			cross join clock
			left join morning_digest_preference pref on pref.user_id = d.user_id
			cross join lateral (
				select case
					when d.push_state = 'pending' then
						(d.summary_on + coalesce(pref.delivery_time, time '07:30'))
							at time zone 'America/Chicago'
					else d.scheduled_for
				end as effective_scheduled_for
			) schedule
			where d.push_state in ('pending', 'retry_ready')
				and (
					d.summary_on < clock.today
					or clock.now_at >= (d.summary_on + time '12:00') at time zone 'America/Chicago'
					or schedule.effective_scheduled_for <= clock.now_at
				)
				and not (d.id = any(${heldQuietIds}::uuid[]))
			order by d.summary_on, schedule.effective_scheduled_for, d.id
			limit 1
			for update of d skip locked
		)
		select d.id, d.user_id, u.slug as user_slug, d.summary_on::text,
			d.effective_scheduled_for::text as scheduled_for, d.dedupe_key, d.push_payload,
			(d.summary_on < clock.today) as missed_day,
			(clock.now_at >= d.cutoff_at) as past_noon_cutoff,
			u.is_account_partner as still_partner,
			(
				d.push_state = 'pending'
				and pref.effective_from is not null
				and d.effective_scheduled_for < pref.effective_from
			) as passed_effective_from,
			(coalesce(up.push_to_device, false) and coalesce(pref.enabled, false)) as opted_in,
			coalesce(
				up.quiet_from is not null and case
					when up.quiet_from < up.quiet_until
						then local_clock.local_time >= up.quiet_from and local_clock.local_time < up.quiet_until
					else local_clock.local_time >= up.quiet_from or local_clock.local_time < up.quiet_until
				end,
				false
			) as in_quiet_hours
		from next_row d
		cross join clock
		join app_user u on u.id = d.user_id
		left join user_preference up on up.user_id = d.user_id
		left join morning_digest_preference pref on pref.user_id = d.user_id
		cross join lateral (
			select (clock.now_at at time zone coalesce(up.time_zone::text, 'America/Chicago'))::time as local_time
		) local_clock
	`.execute(tx);

	if (!row) return { action: "none" };
	if (row.missed_day) {
		await sql`
			update morning_digest_delivery
			set push_state = 'skipped', push_reserved_at = null, push_error = 'missed_day'
			where id = ${row.id}
		`.execute(tx);
		return { action: "skipped_expired" };
	}
	if (row.past_noon_cutoff) {
		await sql`
			update morning_digest_delivery
			set push_state = 'skipped', push_reserved_at = null, push_error = 'noon_cutoff'
			where id = ${row.id}
		`.execute(tx);
		return { action: "skipped_expired" };
	}
	if (!row.still_partner) {
		await sql`
			update morning_digest_delivery
			set push_state = 'cancelled', push_reserved_at = null, push_error = 'ineligible'
			where id = ${row.id}
		`.execute(tx);
		return { action: "cancelled" };
	}
	if (row.passed_effective_from) {
		await sql`
			update morning_digest_delivery
			set push_state = 'skipped', push_reserved_at = null, push_error = 'before_effective_from'
			where id = ${row.id}
		`.execute(tx);
		return { action: "skipped_expired" };
	}
	if (!row.opted_in) {
		await sql`
			update morning_digest_delivery
			set push_state = 'skipped', push_reserved_at = null, push_error = 'opted_out'
			where id = ${row.id}
		`.execute(tx);
		return { action: "skipped_opted_out" };
	}
	if (row.in_quiet_hours) return { action: "held_quiet", id: row.id };

	let payload = row.push_payload;
	if (!payload) {
		const { counts, contractWarningLine } = await readAuthorizedDigestFacts(
			reader,
			row.user_id,
			row.user_slug,
			row.summary_on,
			nowIso,
		);
		payload = {
			dedupe_key: row.dedupe_key,
			delivery_id: row.id,
			user_id: row.user_id,
			summary_on: row.summary_on,
			scheduled_for: new Date(row.scheduled_for).toISOString(),
			title: "Morning summary",
			body: formatDigestBody(counts, contractWarningLine),
			open_url: "/",
			counts,
			contract_warning_line: contractWarningLine,
		};
	}

	const sweep = aggregateAvailable
		? await reserveDueAttentionSweep(tx, row.user_id, now, row.id)
		: null;
	if (sweep) {
		return {
			action: "combined",
			payload: {
				...payload,
				title: "Morning summary and sweep",
				body: `${payload.body}\n${sweep.title}: ${plural(sweep.item_count, "item")}.`,
				attention_sweep: {
					scheduled_at: sweep.window_at,
					item_count: sweep.item_count,
				},
			},
		};
	}

	const {
		rows: [reserved],
	} = await sql<{ push_reserved_at: string; push_attempt_count: number }>`
		update morning_digest_delivery
		set push_state = 'reserved',
			push_reserved_at = ${nowIso}::timestamptz,
			push_attempt_count = push_attempt_count + 1,
			push_payload = ${JSON.stringify(payload)}::jsonb,
			push_error = null
		where id = ${row.id}
		returning push_reserved_at::text, push_attempt_count
	`.execute(tx);
	if (!reserved) return { action: "none" };
	return {
		action: "deliver",
		id: row.id,
		reservedAt: reserved.push_reserved_at,
		attemptCount: reserved.push_attempt_count,
		payload,
	};
}

async function reconcileReservedPushes(
	writer: string,
	sender: MorningDigestPushSender,
	now: Date,
) {
	if (!sender.reconcile) return 0;
	const nowIso = now.toISOString();
	// Only reconcile known-uncertain rows or leases older than 5 minutes so overlapping ticks never race in-flight sends.
	const reserved = await digestJobTransaction(writer, async (tx) => {
		const { rows } = await sql<{
			id: string;
			dedupe_key: string;
			reserved_at: string;
			push_attempt_count: number;
		}>`
			select d.id, d.dedupe_key, d.push_reserved_at::text as reserved_at, d.push_attempt_count
			from morning_digest_delivery d
			where d.push_state = 'reserved'
				and d.summary_on <= (${nowIso}::timestamptz at time zone 'America/Chicago')::date
				and (
					d.push_error is not null
					or d.push_reserved_at <= ${nowIso}::timestamptz - interval '5 minutes'
				)
			order by d.summary_on, d.scheduled_for, d.id
			limit 50
		`.execute(tx);
		return rows;
	});

	let reconciledDelivered = 0;
	for (const row of reserved) {
		let outcome: PushReconcileOutcome;
		try {
			outcome = await sender.reconcile(row.dedupe_key);
		} catch {
			continue;
		}
		if (outcome.status === "delivered") {
			const updated = await digestJobTransaction(writer, async (tx) => {
				const result = await sql`
					update morning_digest_delivery
					set push_state = 'delivered',
						push_delivered_at = ${nowIso}::timestamptz,
						push_error = null
					where id = ${row.id}
						and push_state = 'reserved'
						and push_reserved_at = ${row.reserved_at}::timestamptz
						and push_attempt_count = ${row.push_attempt_count}
				`.execute(tx);
				return Number(result.numAffectedRows ?? 0);
			});
			reconciledDelivered += updated;
		} else if (outcome.status === "not_sent") {
			await digestJobTransaction(writer, async (tx) => {
				await sql`
					update morning_digest_delivery
					set push_state = 'retry_ready', push_reserved_at = null, push_error = null
					where id = ${row.id}
						and push_state = 'reserved'
						and push_reserved_at = ${row.reserved_at}::timestamptz
						and push_attempt_count = ${row.push_attempt_count}
				`.execute(tx);
			});
		}
	}
	return reconciledDelivered;
}

async function dispatchSweepPushes(
	writer: string,
	sink: NonNullable<MorningDigestBindings["ATTENTION_SWEEP_PUSH"]>,
	now: Date,
) {
	const owners = await digestJobTransaction(writer, (tx) =>
		tx
			.selectFrom("app_user")
			.select("id")
			.where("is_account_partner", "=", true)
			.execute(),
	);
	for (const { id } of owners) {
		let sweep: AttentionSweepPush | null;
		do {
			sweep = await digestJobTransaction(writer, async (tx) => {
				await lockAttentionDelivery(tx);
				return reserveDueAttentionSweep(tx, id, now);
			});
			if (sweep) {
				try {
					await sink.deliver(sweep);
				} catch (error) {
					console.warn("Sweep push delivery failed:", failureKind(error));
				}
			}
		} while (sweep);
	}
}

export async function dispatchMorningDigestPushes(
	{
		DATABASE,
		DATABASE_WRITER,
		MORNING_DIGEST_PUSH,
		ATTENTION_SWEEP_PUSH,
	}: MorningDigestBindings,
	now = new Date(),
): Promise<MorningDigestPushSummary> {
	const summary: MorningDigestPushSummary = {
		delivered: 0,
		held_quiet: 0,
		skipped_opted_out: 0,
		skipped_expired: 0,
		cancelled: 0,
		held_uncertain: 0,
		retry_ready: 0,
		reconciled_delivered: 0,
	};
	if (!DATABASE_WRITER) return summary;
	const writer = DATABASE_WRITER.connectionString;
	const installed = await digestJobTransaction(writer, hasMorningDigestStorage);
	if (!installed) return summary;
	if (!DATABASE || !MORNING_DIGEST_PUSH) {
		if (ATTENTION_SWEEP_PUSH)
			await dispatchSweepPushes(writer, ATTENTION_SWEEP_PUSH, now);
		return summary;
	}
	const reader = DATABASE.connectionString;

	summary.reconciled_delivered = await reconcileReservedPushes(
		writer,
		MORNING_DIGEST_PUSH,
		now,
	);

	const skipIds: string[] = [];
	const nowIso = now.toISOString();
	for (let processed = 0; processed < 50; processed++) {
		const claimed = await digestJobTransaction(writer, (tx) =>
			claimNextMorningDigestPush(
				tx,
				reader,
				now,
				skipIds,
				!!ATTENTION_SWEEP_PUSH,
			),
		);
		if (claimed.action === "none") break;
		if (claimed.action === "held_quiet") {
			skipIds.push(claimed.id);
			summary.held_quiet += 1;
			continue;
		}
		if (claimed.action === "combined") {
			try {
				const outcome = await MORNING_DIGEST_PUSH.deliver(claimed.payload);
				if (!outcome || outcome.status === "delivered") summary.delivered += 1;
				else summary.held_uncertain += 1;
			} catch (error) {
				console.warn(
					"Combined morning push delivery failed:",
					failureKind(error),
				);
				summary.held_uncertain += 1;
			}
			continue;
		}
		if (claimed.action !== "deliver") {
			summary[claimed.action] += 1;
			continue;
		}

		// Reservation is already committed before calling the sender so uncertain delivery never double-sends.
		let outcome: PushSendOutcome;
		try {
			const result = await MORNING_DIGEST_PUSH.deliver(claimed.payload);
			outcome = result ?? { status: "delivered" };
		} catch (error) {
			console.warn(
				"Morning summary push delivery uncertain:",
				failureKind(error),
			);
			outcome = { status: "uncertain", reason: failureKind(error) };
		}

		if (outcome.status === "delivered") {
			const updated = await digestJobTransaction(writer, async (tx) => {
				const result = await sql`
					update morning_digest_delivery
					set push_state = 'delivered',
						push_delivered_at = ${nowIso}::timestamptz,
						push_error = null
					where id = ${claimed.id}
						and push_state = 'reserved'
						and push_reserved_at = ${claimed.reservedAt}::timestamptz
						and push_attempt_count = ${claimed.attemptCount}
				`.execute(tx);
				return Number(result.numAffectedRows ?? 0);
			});
			summary.delivered += updated;
		} else if (outcome.status === "pre_dispatch_refusal") {
			const updated = await digestJobTransaction(writer, async (tx) => {
				const result = await sql`
					update morning_digest_delivery
					set push_state = 'retry_ready',
						push_reserved_at = null,
						push_error = ${outcome.reason.trim() || "pre_dispatch_refusal"}
					where id = ${claimed.id}
						and push_state = 'reserved'
						and push_reserved_at = ${claimed.reservedAt}::timestamptz
						and push_attempt_count = ${claimed.attemptCount}
				`.execute(tx);
				return Number(result.numAffectedRows ?? 0);
			});
			skipIds.push(claimed.id);
			summary.retry_ready += updated;
		} else {
			const updated = await digestJobTransaction(writer, async (tx) => {
				const result = await sql`
					update morning_digest_delivery
					set push_error = ${outcome.reason.trim() || "uncertain"}
					where id = ${claimed.id}
						and push_state = 'reserved'
						and push_reserved_at = ${claimed.reservedAt}::timestamptz
						and push_attempt_count = ${claimed.attemptCount}
				`.execute(tx);
				return Number(result.numAffectedRows ?? 0);
			});
			summary.held_uncertain += updated;
		}
	}
	if (ATTENTION_SWEEP_PUSH)
		await dispatchSweepPushes(writer, ATTENTION_SWEEP_PUSH, now);
	return summary;
}

export async function runMorningDigest(
	bindings: MorningDigestBindings,
	now = new Date(),
) {
	const emptySweep: MorningDigestSweep = { created: 0, existing: 0 };
	if (!bindings.DATABASE_WRITER) {
		return {
			sweep: emptySweep,
			push: await dispatchMorningDigestPushes(bindings, now),
		};
	}
	const writer = bindings.DATABASE_WRITER.connectionString;
	const sender = bindings.ATTENTION_SWEEP_PUSH;
	if (sender?.deliverInterrupt)
		await dispatchAttentionInterrupts(
			writer,
			sender.deliverInterrupt.bind(sender),
			now,
		);
	const sweep = await digestJobTransaction(writer, async (tx) => {
		const result = await sweepMorningDigests(tx, now);
		const {
			rows: [storage],
		} = await sql<{ installed: boolean }>`
			select to_regprocedure('prune_record_visit_snapshots()') is not null as installed
		`.execute(tx);
		if (storage?.installed)
			await sql`select prune_record_visit_snapshots()`.execute(tx);
		return result;
	});
	const push = await dispatchMorningDigestPushes(
		!bindings.MORNING_DIGEST_PUSH && sender?.deliverSummary
			? {
					...bindings,
					MORNING_DIGEST_PUSH: { deliver: sender.deliverSummary.bind(sender) },
				}
			: bindings,
		now,
	);
	return { sweep, push };
}

export const morningDigestJobs = new Hono<NextSaveEnv>().post(
	"/morning-summary",
	async (c) => {
		if (c.get("stamp").job !== "morning_digest")
			return refuse(c, new Refusal(403, "unknown_job"));
		return answerNextSave(
			c,
			"sweep-morning-digest",
			(body) => fit(body, { idempotency_key: isUuid }, ["idempotency_key"]),
			(tx) => sweepMorningDigests(tx),
		);
	},
);
