import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import type {
	DateWarningPreferences,
	MorningSummaryPreferences,
	Preferences,
	SavePreferences,
} from "../shared/updates.ts";
import { answerNextRead, Refusal } from "./answer.ts";
import {
	defaultSweepTimes,
	lockAttentionPreferences,
	stageDocPushEvents,
} from "./attention-sweeps.ts";
import type { JsonObject } from "./database.d.ts";
import {
	DEFAULT_WARNING_DELIVERY_TIME,
	INITIAL_WARNING_OFFSETS,
	type WarningOffsetGroup,
} from "./deals/date-warnings.ts";
import {
	DEFAULT_MORNING_DIGEST_DELIVERY_TIME,
	MORNING_DIGEST_CUTOFF_TIME,
} from "./morning-digest.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import { ACTING_USER } from "./next-save.ts";
import type { DatabaseEnv } from "./reader.ts";
import {
	fit,
	isBoolean,
	isChangeId,
	isText,
	isUuid,
	optional,
	orNull,
} from "./request-shape.ts";
import { SaveRefusal } from "./save.ts";
import { latestChange } from "./seen-change.ts";

// A user with no row has chosen nothing and gets the engine's Central day.
export const defaultPartnerTimeZone = "America/Chicago";
const DEFAULTS: Omit<Preferences, "base_version"> = {
	time_zone: defaultPartnerTimeZone,
	quiet_from: null,
	quiet_until: null,
	push_to_device: false,
	sweep_times: defaultSweepTimes,
	sweep_holds_enabled: false,
};

const isClock = (value: unknown): value is string =>
	typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

async function readPreferences(
	db: Transaction<DB>,
	userId: string,
): Promise<Preferences> {
	const { rows } = await sql<typeof DEFAULTS>`
		select time_zone, to_char(quiet_from, 'HH24:MI') as quiet_from,
			to_char(quiet_until, 'HH24:MI') as quiet_until, push_to_device,
			array(select to_char(t, 'HH24:MI') from unnest(sweep_times) t) as sweep_times,
			sweep_holds_enabled
		from user_preference where user_id = ${userId}::uuid
	`.execute(db);
	const version = await latestChange(db, "user_preference", {
		user_id: userId,
	});
	return { ...(rows[0] ?? DEFAULTS), base_version: version ?? 0 };
}

const isSweepTimes = (value: unknown): value is string[] =>
	Array.isArray(value) &&
	value.length >= 1 &&
	value.length <= 4 &&
	value.every((time, i) => isClock(time) && (i === 0 || value[i - 1] < time));

const shape = {
	idempotency_key: isUuid,
	base_version: isChangeId,
	time_zone: isText,
	quiet_from: orNull(isClock),
	quiet_until: orNull(isClock),
	push_to_device: isBoolean,
	sweep_times: optional(isSweepTimes),
	sweep_holds_enabled: optional(isBoolean),
};
function parse(body: JsonObject) {
	const request = fit(body, shape, [
		"idempotency_key",
		"base_version",
		"time_zone",
		"quiet_from",
		"quiet_until",
		"push_to_device",
	]);
	if (request instanceof Refusal) return request;
	const { quiet_from, quiet_until } = request;
	// Quiet hours may run past midnight, but they cannot start and end together.
	if (
		(quiet_from === null) !== (quiet_until === null) ||
		(quiet_from !== null && quiet_from === quiet_until)
	)
		return new Refusal(400, "invalid_field_value", {
			fields: ["quiet_from", "quiet_until"],
		});
	return request;
}

async function savePreferences(tx: Transaction<DB>, request: SavePreferences) {
	const { idempotency_key: _key, base_version, ...preference } = request;
	const {
		rows: [user],
	} = await sql<{ id: string; known_zone: boolean }>`
		select ${ACTING_USER} as id, is_time_zone(${preference.time_zone}) as known_zone
	`.execute(tx);
	if (!user) throw new Error("The acting user was unavailable");
	if (!user.known_zone)
		throw new SaveRefusal(
			new Refusal(400, "invalid_field_value", { fields: ["time_zone"] }),
		);
	// A user's first save has no row to lock.
	await lockAttentionPreferences(tx, user.id);
	const current_version =
		(await latestChange(tx, "user_preference", { user_id: user.id })) ?? 0;
	if (base_version !== current_version)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { current_version }),
		);
	// Freeze queued Doc events under the preferences in effect before this save.
	await stageDocPushEvents(tx, user.id, new Date(), { locked: true });
	const {
		time_zone,
		quiet_from,
		quiet_until,
		push_to_device,
		sweep_times,
		sweep_holds_enabled,
	} = preference;
	await sql`
		insert into user_preference (user_id, time_zone, quiet_from, quiet_until, push_to_device, sweep_times, sweep_holds_enabled)
		values (${user.id}, ${time_zone}, ${quiet_from}, ${quiet_until}, ${push_to_device},
			${sweep_times ?? defaultSweepTimes}::time[], ${sweep_holds_enabled ?? false})
		on conflict (user_id) do update set (time_zone, quiet_from, quiet_until, push_to_device, sweep_times, sweep_holds_enabled) =
			(excluded.time_zone, excluded.quiet_from, excluded.quiet_until, excluded.push_to_device,
				coalesce(${sweep_times ?? null}::time[], user_preference.sweep_times),
				coalesce(${sweep_holds_enabled ?? null}::boolean, user_preference.sweep_holds_enabled))
	`.execute(tx);
	return { ok: true, ...(await readPreferences(tx, user.id)) };
}

const WARNING_GROUPS: readonly WarningOffsetGroup[] = [
	"option_notice",
	"lease_end",
	"loi_expiry",
	"other",
];

type WarningOffsetMap = Record<WarningOffsetGroup, number[]>;

function isOffsetList(value: unknown): value is number[] {
	if (!Array.isArray(value) || value.length > 10) return false;
	const seen = new Set<number>();
	for (const item of value) {
		if (
			typeof item !== "number" ||
			!Number.isInteger(item) ||
			item < 1 ||
			item > 3650 ||
			seen.has(item)
		)
			return false;
		seen.add(item);
	}
	return true;
}

function isOffsetMap(value: unknown): value is WarningOffsetMap {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return false;
	const keys = Object.keys(value);
	if (keys.length !== WARNING_GROUPS.length) return false;
	const record = value as Record<string, unknown>;
	return WARNING_GROUPS.every((group) => isOffsetList(record[group]));
}

function normalizeOffsets(offsets: WarningOffsetMap): WarningOffsetMap {
	return {
		option_notice: [...offsets.option_notice].sort((a, b) => b - a),
		lease_end: [...offsets.lease_end].sort((a, b) => b - a),
		loi_expiry: [...offsets.loi_expiry].sort((a, b) => b - a),
		other: [...offsets.other].sort((a, b) => b - a),
	};
}

function offsetsEqual(a: WarningOffsetMap, b: WarningOffsetMap) {
	return WARNING_GROUPS.every(
		(group) =>
			a[group].length === b[group].length &&
			a[group].every((value, index) => value === b[group][index]),
	);
}

type StoredWarningPreference = {
	option_notice_offsets: number[] | null;
	lease_end_offsets: number[] | null;
	loi_expiry_offsets: number[] | null;
	other_offsets: number[] | null;
	delivery_time: string | null;
	push_enabled: boolean | null;
	effective_from: string | null;
	revision: number | null;
	push_to_device: boolean;
};

const DEFAULT_OFFSETS: WarningOffsetMap = {
	option_notice: [...INITIAL_WARNING_OFFSETS.option_notice],
	lease_end: [...INITIAL_WARNING_OFFSETS.lease_end],
	loi_expiry: [...INITIAL_WARNING_OFFSETS.loi_expiry],
	other: [...INITIAL_WARNING_OFFSETS.other],
};

function formatWarningPreference(
	row?: StoredWarningPreference,
): DateWarningPreferences {
	return {
		offsets: {
			option_notice:
				row?.option_notice_offsets?.map(Number) ??
				DEFAULT_OFFSETS.option_notice,
			lease_end:
				row?.lease_end_offsets?.map(Number) ?? DEFAULT_OFFSETS.lease_end,
			loi_expiry:
				row?.loi_expiry_offsets?.map(Number) ?? DEFAULT_OFFSETS.loi_expiry,
			other: row?.other_offsets?.map(Number) ?? DEFAULT_OFFSETS.other,
		},
		delivery_time: row?.delivery_time ?? DEFAULT_WARNING_DELIVERY_TIME,
		push_enabled: row?.push_enabled ?? true,
		push_to_device: row?.push_to_device ?? false,
		effective_from: row?.effective_from
			? new Date(row.effective_from).toISOString()
			: null,
		base_version: row?.revision ?? 0,
	};
}

async function readWarningPreferences(db: Transaction<DB>, userId: string) {
	const {
		rows: [storage],
	} = await sql<{ installed: boolean }>`
		select to_regclass('next.contract_date_warning_preference') is not null as installed
	`.execute(db);
	if (!storage?.installed) {
		const {
			rows: [up],
		} = await sql<{ push_to_device: boolean }>`
			select push_to_device from user_preference where user_id = ${userId}::uuid
		`.execute(db);
		return formatWarningPreference({
			option_notice_offsets: null,
			lease_end_offsets: null,
			loi_expiry_offsets: null,
			other_offsets: null,
			delivery_time: null,
			push_enabled: null,
			effective_from: null,
			revision: null,
			push_to_device: up?.push_to_device ?? false,
		});
	}
	const { rows } = await sql<StoredWarningPreference>`
		select w.option_notice_offsets, w.lease_end_offsets, w.loi_expiry_offsets,
			w.other_offsets, to_char(w.delivery_time, 'HH24:MI') as delivery_time,
			w.push_enabled, w.effective_from::text, w.revision,
			coalesce(u.push_to_device, false) as push_to_device
		from app_user a
		left join user_preference u on u.user_id = a.id
		left join contract_date_warning_preference w on w.user_id = a.id
		where a.id = ${userId}::uuid
	`.execute(db);
	return formatWarningPreference(rows[0]);
}

const warningPreferenceShape = {
	idempotency_key: isUuid,
	base_version: isChangeId,
	offsets: isOffsetMap,
	delivery_time: optional(isClock),
	push_enabled: optional(isBoolean),
};

function parseWarningPreferences(body: JsonObject) {
	const request = fit(body, warningPreferenceShape, [
		"idempotency_key",
		"base_version",
		"offsets",
	]);
	if (request instanceof Refusal) return request;
	return { ...request, offsets: normalizeOffsets(request.offsets) };
}

type WarningPreferenceSave = Exclude<
	ReturnType<typeof parseWarningPreferences>,
	Refusal
>;

async function saveWarningPreferences(
	tx: Transaction<DB>,
	request: WarningPreferenceSave,
) {
	const {
		rows: [user],
	} = await sql<{ id: string }>`select ${ACTING_USER} as id`.execute(tx);
	if (!user) throw new Error("The acting user was unavailable");
	await sql`
		select pg_advisory_xact_lock(hashtextextended(${`contract_date_warning_preference:${user.id}`}, 0))
	`.execute(tx);
	const current = await readWarningPreferences(tx, user.id);
	if (request.base_version !== current.base_version)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", {
				current_version: current.base_version,
			}),
		);
	const deliveryTime = request.delivery_time ?? current.delivery_time;
	const pushEnabled = request.push_enabled ?? current.push_enabled;
	const scheduleChanged =
		!offsetsEqual(request.offsets, current.offsets) ||
		deliveryTime !== current.delivery_time;
	// Q23: schedule edits apply to future occurrences only; leave missed slots unsent.
	const effectiveFrom = scheduleChanged
		? new Date().toISOString()
		: current.effective_from;
	const nextRevision = current.base_version + 1;
	await sql`
		insert into contract_date_warning_preference (
			user_id, option_notice_offsets, lease_end_offsets, loi_expiry_offsets,
			other_offsets, delivery_time, push_enabled, effective_from
		)
		values (
			${user.id},
			${request.offsets.option_notice}::smallint[],
			${request.offsets.lease_end}::smallint[],
			${request.offsets.loi_expiry}::smallint[],
			${request.offsets.other}::smallint[],
			${deliveryTime}::time,
			${pushEnabled},
			${effectiveFrom}::timestamptz
		)
		on conflict (user_id) do update set
			option_notice_offsets = excluded.option_notice_offsets,
			lease_end_offsets = excluded.lease_end_offsets,
			loi_expiry_offsets = excluded.loi_expiry_offsets,
			other_offsets = excluded.other_offsets,
			delivery_time = excluded.delivery_time,
			push_enabled = excluded.push_enabled,
			effective_from = excluded.effective_from,
			revision = ${nextRevision}
	`.execute(tx);
	return {
		ok: true,
		offsets: request.offsets,
		delivery_time: deliveryTime,
		push_enabled: pushEnabled,
		push_to_device: current.push_to_device,
		effective_from: effectiveFrom,
		base_version: nextRevision,
	} satisfies DateWarningPreferences & { ok: true };
}

const isMorningClock = (value: unknown): value is string =>
	typeof value === "string" && /^(0\d|1[01]):[0-5]\d$/.test(value);

type StoredMorningSummaryPreference = {
	enabled: boolean | null;
	delivery_time: string | null;
	effective_from: string | null;
	revision: number | null;
	push_to_device: boolean;
	quiet_from: string | null;
	quiet_until: string | null;
	time_zone: string;
};

function formatMorningSummaryPreference(
	row?: StoredMorningSummaryPreference,
): MorningSummaryPreferences {
	return {
		enabled: row?.enabled ?? false,
		delivery_time: row?.delivery_time ?? DEFAULT_MORNING_DIGEST_DELIVERY_TIME,
		cutoff_time: MORNING_DIGEST_CUTOFF_TIME,
		effective_from: row?.effective_from
			? new Date(row.effective_from).toISOString()
			: null,
		revision: row?.revision ?? 0,
		push_to_device: row?.push_to_device ?? false,
		quiet_from: row?.quiet_from ?? null,
		quiet_until: row?.quiet_until ?? null,
		time_zone: row?.time_zone ?? defaultPartnerTimeZone,
	};
}

async function readMorningSummaryPreferences(
	db: Transaction<DB>,
	userId: string,
) {
	const {
		rows: [storage],
	} = await sql<{ installed: boolean }>`
		select to_regclass('next.morning_digest_preference') is not null as installed
	`.execute(db);
	if (!storage?.installed) {
		const {
			rows: [up],
		} = await sql<typeof DEFAULTS>`
			select time_zone, to_char(quiet_from, 'HH24:MI') as quiet_from,
				to_char(quiet_until, 'HH24:MI') as quiet_until, push_to_device
			from user_preference where user_id = ${userId}::uuid
		`.execute(db);
		return formatMorningSummaryPreference({
			enabled: null,
			delivery_time: null,
			effective_from: null,
			revision: null,
			push_to_device: up?.push_to_device ?? false,
			quiet_from: up?.quiet_from ?? null,
			quiet_until: up?.quiet_until ?? null,
			time_zone: up?.time_zone ?? defaultPartnerTimeZone,
		});
	}
	const { rows } = await sql<StoredMorningSummaryPreference>`
		select m.enabled, to_char(m.delivery_time, 'HH24:MI') as delivery_time,
			m.effective_from::text, m.revision,
			coalesce(u.push_to_device, false) as push_to_device,
			to_char(u.quiet_from, 'HH24:MI') as quiet_from,
			to_char(u.quiet_until, 'HH24:MI') as quiet_until,
			coalesce(u.time_zone::text, ${defaultPartnerTimeZone}) as time_zone
		from app_user a
		left join user_preference u on u.user_id = a.id
		left join morning_digest_preference m on m.user_id = a.id
		where a.id = ${userId}::uuid
	`.execute(db);
	return formatMorningSummaryPreference(rows[0]);
}

const morningSummaryPreferenceShape = {
	idempotency_key: isUuid,
	enabled: isBoolean,
	delivery_time: optional(isMorningClock),
	expected_revision: optional(isChangeId),
};

function parseMorningSummaryPreferences(body: JsonObject) {
	return fit(body, morningSummaryPreferenceShape, [
		"idempotency_key",
		"enabled",
	]);
}

type MorningSummaryPreferenceSave = Exclude<
	ReturnType<typeof parseMorningSummaryPreferences>,
	Refusal
>;

async function saveMorningSummaryPreferences(
	tx: Transaction<DB>,
	request: MorningSummaryPreferenceSave,
) {
	const {
		rows: [user],
	} = await sql<{ id: string }>`select ${ACTING_USER} as id`.execute(tx);
	if (!user) throw new Error("The acting user was unavailable");
	await sql`
		select pg_advisory_xact_lock(hashtextextended(${`morning_digest_preference:${user.id}`}, 0))
	`.execute(tx);
	const current = await readMorningSummaryPreferences(tx, user.id);
	if (
		request.expected_revision !== undefined &&
		request.expected_revision !== current.revision
	) {
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", {
				current_revision: current.revision,
			}),
		);
	}
	const deliveryTime = request.delivery_time ?? current.delivery_time;
	const scheduleChanged =
		deliveryTime !== current.delivery_time ||
		(request.enabled && !current.enabled);
	// Q24: enabling or changing the morning time applies to future slots only.
	const effectiveFrom = scheduleChanged
		? new Date().toISOString()
		: current.effective_from;
	const nextRevision = current.revision + 1;
	await sql`
		insert into morning_digest_preference (
			user_id, enabled, delivery_time, effective_from
		)
		values (
			${user.id},
			${request.enabled},
			${deliveryTime}::time,
			${effectiveFrom}::timestamptz
		)
		on conflict (user_id) do update set
			enabled = excluded.enabled,
			delivery_time = excluded.delivery_time,
			effective_from = excluded.effective_from,
			revision = ${nextRevision}
	`.execute(tx);
	return {
		ok: true,
		enabled: request.enabled,
		delivery_time: deliveryTime,
		cutoff_time: MORNING_DIGEST_CUTOFF_TIME,
		effective_from: effectiveFrom,
		revision: nextRevision,
		push_to_device: current.push_to_device,
		quiet_from: current.quiet_from,
		quiet_until: current.quiet_until,
		time_zone: current.time_zone,
	} satisfies MorningSummaryPreferences & { ok: true };
}

export const preferences = new Hono<DatabaseEnv>()
	.get("/preferences", (c) =>
		answerNextRead(c, "read-preferences", readPreferences),
	)
	.get("/preferences/contract-date-warnings", (c) =>
		answerNextRead(c, "read-preferences", readWarningPreferences),
	)
	.get("/preferences/morning-summary", (c) =>
		answerNextRead(c, "read-preferences", readMorningSummaryPreferences),
	);

export const preferenceSaves = new Hono<NextSaveEnv>()
	.post("/preferences", (c) =>
		answerNextSave(c, "save-preferences", parse, savePreferences),
	)
	.post("/preferences/contract-date-warnings", (c) =>
		answerNextSave(
			c,
			"save-contract-date-warning-preferences",
			parseWarningPreferences,
			saveWarningPreferences,
		),
	)
	.post("/preferences/morning-summary", (c) =>
		answerNextSave(
			c,
			"save-morning-summary-preferences",
			parseMorningSummaryPreferences,
			saveMorningSummaryPreferences,
		),
	);
