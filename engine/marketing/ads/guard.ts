import { sql, type Transaction } from "kysely";
import {
	type SpendMeasure,
	spendMeasure,
} from "../../../shared/marketing-ads.ts";
import { failureKind } from "../../failure.ts";
import { nextTransaction } from "../../next-connection.ts";
import type { DB } from "../../next-database.d.ts";
import { coveredDay, deliveryEnd, monthCommitment } from "./commitment.ts";
import { metaAccess, type PaidAdsBindings, runAdLauncher } from "./launcher.ts";
import {
	type MetaAdsAccess,
	readEffectiveStatus,
	readInsights,
	setStatus,
} from "./meta-ads.ts";
import { moveAd, settleControl } from "./transitions.ts";

const pageSize = 20;
const endGraceMs = 24 * 60 * 60_000;

type Control = "pause" | "resume" | "stop";
type GuardReason =
	| "meta_disapproved"
	| "monthly_ceiling"
	| "lifetime_cap"
	| "daily_cap";

export type GuardAction =
	| "skip"
	| "retry:pause"
	| "retry:stop"
	| `stop:${Exclude<GuardReason, "daily_cap">}`
	| "pause:daily_cap"
	| "end"
	| "none";

export type SpendFigures = {
	status: string;
	ends_at: string;
	lifetime_cap_cents: number;
	daily_cap_cents: number;
	spend_total_cents: number;
	spend_today_cents: number;
	month_spend_cents: number;
	month_ceiling_cents: number | null;
	/** Every approved total cap and stopped ad's spend the month can still be charged. */
	month_commitment_cents: number;
	measure: SpendMeasure;
};

/** Sending ACTIVE needs room under the month's ceiling for every ad that can still spend. */
export const overCeiling = ({
	month_spend_cents,
	month_ceiling_cents,
	month_commitment_cents,
}: SpendFigures) =>
	month_ceiling_cents === null ||
	month_spend_cents >= month_ceiling_cents ||
	month_commitment_cents > month_ceiling_cents;

export function guardAction({
	status,
	now,
	ends_at,
	lifetime_cap_cents,
	daily_cap_cents,
	spend_total_cents,
	spend_today_cents,
	month_spend_cents,
	month_ceiling_cents,
	meta_status,
	pending_control,
}: SpendFigures & {
	now: string;
	meta_status: string | null;
	pending_control: Control | null;
}): GuardAction {
	if (status !== "live" && status !== "paused") return "skip";
	if (pending_control === "pause" || pending_control === "stop")
		return `retry:${pending_control}`;
	if (meta_status === "DISAPPROVED") return "stop:meta_disapproved";
	if (month_ceiling_cents === null || month_spend_cents >= month_ceiling_cents)
		return "stop:monthly_ceiling";
	if (spend_total_cents >= lifetime_cap_cents) return "stop:lifetime_cap";
	if (Date.parse(now) >= Date.parse(ends_at) + endGraceMs) return "end";
	if (status === "live" && spend_today_cents >= daily_cap_cents)
		return "pause:daily_cap";
	return "none";
}

type FigureRow = SpendFigures & {
	id: string;
	control_id: string | null;
	pending_control: Control | null;
};

// Every figure is the latest reading of each Central day, as PA-1 and PA-4 count them.
export async function spendFigures(
	tx: Transaction<DB>,
	at: Date,
	ids: readonly string[],
): Promise<FigureRow[]> {
	const { rows } = await sql<
		Record<
			| Exclude<keyof SpendFigures, "measure">
			| "id"
			| "control_id"
			| "activated_at"
			| "final_at"
			| "ended_at"
			| "read_at"
			| "day_read_at",
			string | null
		> & {
			pending_control: Control | null;
		}
	>`
		with month as (
			select day, date_trunc('month', day::timestamp)::date as first_day,
				(date_trunc('month', day::timestamp) + interval '1 month')::date as next_month
			from (select (${at.toISOString()}::timestamptz at time zone 'America/Chicago')::date as day) today
		), month_spend as (
			select coalesce(sum(spend_cents), 0) as cents from (
				select distinct on (r.ad_id, r.day) r.spend_cents
				from ad_spend_reading r cross join month m
				where r.day >= m.first_day and r.day < m.next_month
				order by r.ad_id, r.day, r.read_at desc
			) latest
		), committed as (
			select ${monthCommitment(sql.ref("month.first_day"))} as cents from month
		)
		select a.id, a.status, to_jsonb(v.ends_at)#>>'{}' as ends_at,
			v.lifetime_cap_cents::text, v.daily_cap_cents::text,
			spend.total_cents::text as spend_total_cents, spend.today_cents::text as spend_today_cents,
			ms.cents::text as month_spend_cents, ceiling.ceiling_cents::text as month_ceiling_cents,
			committed.cents::text as month_commitment_cents,
			ctrl.id as control_id, ctrl.action as pending_control,
			to_jsonb(activated.recorded_at)#>>'{}' as activated_at, to_jsonb(a.final_at)#>>'{}' as final_at,
			to_jsonb(ended.at)#>>'{}' as ended_at, to_jsonb(spend.read_at)#>>'{}' as read_at,
			to_jsonb(spend.day_read_at)#>>'{}' as day_read_at
		from ad a
		join ad_approval ap on ap.ad_id = a.id
		join ad_version v on (v.ad_id, v.version) = (ap.ad_id, ap.version)
		cross join month m
		cross join month_spend ms
		cross join committed
		left join ad_spend_ceiling ceiling on ceiling.month = m.first_day
		left join ad_control ctrl on ctrl.ad_id = a.id and ctrl.outcome = 'pending'
		left join ad_handoff activated on activated.ad_id = a.id and activated.step = 'activated'
		cross join lateral (select ${deliveryEnd("a", "v")} as at) ended
		cross join lateral (
			select coalesce(sum(r.spend_cents), 0) as total_cents,
				coalesce(sum(r.spend_cents) filter (where r.day = m.day), 0) as today_cents,
				max(r.read_at) as read_at,
				max(r.read_at) filter (where r.day = ${coveredDay(sql.ref("ended.at"), sql.ref("m.day"))}) as day_read_at
			from (select distinct on (day) day, spend_cents, read_at from ad_spend_reading
				where ad_id = a.id order by day, read_at desc) r
		) spend
		where a.id = any(${ids}::uuid[])
		order by a.id
		limit ${ids.length}
	`.execute(tx);
	return rows.map((row) => ({
		id: String(row.id),
		status: String(row.status),
		ends_at: String(row.ends_at),
		lifetime_cap_cents: Number(row.lifetime_cap_cents),
		daily_cap_cents: Number(row.daily_cap_cents),
		spend_total_cents: Number(row.spend_total_cents),
		spend_today_cents: Number(row.spend_today_cents),
		month_spend_cents: Number(row.month_spend_cents),
		month_ceiling_cents:
			row.month_ceiling_cents === null ? null : Number(row.month_ceiling_cents),
		month_commitment_cents: Number(row.month_commitment_cents),
		control_id: row.control_id,
		pending_control: row.pending_control,
		measure: spendMeasure({ ...row, now: at }),
	}));
}

export function supersedePending(
	tx: Transaction<DB>,
	ad_ids: readonly string[],
) {
	return settleControl(tx, "superseded").where("ad_id", "in", ad_ids).execute();
}

export type PendingControl = {
	id: string;
	ad_id: string;
	action: "pause" | "stop";
};

type ControlState = {
	id: string;
	action: string;
	outcome: string;
	campaign_id: string | null;
	archived: boolean;
	leased: boolean;
};

async function tellMeta(
	access: MetaAdsAccess | undefined,
	control: ControlState,
): Promise<boolean> {
	const { campaign_id } = control;
	if (control.action === "stop") {
		if (control.archived) return true;
		// A launch still holding its lease may yet make a campaign to archive.
		if (!campaign_id) return !control.leased;
	} else if (!campaign_id) {
		return true;
	}
	if (!access) return false;
	const sent = await setStatus(access, {
		object_id: campaign_id,
		status: control.action === "stop" ? "ARCHIVED" : "PAUSED",
	});
	return sent.outcome === "ok";
}

// Pause and stop are already saved; Meta is told outside any transaction and the
// outcome settled after. A control Meta has not confirmed stays pending for the next minute.
export async function sendControls(
	connection: string,
	access: MetaAdsAccess | undefined,
	controls: readonly PendingControl[],
) {
	const outcomes = new Map<string, "applied" | "pending">();
	if (!controls.length) return outcomes;
	const states = await nextTransaction(connection, "job", (tx) =>
		tx
			.selectFrom("ad_control as c")
			.innerJoin("ad as a", "a.id", "c.ad_id")
			.leftJoin("ad_handoff as campaign", (join) =>
				join
					.onRef("campaign.ad_id", "=", "c.ad_id")
					.on("campaign.step", "=", "campaign"),
			)
			.leftJoin("ad_handoff as archived", (join) =>
				join
					.onRef("archived.ad_id", "=", "c.ad_id")
					.on("archived.step", "=", "archived"),
			)
			.select([
				"c.id",
				"c.ad_id",
				"c.action",
				"c.outcome",
				"campaign.external_id as campaign_id",
				sql<boolean>`archived.ad_id is not null`.as("archived"),
				sql<boolean>`coalesce(a.launch_claimed_until > now(), false)`.as(
					"leased",
				),
			])
			.where(
				"c.id",
				"in",
				controls.map(({ id }) => id),
			)
			.orderBy("c.id")
			.limit(controls.length)
			.execute(),
	);
	const applied: (ControlState & { ad_id: string })[] = [];
	for (const state of states) {
		outcomes.set(state.id, state.outcome === "applied" ? "applied" : "pending");
		if (state.outcome === "pending" && (await tellMeta(access, state)))
			applied.push(state);
	}
	if (!applied.length) return outcomes;
	await nextTransaction(connection, "save", async (tx) => {
		const archives = applied.flatMap(({ ad_id, action, campaign_id }) =>
			action === "stop" && campaign_id
				? [{ ad_id, step: "archived", external_id: campaign_id }]
				: [],
		);
		if (archives.length)
			await tx
				.insertInto("ad_handoff")
				.values(archives)
				.onConflict((conflict) =>
					conflict.columns(["ad_id", "step"]).doNothing(),
				)
				.execute();
		const settled = await settleControl(tx, "applied")
			.where(
				"id",
				"in",
				applied.map(({ id }) => id),
			)
			.returning("id")
			.execute();
		for (const { id } of settled) outcomes.set(id, "applied");
	});
	return outcomes;
}

async function recordGuardControl(
	connection: string,
	ad_id: string,
	action: "stop" | "pause",
	guard_reason: GuardReason,
): Promise<PendingControl | undefined> {
	return nextTransaction(connection, "save", async (tx) => {
		const moved = await moveAd(
			tx,
			action === "stop"
				? { status: "stopped", reason: guard_reason, final_at: sql`now()` }
				: { status: "paused" },
		)
			.where("id", "=", ad_id)
			.where("status", "in", action === "stop" ? ["live", "paused"] : ["live"])
			.executeTakeFirst();
		if (!moved.numUpdatedRows) return;
		await supersedePending(tx, [ad_id]);
		const { id } = await tx
			.insertInto("ad_control")
			.values({ ad_id, action, guard_reason })
			.returning("id")
			.executeTakeFirstOrThrow();
		return { id, ad_id, action };
	});
}

function endAd(connection: string, ad_id: string) {
	return nextTransaction(connection, "save", async (tx) => {
		const ended = await moveAd(tx, { status: "ended", final_at: sql`now()` })
			.where("id", "=", ad_id)
			.where("status", "in", ["live", "paused"])
			.executeTakeFirst();
		if (ended.numUpdatedRows) await supersedePending(tx, [ad_id]);
	});
}

async function guardDecision(
	connection: string,
	row: FigureRow,
	at: Date,
	meta_status: string | null,
): Promise<PendingControl | undefined> {
	// A stop moves the ad to stopped before Meta confirms, so its resend is decided here.
	const action =
		row.status === "stopped" && row.pending_control === "stop"
			? "retry:stop"
			: guardAction({ ...row, now: at.toISOString(), meta_status });
	switch (action) {
		case "retry:pause":
		case "retry:stop":
			return row.control_id
				? {
						id: row.control_id,
						ad_id: row.id,
						action: action === "retry:stop" ? "stop" : "pause",
					}
				: undefined;
		case "stop:meta_disapproved":
		case "stop:monthly_ceiling":
		case "stop:lifetime_cap":
			return recordGuardControl(
				connection,
				row.id,
				"stop",
				action.slice("stop:".length) as Exclude<GuardReason, "daily_cap">,
			);
		case "pause:daily_cap":
			return recordGuardControl(connection, row.id, "pause", "daily_cap");
		case "end":
			await endAd(connection, row.id);
			return;
		case "none":
		case "skip":
			return;
	}
}

function guardPage(connection: string, at: Date, after: string | undefined) {
	return nextTransaction(connection, "job", async (tx) => {
		const page = tx
			.selectFrom("ad as a")
			.select("a.id")
			.where((eb) =>
				eb.or([
					eb("a.status", "in", ["live", "paused"]),
					eb.and([
						eb("a.status", "=", "stopped"),
						eb.exists(
							eb
								.selectFrom("ad_control as c")
								.select("c.id")
								.whereRef("c.ad_id", "=", "a.id")
								.where("c.outcome", "=", "pending")
								.where("c.action", "=", "stop"),
						),
					]),
				]),
			)
			.orderBy("a.id")
			.limit(pageSize);
		const ids = (
			await (after ? page.where("a.id", ">", after) : page).execute()
		).map(({ id }) => id);
		return { ids, rows: ids.length ? await spendFigures(tx, at, ids) : [] };
	});
}

async function runGuardRow(
	connection: string,
	row: FigureRow,
	at: Date,
	metaStatuses: ReadonlyMap<string, string>,
) {
	try {
		return await guardDecision(
			connection,
			row,
			at,
			metaStatuses.get(row.id) ?? null,
		);
	} catch (error) {
		console.warn("Ad guard failed:", {
			ad_id: row.id,
			error: failureKind(error),
		});
		return undefined;
	}
}

export async function runGuard(
	env: PaidAdsBindings,
	at: Date,
	metaStatuses: ReadonlyMap<string, string>,
	fetcher: typeof fetch = fetch,
) {
	const connection = env.DATABASE_WRITER?.connectionString;
	if (!connection) return;
	const access = metaAccess(env, fetcher);
	let after: string | undefined;
	for (;;) {
		const { ids, rows } = await guardPage(connection, at, after);
		const controls: PendingControl[] = [];
		for (const row of rows) {
			const control = await runGuardRow(connection, row, at, metaStatuses);
			if (control) controls.push(control);
		}
		await sendControls(connection, access, controls);
		if (ids.length < pageSize) return;
		after = ids.at(-1);
	}
}

type ReadingAd = {
	id: string;
	campaign_id: string;
	meta_ad_id: string;
	since: string;
	until: string;
};

const centralDayFormat = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Chicago",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
});

function centralDay(value: string | Date) {
	return centralDayFormat.format(
		typeof value === "string" ? new Date(value) : value,
	);
}

function readingPage(connection: string, at: Date, after: string | undefined) {
	const now = at.toISOString();
	const until = centralDay(at);
	return nextTransaction(connection, "job", async (tx) => {
		const page = tx
			.selectFrom("ad as a")
			.innerJoin("ad_handoff", (join) =>
				join
					.onRef("ad_handoff.ad_id", "=", "a.id")
					.on("ad_handoff.step", "=", "activated"),
			)
			.innerJoin("ad_handoff as campaign", (join) =>
				join
					.onRef("campaign.ad_id", "=", "a.id")
					.on("campaign.step", "=", "campaign"),
			)
			.innerJoin("ad_handoff as meta_ad", (join) =>
				join.onRef("meta_ad.ad_id", "=", "a.id").on("meta_ad.step", "=", "ad"),
			)
			.select([
				"a.id",
				"campaign.external_id as campaign_id",
				"meta_ad.external_id as meta_ad_id",
				"ad_handoff.recorded_at",
			])
			.where((eb) =>
				eb.or([
					eb("a.final_at", "is", null),
					eb(
						"a.final_at",
						">",
						sql<string>`${now}::timestamptz - interval '72 hours'`,
					),
				]),
			)
			.orderBy("a.id")
			.limit(pageSize);
		const rows = await (after
			? page.where("a.id", ">", after)
			: page
		).execute();
		return rows.map(({ id, campaign_id, meta_ad_id, recorded_at }) => ({
			id,
			campaign_id,
			meta_ad_id,
			since: centralDay(recorded_at),
			until,
		}));
	});
}

async function readAd(
	connection: string,
	access: MetaAdsAccess,
	ad: ReadingAd,
	at: Date,
	metaStatuses: Map<string, string>,
) {
	const insights = await readInsights(access, ad);
	const status = await readEffectiveStatus(access, { ad_id: ad.meta_ad_id });
	if (status.outcome === "ok") metaStatuses.set(ad.id, status.value);
	if (insights.outcome === "rejected") {
		console.warn("ads_reading_rejected", { ad_id: ad.id });
		return;
	}
	if (insights.outcome !== "ok" || !insights.value.length) return;
	const read_at = at.toISOString();
	await nextTransaction(connection, "save", (tx) =>
		tx
			.insertInto("ad_spend_reading")
			.values(
				insights.value.map(({ day, ...figures }) => ({
					ad_id: ad.id,
					day,
					read_at,
					...figures,
				})),
			)
			.onConflict((conflict) =>
				conflict.columns(["ad_id", "day", "read_at"]).doNothing(),
			)
			.execute(),
	);
}

async function readOneAd(
	connection: string,
	access: MetaAdsAccess,
	ad: ReadingAd,
	at: Date,
	metaStatuses: Map<string, string>,
) {
	try {
		await readAd(connection, access, ad, at, metaStatuses);
	} catch (error) {
		console.warn("Ad spend reading failed:", {
			ad_id: ad.id,
			error: failureKind(error),
		});
	}
}

// Returns each read ad's Meta effective status for the guard pass in the same run.
export async function readSpend(
	env: PaidAdsBindings,
	at: Date,
	fetcher: typeof fetch = fetch,
) {
	const metaStatuses = new Map<string, string>();
	const connection = env.DATABASE_WRITER?.connectionString;
	const access = metaAccess(env, fetcher);
	if (!connection || !access) return metaStatuses;
	let after: string | undefined;
	for (;;) {
		const page = await readingPage(connection, at, after);
		for (const ad of page)
			await readOneAd(connection, access, ad, at, metaStatuses);
		if (page.length < pageSize) return metaStatuses;
		after = page.at(-1)?.id;
	}
}

const warn = (job: string) => (error: unknown) => {
	console.warn(`${job} failed:`, failureKind(error));
};

export async function runPaidAds(
	env: PaidAdsBindings,
	scheduledAt: Date,
	fetcher: typeof fetch = fetch,
) {
	await runAdLauncher(env, scheduledAt, fetcher).catch(warn("Ad launcher"));
	const metaStatuses =
		scheduledAt.getUTCMinutes() % 15 === 0
			? await readSpend(env, scheduledAt, fetcher).catch((error: unknown) => {
					warn("Ad spend readings")(error);
					return new Map<string, string>();
				})
			: new Map<string, string>();
	await runGuard(env, scheduledAt, metaStatuses, fetcher).catch(
		warn("Ad spend guard"),
	);
}
