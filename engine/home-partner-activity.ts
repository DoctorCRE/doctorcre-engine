import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import type {
	PartnerActivityFeed,
	PartnerActivityItem,
	PartnerActivityKind,
} from "../shared/partner-activity.ts";
import { answerNextRead, isoMillis } from "./answer.ts";
import type { DB } from "./next-database.d.ts";
import { isOrdinaryStep } from "./ordinary-step.ts";
import type { DatabaseEnv } from "./reader.ts";

const PARTNER_ACTIVITY_LIMIT = 20;
const SUMMARY_MAX = 120;
const UUID_PREFIX = /^[0-9a-f]{8}-[0-9a-f]{4}-/i;

type PartnerActivityRow = {
	id: string;
	kind: PartnerActivityKind;
	subkind: string | null;
	partner_slug: string;
	partner_party_name: string;
	deal_id: string;
	deal_name: string;
	detail: string | null;
	occurred_at: string;
	total: number;
};

function partnerDisplayName(slug: string, partyName: string): string {
	if (slug === "joe") return "Joe";
	if (slug === "dell") return "Dell";
	const first = partyName.trim().split(/\s+/u)[0] ?? "";
	if (!first || first.includes("@") || UUID_PREFIX.test(first))
		return "Partner";
	return first;
}

function compactText(text: string | null): string {
	const cleaned = (text ?? "").replace(/\s+/gu, " ").trim();
	const chars = [...cleaned];
	if (chars.length <= SUMMARY_MAX) return cleaned;
	return `${chars
		.slice(0, SUMMARY_MAX - 1)
		.join("")
		.trimEnd()}…`;
}

function summarize(row: PartnerActivityRow): string {
	const detail = compactText(row.detail);
	switch (row.kind) {
		case "phase_move":
			return detail ? `Moved to ${detail}` : "Moved phase";
		case "step_done":
			return detail ? `Completed: ${detail}` : "Completed a next step";
		case "deal_note":
			return row.subkind === "call" ? "Logged a call" : "Logged a note";
		case "document_filed":
			if (row.subkind && row.subkind !== "Other")
				return detail
					? `Filed ${row.subkind}: ${detail}`
					: `Filed ${row.subkind}`;
			return detail ? `Filed ${detail}` : "Filed a document";
	}
}

export async function readHomePartnerActivity(
	db: Transaction<DB>,
	viewerId: string,
	nowIso = new Date().toISOString(),
): Promise<PartnerActivityFeed> {
	const cutoff = sql`${nowIso}::timestamptz - interval '48 hours'`;
	const { rows } = await sql<PartnerActivityRow>`
		with events as (
			select
				'phase:' || m.deal_id::text || ':' || to_char(m.happened_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as id,
				'phase_move'::text as kind,
				null::text as subkind,
				u.slug as partner_slug,
				up.name as partner_party_name,
				d.id as deal_id,
				d.name as deal_name,
				p.label as detail,
				m.changed_at as occurred_at
			from deal_phase_change m
			join deal d on d.id = m.deal_id
			join phase p on p.slug = m.phase
			join app_user u on u.id = m.changed_by_user_id and u.is_account_partner and u.id <> ${viewerId}::uuid
			join party up on up.id = u.id
			where m.changed_by_job is null
				and m.changed_at >= ${cutoff}

			union all

			select
				'step:' || s.id::text as id,
				'step_done'::text as kind,
				null::text as subkind,
				u.slug as partner_slug,
				up.name as partner_party_name,
				d.id as deal_id,
				d.name as deal_name,
				s.what as detail,
				s.done_at as occurred_at
			from next_step s
			join deal d on d.id = s.deal_id
			join lateral (
				select c.changed_by_user_id, c.changed_by_job
				from change c
				where c.table_name = 'next_step'
					and c.record = jsonb_build_object('id', s.id)
					and c.action in ('insert', 'update')
					and c.new_value ->> 'resolution' = 'done'
					and c.new_value ->> 'done_at' is not null
				order by c.id desc
				limit 1
			) comp on true
			join app_user u on u.id = comp.changed_by_user_id and u.is_account_partner and u.id <> ${viewerId}::uuid
			join party up on up.id = u.id
			where s.deal_id is not null
				and ${isOrdinaryStep("s")}
				and s.status = 'done'
				and s.done_at is not null
				and comp.changed_by_job is null
				and s.done_at >= ${cutoff}

			union all

			select
				'activity:' || a.id::text || ':' || aa.deal_id::text as id,
				'deal_note'::text as kind,
				a.kind as subkind,
				u.slug as partner_slug,
				up.name as partner_party_name,
				d.id as deal_id,
				d.name as deal_name,
				null::text as detail,
				a.changed_at as occurred_at
			from activity a
			join activity_about aa on aa.activity_id = a.id and aa.deal_id is not null
			join deal d on d.id = aa.deal_id
			join app_user u on u.id = a.changed_by_user_id and u.is_account_partner and u.id <> ${viewerId}::uuid
			join party up on up.id = u.id
			where a.kind in ('note', 'call')
				and a.changed_by_job is null
				and aa.changed_by_job is null
				and a.changed_at >= ${cutoff}
				and not exists (
					select 1
					from next_step ns
					where ns.id = a.id
						and ns.repeat_predecessor_id is not null
				)

			union all

			select
				'document:' || doc.id::text as id,
				'document_filed'::text as kind,
				dk.label as subkind,
				u.slug as partner_slug,
				up.name as partner_party_name,
				d.id as deal_id,
				d.name as deal_name,
				doc.name as detail,
				doc.changed_at as occurred_at
			from document doc
			join deal d on d.id = doc.deal_id
			join document_kind dk on dk.slug = doc.kind
			join app_user u on u.id = doc.changed_by_user_id and u.is_account_partner and u.id <> ${viewerId}::uuid
			join party up on up.id = u.id
			where doc.deal_id is not null
				and doc.changed_by_job is null
				and doc.changed_at >= ${cutoff}
		)
		select
			e.id,
			e.kind,
			e.subkind,
			e.partner_slug,
			e.partner_party_name,
			e.deal_id,
			e.deal_name,
			e.detail,
			${isoMillis(sql.ref("e.occurred_at"))} as occurred_at,
			count(*) over ()::int as total
		from events e
		order by e.occurred_at desc, e.id desc
		limit ${PARTNER_ACTIVITY_LIMIT}
	`.execute(db);

	const items: PartnerActivityItem[] = rows.map((row) => ({
		id: row.id,
		kind: row.kind,
		partner_name: partnerDisplayName(row.partner_slug, row.partner_party_name),
		deal_id: row.deal_id,
		deal_name: row.deal_name,
		summary: summarize(row),
		occurred_at: row.occurred_at,
	}));

	return {
		total: rows[0]?.total ?? 0,
		items,
	};
}

export const homePartnerActivity = new Hono<DatabaseEnv>().get(
	"/home/partner-activity",
	(c) => {
		c.header("Cache-Control", "private, no-store");
		return answerNextRead(c, "read-home-partner-activity", (db, userId) =>
			readHomePartnerActivity(db, userId),
		);
	},
);
