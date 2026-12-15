import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	actionChannelSchema,
	emailCheckStatusSchema,
	leadPlayCategorySchema,
	leadVerticalSchema,
} from "../../shared/lead-management.ts";
import { LEAD_RESERVOIR_SEARCH_LIMIT } from "../../shared/lead-management-wire.ts";
import type {
	OutreachFact,
	OutreachResearch,
} from "../../shared/outreach-queue.ts";
import type { DB } from "../next-database.d.ts";
import { radarTimestamp } from "../territory-radar/snapshot.ts";
import {
	reservoirEmailStatus,
	reservoirRows,
	type StoredClassification,
	sourcePractice,
} from "./hub.ts";

export const reservoirSearchInput = z.strictObject({
	play: leadPlayCategorySchema.optional(),
	vertical: leadVerticalSchema.optional(),
	county: z.string().trim().min(1).optional(),
	state: z.enum(["FL", "AL"]).optional(),
	action_channel: actionChannelSchema.optional(),
	email_status: emailCheckStatusSchema.optional(),
	since_days: z.int().min(1).max(3650).optional(),
	query: z.string().trim().max(100).optional(),
});

export async function searchLeadReservoir(
	db: Transaction<DB>,
	input: z.infer<typeof reservoirSearchInput>,
) {
	const {
		play,
		vertical,
		county,
		state,
		action_channel,
		email_status,
		since_days,
		query,
	} = input;
	const term = query?.toLowerCase();
	const { rows } = await sql<
		StoredClassification & {
			total: number;
			id: string;
			name: string;
			practice_name: string | null;
			email_status: z.infer<typeof emailCheckStatusSchema>;
			first_seen_at: string;
		}
	>`
		select count(*) over ()::int as total, c.id, c.name, ${sourcePractice} as practice_name,
			c.play_category, c.vertical, c.city, c.county, c.state, c.action_channel,
			${reservoirEmailStatus} as email_status, c.created_at as first_seen_at
		${reservoirRows}
		where c.status = 'unreviewed'
			${play ? sql`and c.play_category = ${play}` : sql``}
			${vertical ? sql`and c.vertical = ${vertical}` : sql``}
			${county ? sql`and lower(c.county) = ${county.toLowerCase().replace(/ county$/, "")}` : sql``}
			${state ? sql`and c.state = ${state}` : sql``}
			${action_channel ? sql`and c.action_channel = ${action_channel}` : sql``}
			${email_status ? sql`and ${reservoirEmailStatus} = ${email_status}` : sql``}
			${since_days ? sql`and c.created_at >= now() - make_interval(days => ${since_days})` : sql``}
			${
				term
					? sql`and (
				strpos(lower(c.name), ${term}) > 0 or strpos(lower(${sourcePractice}), ${term}) > 0
				or strpos(lower(c.city), ${term}) > 0
			)`
					: sql``
			}
		order by c.created_at desc, c.id desc limit ${LEAD_RESERVOIR_SEARCH_LIMIT}
	`.execute(db);
	return {
		total: rows[0]?.total ?? 0,
		candidates: rows.map(({ total: _total, first_seen_at, ...candidate }) => ({
			...candidate,
			first_seen_at: radarTimestamp(first_seen_at),
			open_url: `/leads/${candidate.id}`,
		})),
	};
}

type ResearchRow = {
	name: string;
	city: string | null;
	has_npi: boolean;
	has_email: boolean;
	signals: {
		summary: string;
		signal_date: string | null;
		source_name: string;
		source_url: string;
	}[];
};

const IDENTIFIER = /(?<!\d)\d{10}(?!\d)/;
const IDENTIFIER_RUN = /\s*(?<!\d)\d{10}(?!\d)/g;

// Only these practice and territory facts reach outreach research; identifiers and contact values never do.
export async function readOutreachResearch(
	db: Transaction<DB>,
	leadId: string,
): Promise<OutreachResearch | null> {
	const {
		rows: [row],
	} = await sql<ResearchRow>`
		select p.name, p.city, p.npi is not null as has_npi,
			exists (select from party_email e where e.party_id = p.id) as has_email,
			(select coalesce(jsonb_agg(s), '[]') from (
				select g.summary, g.signal_date::text as signal_date, r.name as source_name, g.source_url
				from candidate c join candidate_signal g on g.candidate_id = c.id
				join lead_radar_source r on r.id = g.source_id
				where c.promoted_party_id = p.id and g.source_url ~ '^https://'
				order by g.signal_date desc nulls last, g.id desc limit 5
			) s) as signals
		from party p where p.id = ${leadId}
	`.execute(db);
	if (!row) return null;
	const signals = row.signals
		.filter(({ source_url }) => !IDENTIFIER.test(source_url))
		.map(({ summary, signal_date, source_name, source_url }): OutreachFact => {
			const event = summary.replace(IDENTIFIER_RUN, "");
			return {
				kind: "signal",
				text: signal_date ? `${event} (${signal_date})` : event,
				source: { label: source_name, href: source_url },
			};
		});
	const facts: OutreachFact[] = [
		{
			kind: "practice",
			text: row.city ? `${row.name} · ${row.city}` : row.name,
			source: { label: "Lead record", href: `/leads?lead=${leadId}` },
		},
		...signals,
	];
	return {
		identity: row.has_npi ? "npi" : "missing",
		contact: row.has_email ? "on_file" : "missing",
		facts,
		reason: signals[0] ?? null,
	};
}

export function briefOpportunity(
	profile: import("../../shared/opportunities.ts").OpportunityProfile,
) {
	const cited = profile.timing.evidence.filter(({ kind }) => kind !== "nearby");
	return {
		name: profile.name,
		why_now:
			profile.changes[0]?.text ??
			profile.timing.window?.label ??
			"Decision timing needs research.",
		support: cited.map(({ label, href, on, text }) => ({
			label,
			href,
			on,
			text,
		})),
		unknowns: [
			...profile.research,
			...(profile.timing.window &&
			profile.timing.window.from !== profile.timing.window.through
				? ["Exact decision date"]
				: []),
		],
		next_step:
			profile.contact === "do_not_contact"
				? "Review the existing evidence and research the missing practice facts."
				: (profile.suggestion?.reason ??
					"Verify the practice's decision window using a recorded source."),
	};
}
