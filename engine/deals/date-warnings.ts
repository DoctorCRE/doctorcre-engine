import { Hono } from "hono";
import { type RawBuilder, sql, type Transaction } from "kysely";
import { Refusal, refuse } from "../answer.ts";
import { failureKind, sqlState } from "../failure.ts";
import { livePublishContext, publishLiveNotices } from "../live/publish.ts";
import { nextTransaction } from "../next-connection.ts";
import type { DB, Json, JsonObject } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { stampNextSave } from "../next-save.ts";
import { fit, isUuid } from "../request-shape.ts";
import { currentDateSource } from "./date-review.ts";

export type WarningOffsetGroup =
	| "option_notice"
	| "lease_end"
	| "loi_expiry"
	| "other";

export type WarningOffsets = Record<WarningOffsetGroup, readonly number[]>;

export const INITIAL_WARNING_OFFSETS = {
	option_notice: [180, 90, 30],
	lease_end: [365, 180, 90],
	loi_expiry: [3, 1],
	other: [7],
} as const satisfies WarningOffsets;

export const DEFAULT_WARNING_DELIVERY_TIME = "08:00";

const KIND_LABELS = new Map([
	["loi_expiry", "LOI expiry"],
	["option_notice", "Option notice"],
	["option_window", "Option notice"],
	["lease_end", "Lease end"],
	["lease_expiration", "Lease expiration"],
]);

export function warningKindLabel(kind: string | null) {
	if (!kind) return "Critical date";
	const known = KIND_LABELS.get(kind);
	if (known) return known;
	const words = kind.replace(/[_-]+/g, " ").trim();
	return words
		? words.charAt(0).toUpperCase() + words.slice(1)
		: "Critical date";
}

function warningWording(kind: string | null, daysUntilDue: number) {
	if (daysUntilDue <= 0) return `${warningKindLabel(kind)} is today`;
	return `${warningKindLabel(kind)} is ${daysUntilDue} ${daysUntilDue === 1 ? "day" : "days"} away`;
}

export function contractDateOpenUrl(dealId: string, criticalDateId: string) {
	return `/deals?deal=${dealId}&critical_date=${criticalDateId}`;
}

export function contractDateCalendarUrl(dueOn: string, criticalDateId: string) {
	return `/calendar?day=${dueOn}&critical_date=${criticalDateId}`;
}

function contractDateWarningRef(criticalDateId: string, offsetDays: number) {
	return `contract-date-warning:${criticalDateId}:${offsetDays}`;
}

const warningRefPattern =
	/^contract-date-warning:([0-9a-f-]{36}):([1-9]\d{0,3})$/;

export function parseContractDateWarningRef(ref: string | null) {
	if (!ref) return null;
	const match = warningRefPattern.exec(ref);
	if (!match) return null;
	const [, criticalDateId, offsetText] = match;
	if (!criticalDateId || !offsetText || !isUuid(criticalDateId)) return null;
	const offsetDays = Number(offsetText);
	if (!Number.isInteger(offsetDays) || offsetDays < 1 || offsetDays > 3650)
		return null;
	return { critical_date_id: criticalDateId, offset_days: offsetDays };
}

export function contractDateWarningDedupeKey(occurrence: {
	critical_date_id: string;
	applicable_due_on: string;
	offset_days: number;
	owner_id: string;
}) {
	return `cdw:${occurrence.critical_date_id}:${occurrence.applicable_due_on}:${occurrence.offset_days}:${occurrence.owner_id}`;
}

export type ContractDateWarningPushPayload = {
	dedupe_key: string;
	warning_id: string;
	user_id: string;
	deal_id: string;
	deal_name: string;
	critical_date_id: string;
	kind: string;
	kind_label: string;
	due_on: string;
	offset_days: number;
	warning_on: string;
	scheduled_for: string;
	title: string;
	body: string;
	open_url: string;
};

type PushSendOutcome =
	| { status: "delivered"; receipt_id?: string }
	| { status: "pre_dispatch_refusal"; reason: string }
	| { status: "uncertain"; reason: string };

type PushReconcileOutcome =
	| { status: "delivered"; receipt_id?: string }
	| { status: "not_sent" }
	| { status: "unknown" };

export type PushSender<Payload> = {
	deliver(payload: Payload): Promise<PushSendOutcome | undefined>;
	reconcile?(dedupeKey: string): Promise<PushReconcileOutcome>;
};

export type ContractDateWarningPushSender =
	PushSender<ContractDateWarningPushPayload>;

export type PushClaimRetryTiming = {
	random?: () => number;
	sleep?: (ms: number) => Promise<void>;
};

export async function retryPushClaim<T>(
	claim: () => Promise<T>,
	{
		random,
		sleep = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
	}: PushClaimRetryTiming,
): Promise<T> {
	for (let retry = 0; retry < 2; retry++) {
		try {
			return await claim();
		} catch (error) {
			const code = sqlState(error);
			// These SQLSTATEs guarantee rollback. A failed send or ambiguous commit cannot be replayed.
			if (code !== "40001" && code !== "40P01") throw error;
			await sleep(Math.floor((random?.() ?? Math.random()) * 100 * 2 ** retry));
		}
	}
	return claim();
}

function logPushFailure(message: string, error: unknown) {
	console.warn({
		message,
		name: error instanceof Error ? "Error" : "UnknownError",
	});
}

export async function deliverPush<Payload>(
	sender: PushSender<Payload> | { deliver(payload: Payload): Promise<void> },
	payload: Payload,
	failureMessage: string,
): Promise<PushSendOutcome> {
	try {
		return (await sender.deliver(payload)) ?? { status: "delivered" };
	} catch (error) {
		logPushFailure(failureMessage, error);
		return { status: "uncertain", reason: failureKind(error) };
	}
}

export async function reconcilePush(
	sender: Pick<PushSender<unknown>, "reconcile">,
	dedupeKey: string,
	failureMessage: string,
): Promise<PushReconcileOutcome> {
	try {
		return (await sender.reconcile?.(dedupeKey)) ?? { status: "unknown" };
	} catch (error) {
		logPushFailure(failureMessage, error);
		return { status: "unknown" };
	}
}

type PushTable = "contract_date_warning" | "morning_digest_delivery";
type PushLease = { reservedAt: string; attemptCount: number };
type PushSettlement =
	| { state: "delivered"; at: string; lease: PushLease }
	| {
			state: "retry_ready" | "uncertain";
			error: string | null;
			lease: PushLease;
	  };
type PushTransition =
	| { state: "reserved"; at: string; payload: JsonObject }
	| { state: "skipped" | "cancelled"; error: string }
	| PushSettlement;

const claimablePushStates = ["pending", "retry_ready"] as const;
const allowedPushSources = {
	reserved: claimablePushStates,
	skipped: claimablePushStates,
	cancelled: claimablePushStates,
	delivered: ["reserved"],
	retry_ready: ["reserved"],
	uncertain: ["reserved"],
} satisfies Record<PushTransition["state"], readonly string[]>;

function pushTransitionValues(change: PushTransition) {
	switch (change.state) {
		case "reserved":
			return {
				push_state: change.state,
				push_reserved_at: change.at,
				push_attempt_count: sql<number>`push_attempt_count + 1`,
				push_payload: sql<Json>`${JSON.stringify(change.payload)}::jsonb`,
				push_error: null,
			};
		case "delivered":
			return {
				push_state: change.state,
				push_delivered_at: change.at,
				push_error: null,
			};
		case "uncertain":
			return { push_error: change.error };
		default:
			return {
				push_state: change.state,
				push_reserved_at: null,
				push_error: change.error,
			};
	}
}

export function transitionPushState(
	tx: Transaction<DB>,
	table: PushTable,
	id: string,
	change: PushTransition,
) {
	let update = tx
		.updateTable(table)
		.where("id", "=", id)
		.where("push_state", "in", allowedPushSources[change.state]);
	if ("lease" in change) {
		update = update
			.where("push_reserved_at", "=", change.lease.reservedAt)
			.where("push_attempt_count", "=", change.lease.attemptCount);
	}
	return update
		.set(pushTransitionValues(change))
		.returning(["push_reserved_at", "push_attempt_count"])
		.execute();
}

export function pushSettlement(
	outcome: PushSendOutcome,
	at: string,
	lease: PushLease,
): PushSettlement {
	if (outcome.status === "delivered") return { state: "delivered", at, lease };
	return {
		state:
			outcome.status === "pre_dispatch_refusal" ? "retry_ready" : "uncertain",
		error: outcome.reason.trim() || outcome.status,
		lease,
	};
}

export type ContractDateWarningBindings = {
	DATABASE_WRITER?: { connectionString: string };
	CONTRACT_DATE_WARNING_PUSH?: ContractDateWarningPushSender;
};

export type ContractDateWarningSweep = {
	created: number;
	existing: number;
};

export type ContractDateWarningPushSummary = {
	delivered: number;
	held_quiet: number;
	skipped_opted_out: number;
	skipped_missed: number;
	cancelled: number;
	held_uncertain: number;
	retry_ready: number;
	reconciled_delivered: number;
};

async function hasWarningStorage(db: Transaction<DB>) {
	const {
		rows: [storage],
	} = await sql<{ installed: boolean }>`
		select to_regclass('next.contract_date_warning') is not null as installed
	`.execute(db);
	return Boolean(storage?.installed);
}

const activeOffsetsSql = sql`
	case cd.kind
		when 'option_notice' then coalesce(pref.option_notice_offsets, array[180, 90, 30]::smallint[])
		when 'lease_end' then coalesce(pref.lease_end_offsets, array[365, 180, 90]::smallint[])
		when 'loi_expiry' then coalesce(pref.loi_expiry_offsets, array[3, 1]::smallint[])
		else coalesce(pref.other_offsets, array[7]::smallint[])
	end
`;

type CandidateWarning = {
	critical_date_id: string;
	deal_id: string;
	applicable_due_on: string;
	offset_days: number;
	owner_id: string;
	warning_on: string;
	scheduled_for: string;
	days_until_due: number;
	kind: string;
};

export const POST_CLOSE_DATE_KINDS = [
	"option_notice",
	"option_window",
	"lease_end",
	"lease_expiration",
] as const;

export function selectDateDeals(db: Transaction<DB>) {
	return db
		.selectFrom("deal as d")
		.innerJoin("deal_state as state", "state.deal_id", "d.id")
		.where((eb) =>
			eb.or([
				eb("state.cohort", "=", "closed_won"),
				eb.and([
					eb("state.cohort", "=", "open"),
					eb("state.parked", "=", false),
				]),
			]),
		);
}

export function selectDateCriticalDates(
	db: Transaction<DB>,
	today: string | RawBuilder<string>,
) {
	return selectDateDeals(db)
		.innerJoin("critical_date as cd", "cd.deal_id", "d.id")
		.where((eb) =>
			eb.or([
				eb("state.cohort", "=", "open"),
				eb.and([
					eb("cd.kind", "in", POST_CLOSE_DATE_KINDS),
					eb("cd.due_on", ">=", sql<string>`${today}::date`),
				]),
			]),
		);
}

function centralDay(at: string) {
	return sql<string>`(${at}::timestamptz at time zone 'America/Chicago')::date`;
}

async function sweepContractDateWarnings(
	tx: Transaction<DB>,
	now = new Date(),
): Promise<{ summary: ContractDateWarningSweep; criticalDateIds: string[] }> {
	if (!(await hasWarningStorage(tx)))
		return { summary: { created: 0, existing: 0 }, criticalDateIds: [] };
	const nowIso = now.toISOString();
	const openDates = selectDateCriticalDates(tx, centralDay(nowIso))
		.where("cd.status", "=", "open")
		.where(currentDateSource)
		.select(["cd.id", "cd.deal_id", "cd.due_on", "cd.kind", "d.owner_user_id"]);
	const { rows: candidates } = await sql<CandidateWarning>`
		with clock as (
			select (${nowIso}::timestamptz at time zone 'America/Chicago')::date as today
		), eligible as (
			select cd.id as critical_date_id, cd.deal_id, cd.due_on as applicable_due_on,
				offsets.offset_days, cd.owner_user_id as owner_id, cd.kind,
				(cd.due_on - offsets.offset_days) as warning_on,
				((cd.due_on - offsets.offset_days) + coalesce(pref.delivery_time, time '08:00'))
					at time zone 'America/Chicago' as original_scheduled_for,
				(clock.today + coalesce(pref.delivery_time, time '08:00'))
					at time zone 'America/Chicago' as scheduled_for,
				(cd.due_on - clock.today)::int as days_until_due,
				pref.effective_from
			from (${openDates}) cd
			cross join clock
			join app_user owner on owner.id = cd.owner_user_id and owner.is_account_partner
			left join contract_date_warning_preference pref on pref.user_id = cd.owner_user_id
			cross join lateral unnest(${activeOffsetsSql}) as offsets(offset_days)
			where isfinite(cd.due_on)
				and cd.due_on >= clock.today
				and (cd.due_on - offsets.offset_days) <= clock.today
		), latest_passed as (
			-- Catch up only the latest passed offset per date and owner so late dates never stack old milestones.
			select distinct on (e.critical_date_id, e.applicable_due_on, e.owner_id)
				e.critical_date_id, e.deal_id, e.applicable_due_on, e.offset_days,
				e.owner_id, e.warning_on, e.scheduled_for, e.days_until_due, e.kind
			from eligible e
			where e.effective_from is null or e.original_scheduled_for >= e.effective_from
			order by e.critical_date_id, e.applicable_due_on, e.owner_id, e.offset_days asc
		)
		select l.critical_date_id, l.deal_id, l.applicable_due_on::text,
			l.offset_days::int as offset_days, l.owner_id, l.warning_on::text,
			l.scheduled_for::text, l.days_until_due, l.kind
		from latest_passed l
		cross join clock
		where l.warning_on = clock.today
			or not exists (
				select from contract_date_warning w
				where w.critical_date_id = l.critical_date_id
					and w.applicable_due_on = l.applicable_due_on
					and w.offset_days = l.offset_days
					and w.owner_id = l.owner_id
			)
		order by l.critical_date_id, l.offset_days, l.owner_id
	`.execute(tx);

	const dedupeKeys = candidates.map(contractDateWarningDedupeKey);
	// The occurrence columns and their derived dedupe key can both conflict.
	const inserted = await sql<{ critical_date_id: string }>`
		insert into contract_date_warning (
			critical_date_id, deal_id, applicable_due_on, offset_days,
			owner_id, warning_on, scheduled_for, dedupe_key
		)
		select critical_date_id, deal_id, applicable_due_on, offset_days,
			owner_id, warning_on, scheduled_for, dedupe_key
		from unnest(
			${candidates.map((row) => row.critical_date_id)}::uuid[],
			${candidates.map((row) => row.deal_id)}::uuid[],
			${candidates.map((row) => row.applicable_due_on)}::date[],
			${candidates.map((row) => row.offset_days)}::smallint[],
			${candidates.map((row) => row.owner_id)}::uuid[],
			${candidates.map((row) => row.warning_on)}::date[],
			${candidates.map((row) => row.scheduled_for)}::timestamptz[],
			${dedupeKeys}::text[]
		) as rows(
			critical_date_id, deal_id, applicable_due_on, offset_days,
			owner_id, warning_on, scheduled_for, dedupe_key
		)
		on conflict do nothing
		returning critical_date_id
	`.execute(tx);
	const existing = candidates.length - inserted.rows.length;
	if (existing > 0) {
		// A separate statement can see the concurrent sweep's committed rows.
		const { rows } = await sql<{ count: number }>`
			select count(*)::int as count from contract_date_warning
			where dedupe_key = any(${dedupeKeys}::text[])
		`.execute(tx);
		if (rows[0]?.count !== dedupeKeys.length)
			throw new Error("Unexpected conflict inserting a contract date warning");
	}

	const { rows: urgent } = await sql<{ user_id: string; id: string }>`
		with occurrences as (
			select user_id, deal_id, checklist_item_ref, due_on, what, urgent
			from unnest(
				${candidates.map((row) => row.owner_id)}::uuid[],
				${candidates.map((row) => row.deal_id)}::uuid[],
				${candidates.map((row) => contractDateWarningRef(row.critical_date_id, row.offset_days))}::text[],
				${candidates.map((row) => row.applicable_due_on)}::date[],
				${candidates.map((row) => warningWording(row.kind, row.days_until_due))}::text[],
				${candidates.map((row) => row.offset_days <= 3 || row.days_until_due <= 3)}::boolean[]
			) as rows(user_id, deal_id, checklist_item_ref, due_on, what, urgent)
		), near_deadlines as (
			select cd.owner_user_id as user_id, cd.deal_id, 'critical-date:' || cd.id as checklist_item_ref,
				cd.due_on, 'Critical date needs attention' as what, true as urgent
			from (${openDates}) cd
			join app_user owner on owner.id = cd.owner_user_id and owner.is_account_partner
			cross join lateral (select (${nowIso}::timestamptz at time zone 'America/Chicago')::date as today) clock
			where cd.due_on between clock.today and clock.today + 3
				and not exists (
					select from contract_date_warning w where w.critical_date_id = cd.id
						and w.applicable_due_on = cd.due_on and w.owner_id = cd.owner_user_id
						and (
							w.offset_days <= 3
							or w.applicable_due_on - (w.scheduled_for at time zone 'America/Chicago')::date <= 3
						)
						and w.warning_on <= clock.today
				)
		), notices as (
			select * from occurrences union all select * from near_deadlines
		), added as (
			insert into home_update (user_id, deal_id, checklist_item_ref, due_on, what)
			select user_id, deal_id, checklist_item_ref, due_on, what from notices
			on conflict (user_id, deal_id, checklist_item_ref, due_on) do nothing
			returning user_id, deal_id, checklist_item_ref, due_on, id
		)
		select a.user_id, a.id from added a join notices n using (user_id, deal_id, checklist_item_ref, due_on)
		where n.urgent
	`.execute(tx);

	if (urgent.length) {
		// The actual contract warning row owns delivery for its occurrence.
		await sql`select set_config('engine.job', 'morning_digest', true)`.execute(
			tx,
		);
		await sql`
			insert into attention_release_assignment (recipient_id, source_kind, source_id, tier)
			select user_id, 'home_update', id, 1
			from unnest(${urgent.map((row) => row.user_id)}::uuid[], ${urgent.map((row) => row.id)}::uuid[])
				as updates(user_id, id)
			on conflict do nothing
		`.execute(tx);
		await sql`select set_config('engine.job', 'contract_date_warnings', true)`.execute(
			tx,
		);
	}

	return {
		summary: { created: inserted.rows.length, existing },
		criticalDateIds: inserted.rows.map((row) => row.critical_date_id),
	};
}

async function publishWarningNotices(criticalDateIds: readonly string[]) {
	const live = livePublishContext.getStore();
	if (live)
		await publishLiveNotices(
			live,
			criticalDateIds.map((id) => ({
				topic: "critical_date",
				id,
				version: null,
				audience: { kind: "tabs" },
			})),
		);
}

function warningJobTransaction<T>(
	writer: string,
	work: (tx: Transaction<DB>) => Promise<T>,
) {
	return nextTransaction(writer, "save", async (tx) => {
		await stampNextSave(tx, { job: "contract_date_warnings" });
		return work(tx);
	});
}

type ClaimedWarning =
	| { action: "none" }
	| { action: "skipped_missed" | "cancelled" | "skipped_opted_out" }
	| { action: "held_quiet"; id: string }
	| {
			action: "deliver";
			id: string;
			reservedAt: string;
			attemptCount: number;
			payload: ContractDateWarningPushPayload;
	  };

type WarningCandidateRow = {
	id: string;
	critical_date_id: string;
	deal_id: string;
	deal_name: string;
	applicable_due_on: string;
	offset_days: number;
	owner_id: string;
	warning_on: string;
	scheduled_for: string;
	days_until_due: number;
	dedupe_key: string;
	kind: string;
	push_payload: ContractDateWarningPushPayload | null;
	missed_day: boolean;
	still_eligible: boolean;
	passed_effective_from: boolean;
	opted_in: boolean;
	in_quiet_hours: boolean;
};

function warningSkipReason(row: WarningCandidateRow) {
	if (row.missed_day) return "missed_day";
	if (!row.still_eligible) return "ineligible";
	if (row.passed_effective_from) return "before_effective_from";
	if (!row.opted_in) return "opted_out";
	return null;
}

function buildPushPayload(
	row: WarningCandidateRow,
): ContractDateWarningPushPayload {
	if (row.push_payload) return row.push_payload;
	const kindLabel = warningKindLabel(row.kind);
	return {
		dedupe_key: row.dedupe_key,
		warning_id: row.id,
		user_id: row.owner_id,
		deal_id: row.deal_id,
		deal_name: row.deal_name,
		critical_date_id: row.critical_date_id,
		kind: row.kind,
		kind_label: kindLabel,
		due_on: row.applicable_due_on,
		offset_days: row.offset_days,
		warning_on: row.warning_on,
		scheduled_for: new Date(row.scheduled_for).toISOString(),
		title: `${kindLabel} for ${row.deal_name}`,
		body: warningWording(row.kind, row.days_until_due),
		open_url: contractDateOpenUrl(row.deal_id, row.critical_date_id),
	};
}

function currentWarningOccurrence(tx: Transaction<DB>, at: string) {
	return sql`cd.status = 'open' and cd.due_on = w.applicable_due_on
		and d.owner_user_id = w.owner_id and owner.is_account_partner
		and cd.id in (${selectDateCriticalDates(tx, centralDay(at)).select("cd.id")})
		and ${currentDateSource}
		and w.offset_days = any(${activeOffsetsSql})`;
}

export async function currentContractWarningPush(
	tx: Transaction<DB>,
	id: string,
	userId: string,
	at: string,
) {
	await sql`select set_config('engine.job', 'contract_date_warnings', true)`.execute(
		tx,
	);
	const { rows } = await sql`
		select from contract_date_warning w
		join critical_date cd on cd.id = w.critical_date_id
		join deal d on d.id = cd.deal_id
		join app_user owner on owner.id = w.owner_id
		left join contract_date_warning_preference pref on pref.user_id = w.owner_id
		join home_update u on u.user_id = w.owner_id and u.deal_id = w.deal_id
			and u.checklist_item_ref = 'contract-date-warning:' || w.critical_date_id::text || ':' || w.offset_days::text
			and u.due_on = w.applicable_due_on
		where w.id = ${id}::uuid and w.owner_id = ${userId}::uuid
			and (w.scheduled_for at time zone 'America/Chicago')::date = (${at}::timestamptz at time zone 'America/Chicago')::date
			and ${currentWarningOccurrence(tx, at)}
			and coalesce(pref.push_enabled, true)
			and u.read_at is null
			and not exists (
				select from home_mark m
				where (m.user_id, m.item_kind, m.item_id) = (u.user_id, 'home_update', u.id)
					and m.disposition = 'dropped'
			)
	`.execute(tx);
	return rows.length > 0;
}

async function claimNextWarningPush(
	tx: Transaction<DB>,
	now: Date,
	heldQuietIds: string[],
): Promise<ClaimedWarning> {
	const nowIso = now.toISOString();
	const {
		rows: [row],
	} = await sql<WarningCandidateRow>`
		with clock as (
			select ${nowIso}::timestamptz as now_at,
				(${nowIso}::timestamptz at time zone 'America/Chicago')::date as today
		), next_row as (
			select w.*, schedule.scheduled_day, schedule.effective_scheduled_for
			from contract_date_warning w
			cross join clock
			left join contract_date_warning_preference pref on pref.user_id = w.owner_id
			cross join lateral (
				select (w.scheduled_for at time zone 'America/Chicago')::date as scheduled_day,
					case
						when w.push_state = 'pending' then
							((w.scheduled_for at time zone 'America/Chicago')::date + coalesce(pref.delivery_time, time '08:00'))
								at time zone 'America/Chicago'
						else w.scheduled_for
					end as effective_scheduled_for
			) schedule
			where w.push_state in ('pending', 'retry_ready')
				and (schedule.scheduled_day < clock.today or schedule.effective_scheduled_for <= clock.now_at)
				and not (w.id = any(${heldQuietIds}::uuid[]))
			order by w.warning_on, schedule.effective_scheduled_for, w.id
			limit 1
			for update of w skip locked
		)
		select w.id, w.critical_date_id, w.deal_id, d.name as deal_name,
			w.applicable_due_on::text, w.offset_days::int as offset_days,
			w.owner_id, w.warning_on::text, w.effective_scheduled_for::text as scheduled_for,
			(w.applicable_due_on - w.scheduled_day)::int as days_until_due,
			w.dedupe_key, cd.kind, w.push_payload,
			(w.scheduled_day < clock.today) as missed_day,
			(${currentWarningOccurrence(tx, nowIso)}) as still_eligible,
			(
				w.push_state = 'pending'
				and pref.effective_from is not null
				and w.effective_scheduled_for < pref.effective_from
			) as passed_effective_from,
			(coalesce(up.push_to_device, false) and coalesce(pref.push_enabled, true)) as opted_in,
			coalesce(
				up.quiet_from is not null and case
					when up.quiet_from < up.quiet_until
						then local_clock.local_time >= up.quiet_from and local_clock.local_time < up.quiet_until
					else local_clock.local_time >= up.quiet_from or local_clock.local_time < up.quiet_until
				end,
				false
			) as in_quiet_hours
		from next_row w
		cross join clock
		join critical_date cd on cd.id = w.critical_date_id
		join deal d on d.id = cd.deal_id
		join app_user owner on owner.id = w.owner_id
		left join user_preference up on up.user_id = w.owner_id
		left join contract_date_warning_preference pref on pref.user_id = w.owner_id
		cross join lateral (
			select (clock.now_at at time zone coalesce(up.time_zone::text, 'America/Chicago'))::time as local_time
		) local_clock
	`.execute(tx);

	if (!row) return { action: "none" };
	const skipReason = warningSkipReason(row);
	if (skipReason) {
		const state = skipReason === "ineligible" ? "cancelled" : "skipped";
		const updated = await transitionPushState(
			tx,
			"contract_date_warning",
			row.id,
			{
				state,
				error: skipReason,
			},
		);
		if (!updated.length) return { action: "none" };
		if (state === "cancelled") return { action: "cancelled" };
		return {
			action:
				skipReason === "opted_out" ? "skipped_opted_out" : "skipped_missed",
		};
	}
	if (row.in_quiet_hours) return { action: "held_quiet", id: row.id };

	const payload = buildPushPayload(row);
	const [reserved] = await transitionPushState(
		tx,
		"contract_date_warning",
		row.id,
		{
			state: "reserved",
			at: nowIso,
			payload,
		},
	);
	if (!reserved?.push_reserved_at) return { action: "none" };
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
	sender: ContractDateWarningPushSender,
	now: Date,
) {
	if (!sender.reconcile) return 0;
	const nowIso = now.toISOString();
	// Only reconcile known-uncertain rows or leases older than 5 minutes so overlapping ticks never race in-flight sends.
	const reserved = await warningJobTransaction(writer, async (tx) => {
		const { rows } = await sql<{
			id: string;
			dedupe_key: string;
			reserved_at: string;
			push_attempt_count: number;
		}>`
			select w.id, w.dedupe_key, w.push_reserved_at::text as reserved_at, w.push_attempt_count
			from contract_date_warning w
			where w.push_state = 'reserved'
				and w.warning_on <= (${nowIso}::timestamptz at time zone 'America/Chicago')::date
				and (
					w.push_error is not null
					or w.push_reserved_at <= ${nowIso}::timestamptz - interval '5 minutes'
				)
			order by w.warning_on, w.scheduled_for, w.id
			limit 50
		`.execute(tx);
		return rows;
	});

	let reconciledDelivered = 0;
	for (const row of reserved) {
		const outcome = await reconcilePush(
			sender,
			row.dedupe_key,
			"Contract date warning push reconciliation failed",
		);
		if (outcome.status !== "delivered" && outcome.status !== "not_sent")
			continue;
		const lease = {
			reservedAt: row.reserved_at,
			attemptCount: row.push_attempt_count,
		};
		const updated = await warningJobTransaction(writer, (tx) =>
			transitionPushState(
				tx,
				"contract_date_warning",
				row.id,
				outcome.status === "delivered"
					? { state: "delivered", at: nowIso, lease }
					: { state: "retry_ready", error: null, lease },
			),
		);
		if (outcome.status === "delivered") reconciledDelivered += updated.length;
	}
	return reconciledDelivered;
}

export async function dispatchContractDateWarningPushes(
	{ DATABASE_WRITER, CONTRACT_DATE_WARNING_PUSH }: ContractDateWarningBindings,
	now = new Date(),
	retryTiming: PushClaimRetryTiming = {},
): Promise<ContractDateWarningPushSummary> {
	const summary: ContractDateWarningPushSummary = {
		delivered: 0,
		held_quiet: 0,
		skipped_opted_out: 0,
		skipped_missed: 0,
		cancelled: 0,
		held_uncertain: 0,
		retry_ready: 0,
		reconciled_delivered: 0,
	};
	if (!DATABASE_WRITER || !CONTRACT_DATE_WARNING_PUSH) return summary;
	const writer = DATABASE_WRITER.connectionString;
	const installed = await warningJobTransaction(writer, hasWarningStorage);
	if (!installed) return summary;

	summary.reconciled_delivered = await reconcileReservedPushes(
		writer,
		CONTRACT_DATE_WARNING_PUSH,
		now,
	);

	const skipIds: string[] = [];
	const nowIso = now.toISOString();
	for (let processed = 0; processed < 50; processed++) {
		const claimed = await retryPushClaim(
			() =>
				warningJobTransaction(writer, (tx) =>
					claimNextWarningPush(tx, now, skipIds),
				),
			retryTiming,
		);
		if (claimed.action === "none") break;
		if (claimed.action === "held_quiet") {
			skipIds.push(claimed.id);
			summary.held_quiet += 1;
			continue;
		}
		if (claimed.action !== "deliver") {
			summary[claimed.action] += 1;
			continue;
		}

		const outcome = await deliverPush(
			CONTRACT_DATE_WARNING_PUSH,
			claimed.payload,
			"Contract date warning push delivery uncertain",
		);
		const change = pushSettlement(outcome, nowIso, claimed);
		const updated = await warningJobTransaction(writer, (tx) =>
			transitionPushState(tx, "contract_date_warning", claimed.id, change),
		);
		if (change.state === "retry_ready") skipIds.push(claimed.id);
		summary[change.state === "uncertain" ? "held_uncertain" : change.state] +=
			updated.length;
	}
	return summary;
}

export async function runContractDateWarnings(
	bindings: ContractDateWarningBindings,
	now = new Date(),
) {
	const emptySweep: ContractDateWarningSweep = { created: 0, existing: 0 };
	if (!bindings.DATABASE_WRITER) {
		return {
			sweep: emptySweep,
			push: await dispatchContractDateWarningPushes(bindings, now),
		};
	}
	const { summary: sweep, criticalDateIds } = await warningJobTransaction(
		bindings.DATABASE_WRITER.connectionString,
		(tx) => sweepContractDateWarnings(tx, now),
	);
	await publishWarningNotices(criticalDateIds);
	const push = await dispatchContractDateWarningPushes(bindings, now);
	return { sweep, push };
}

export type CalendarDateWarning = {
	id: string;
	critical_date_id: string;
	deal_id: string;
	deal_name: string;
	owner: string;
	kind: string;
	kind_slug: string;
	due_on: string;
	offset_days: number;
	warning_on: string;
	open_url: string;
	calendar_url: string;
};

export async function readCalendarDateWarnings(
	db: Transaction<DB>,
	today: string,
): Promise<CalendarDateWarning[]> {
	if (!(await hasWarningStorage(db))) return [];
	const { rows } = await sql<{
		id: string;
		critical_date_id: string;
		deal_id: string;
		deal_name: string;
		owner: string;
		kind: string;
		due_on: string;
		offset_days: number;
		warning_on: string;
	}>`
		select w.id, w.critical_date_id, w.deal_id, d.name as deal_name,
			owner.slug as owner, cd.kind, w.applicable_due_on::text as due_on,
			w.offset_days::int as offset_days, w.warning_on::text as warning_on
		from contract_date_warning w
		join critical_date cd on cd.id = w.critical_date_id
		join deal d on d.id = cd.deal_id
		join app_user owner on owner.id = d.owner_user_id
		where cd.status = 'open'
			and cd.due_on = w.applicable_due_on
			and d.owner_user_id = w.owner_id
			and owner.is_account_partner
			and w.warning_on <= ${today}::date
			and cd.due_on >= ${today}::date
			and cd.id in (${selectDateCriticalDates(db, today).select("cd.id")})
			and ${currentDateSource}
		order by w.warning_on, cd.due_on, w.offset_days desc, w.id
	`.execute(db);

	return rows.map((row) => ({
		id: row.id,
		critical_date_id: row.critical_date_id,
		deal_id: row.deal_id,
		deal_name: row.deal_name,
		owner: row.owner,
		kind: warningKindLabel(row.kind),
		kind_slug: row.kind,
		due_on: row.due_on,
		offset_days: row.offset_days,
		warning_on: row.warning_on,
		open_url: contractDateOpenUrl(row.deal_id, row.critical_date_id),
		calendar_url: contractDateCalendarUrl(row.due_on, row.critical_date_id),
	}));
}

export const contractDateWarningJobs = new Hono<NextSaveEnv>().post(
	"/deals/contract-date-warnings",
	async (c) => {
		if (c.get("stamp").job !== "contract_date_warnings")
			return refuse(c, new Refusal(403, "unknown_job"));
		let criticalDateIds: string[] = [];
		const response = await answerNextSave(
			c,
			"sweep-contract-date-warnings",
			(body) => fit(body, { idempotency_key: isUuid }, ["idempotency_key"]),
			async (tx) => {
				const sweep = await sweepContractDateWarnings(tx);
				criticalDateIds = sweep.criticalDateIds;
				return sweep.summary;
			},
		);
		if (response.ok) await publishWarningNotices(criticalDateIds);
		return response;
	},
);
