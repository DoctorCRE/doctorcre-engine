import { type RawBuilder, sql } from "kysely";
import type {
	OpportunityEvidence,
	OpportunityPractice,
} from "../../shared/opportunities.ts";

const isoDay = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Chicago",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
});
const displayDay = new Intl.DateTimeFormat("en-US", {
	timeZone: "UTC",
	month: "short",
	day: "numeric",
});

export const centralDay = (at: string) => isoDay.format(new Date(at));

export function shiftDay(on: string, days: number) {
	const date = new Date(`${on}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + days);
	return date.toISOString().slice(0, 10);
}

export function centralWeek(at: string) {
	const today = centralDay(at);
	return shiftDay(today, -((new Date(today).getUTCDay() + 6) % 7));
}

export type TimingEvidence = OpportunityEvidence & {
	observed_at: string;
	window?: NonNullable<OpportunityPractice["timing"]["window"]> | undefined;
	corrected?: boolean;
};

function statedWindow(text: string, on: string) {
	const iso =
		/^(?:lease\s+(?:ends|expires)|decision\s+(?:is\s+)?(?:due|on))\s+(?:on\s+)?(\d{4}-\d{2}-\d{2})[.!;]?\s*$/i.exec(
			text,
		)?.[1];
	if (
		iso &&
		Number.isFinite(Date.parse(iso)) &&
		new Date(iso).toISOString().startsWith(iso)
	)
		return { from: iso, through: iso, label: iso };
	const season =
		/^lease\s+(?:ends|expires)\s+next (spring|summer|fall|winter)[.!;]?\s*$/i
			.exec(text)?.[1]
			?.toLowerCase();
	if (!season) return;
	const year = Number(on.slice(0, 4)) + 1;
	const limits = {
		spring: ["03-01", "05-31"],
		summer: ["06-01", "08-31"],
		fall: ["09-01", "11-30"],
		winter: ["12-01", "02-28"],
	}[season];
	if (!limits) return;
	return {
		from: `${year}-${limits[0]}`,
		through: `${year + Number(season === "winter")}-${limits[1]}`,
		label: `${season} ${year}`,
	};
}

export function evidenceTiming(
	evidence: TimingEvidence[],
	today: string,
): Omit<OpportunityPractice["timing"], "evidence"> & {
	evidence: TimingEvidence[];
} {
	const current = evidence.filter((item) => item.on <= today);
	const confirmed = current
		.filter(
			(item) => item.window && ["conversation", "lease"].includes(item.kind),
		)
		.toSorted(
			(a, b) => b.on.localeCompare(a.on) || a.id.localeCompare(b.id),
		)[0];
	if (confirmed?.window)
		return { band: "confirmed", window: confirmed.window, evidence: current };
	const possible = current.find(
		(item) => item.kind === "estimate" && item.window,
	);
	return {
		band:
			possible ||
			current.some(
				({ kind }) => kind === "registry" || kind === "practice_change",
			)
				? "possible"
				: "unknown",
		window: possible?.window ?? null,
		evidence: current,
	};
}

type Rank = Pick<OpportunityPractice, "id" | "timing" | "changes">;
const bands = { confirmed: 0, possible: 1, unknown: 2 };

export function rankPractices<T extends Rank>(practices: T[], today: string) {
	const next = (row: Rank) => {
		const { window } = row.timing;
		return window && window.through >= today
			? window.from < today
				? today
				: window.from
			: "9999-12-31";
	};
	return practices.toSorted(
		(a, b) =>
			bands[a.timing.band] - bands[b.timing.band] ||
			next(a).localeCompare(next(b)) ||
			(b.changes[0]?.on ?? "").localeCompare(a.changes[0]?.on ?? "") ||
			a.id.localeCompare(b.id),
	);
}

// A promoted, explicitly identified public source can be joined to its original Radar item.
export const practiceRadar = (party: RawBuilder<unknown>) => sql`
	select distinct on (r.fingerprint) r.id, r.fingerprint, r.title, r.summary,
		r.source_url, r.source_name, r.detected_at, r.location_text,
		greatest(r.detected_at, coalesce(r.stage_changed_at, r.detected_at), r.updated_at) as observed_at
	from candidate c
	join candidate_signal signal on signal.candidate_id = c.id
	join territory_radar_item r on r.id::text = signal.payload->>'radar_item_id' and r.source_url = signal.source_url
	where c.promoted_party_id = ${party}
		and signal.signal_kind = 'practice_location_added' and r.confidence <> 'rumor'
		and exists (select from party subject where subject.id = ${party}
			and (strpos(lower(r.title), lower(subject.name)) > 0
				or exists (select from party_company pc join party company on company.id = pc.company_id
					where pc.person_id = subject.id and pc.ended_on is null
						and strpos(lower(r.title), lower(company.name)) > 0)))
	order by r.fingerprint, r.detected_at, r.id
`;

const directStatement =
	/^\s*(?:(?:(?:the\s+)?(?:practice|owner|doctor|dr\.?\s+\w+|office|manager|partner|they|he|she|we)\s+(?:confirmed|stated|said|noted|reported|shared|told\s+us)\s+(?:that\s+)?|(?:confirmed|stated|noted)\s*[:,-]\s*))?(?:(?:our|their|its|the|practice['’]?s)\s+)?(?:current\s+)?((?:lease\s+(?:ends|expires)|decision\s+(?:is\s+)?(?:due|on))\b.*)/i;
export function practiceEvidence(item: TimingEvidence): TimingEvidence {
	if (item.kind !== "conversation") return item;
	for (const clause of item.text.split(/\n|(?<=[!?;])|(?<!\bDr\.)(?<=\.)/i)) {
		const statement = directStatement.exec(clause)?.[1];
		if (!statement) continue;
		const window = statedWindow(statement, item.on);
		if (window) return { ...item, window };
	}
	return { ...item, window: undefined };
}

export function earlyOpportunity(reported: {
	label: string;
	href: string;
	observed_at: string;
}) {
	const on = centralDay(reported.observed_at);
	return {
		label: `Surfaced early: ${reported.label} ${displayDay.format(new Date(on))}`,
		href: reported.href,
		on,
	};
}

const leadConfirmedAt = sql`coalesce((
	select p.decided_at from proposal p where p.id = s.id and p.kind = 'next_step'
		and p.status = 'accepted' and p.party_id = s.party_id
), (
	select c.changed_at from change c where c.table_name = 'next_step' and c.action = 'insert'
		and c.record = jsonb_build_object('id', s.id) and c.changed_by_user_id is not null
	order by c.id limit 1
))`;

export const confirmedLeadStep = sql<boolean>`s.party_id is not null and s.call_activity_id is null and s.item_title is null
	and s.deal_id is null and s.property_id is null and exists (
		select from party_role r where r.party_id = s.party_id and r.role = 'lead'
			and r.stage <> 'archived' and (r.owner_user_id is null or r.owner_user_id = s.owner_party_id)
	) and ${leadConfirmedAt} is not null`;

export const earlyConfirmedLeadChange = (at: RawBuilder<unknown>) => sql<{
	label: string;
	href: string;
	observed_at: string;
} | null>`case when s.what ~* '\\m(space|lease|locations?|expansion|relocation|renewal)\\M' then (
		select jsonb_build_object(
			'label', coalesce(nullif(btrim(r.location_text), '') || ' location added', r.title),
			'href', r.source_url, 'observed_at', r.observed_at)
		from (${practiceRadar(sql.ref("s.party_id"))}) r
		where r.detected_at <= ${at} and r.observed_at <= ${at} and r.observed_at > ${leadConfirmedAt}
		order by r.observed_at desc, r.id limit 1
	) end`;

export const earlyLeadChange = (at: RawBuilder<unknown>) =>
	sql<{
		label: string;
		href: string;
		observed_at: string;
	} | null>`case when ${confirmedLeadStep} then ${earlyConfirmedLeadChange(at)} end`;
