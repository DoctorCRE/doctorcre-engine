import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { sql, type Transaction } from "kysely";
import {
	actionableDocFailures,
	actionRequiredReplies,
	currentDocPushSource,
	releasedAttentionRows,
} from "../attention-sweeps.ts";
import {
	type ContractDateWarningBindings,
	currentContractWarningPush,
} from "../deals/date-warnings.ts";
import {
	MORNING_DIGEST_CUTOFF_TIME,
	type MorningDigestBindings,
} from "../morning-digest.ts";
import type { DB } from "../next-database.d.ts";

type ScheduledSource =
	| ["warning"]
	| ["summary", day: string]
	| ["summary", day: string, window: string, reservedAt: string]
	| ["sweep", window: string, reservedAt: string]
	| ["partner_ask" | "doc_child_job" | "reply_draft", occurrence: string];

type ScheduledEvent = { id: string; userId: string; targetRef: string };
type ScheduledSenders = Pick<MorningDigestBindings, "ATTENTION_SWEEP_PUSH"> &
	Pick<ContractDateWarningBindings, "CONTRACT_DATE_WARNING_PUSH">;

function eventId(occurrence: string) {
	return createHash("sha256").update(occurrence).digest("hex").slice(0, 32);
}

export function scheduledAlertSenders(
	now: Date,
	enqueue: (event: ScheduledEvent) => Promise<void>,
): ScheduledSenders {
	const reservedAt = now.toISOString();
	const queue = async (userId: string, id: string, source: ScheduledSource) => {
		await enqueue({
			id,
			userId,
			// Scheduled alerts carry an internal source reference for rechecking at send time.
			targetRef: `al1_${Buffer.from(["scheduled", ...source].join("|")).toString("base64url")}`,
		});
		return undefined;
	};
	return {
		CONTRACT_DATE_WARNING_PUSH: {
			deliver: ({ user_id, warning_id }) =>
				queue(user_id, warning_id, ["warning"]),
		},
		ATTENTION_SWEEP_PUSH: {
			deliver: ({ user_id, event_key, window_at }) =>
				queue(user_id, eventId(event_key), ["sweep", window_at, reservedAt]),
			deliverInterrupt: ({ user_id, kind, event_key }) =>
				queue(user_id, eventId(`${kind}:${event_key}`), [kind, event_key]),
			deliverSummary: ({ user_id, delivery_id, summary_on, attention_sweep }) =>
				queue(
					user_id,
					delivery_id,
					attention_sweep
						? ["summary", summary_on, attention_sweep.scheduled_at, reservedAt]
						: ["summary", summary_on],
				),
		},
	};
}

export function scheduledPushSource(ref: string | null) {
	if (!ref?.startsWith("al1_")) return null;
	const [prefix, ...fields] = Buffer.from(ref.slice(4), "base64url")
		.toString("utf8")
		.split("|");
	return prefix === "scheduled" ? fields : null;
}

function currentSummary(userId: string, day: string, at: string) {
	return sql`
		select from morning_digest_preference
		where user_id = ${userId}::uuid and enabled
			and (${at}::timestamptz at time zone 'America/Chicago')::date = ${day}::date
			and (${at}::timestamptz at time zone 'America/Chicago')::time < ${MORNING_DIGEST_CUTOFF_TIME}::time
	`;
}

function currentSweep(
	tx: Transaction<DB>,
	userId: string,
	window: string,
	reservedAt: string,
	at: string,
) {
	return sql`
		select from (${releasedAttentionRows(tx, userId, at, 2)}) items
		where items.unseen and items.release_at::timestamptz = ${window}::timestamptz
		union all
		select from doc_skill_push_event e join home_update u using (user_id, event_key)
		where e.user_id = ${userId}::uuid and e.sweep_window_at = ${window}::timestamptz
			and e.reserved_at = ${reservedAt}::timestamptz
			and u.read_at is null and ${currentDocPushSource(tx, at)}
	`;
}

export async function scheduledPushStillCurrent(
	tx: Transaction<DB>,
	{
		id,
		user_id: userId,
		target_ref,
	}: { id: string; user_id: string; target_ref: string | null },
	at: string,
) {
	const source = scheduledPushSource(target_ref);
	if (!source) return true;
	const [kind, value = "", second = "", third = ""] = source;
	if (kind === "warning") return currentContractWarningPush(tx, id, userId, at);
	let eligible: ReturnType<typeof sql>;
	switch (kind) {
		case "summary":
			eligible = currentSummary(userId, value, at);
			if (second)
				eligible = sql`${eligible} union all ${currentSweep(tx, userId, second, third, at)}`;
			break;
		case "sweep":
			eligible = currentSweep(tx, userId, value, second, at);
			break;
		case "partner_ask":
			eligible = sql`
				select from (${releasedAttentionRows(tx, userId, at, 1)}) items
				where items.source_kind = 'partner_ask' and items.source_id = ${value}::uuid and items.unseen
			`;
			break;
		case "doc_child_job":
			eligible = sql`
				select from (${actionableDocFailures(userId, at)}) items
				where items.source_id = ${value}::uuid
			`;
			break;
		case "reply_draft": {
			const [draft, revision] = value.split(":");
			eligible = sql`
				select from (${actionRequiredReplies(userId, at)}) items
				where items.id = ${draft}::uuid and items.revision = ${revision}::int
			`;
			break;
		}
		default:
			return false;
	}
	const { rows } = await sql`select 1 where exists (${eligible})`.execute(tx);
	return rows.length > 0;
}
