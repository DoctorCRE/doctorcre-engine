import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type {
	CalendarCriticalDates,
	CalendarList,
	CalendarListScope,
	CalendarListScopeChanged,
	NextCalendarCriticalDates,
} from "../../shared/calendar.ts";
import { checkFields, Refusal } from "../answer.ts";
import {
	datedPartnerSteps,
	dealStepUrl,
	type HomeStepTarget,
	homeDayAt,
	homeStepShown,
	stepCopy,
	stepRecordUrl,
	stepTargetFields,
} from "../home-steps.ts";
import type { DB } from "../next-database.d.ts";
import { readOldRecordNames } from "../old-record-names.ts";
import { asText, type Reader } from "../reader.ts";
import { isUuid } from "../uuid.ts";
import { currentDateSource } from "./date-review.ts";
import {
	POST_CLOSE_DATE_KINDS,
	readCalendarDateWarnings,
	selectDateCriticalDates,
	selectDateDeals,
} from "./date-warnings.ts";

const labels = new Map([
	["loi_expiry", "LOI expiry"],
	["option_window", "Option notice"],
	["lease_expiration", "Lease expiration"],
]);

function kindLabel(kind: string | null) {
	if (!kind) return "Critical date";
	const words = kind.replace(/[_-]+/g, " ").trim();
	return (
		labels.get(kind) ??
		(words ? words.charAt(0).toUpperCase() + words.slice(1) : "Critical date")
	);
}

function calendarDates<Row extends { kind: string | null }>(rows: Row[]) {
	return {
		schema_version: "calendar-critical-dates.v1" as const,
		critical_dates: rows.map((row) => ({
			...row,
			kind: kindLabel(row.kind),
			done: false,
		})),
	};
}

export async function readCalendarDates(
	db: Reader,
): Promise<CalendarCriticalDates> {
	const rows = await db
		.selectFrom("v_open_deal_room_board as d")
		.innerJoin("v_deal_room_critical_date as cd", "cd.deal_id", "d.id")
		.select([
			"cd.id",
			"cd.deal_id",
			"d.name as deal_name",
			"d.owner",
			"cd.kind",
		])
		.select((eb) => asText(eb.ref("cd.due_on")).as("due_on"))
		.where("d.operating_state", "=", "active")
		.where("cd.status", "=", "open")
		.distinct()
		.orderBy("due_on")
		.orderBy("cd.id")
		.execute();
	return calendarDates(rows);
}

export async function readNextCalendarDates(
	db: Transaction<DB>,
	viewerId: string,
	now = new Date().toISOString(),
): Promise<NextCalendarCriticalDates | Refusal> {
	const viewer = await db
		.selectFrom("app_user")
		.select("is_account_partner")
		.select(homeDayAt(sql`${now}::timestamptz`).as("today"))
		.where("id", "=", viewerId)
		.executeTakeFirst();
	if (!viewer?.is_account_partner)
		return new Refusal(403, "AUTHORIZATION_REFUSED");
	// Collect eligible IDs once. Joining deal_state directly loops over dates once per deal.
	const rows = await db
		.with("date_deals", () =>
			selectDateDeals(db).select(["d.id", "state.cohort"]),
		)
		.selectFrom("critical_date as cd")
		.innerJoin("deal as d", "d.id", "cd.deal_id")
		.innerJoin("app_user as owner", "owner.id", "d.owner_user_id")
		.select([
			"cd.id",
			"cd.deal_id",
			"d.name as deal_name",
			"owner.slug as owner",
			"cd.kind",
		])
		.select((eb) => [
			eb.lit(false).as("movable"),
			asText(eb.ref("cd.due_on")).as("due_on"),
			eb
				.case("cd.status")
				.when("open")
				.then<"confirmed">("confirmed")
				.else<"proposed">("proposed")
				.end()
				.as("status"),
		])
		.where("cd.status", "in", ["open", "proposed"])
		.where(
			"cd.deal_id",
			"=",
			sql<string>`any(case when cd.status = 'open'
					and cd.kind in (${sql.join(POST_CLOSE_DATE_KINDS)})
					and cd.due_on >= ${viewer.today}::date
				then array(select id from date_deals)
				else array(select id from date_deals where cohort = 'open')
			end)`,
		)
		.where(sql<boolean>`(cd.status = 'open' or ${currentDateSource})`)
		.distinct()
		.orderBy("due_on")
		.orderBy("cd.id")
		.execute();
	return {
		...calendarDates(rows),
		next_steps: await readCalendarSteps(db, now),
		date_warnings: await readCalendarDateWarnings(db, viewer.today),
	};
}

const hasClientRole = sql<boolean>`exists (
	select from party_role r where r.party_id = s.party_id and r.role = 'client'
)`;
const clientUrl = (partyId: string) => `/clients?record=${partyId}`;

type CalendarStep = Parameters<typeof stepRecordUrl>[0] &
	HomeStepTarget & {
		what: string;
		context_label: string;
		item_title: string | null;
		owner: string;
		record_id: string;
		change_id: string;
		has_client_role: boolean;
		has_lead_role: boolean;
		due_on: string;
		display_on: string;
		days_late: number;
	};

function recordKind(step: CalendarStep) {
	if (step.deal_id) return "deal";
	if (step.property_id) return "building";
	if (step.has_vendor_role) return "vendor";
	return step.has_client_role ? "client" : "lead";
}

async function readCalendarSteps(db: Transaction<DB>, now: string) {
	const at = sql`${now}::timestamptz`;
	const today = homeDayAt(at);
	// Materialize visible steps once so the security-barrier change view runs one batched lookup.
	const { rows } = await sql<CalendarStep>`
		with step_rows as materialized (
			select s.id, s.what, s.item_title, u.slug as owner, s.deal_id, s.party_id, s.property_id,
				coalesce(s.deal_id, s.party_id, s.property_id) as record_id,
				${hasClientRole} as has_client_role,
				exists (select from party_role r where r.party_id = s.party_id and r.role = 'lead') as has_lead_role,
				${stepTargetFields(db, today)}, s.due_on::text as due_on,
				greatest(s.due_on, ${today})::text as display_on,
				greatest(${today} - s.due_on, 0) as days_late
			${datedPartnerSteps(at)}
		), step_changes as (
			select c.record, max(c.id) as change_id
			from change c
			where c.table_name = 'next_step'
				and c.record = any(array(select jsonb_build_object('id', sr.id) from step_rows sr))
			group by c.record
		)
		select sr.*, coalesce(sc.change_id, 0) as change_id
		from step_rows sr
		left join step_changes sc on sc.record = jsonb_build_object('id', sr.id)
		order by sr.due_on::date, sr.id
	`.execute(db);
	const shown = rows.filter(
		(step) => homeStepShown(step) || step.has_lead_role,
	);
	const names = await readOldRecordNames(
		db,
		shown.map(({ what }) => what),
	);
	return shown.map((step): NextCalendarCriticalDates["next_steps"][number] => {
		const { title, instruction } = stepCopy(step, names);
		const record_kind = recordKind(step);
		return {
			id: step.id,
			change_id: Number(step.change_id),
			movable: true,
			what: title,
			why: instruction,
			owner: step.owner,
			record_kind,
			record_id: step.record_id,
			record_label: step.context_label,
			due_on: step.due_on,
			display_on: step.display_on,
			days_late: step.days_late,
			open_url:
				record_kind === "client"
					? clientUrl(step.record_id)
					: record_kind === "lead" && !step.prospect
						? `/leads?lead=${step.record_id}`
						: stepRecordUrl(step),
		};
	});
}

const listOwner = z.enum(["both", "joe", "dell"]) satisfies z.ZodType<
	CalendarListScope["owner"]
>;
const listGroup = z.enum(["time", "deal"]) satisfies z.ZodType<
	CalendarListScope["group"]
>;
const listSourceKind = z.enum(["next_step", "critical_date"]);
const listId = z.string().refine(isUuid);
const listSource = z.tuple([listSourceKind, listId]);
const cursorText = z.string().refine((value) => !value.includes("\0"));
const listCursor = z.object({
	owner: listOwner,
	group: listGroup,
	as_of: z.iso.date(),
	group_rank: z.int().min(0).max(5),
	group_key: cursorText,
	group_label: cursorText,
	due_on: z.iso.date().nullable(),
	source_kind: listSourceKind,
	id: listId,
});
type ListCursor = z.infer<typeof listCursor>;

function decodeListCursor(value: string): unknown {
	try {
		return JSON.parse(Buffer.from(value, "base64url").toString());
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
		return null;
	}
}

const listQuery = z.object({
	owner: listOwner.default("both"),
	group: listGroup.default("time"),
	limit: z
		.string()
		.regex(/^\d+$/)
		.transform(Number)
		.pipe(z.int().min(1).max(100))
		.default(50),
	cursor: z.base64url().transform(decodeListCursor).pipe(listCursor).optional(),
	source: z
		.string()
		.transform((value) => value.split(":"))
		.pipe(listSource)
		.optional(),
});
type ListInput = z.infer<typeof listQuery>;

export function parseCalendarList(params: URLSearchParams) {
	const refused = checkFields(params, Object.keys(listQuery.shape));
	if (refused) return refused;
	for (const name of params.keys()) {
		if (params.getAll(name).length > 1)
			return new Refusal(400, "invalid_field_value", { fields: [name] });
	}
	const parsed = listQuery.safeParse(Object.fromEntries(params));
	if (!parsed.success)
		return new Refusal(400, "invalid_field_value", {
			fields: parsed.error.issues.map((issue) => issue.path[0]),
		});
	if (parsed.data.cursor && parsed.data.source)
		return new Refusal(400, "invalid_field_value", { fields: ["source"] });
	return parsed.data;
}

type ListRow = Omit<ListCursor, "owner" | "group" | "as_of"> & {
	owner: string | null;
	what: string;
	item_title: string | null;
	hold_until: string | null;
	record_kind: "deal" | "lead" | "client" | "vendor" | "party" | "building";
	record_id: string;
	record_label: string;
};

const timeGroups = [
	["late", "Late"],
	["today", "Today"],
	["this_week", "This week"],
	["next_week", "Next week"],
	["later", "Later"],
	["no_date", "No date"],
];

function calendarListGroups(group: ListInput["group"], today: string) {
	if (group === "deal")
		return sql`
		select eligible.*,
			case when unassigned then 1 when record_kind = 'deal' then 0 else 2 end as group_rank,
			case when unassigned then 'unassigned' when record_kind = 'deal' then 'deal:' || record_id
				else 'other_records' end as group_key,
			case when unassigned then 'Unassigned' when record_kind = 'deal' then record_label
				else 'Other records' end as group_label
		from eligible
	`;
	const monday = sql`date_trunc('week', ${today}::date::timestamp)::date`;
	return sql`
		select ranked.*,
			(${timeGroups.map(([key]) => key)}::text[])[group_rank + 1] as group_key,
			(${timeGroups.map(([, label]) => label)}::text[])[group_rank + 1] as group_label
		from (
			select eligible.*, case
				when due_on is null then 5
				when due_on < ${today}::date then 0
				when due_on = ${today}::date then 1
				when due_on <= ${monday} + 4 then 2
				when due_on <= ${monday} + 11 then 3
				else 4
			end as group_rank
			from eligible
		) ranked
	`;
}

async function readListRows(
	db: Transaction<DB>,
	{ owner, group, limit, cursor, source }: ListInput,
	today: string,
) {
	const criticalDates = selectDateCriticalDates(db, today)
		.innerJoin("app_user as owner", "owner.id", "d.owner_user_id")
		.where("cd.status", "=", "open")
		.where(sql<boolean>`isfinite(cd.due_on) and cd.due_on >= ${today}::date`)
		.select([
			sql<string>`'critical_date'`.as("source_kind"),
			"cd.id",
			"cd.kind as what",
			sql<null>`null`.as("item_title"),
			sql<null>`null`.as("hold_until"),
			"cd.due_on",
			"owner.slug as owner",
			sql<boolean>`false`.as("unassigned"),
			"d.id as record_id",
			"d.name as record_label",
			sql<string>`'deal'`.as("record_kind"),
		]);
	const order = sql`group_rank, group_label collate "C", group_key collate "C",
		coalesce(due_on, 'infinity'::date), source_kind collate "C", id`;
	const after = cursor
		? sql`where (${order}) > (${cursor.group_rank}, ${cursor.group_label}, ${cursor.group_key},
			coalesce(${cursor.due_on}::date, 'infinity'::date), ${cursor.source_kind}, ${cursor.id}::uuid)`
		: sql``;
	const { rows } = await sql<ListRow>`
		with candidates as (
			select 'next_step' as source_kind, s.id, s.what, s.item_title, s.hold_until,
				case when isfinite(s.due_on) then s.due_on end as due_on,
				u.slug as owner, s.owner_party_id is null as unassigned,
				coalesce(s.deal_id, s.party_id, s.property_id) as record_id,
				coalesce(d.name, p.name, property.name, property.address) as record_label,
				case when s.deal_id is not null then 'deal'
					when s.property_id is not null then 'building'
					when exists (select from party_role r where r.party_id = s.party_id and r.role = 'vendor') then 'vendor'
					when ${hasClientRole} then 'client'
					when exists (select from party_role r where r.party_id = s.party_id and r.role = 'lead') then 'lead'
					else 'party' end as record_kind
			from next_step s
			left join app_user u on u.id = s.owner_party_id
			left join deal d on d.id = s.deal_id
			left join party p on p.id = s.party_id
			left join property on property.id = s.property_id
			where s.status = 'open'
			union all
			${criticalDates}
		), eligible as (
			select * from candidates where ${owner} = 'both' or owner = ${owner}
		), grouped as (
			${calendarListGroups(group, today)}
		)
		select source_kind, id, what, item_title, hold_until::text, due_on::text, owner,
			record_kind, record_id, record_label, group_rank, group_key, group_label
		from grouped
		${source ? sql`where source_kind = ${source[0]} and id = ${source[1]}::uuid` : after}
		order by ${order}
		limit ${source ? 1 : limit + 1}
	`.execute(db);
	return rows;
}

function listDestination(
	row: Pick<ListRow, "id" | "record_kind" | "record_id" | "source_kind">,
) {
	const { id, record_kind, record_id, source_kind } = row;
	const urls = {
		deal:
			source_kind === "next_step"
				? dealStepUrl(record_id, id)
				: `/deals?deal=${record_id}`,
		lead: `/leads?lead=${record_id}`,
		client: clientUrl(record_id),
		vendor: `/vendors?record=${record_id}`,
		party: `/relationships?node=party:${record_id}&step=${id}`,
		building: null,
	};
	return {
		beside:
			record_kind === "party" || record_kind === "building"
				? null
				: `${record_kind}:${record_id}`,
		beside_source: `${source_kind}:${id}`,
		open_url: urls[record_kind],
	};
}

export async function readCalendarList(
	db: Transaction<DB>,
	viewerId: string,
	input: ListInput,
	now = new Date().toISOString(),
): Promise<CalendarList | Refusal> {
	const viewer = await db
		.selectFrom("app_user")
		.select(homeDayAt(sql`${now}::timestamptz`).as("as_of"))
		.where("id", "=", viewerId)
		.where("is_account_partner", "=", true)
		.executeTakeFirst();
	if (!viewer) return new Refusal(403, "AUTHORIZATION_REFUSED");

	const { as_of } = viewer;
	const { owner, group, limit, cursor, source } = input;
	if (
		cursor &&
		(cursor.as_of !== as_of || cursor.owner !== owner || cursor.group !== group)
	)
		return new Refusal(409, "invalid_field_value", {
			fields: ["cursor"],
			reason:
				"cursor_scope_changed" satisfies CalendarListScopeChanged["reason"],
		});

	const rows = await readListRows(db, input, as_of);
	if (source && !rows.length) return new Refusal(404, "not_found");
	const hasMore = rows.length > limit;
	const page = rows.slice(0, limit);
	const last = page.at(-1);
	const names = await readOldRecordNames(
		db,
		page
			.filter((row) => row.source_kind === "next_step")
			.map((row) => row.what),
	);
	return {
		schema_version: "calendar-list.v1",
		as_of,
		items: page.map(({ group_rank: _rank, what, item_title, ...row }) => ({
			...row,
			...(row.source_kind === "next_step"
				? stepCopy({ what, item_title }, names)
				: { title: kindLabel(what), instruction: null }),
			...listDestination(row),
		})),
		next_cursor:
			hasMore && last
				? Buffer.from(
						JSON.stringify({
							owner,
							group,
							as_of,
							group_rank: last.group_rank,
							group_key: last.group_key,
							group_label: last.group_label,
							due_on: last.due_on,
							source_kind: last.source_kind,
							id: last.id,
						} satisfies ListCursor),
					).toString("base64url")
				: null,
	};
}
